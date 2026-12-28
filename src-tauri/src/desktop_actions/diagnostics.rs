//! A fixed, read-only capability probe in the current step's private state root.
//! This never accepts workflow arguments, user sessions, traces or paths.
use super::Driver;
use crate::storage::Result;
use serde::{Deserialize, de::IgnoredAny};

const CHECKS: &str = r#"[{"command":"version"},{"command":"permissions"}]"#;
const INVALID: &str = "无法核实桌面组件自检结果，请检查安装版本";
const CLEANUP: &str = "临时自检会话结束状态未核实";

#[derive(Deserialize)]
struct Session {
    session_id: String,
    trace: Option<String>,
    artifacts: Option<String>,
    ended_at: Option<u64>,
}

// v1.4.1 generates run-<milliseconds>-<pid>-<counter>. Never pass an
// unchecked CLI response back as an option, session name or filesystem path.
fn generated(id: &str) -> bool {
    let Some(parts) = id.strip_prefix("run-") else {
        return false;
    };
    let mut parts = parts.split('-');
    (0..3).all(|_| {
        parts
            .next()
            .is_some_and(|s| (1..=20).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit()))
    }) && parts.next().is_none()
}

pub(super) fn run(driver: &impl Driver) -> Result<String> {
    let session: Session = driver.read(&["session", "start"])?;
    let id = &session.session_id;
    if !generated(id) {
        return Err(INVALID.into());
    }
    // End even if one of the checks failed. The enclosing native::Session
    // deletes the scratch root on drop, including on a failed end command.
    let result = inspect(driver, &session);
    let end: Session = driver.read(&["session", "end", id]).map_err(|_| CLEANUP)?;
    if end.session_id != *id || end.ended_at.is_none() {
        return Err(CLEANUP.into());
    }
    result
}

#[derive(Deserialize)]
struct Skills {
    skills: Vec<Guide>,
}

#[derive(Deserialize)]
struct Guide {
    #[serde(default)]
    current: bool,
}

#[derive(Deserialize)]
struct Overlay {
    session_id: String,
    cursor_overlay: Cursor,
}

#[derive(Deserialize)]
struct Cursor {
    enabled: bool,
}

#[derive(Deserialize)]
struct Trace {
    session_id: String,
    total_events: u64,
    returned_events: u64,
}

#[derive(Deserialize)]
struct Sandboxes {
    sandboxes: Vec<IgnoredAny>,
}

fn inspect(driver: &impl Driver, session: &Session) -> Result<String> {
    if session.artifacts.as_deref() != Some("events")
        || session.trace.as_deref() != Some("on")
        || session.ended_at.is_some()
    {
        return Err(INVALID.into());
    }
    let id = &session.session_id;
    let overlay: Overlay = driver.read(&["cursor-overlay", "disable", "--session", id])?;
    if overlay.session_id != *id || overlay.cursor_overlay.enabled {
        return Err(INVALID.into());
    }
    let permissions = check_batch(driver, id)?;
    let skills: Skills = driver.read(&["skills", "list"])?;
    if skills.skills.iter().filter(|guide| guide.current).count() != 1 {
        return Err(INVALID.into());
    }
    // Only enumerate this brand-new private namespace. Even provider-less
    // 'sandbox install' invokes provider programs on the host in v1.4.1.
    let isolated: Sandboxes = driver.read(&["sandbox", "list"])?;
    if !isolated.sandboxes.is_empty() {
        return Err("桌面自检目录并非空白，已停止".into());
    }
    let trace: Trace = driver.read(&["trace", "show", "--session", id, "--limit", "1"])?;
    if trace.session_id != *id || trace.total_events == 0 || trace.returned_events != 1 {
        return Err(INVALID.into());
    }
    Ok(format!(
        "agent-desktop 1.4.1 · 辅助功能{} · 录屏{} · 自动化{} · {} 份内置指南 · 临时会话已结束（{} 条自检记录） · 仅检查隔离沙箱列表，未探测主机",
        permissions.accessibility.label(),
        permissions.screen_recording.label(),
        permissions.automation.label(),
        skills.skills.len(),
        trace.total_events,
    ))
}

#[derive(Deserialize)]
struct Batch {
    total_entries: usize,
    completed_entries: usize,
    not_started_entries: usize,
    results: (Entry<Version>, Entry<Permissions>),
}

#[derive(Deserialize)]
struct Entry<T> {
    command: String,
    version: String,
    index: usize,
    ok: bool,
    execution: String,
    data: T,
}

impl<T> Entry<T> {
    fn completed(&self, index: usize, command: &str) -> bool {
        self.index == index
            && self.command == command
            && self.version == "2.7"
            && self.ok
            && self.execution == "completed"
    }
}

#[derive(Deserialize)]
struct Version {
    version: String,
}

#[derive(Deserialize)]
struct Permissions {
    accessibility: Access,
    screen_recording: Access,
    automation: Access,
}

#[derive(Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum Access {
    Granted,
    Denied,
    NotRequired,
    Unknown,
}

impl Access {
    fn label(&self) -> &'static str {
        match self {
            Self::Granted => "已授权",
            Self::Denied => "未授权",
            Self::NotRequired => "无需授权",
            Self::Unknown => "未知",
        }
    }
}

