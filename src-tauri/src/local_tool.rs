//! Fixed, user-installed adapters. No shell, user-selected program, model
//! supplied arguments or stderr in task records. Keep prompts off argv.
use crate::storage::Result;
use std::{
    env, fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

pub(crate) struct Scratch(PathBuf);
impl Scratch {
    pub(crate) fn new(prefix: &str) -> Result<Self> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let path = env::temp_dir().join(format!(
            "todo-{prefix}-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&path).map_err(|_| "无法创建独立临时目录")?;
        Ok(Self(path))
    }
    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(crate) enum Failure {
    Invalid,
    Timeout,
    TooLarge,
}

// The deadline covers blocked input/output and processes that close stdout
// early. Drain stdout concurrently even when the prompt exceeds a pipe buffer.
pub(crate) fn exchange(
    child: &mut Child,
    input: Option<&str>,
    timeout: Duration,
    limit: u64,
) -> std::result::Result<(bool, Vec<u8>), Failure> {
    use Failure::*;
    let start = Instant::now();
    let stdout = child.stdout.take().ok_or(Invalid)?;
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .spawn(move || {
            let mut data = Vec::new();
            if stdout.take(limit + 1).read_to_end(&mut data).is_ok() {
                let _ = tx.send(data);
            }
        })
        .map_err(|_| Invalid)?;
    let (writer, done) = mpsc::channel();
    if let Some(mut stdin) = child.stdin.take() {
        let payload = input.unwrap_or_default().to_owned();
        thread::Builder::new()
            .spawn(move || {
                let _ = writer.send(stdin.write_all(payload.as_bytes()).is_ok());
            })
            .map_err(|_| Invalid)?;
    } else {
        let _ = writer.send(input.is_none());
    }
    let remaining = || timeout.saturating_sub(start.elapsed());
    let timeout_error = |e| match e {
        mpsc::RecvTimeoutError::Timeout => Timeout,
        _ => Invalid,
    };
    let bytes = rx.recv_timeout(remaining()).map_err(timeout_error)?;
    if bytes.len() as u64 > limit {
        return Err(TooLarge);
    }
    if !done.recv_timeout(remaining()).map_err(timeout_error)? {
        return Err(Invalid);
    }
    while start.elapsed() < timeout {
        if let Some(status) = child.try_wait().map_err(|_| Invalid)? {
            return Ok((status.success(), bytes));
        }
        thread::sleep(Duration::from_millis(10));
    }
    Err(Timeout)
}

#[derive(Clone, Copy)]
enum Tool {
    Codex,
    Lark,
}

impl Tool {
    fn name(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Lark => "lark-cli",
        }
    }
    fn missing(self) -> &'static str {
        match self {
            Self::Codex => "未找到 Codex，请安装并登录 Codex CLI，或改选 AI 服务商",
            Self::Lark => "未找到飞书官方 lark-cli，请安装并完成用户授权",
        }
    }
    fn failed(self) -> &'static str {
        match self {
            Self::Codex => "Codex 未正常完成，请检查 CLI 版本和登录状态，未自动重试",
            Self::Lark => {
                "飞书请求未正常完成，请核对 lark-cli 登录、文档或表格权限及实际结果，未自动重试"
            }
        }
    }
    fn path(self) -> Result<PathBuf> {
        let name = format!("{}{}", self.name(), env::consts::EXE_SUFFIX);
        let mut dirs: Vec<_> = env::split_paths(&env::var_os("PATH").unwrap_or_default()).collect();
        #[cfg(unix)]
        dirs.extend([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
        ]);
        if let Some(home) = env::home_dir() {
            dirs.push(home.join(".local/bin"));
            dirs.push(home.join(".npm-global/bin"));
            #[cfg(target_os = "macos")]
            if matches!(self, Self::Codex) {
                dirs.push("/Applications/Codex.app/Contents/Resources".into());
                dirs.push(home.join("Applications/Codex.app/Contents/Resources"));
                // Finder launches do not inherit the shell's pnpm home.
                dirs.push(home.join("Library/pnpm/bin"));
            }
        }
        #[cfg(windows)]
        if let Some(base) = env::var_os("APPDATA") {
            let npm = PathBuf::from(base).join("npm/node_modules");
            dirs.push(npm.join("@larksuite/cli/bin"));
            let arch = if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "x64"
            };
            dirs.push(npm.join(format!("@openai/codex/node_modules/@openai/codex-win32-{arch}/vendor/{}-pc-windows-msvc/codex",env::consts::ARCH)));
        }
        let cwd = env::current_dir().ok();
        dirs.into_iter()
            .filter(|dir| dir.is_absolute() && Some(dir) != cwd.as_ref())
            .map(|d| d.join(&name))
            .find(|p| p.is_file())
            .ok_or_else(|| self.missing().into())
    }
    fn run(
        self,
        program: &Path,
        args: &[&str],
        input: Option<&str>,
        seconds: u64,
    ) -> Result<String> {
        let dir = Scratch::new(self.name())?;
        let mut cmd = Command::new(program);
        cmd.current_dir(dir.path())
            .args(args)
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        // GUI launches on macOS often omit Homebrew's node from PATH.
        #[cfg(target_os = "macos")]
        {
            let mut paths: Vec<_> = env::split_paths(&env::var_os("PATH").unwrap_or_default())
                .filter(|p| p.is_absolute())
                .collect();
            paths.extend([
                PathBuf::from("/opt/homebrew/bin"),
                PathBuf::from("/usr/local/bin"),
            ]);
            cmd.env("PATH", env::join_paths(paths).map_err(|_| self.missing())?);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let mut child = cmd.spawn().map_err(|_| self.missing())?;
        let result = exchange(
            &mut child,
            input,
            Duration::from_secs(seconds),
            2 * 1024 * 1024,
        );
        if result.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        match result {
            Ok((true, bytes)) => String::from_utf8(bytes).map_err(|_| self.failed().into()),
            Err(Failure::Timeout) => {
                Err(format!("{} 响应超时，请核对结果，未自动重试", self.name()))
            }
            Err(Failure::TooLarge) => Err(format!("{} 响应过大，无法核实结果", self.name())),
            _ => Err(self.failed().into()),
        }
    }
}

pub(crate) fn lark(args: &[&str], stdin: Option<&str>) -> Result<String> {
    Tool::Lark.run(&Tool::Lark.path()?, args, stdin, 15)
}

pub(crate) fn codex_path() -> Result<PathBuf> {
    Tool::Codex.path()
}
pub(crate) fn codex(program: &Path, prompt: &str) -> Result<String> {
    Tool::Codex.run(
        program,
        &[
            "exec",
            "--json",
            "--skip-git-repo-check",
            "--ignore-user-config",
            "--sandbox",
            "read-only",
            "--disable",
            "shell_tool",
            "--disable",
            "unified_exec",
            "--disable",
            "apps",
            "--disable",
            "plugins",
            "--disable",
            "hooks",
            "--disable",
            "multi_agent",
            "--disable",
            "view_image",
            "--disable",
            "goals",
            "-c",
            "project_doc_max_bytes=0",
            "-c",
            "web_search=\"disabled\"",
            "-",
        ],
        Some(prompt),
        180,
    )
}
