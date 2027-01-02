//! Private native bridge shared by trusted, bundled page adapters. No general
//! JavaScript execution or browser state is exposed to the renderer.
use crate::storage::Result;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::{Duration, Instant};

const INVALID: &str = "Chrome 没有返回可核对的页面，请检查目标标签与自动化权限";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "String")]
pub(crate) enum BrowserTarget {
    #[default]
    Chrome,
    Edge,
    EdgeDev,
    Brave,
    Chromium,
}

// Accept strings only. Serde's default enum format also accepts {"edge":null}.
impl TryFrom<String> for BrowserTarget {
    type Error = &'static str;

    fn try_from(value: String) -> std::result::Result<Self, Self::Error> {
        match value.as_str() {
            "chrome" => Ok(Self::Chrome),
            "edge" => Ok(Self::Edge),
            "edgeDev" => Ok(Self::EdgeDev),
            "brave" => Ok(Self::Brave),
            "chromium" => Ok(Self::Chromium),
            _ => Err("不支持的浏览器"),
        }
    }
}

impl BrowserTarget {
    pub(crate) fn is_chrome(&self) -> bool {
        *self == Self::Chrome
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Chrome => "Chrome",
            Self::Edge => "Microsoft Edge",
            Self::EdgeDev => "Microsoft Edge Dev",
            Self::Brave => "Brave",
            Self::Chromium => "Chromium",
        }
    }

    pub(crate) fn request(self, mut input: Value) -> Result<Value> {
        let allowed = if input["op"] == "check" {
            input.get("site").is_none()
        } else {
            input["site"] == "yunxiao"
        };
        if !allowed || input.get("browser").is_some() {
            return Err("浏览器请求无效".into());
        }
        // Linked work items run outside the custom automation worker. Apply
        // its same constraints to the initial preview and every later edit.
        if input["site"] == "yunxiao" {
            input = background_request(input)?;
        }
        if !self.is_chrome() {
            input["browser"] = serde_json::json!(self);
        }
        Ok(input)
    }

    pub(crate) fn message(self, text: &str) -> String {
        text.replace("Chrome", self.name())
    }
}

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
        Some("make") => "准备 Chrome 新标签页超时（C06），未发送新开请求",
        Some("insert") => "发送 Chrome 新开请求超时（C07），请核对已打开的页面，勿重复操作",
        Some("confirm") => "核对 Chrome 新标签页超时（C08），请检查已打开的页面，勿重复操作",
        Some("navigate") => "Chrome 新标签页跳转超时（C09），请核对页面，勿重复操作",
        Some("verify") => "核对 Chrome 目标标签页超时，请检查该页面是否仍然打开",
        Some("probe") => "Chrome 脚本检测超时，未继续读取（C12）",
        Some("probeCheck") => "脚本检测后核对原标签超时，未继续读取（C14）",
        Some("execute") => "Chrome 页面脚本响应超时，请等待目标页面加载完成后再试",
        Some("receipt") => "核对 Chrome 页面返回结果超时，请检查目标页面状态",
        _ => "启动 Chrome 自动化工具超时，请检查系统自动化工具状态",
    }
}

const LIMIT: Duration = Duration::from_secs(25);

pub(crate) fn invoke(input: Value) -> Result<Reply> {
    invoke_with_timeout(input, LIMIT)
}

fn background_request(mut input: Value) -> Result<Value> {
    match input["op"].as_str() {
        Some("open") if input["allowOpen"] == false => {}
        Some("read" | "write") => {}
        _ => return Err("仅后台执行不允许打开页面或前台粘贴".into()),
    }
    input["backgroundOnly"] = Value::Bool(true);
    Ok(input)
}

// A function pointer is local to each blocking operation. Neither concurrent
// previews in another window nor future jobs inherit a worker's restrictions.
pub(crate) fn worker_driver(background_only: bool) -> fn(Value) -> Result<Reply> {
    if background_only {
        |input| invoke(background_request(input)?)
    } else {
        invoke
    }
}

// Request window access only. Page JavaScript is verified separately on the
// exact user-selected tab, never by probing an unrelated active tab.
pub(crate) fn check_access(browser: BrowserTarget) -> Result<()> {
    check_access_with(browser, |input| {
        invoke_with_timeout(input, Duration::from_secs(20))
    })
}