fn check_batch(driver: &impl Driver, id: &str) -> Result<Permissions> {
    let reply: Batch = driver.read(&[
        "batch",
        CHECKS,
        "--session",
        id,
        "--stop-on-error",
        "--timeout-ms",
        "6000",
    ])?;
    let (version, permissions) = reply.results;
    if reply.total_entries != 2
        || reply.completed_entries != 2
        || reply.not_started_entries != 0
        || !version.completed(0, "version")
        || !permissions.completed(1, "permissions")
        || version.data.version != "1.4.1"
    {
        return Err(INVALID.into());
    }
    Ok(permissions.data)
}

#[cfg(test)]
mod tests {
    use super::super::native;
    use super::*;
    use serde::de::DeserializeOwned;
    use serde_json::{Value, json};
    use std::cell::RefCell;

    const ID: &str = "run-1731441834400-144-0";

    #[derive(Default)]
    struct Mock {
        faulty: &'static str,
        calls: RefCell<Vec<String>>,
    }

    impl Mock {
        fn data(&self, args: &[&str]) -> Value {
            let fault = self.faulty;
            match args {
                ["session", "start"] => json!({
                    "session_id":if fault == "id" { "run-0-1-2/../private" } else { ID },
                    "trace":"on", "artifacts":if fault == "artifacts" {"full"} else {"events"}
                }),
                ["cursor-overlay", "disable", "--session", ID] => json!({
                    "session_id": ID, "cursor_overlay":{"enabled":fault=="cursor"}
                }),
                [
                    "batch",
                    r#"[{"command":"version"},{"command":"permissions"}]"#,
                    "--session",
                    ID,
                    "--stop-on-error",
                    "--timeout-ms",
                    "6000",
                ] => json!({
                    "total_entries":2,"completed_entries":2,"not_started_entries":0,
                    "results":[
                        {"command":"version","version":"2.7","execution":"completed","index":0,
                        "ok":true,"data":{"version":if fault=="version" {"1.2.0"} else {"1.4.1"}}},
                        {"command":"permissions","version":"2.7","execution":"completed","index":1,
                         "ok":fault!="batch","data":{"accessibility":{"state":"granted"},
                          "automation":{"state":"unknown"},"screen_recording":{"state":"denied","suggestion":"private"}}}
                    ]
                }),
                ["skills", "list"] if fault == "skills" => Value::Null,
                ["skills", "list"] => json!({"skills":[{},{"current":true,"name":"private"}]}),
                ["sandbox", "list"] if fault == "sandbox" => {
                    json!({"sandboxes":[{"name":"private"}]})
                }
                ["sandbox", "list"] => json!({"sandboxes":[]}),
                ["trace", "show", "--session", ID, "--limit", "1"] => json!({
                    "session_id": if fault=="trace" {"other"} else {ID},
                    "total_events":12,"returned_events":1,"events":[{"details":"private"}]
                }),
                ["session", "end", ID] => json!({
                    "session_id": ID, "ended_at": if fault=="end"{None}else{Some(1731441834401_u64)}
                }),
                _ => panic!("Unexpected diagnostic command {args:?}"),
            }
        }
    }

    impl Driver for Mock {
        fn invoke<T: DeserializeOwned>(
            &self,
            args: &[&str],
            input: Option<&str>,
        ) -> native::Reply<T> {
            assert!(input.is_none());
            self.calls.borrow_mut().push(args[0].into());
            let envelope =
                json!({"version":"2.7","command":args[0],"ok":true,"data":self.data(args)});
            native::decode(args[0], true, &serde_json::to_vec(&envelope).unwrap())
        }
    }

    #[test]
    fn only_fixed_self_checks_and_aggregate_results() {
        let driver = Mock::default();
        let summary = run(&driver).unwrap();
        assert!(summary.contains("辅助功能已授权 · 录屏未授权 · 自动化未知"));
        assert!(summary.contains("12 条自检记录"));
        assert!(!summary.contains("private") && !summary.contains(ID));
        assert_eq!(
            *driver.calls.borrow(),
            [
                "session",
                "cursor-overlay",
                "batch",
                "skills",
                "sandbox",
                "trace",
                "session"
            ]
        );
    }

    #[test]
    fn malformed_session_id_is_never_forwarded() {
        let driver = Mock {
            faulty: "id",
            ..Mock::default()
        };
        assert!(run(&driver).is_err());
        assert_eq!(*driver.calls.borrow(), ["session"]);
    }

    #[test]
    fn each_failure_ends_its_session_once_and_cleanup_failure_cannot_report_success() {
        for faulty in [
            "artifacts",
            "cursor",
            "version",
            "batch",
            "skills",
            "sandbox",
            "trace",
            "end",
        ] {
            let driver = Mock {
                faulty,
                ..Mock::default()
            };
            let reason = run(&driver).unwrap_err();
            assert!(!reason.contains("private"));
            assert_eq!(reason == CLEANUP, faulty == "end");
            let calls = driver.calls.borrow();
            assert_eq!(calls.last().unwrap(), "session");
            assert_eq!(calls.iter().filter(|item| *item == "session").count(), 2);
        }
    }
}
