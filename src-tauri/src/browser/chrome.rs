//! Private native bridge shared by trusted, bundled page adapters. No general
//! JavaScript execution or browser state is exposed to the renderer.
use crate::storage::Result;
use serde::Deserialize;
use serde_json::Value;
use std::time::{Duration, Instant};

const INVALID: &str = "Chrome 没有返回可核对的页面，请检查目标标签与自动化权限";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Reply {
    #[serde(default)]
    pub(crate) tab: String,
    #[serde(default)]
    pub(crate) opened: bool,
    pub(crate) result: Option<String>,
    pub(crate) error: Option<String>,
}

#[cfg(any(test, target_os = "macos"))]
fn timeout_message(stages: &[u8]) -> &'static str {
    // Apple event errors can contain page data. Never return arbitrary stderr.
    match std::str::from_utf8(stages)
        .ok()
        .and_then(|s| s.lines().last())
    {
        Some("input") => "传递 Chrome 自动化请求超时，请检查系统自动化工具状态",
        Some("process") => "核对 Chrome 主进程超时，请等待浏览器启动完成",
        Some("windows") => "连接 Chrome 窗口超时，请检查系统自动化授权及待处理的授权弹窗",
        Some("tabs") => "获取 Chrome 标签页地址超时，请检查浏览器是否仍能正常操作",
        Some("open") => "确认新标签页超时，请先检查 Chrome 中已打开的页面",
        Some("verify") => "核对 Chrome 目标标签页超时，请检查该页面是否仍然打开",
        Some("execute") => {
            "Chrome 页面脚本响应超时，请检查页面及「允许来自 Apple 事件的 JavaScript」权限"
        }
        Some("receipt") => "核对 Chrome 页面返回结果超时，请检查目标页面状态",
        _ => "启动 Chrome 自动化工具超时，请检查系统自动化工具状态",
    }
}

const LIMIT: Duration = Duration::from_secs(25);

pub(crate) fn invoke(input: Value) -> Result<Reply> {
    invoke_with_timeout(input, LIMIT)
}

// A preview can require several page-load checks. Those checks share one
// deadline. Edit and receipt operations retain their own independent budgets.
pub(crate) fn preview_driver() -> impl Fn(Value) -> Result<Reply> {
    let start = Instant::now();
    move |input| {
        if input["op"] != "open" && input["op"] != "read" {
            return Err(INVALID.into());
        }
        let remaining = LIMIT.saturating_sub(start.elapsed());
        if remaining.is_zero() {
            return Err("Chrome 预览等待页面加载超时，请先打开目标详情页".into());
        }
        invoke_with_timeout(input, remaining)
    }
}

#[cfg(target_os = "macos")]
fn invoke_with_timeout(input: Value, timeout: Duration) -> Result<Reply> {
    use crate::local_tool::Failure;
    use std::io::Read;
    use std::process::{Command, Stdio};
    let mut child = Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", include_str!("chrome_driver.js")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "无法启动系统自动化工具")?;
    let data =
        crate::local_tool::exchange(&mut child, Some(&input.to_string()), timeout, 2_000_000);
    let Ok((true, out)) = data else {
        let _ = child.kill();
        let stopped = child.wait().is_ok();
        let message = match data {
            Err(Failure::Timeout) => {
                // At most eight fixed lines. Read once after the only writer exits.
                let mut stages = [0; 128];
                let count = child
                    .stderr
                    .filter(|_| stopped)
                    .and_then(|mut stderr| stderr.read(&mut stages).ok())
                    .unwrap_or_default();
                timeout_message(&stages[..count])
            }
            Err(Failure::TooLarge) => "Chrome 返回结果过大，无法核对页面内容",
            Err(Failure::Invalid) => "Chrome 自动化工具输入输出异常，无法核对结果",
            Ok(_) => "Chrome 自动化工具异常退出，无法核对结果",
        };
        if input["op"] == "write" {
            return Err(format!(
                "{message}。写入结果未确认，请先核对页面，勿重复提交"
            ));
        }
        return Err(message.into());
    };
    serde_json::from_slice(&out).map_err(|_| INVALID.into())
}

#[cfg(not(target_os = "macos"))]
fn invoke_with_timeout(_: Value, _: Duration) -> Result<Reply> {
    Err("此 Chrome 操作目前仅支持 macOS".into())
}