fn check_access_with(
    browser: BrowserTarget,
    dispatch: impl FnOnce(Value) -> Result<Reply>,
) -> Result<()> {
    let reply = dispatch(browser.request(serde_json::json!({ "op": "check" }))?)
        .map_err(|reason| browser.message(&reason))?;
    if let Some(error) = reply.error {
        return Err(error);
    }
    if reply.result.as_deref() != Some("ready") || !reply.tab.is_empty() || reply.opened {
        return Err(browser.message(INVALID));
    }
    Ok(())
}

pub(crate) fn preview_driver() -> impl Fn(Value) -> Result<Reply> {
    preview_with(invoke_with_timeout)
}

// One authorization probe per preview, not per poll. A stalled renderer must
// not consume the entire navigation budget. Write and receipt calls use invoke.
fn preview_with(
    dispatch: impl Fn(Value, Duration) -> Result<Reply>,
) -> impl Fn(Value) -> Result<Reply> {
    let start = Instant::now();
    let probed = std::cell::Cell::new(false);
    move |mut input| {
        let reading = input["op"] == "read";
        if (!reading && input["op"] != "open")
            || (input["site"] != "yunxiao" && input["site"] != "link")
        {
            return Err(INVALID.into());
        }
        let remaining = LIMIT.saturating_sub(start.elapsed());
        if remaining.is_zero() {
            return Err("Chrome 预览等待页面加载超时，请先打开目标详情页".into());
        }
        // Poll the original tab even if a different account opens the same
        // defect later. This flag never reaches write or completion drivers.
        if input["site"] == "yunxiao" {
            if input["backgroundOnly"] != true || (!reading && input["allowOpen"] != false) {
                return Err(INVALID.into());
            }
            if reading {
                input["pinnedPreview"] = Value::Bool(true);
            } else {
                // Offer verified duplicate tabs as read-only choices.
                input["background"] = Value::Bool(true);
            }
        }
        if reading && !probed.get() {
            input["probe"] = Value::Bool(true);
        }
        let timeout = if reading {
            remaining.min(Duration::from_secs(8))
        } else {
            remaining
        };
        let reply = dispatch(input, timeout)?;
        if reading && reply.error.is_none() {
            probed.set(true);
        }
        Ok(reply)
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
                // Read the fixed stage markers only after the sole writer exits.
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
fn only_the_selected_browser_is_checked_and_other_sites_cannot_select_one() {
    use serde_json::json;
    for key in ["chrome", "edge", "edgeDev", "brave", "chromium"] {
        let browser: BrowserTarget = serde_json::from_value(json!(key)).unwrap();
        assert_eq!(json!(browser), key);
        check_access_with(browser, |input| {
            let expected = if key == "chrome" {
                json!({"op":"check"})
            } else {
                json!({"op":"check","browser":key})
            };
            assert_eq!(input, expected);
            Ok(Reply {
                tab: String::new(),
                opened: false,
                result: Some("ready".into()),
                error: None,
            })
        })
        .unwrap();
        for request in [
            json!({"op":"open"}),
            json!({"site":"link","op":"read"}),
            json!({"site":"link","op":"check"}),
            json!({"site":"yunxiao","op":"open","browser":"chrome"}),
        ] {
            assert!(browser.request(request).is_err());
        }
    }
    let error = check_access_with(BrowserTarget::EdgeDev, |_| {
        Err(timeout_message(b"windows").into())
    })
    .unwrap_err();
    assert!(error.contains("Microsoft Edge Dev") && !error.contains("Chrome"));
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
    checked_reply(driver(input)?, requested_tab.as_deref(), must_reuse)
}

pub(crate) fn checked_reply(
    reply: Reply,
    requested_tab: Option<&str>,
    must_reuse: bool,
) -> Result<Reply> {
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
    let preparing = timeout_message(b"open\nmake\n");
    assert!(preparing.contains("C06") && preparing.contains("未发送"));
    let sending = timeout_message(b"open\nmake\ninsert\n");
    assert!(sending.contains("C07") && sending.contains("勿重复"));
    let confirming = timeout_message(b"open\nmake\ninsert\nconfirm\n");
    assert!(confirming.contains("C08") && confirming.contains("勿重复"));
    let navigating = timeout_message(b"confirm\nnavigate\n");
    assert!(navigating.contains("C09") && navigating.contains("勿重复"));
    let probe = timeout_message(b"verify\nprobe\n");
    assert!(probe.contains("C12") && !probe.contains("权限") && !probe.contains("允许"));
    assert!(timeout_message(b"probe\nprobeCheck\n").contains("C14"));
    let after_probe = timeout_message(b"verify\nprobe\nprobeCheck\nexecute\n");
    assert!(after_probe.contains("脚本") && !after_probe.contains("权限"));
    assert!(!timeout_message(b"private data").contains("private"));
}

#[test]
fn linked_previews_only_reuse_background_tabs_and_probe_once() {
    use serde_json::json;
    let requests = std::cell::RefCell::new(Vec::new());
    let read = preview_with(|input, timeout| {
        requests.borrow_mut().push((input, timeout));
        Ok(Reply {
            tab: "1/2/3".into(),
            opened: false,
            result: Some("ok".into()),
            error: None,
        })
    });
    assert!(read(json!({"site":"yunxiao","op":"write"})).is_err());
    assert!(read(json!({"site":"other","op":"read"})).is_err());
    assert!(read(json!({"site":"yunxiao","op":"open","allowOpen":true})).is_err());
    assert!(read(json!({"site":"yunxiao","op":"read"})).is_err());
    let browser = BrowserTarget::Chrome;
    assert!(
        browser
            .request(json!({"site":"yunxiao","op":"open","allowOpen":true}))
            .is_err()
    );
    read(
        browser
            .request(json!({"site":"yunxiao","op":"open","allowOpen":false}))
            .unwrap(),
    )
    .unwrap();
    for _ in 0..2 {
        read(
            browser
                .request(json!({"site":"yunxiao","op":"read"}))
                .unwrap(),
        )
        .unwrap();
    }
    let calls = requests.borrow();
    assert_eq!(calls.len(), 3);
    assert!(
        calls
            .iter()
            .all(|(request, _)| request["backgroundOnly"] == true)
    );
    assert_eq!(calls[0].0["allowOpen"], false);
    assert_eq!(calls[0].0["background"], true);
    assert!(calls[0].0.get("pinnedPreview").is_none());
    assert_eq!(calls[1].0["pinnedPreview"], true);
    assert_eq!(calls[2].0["pinnedPreview"], true);
    assert_eq!(calls[1].0["probe"], true);
    assert!(calls[2].0.get("probe").is_none());
    assert!(calls[1].1 <= Duration::from_secs(8));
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
    bundleIdentifier: $(browser.bundle),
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

#[cfg(all(test, target_os = "macos"))]
#[test]
fn jxa_bridges_chrome_ids_indices_and_errors_without_sending_apple_events() {
    // Use real Cocoa values on the macOS runner. Never instantiate a target
    // application or inspect any windows in the user's browser.
    let (driver, _) = include_str!("chrome_driver.js")
        .split_once("function run()")
        .unwrap();
    let check = r#"
function run() {
  ObjC.import("ScriptingBridge");
  if (!$.SBApplication.instancesRespondToSelector($.NSSelectorFromString("initWithProcessIdentifier:")) ||
      !$.SBObject.instancesRespondToSelector($.NSSelectorFromString("elementArrayWithCode:")) ||
      !$.SBElementArray.instancesRespondToSelector($.NSSelectorFromString("arrayByApplyingSelector:")))
    throw new Error("Missing process bridge");
  const nil = $.NSDictionary.dictionary.objectForKey("absent");
  const raw = {
    lastError: nil,
    valueForKey(key) {
      if (key === "activeTabIndex") return $.NSNumber.numberWithInt(1);
      if (key === "id") return $("101");
      throw new Error("Unexpected key");
    },
    elementArrayWithCode(code) {
      if (code !== chromeTabs) throw new Error("Unexpected tab code");
      return { arrayByApplyingSelector: () => $.NSArray.arrayWithObject($("102")) };
    }
  };
  const windows = { get: $.NSArray.array };
  const app = {lastError: nil, elementArrayWithCode(code) {
    if (code !== chromeWindows) throw new Error("Unexpected window code");
    return windows;
  }};
  if (bridgeChrome(app).windows().length !== 0) throw new Error("Expected an empty window list");
  windows.get = [raw];
  const target = bridgeChrome(app);
  const window = target.windows()[0];
  if (chromeId(window.id()) !== "101" || window.activeTabIndex() !== 1 || window.tabs.id()[0] !== "102")
    throw new Error("Unexpected Chrome property");
  app.lastError = $.NSError.errorWithDomainCodeUserInfo("bridge.test", -1743, $.NSDictionary.dictionary);
  try { target.windows(); } catch (e) { if (e.number === -1743) return "ok"; throw e; }
  throw new Error("Ignored automation denial");
}
"#;
    let output = std::process::Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", &format!("{driver}{check}")])
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "ok");
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn jxa_constructs_a_pid_bound_chrome_tab_event_without_sending_it() {
    // Target osascript itself. Inspect the real Foundation descriptors even
    // on machines without Chrome or an automation grant.
    let (driver, _) = include_str!("chrome_driver.js")
        .split_once("function run()")
        .unwrap();
    let check = r#"
function run() {
  const pid = processInteger($.NSProcessInfo.processInfo, "processIdentifier");
  const event = makeChromeTabEvent(pid, "101");
  const param = key => event.paramDescriptorForKeyword(aeCode(key));
  const field = (record, key) => record.descriptorForKeyword(aeCode(key));
  const address = event.attributeDescriptorForKeyword(aeCode("addr"));
  const target = $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(pid);
  if (address.descriptorType !== target.descriptorType || !address.data.isEqualToData(target.data))
    throw new Error("Wrong Chrome process address");
  if (event.eventClass !== aeCode("core") || event.eventID !== aeCode("crel") ||
      param("kocl").typeCodeValue !== chromeTabs)
    throw new Error("Expected make tab");
  const location = param("insh");
  if (location.descriptorType !== aeCode("insl") || field(location, "kpos").enumCodeValue !== aeCode("end "))
    throw new Error("Expected append position");
  const win = field(location, "kobj");
  const selector = field(win, "seld");
  if (win.descriptorType !== aeCode("obj ") || field(win, "want").typeCodeValue !== chromeWindows ||
      field(win, "from").descriptorType !== aeCode("null") || field(win, "form").enumCodeValue !== aeCode("ID  ") ||
      selector.descriptorType !== $.NSAppleEventDescriptor.descriptorWithString("101").descriptorType ||
      ObjC.unwrap(selector.stringValue) !== "101")
    throw new Error("Expected window by ID");
  if (!missingDescriptor(param("prdt")) || !missingDescriptor(param("data")))
    throw new Error("New tab must not carry navigation properties");

  // Inspect native script events and synthetic replies without contacting Chrome.
  const AE = $.NSAppleEventDescriptor;
  const source = 'JSON.stringify({title:"待办"})';
  const execute = makeChromeScriptEvent(pid, "101", "202", source);
  const scriptAddress = execute.attributeDescriptorForKeyword(aeCode("addr"));
  if (scriptAddress.descriptorType !== target.descriptorType || !scriptAddress.data.isEqualToData(target.data))
    throw new Error("Wrong script process");
  if (execute.eventClass !== aeCode("CrSu") || execute.eventID !== aeCode("ExJa") ||
      ObjC.unwrap(execute.paramDescriptorForKeyword(aeCode("JvSc")).stringValue) !== source)
    throw new Error("Wrong script command");
  function verifyObject(object, kind, expected) {
    const selected = field(object, "seld");
    if (object.descriptorType !== aeCode("obj ") || field(object, "want").typeCodeValue !== aeCode(kind) ||
        field(object, "form").enumCodeValue !== aeCode("ID  ") ||
        selected.descriptorType !== AE.descriptorWithString(expected).descriptorType ||
        ObjC.unwrap(selected.stringValue) !== expected) throw new Error("Unexpected object");
    return field(object, "from");
  }
  const parent = verifyObject(execute.paramDescriptorForKeyword(aeCode("----")), "CrTb", "202");
  if (verifyObject(parent, "cwin", "101").descriptorType !== aeCode("null"))
    throw new Error("Unexpected script container");
  const reply = AE.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(
    aeCode("aevt"), aeCode("ansr"), target, -1, 0);
  const expected = JSON.stringify({title:"待办"});
  reply.setParamDescriptorForKeyword(AE.descriptorWithString(expected), aeCode("----"));
  if (chromeScriptText(checkedChromeReply(reply)) !== expected) throw new Error("Wrong script reply");
  reply.setParamDescriptorForKeyword(AE.descriptorWithInt32(1), aeCode("----"));
  let rejected = false;
  try { chromeScriptText(checkedChromeReply(reply)); } catch (_) { rejected = true; }
  if (!rejected) throw new Error("Non-text reply accepted");
  for (const code of [12, 13, -1712]) {
    reply.setParamDescriptorForKeyword(AE.descriptorWithInt32(code), aeCode("errn"));
    let actual;
    try { checkedChromeReply(reply); } catch (error) { actual = error.number; }
    if (actual !== code) throw new Error("Wrong script error code");
  }
  return "ok";
}
"#;
    let result = std::process::Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", &format!("{driver}{check}")])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&result.stdout).trim(), "ok");
}

#[cfg(all(test, target_os = "macos"))]
#[path = "chrome_hosted.rs"]
mod hosted;
