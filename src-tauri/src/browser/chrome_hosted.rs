//! Only exercise a blank temporary Chrome on a manually dispatched, hosted Mac.
//! A missing automation grant is reported separately from a successful append.
#[test]
fn isolated_chrome_bridge() {
    use crate::local_tool::{Failure, Scratch, exchange};
    use std::{
        io::Write,
        process::{Child, Command, Stdio},
        time::Duration,
    };

    for (name, expected) in [
        ("GITHUB_ACTIONS", "true"),
        ("RUNNER_ENVIRONMENT", "github-hosted"),
        ("RUNNER_OS", "macOS"),
        ("GITHUB_REPOSITORY", "xjccc/todo-list"),
        ("GITHUB_EVENT_NAME", "workflow_dispatch"),
        ("GITHUB_WORKFLOW", "Desktop CI"),
    ] {
        if std::env::var(name).as_deref() != Ok(expected) {
            return;
        }
    }

    // Keep the leader unreaped until teardown so its PID cannot be recycled.
    struct Chrome(Child);
    impl Drop for Chrome {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let profile = Scratch::new("chrome-bridge").unwrap_or_else(|_| panic!("CHROME_PROFILE"));
    if !std::path::Path::new("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
        .is_file()
        || !std::path::Path::new("/usr/bin/sandbox-exec").is_file()
    {
        writeln!(std::io::stderr().lock(), "CHROME_BRIDGE_SKIP_UNAVAILABLE").unwrap();
        return;
    }
    let chrome = Chrome(
        Command::new("/usr/bin/sandbox-exec")
            .args(["-p", "(version 1)(allow default)(deny network*)"])
            .arg("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
            .arg(format!("--user-data-dir={}", profile.path().display()))
            .args([
                "--no-first-run",
                "--no-default-browser-check",
                "--use-mock-keychain",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-sync",
                "--disable-background-mode",
                "--disable-extensions",
                "--disable-crash-reporter",
                "--new-window",
                "about:blank",
            ])
            .env_clear()
            .env("HOME", profile.path())
            .env("TMPDIR", profile.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap_or_else(|_| panic!("CHROME_LAUNCH")),
    );
    let (driver, _) = include_str!("chrome_driver.js")
        .split_once("function run()")
        .expect("CHROME_DRIVER");
    let probe = r#"
function run(argv) {
  const pid = Number(argv[0]);
  if (!Number.isSafeInteger(pid) || pid < 2) return "IDENTITY";
  const current = () => $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  let step = "IDENTITY";
  try {
    let app;
    for (let i = 0; i < 60; ++i) {
      app = current();
      if (app && !app.isNil() && processInteger(app, "finishedLaunching") === 1 && chromePID(app) === pid) break;
      delay(0.1);
    }
    if (!app || app.isNil() || processInteger(app, "finishedLaunching") !== 1 || chromePID(app) !== pid) return step;

    // No permission prompt and no fallback event. This is the runner's TCC context.
    step = "SKIP_PREFLIGHT";
    ObjC.import("CoreServices");
    if (typeof $.AEDeterminePermissionToAutomateTarget !== "function") {
      ObjC.bindFunction("AEDeterminePermissionToAutomateTarget",
        ["int", ["void *", "unsigned int", "unsigned int", "unsigned char"]]);
    }
    const target = $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(pid);
    if (!target || target.isNil() || !target.aeDesc) return step;
    const anyEvent = 0x2a2a2a2a;
    const status = $.AEDeterminePermissionToAutomateTarget(target.aeDesc, anyEvent, anyEvent, 0);
    if (status !== 0) return status === -1744 || status === -1743 ? "SKIP_TCC" : step;
    step = "IDENTITY";
    if (!app.isEqual(current()) || chromePID(app) !== pid) return step;
    step = "BRIDGE";
    const chrome = processChrome(pid);
    step = "WINDOWS";
    let windows = chrome.windows();
    for (let i = 0; !windows.length && i < 20; ++i) {
      delay(0.1);
      windows = chrome.windows();
    }
    if (windows.length !== 1) return step;
    const win = windows[0];
    step = "MODE";
    if (win.mode() !== "normal") return step;
    step = "WINDOW_ID";
    const id = chromeId(win.id());
    step = "TABS";
    const tabs = win.tabs();
    if (tabs.length !== 1) return step;
    step = "TAB_ID";
    const ids = previewIds(win, 1);
    if (ids.length !== 1 || ids[0] !== chromeId(tabs[0].id()) || win.activeTabIndex() !== 1) return step;
    step = "TAB_URL";
    const urls = win.tabs.url();
    if (urls.length !== 1 || urls[0] !== "about:blank" || tabs[0].url() !== urls[0]) return step;

    // Use the production PID-bound creation route against the isolated child
    // only. Never route through Application(pid) or operate on another window.
    step = "IDENTITY";
    const targets = [{ pid, app }];
    if (targetError(targets, win)) return step;
    const destination = { pid, app, win, chrome, id, pidBound: true };
    const url = "about:blank#todo-preview";
    const inFront = () => app.isEqual($.NSWorkspace.sharedWorkspace.frontmostApplication);
    const wasInFront = inFront();
    step = "TAB_CREATE";
    const created = openPreview(destination, url, targets);
    if (created === focusChanged) return "TAB_FOCUS";
    if (created.error) return stage === "navigate" ? "TAB_NAVIGATE" : "TAB_CONFIRM";
    step = "TAB_CONFIRM";
    const after = previewIds(win);
    if (after.length !== 2 || after[0] !== ids[0] || after[1] === ids[0] ||
        after[1] !== chromeId(created.tab.id()) || win.tabs()[0].url() !== urls[0] ||
        created.tab.url() !== url || chromeId(win.id()) !== id || targetError(targets, win)) return step;
    step = "TAB_RESTORE";
    if (win.activeTabIndex() !== 1 || (!wasInFront && inFront())) return step;
    step = "TAB_REUSE";
    const reused = findTab([destination], url);
    if (!reused || !reused.tab || tabKey(reused) !== tabKey(created) || win.activeTabIndex() !== 1) return step;
    step = "TAB_PROBE";
    const probe = executeTabScript(reused, after[1],
      "location.href === " + JSON.stringify(url) + ' ? "ready" : "different-url"');
    if (probe !== "ready" || tabKey(reused) !== tabKey(created) || reused.tab.url() !== url ||
        win.activeTabIndex() !== 1 || (!wasInFront && inFront())) return step;
    return wasInFront ? "PASS_FOCUS_UNTESTED" : "PASS";
  } catch (error) {
    if (automationDenied(error)) return "SKIP_TCC";
    if (step === "TAB_CREATE" && stage === "make") return "TAB_MAKE";
    if (step === "TAB_CREATE" && stage === "insert") return "TAB_INSERT";
    if (step === "TAB_CREATE" && stage === "confirm") return "TAB_CONFIRM";
    // Only an explicit Chrome script error can indicate a disabled preference.
    if (error.scriptFailure === "C12" && (error.number === 12 || error.number === 13)) return "SKIP_JS";
    if (step === "TAB_CREATE" && stage === "navigate") return "TAB_NAVIGATE";
    return step;
  }
}
"#;
    let mut jxa = Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", &format!("{driver}{probe}")])
        .arg(chrome.0.id().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap_or_else(|_| panic!("CHROME_JXA"));
    let result = exchange(&mut jxa, None, Duration::from_secs(15), 64);
    if result.is_err() {
        let _ = jxa.kill();
        let _ = jxa.wait();
    }
    drop(chrome);
    let outcome = match result {
        Ok((true, bytes)) => match String::from_utf8_lossy(&bytes).trim() {
            "PASS" => "PASS",
            "PASS_FOCUS_UNTESTED" => "PASS_FOCUS_UNTESTED",
            "SKIP_JS" => "SKIP_JS",
            "SKIP_TCC" => "SKIP_TCC",
            "SKIP_PREFLIGHT" => "SKIP_PREFLIGHT",
            "IDENTITY" => "SKIP_UNAVAILABLE",
            stage @ ("BRIDGE" | "WINDOWS" | "MODE" | "WINDOW_ID" | "TABS" | "TAB_ID"
            | "TAB_URL" | "TAB_CREATE" | "TAB_MAKE" | "TAB_INSERT" | "TAB_CONFIRM"
            | "TAB_FOCUS" | "TAB_NAVIGATE" | "TAB_RESTORE" | "TAB_REUSE" | "TAB_PROBE") => {
                panic!("CHROME_{stage}")
            }
            _ => panic!("CHROME_OUTPUT"),
        },
        Err(Failure::Timeout) => panic!("CHROME_TIMEOUT"),
        _ => panic!("CHROME_JXA"),
    };
    // Show the fixed outcome even when cargo captures passing test output.
    writeln!(std::io::stderr().lock(), "CHROME_BRIDGE_{outcome}").unwrap();
}