#[test]
fn preview_rejects_edit_operations_before_contacting_chrome() {
    assert_eq!(
        preview_driver()(serde_json::json!({"op":"write"}))
            .err()
            .as_deref(),
        Some(INVALID)
    );
}

pub(crate) type Driver<'a> = &'a dyn Fn(Value) -> Result<Reply>;

pub(crate) fn send(driver: Driver, input: Value) -> Result<Reply> {
    let requested_tab = input["tab"].as_str().map(str::to_owned);
    let must_reuse = requested_tab.is_some() || input["allowOpen"] == false;
    let reply = driver(input)?;
    if let Some(error) = reply.error {
        return Err(error);
    }
    if (must_reuse && reply.opened)
        || requested_tab.is_some_and(|tab| tab != reply.tab)
        || reply.tab.split('/').count() != 3
        || !reply
            .tab
            .split('/')
            .all(|s| s.parse::<u64>().is_ok_and(|n| n > 0))
    {
        return Err(INVALID.into());
    }
    Ok(reply)
}

#[test]
fn timeout_hints_use_only_known_stages() {
    assert!(timeout_message(b"input\nprocess\nwindows\n").contains("授权"));
    assert!(timeout_message(b"windows\ntabs\n").contains("标签页"));
    assert!(timeout_message(b"verify\nexecute\n").contains("脚本"));
    assert!(!timeout_message(b"private data").contains("private"));
}

#[test]
fn lookup_rejects_a_new_tab() {
    let driver = |_| {
        Ok(Reply {
            tab: "770/100/101".into(),
            opened: true,
            result: None,
            error: None,
        })
    };
    assert!(send(&driver, serde_json::json!({"op":"open","allowOpen":false})).is_err());
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn jxa_round_trips_large_stdin_before_browser_discovery() {
    // Larger than a pipe buffer. Only a complete JSON read followed by
    // request validation produces this error. Never issue an Apple event.
    let reply = invoke(serde_json::json!({
        "op": "invalid", "url": "invalid", "padding": "模拟".repeat(32_768)
    }))
    .unwrap();
    assert_eq!(
        reply.error.as_deref(),
        Some("浏览器请求无效，请检查链接与操作")
    );
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn jxa_reads_native_process_records_without_contacting_a_browser() {
    // Only load the converters. Neither browser discovery nor Apple events
    // belong in a bridge test.
    let (helpers, _) = include_str!("chrome_driver.js")
        .split_once("function chromeProcess()")
        .unwrap();
    let check = r#"
function run() {
  // osascript has a process ID but need not be a registered GUI application.
  const apps = applicationRecords($.NSArray.arrayWithObject($.NSProcessInfo.processInfo));
  if (apps.length !== 1 || applicationRecords($.NSArray.array).length !== 0)
    throw new Error("AppKit count mismatch");
  const pid = processInteger(apps[0], "processIdentifier");
  if (pid <= 0) throw new Error("Missing process ID");
  const fields = { processIdentifier: pid, activationPolicy: 0, terminated: 0 };
  const record = {
    bundleIdentifier: $(chromeBundle),
    valueForKey: key => $.NSNumber.numberWithInt(fields[key]),
  };
  if (chromePID(record) !== pid) throw new Error("Boxed process ID mismatch");
  fields.terminated = 1;
  if (chromePID(record) !== null) throw new Error("Accepted terminated process");
  fields.terminated = 0;
  fields.activationPolicy = 1;
  if (chromePID(record) !== null) throw new Error("Accepted accessory process");

  // Check actual AppKit identity for any running Finder instance. A headless
  // session may legitimately return the empty array. This never starts Finder.
  const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.apple.finder");
  for (const app of applicationRecords(running)) {
    if (hasTerminated(app)) continue;
    const id = processInteger(app, "processIdentifier");
    if (id === -1) continue;
    const current = $.NSRunningApplication.runningApplicationWithProcessIdentifier(id);
    if (id <= 0 || !app.isEqual(current) || processInteger(current, "processIdentifier") !== id)
      throw new Error("AppKit process lookup mismatch");
    if (![0, 1, 2].includes(processInteger(app, "activationPolicy")))
      throw new Error("AppKit policy mismatch");
  }
  return "ok";
}
"#;
    let result = std::process::Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", &format!("{helpers}{check}")])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), "ok");
}
