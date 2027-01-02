//! Only the desktop app chooses the install directory and executable.
//! Browser launch is not evidence that a profile loaded the extension.
use super::Browser;
use std::path::{Path, PathBuf};

#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn find_application(
    roots: impl IntoIterator<Item = PathBuf>,
    names: &[&str],
    valid: impl Fn(&Path) -> bool,
) -> Option<PathBuf> {
    for root in roots {
        if !root.is_absolute()
            || root
                .components()
                .any(|c| c == std::path::Component::ParentDir)
        {
            continue;
        }
        #[cfg(target_os = "windows")]
        if !matches!(
            root.components().next(),
            Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_))
        ) {
            continue;
        }
        for name in names {
            let path = root.join(name);
            if valid(&path) {
                return Some(path);
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn application(browser: Browser) -> Option<PathBuf> {
    let bundles: &[&str] = match browser {
        Browser::Chrome => &["Google Chrome.app"],
        Browser::Edge => &["Microsoft Edge.app"],
        Browser::Qq => &["QQBrowser.app", "QQ浏览器.app"],
    };
    let home = std::env::home_dir().map(|dir| dir.join("Applications"));
    let roots = std::iter::once(PathBuf::from("/Applications")).chain(home);
    find_application(roots, bundles, |path| {
        path.join("Contents/Info.plist").is_file()
    })
}

#[cfg(target_os = "windows")]
fn application(browser: Browser) -> Option<PathBuf> {
    let binaries: &[&str] = match browser {
        Browser::Chrome => &[r"Google\Chrome\Application\chrome.exe"],
        Browser::Edge => &[r"Microsoft\Edge\Application\msedge.exe"],
        Browser::Qq => &[
            r"Tencent\QQBrowser\QQBrowser.exe",
            r"Tencent\QQBrowser\Application\QQBrowser.exe",
            r"QQBrowser\Application\QQBrowser.exe",
        ],
    };
    let user_apps = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    let roots = ["ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(PathBuf::from)
        .chain(user_apps.clone())
        .chain(user_apps.map(|root| root.join("Programs")));
    find_application(roots, binaries, Path::is_file)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn application(_: Browser) -> Option<PathBuf> {
    None
}

pub(super) fn installed(browser: Browser) -> bool {
    application(browser).is_some()
}

// Ordinary Chrome drops chrome://extensions/ from the command line. The
// connection panel also shows the manual route in case Edge ignores its URL.
#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn manager_url(browser: Browser) -> Option<&'static str> {
    match browser {
        Browser::Edge => Some("edge://extensions/"),
        Browser::Chrome | Browser::Qq => None,
    }
}

pub(super) fn open_manager(browser: Browser) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let app = application(browser).ok_or("未在常用位置找到浏览器，请手动进入扩展管理页")?;
        #[cfg(target_os = "macos")]
        let opened = std::process::Command::new("/usr/bin/open")
            .arg("-a")
            .arg(app)
            .args(manager_url(browser))
            .status()
            .is_ok_and(|status| status.success());
        #[cfg(target_os = "windows")]
        let opened = launch(&app, manager_url(browser));
        if opened {
            return Ok(());
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = browser;
    Err("无法启动浏览器，请手动进入扩展管理页".into())
}

pub(super) fn reveal(directory: &Path) -> Result<(), String> {
    if !directory.is_absolute() || !directory.is_dir() {
        return Err("未找到本地扩展目录，请重新准备扩展".into());
    }
    #[cfg(target_os = "macos")]
    if std::process::Command::new("/usr/bin/open")
        .arg(directory)
        .status()
        .is_ok_and(|status| status.success())
    {
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        let root = std::env::var_os("SystemRoot").map(PathBuf::from);
        if let Some(explorer) = find_application(root, &["explorer.exe"], Path::is_file)
            && launch(&explorer, [directory])
        {
            return Ok(());
        }
    }
    Err("无法打开扩展目录，请按路径手动打开".into())
}

#[cfg(target_os = "windows")]
fn launch(program: &Path, args: impl IntoIterator<Item = impl AsRef<std::ffi::OsStr>>) -> bool {
    use std::os::windows::process::CommandExt;
    std::process::Command::new(program)
        .args(args)
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .spawn()
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detection_only_checks_trusted_roots_and_supported_names() {
        let root = PathBuf::from(if cfg!(windows) {
            "C:/Program Files (x86)"
        } else {
            "/Users/小明/Applications"
        });
        let roots = [
            PathBuf::from("relative"),
            root.join("other/../applications"),
            root.clone(),
        ];
        let expected = root.join("QQ浏览器.app");
        let found = find_application(roots, &["QQBrowser.app", "QQ浏览器.app"], |path| {
            assert_eq!(path.parent(), Some(root.as_path()));
            path == expected
        });
        assert_eq!(found, Some(expected));
    }

    #[test]
    fn no_unverified_manager_link_or_relative_reveal() {
        assert_eq!(manager_url(Browser::Chrome), None);
        assert_eq!(manager_url(Browser::Qq), None);
        assert_eq!(manager_url(Browser::Edge), Some("edge://extensions/"));
        assert!(reveal(Path::new(".")).is_err());
    }
}
