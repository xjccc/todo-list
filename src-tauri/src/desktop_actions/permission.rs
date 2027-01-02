//! Only the explicit main-window request may open Settings. Passive checks and
//! the worker consult the same bundled process that will perform the step.
use super::native::{self, Driver, Session};
use crate::storage::Result;
use serde::{Deserialize, Serialize};

pub(super) const INACCESSIBLE: &str = "无法读取目标窗口，请核对该应用的控制权限和窗口支持";
const LEGACY_DENIAL: &str =
    "请在“系统设置 → 隐私与安全性 → 辅助功能”授权待办清单或 agent-desktop 后重试";

// The initial 0.8.0 build persisted a localized reason after any approved
// step description. Match the last line exactly, never the user's content.
pub(crate) fn permission_failure(detail: &mut String) -> bool {
    let reason = detail.rsplit('\n').next().unwrap_or_default();
    if reason == LEGACY_DENIAL || (cfg!(target_os = "macos") && reason == native::PERMISSION) {
        detail.truncate(detail.len() - reason.len());
        detail.push_str("执行时未获桌面操作权限。");
        return true;
    }
    matches!(reason, INACCESSIBLE | native::PERMISSION)
}

#[derive(Deserialize, Copy, Clone, PartialEq, Eq)]
#[serde(tag = "state", rename_all = "snake_case")]
enum Access {
    Granted,
    Denied,
    Unknown,
}

#[derive(Deserialize)]
struct Status {
    version: String,
    state_root_privacy: Privacy,
    session: Option<DesktopSession>,
    permissions: Permissions,
}

#[derive(Deserialize)]
struct Privacy {
    ok: bool,
}

#[derive(Deserialize)]
struct DesktopSession {
    state: String,
}

#[derive(Deserialize)]
struct Permissions {
    accessibility: Access,
}

fn access(driver: &impl Driver) -> Result<Access> {
    let status: Status = driver.read(&["status"])?;
    if status.version != "1.4.1" || !status.state_root_privacy.ok {
        return Err("请检查内置桌面组件版本或临时目录权限".into());
    }
    if status.session.is_some_and(|s| s.state != "unlocked") {
        return Err("请解锁电脑，并使用当前登录的桌面".into());
    }
    Ok(status.permissions.accessibility)
}

pub(super) fn ready(driver: &impl Driver) -> Result<()> {
    if access(driver)? != Access::Granted {
        return Err(native::PERMISSION.into());
    }
    Ok(())
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum State {
    Granted,
    Denied,
    Unknown,
    Unavailable,
    NotRequired,
}

#[derive(Serialize)]
pub struct DesktopPermission {
    state: State,
    detail: String,
}

fn describe(result: Result<Access>, mac_version: Option<(isize, isize)>) -> DesktopPermission {
    let access = match result {
        Ok(access) => access,
        Err(error) if error == native::PERMISSION => Access::Denied,
        Err(detail) => {
            return DesktopPermission {
                state: State::Unavailable,
                detail,
            };
        }
    };
    let Some((major, minor)) = mac_version else {
        return if access == Access::Granted {
            DesktopPermission {
                state: State::NotRequired,
                detail: String::new(),
            }
        } else {
            DesktopPermission {
                state: State::Unavailable,
                detail: native::PERMISSION.into(),
            }
        };
    };
    let scoped = (major, minor) >= (27, 3);
    let state = match access {
        Access::Granted => State::Granted,
        Access::Denied => State::Denied,
        Access::Unknown => State::Unknown,
    };
    let detail = match (access, scoped) {
        (Access::Granted, true) => "仅对允许的应用生效。可在「系统与 App 保护覆盖」核对目标应用。",
        (Access::Granted, false) => "",
        (_, true) => {
            "在「隐私与安全 → 系统与 App 保护覆盖」中为待办清单允许目标应用。未列出时点「＋」查看最近请求。"
        }
        _ if major == 27 => "在「隐私与安全 → 设备控制和数据访问」中开启「待办清单」。",
        _ => "在「隐私与安全性 → 辅助功能」中开启「待办清单」。",
    };
    DesktopPermission {
        state,
        detail: detail.into(),
    }
}

pub fn permission() -> DesktopPermission {
    #[cfg(target_os = "macos")]
    let mac_version = {
        let v = objc2_foundation::NSProcessInfo::processInfo().operatingSystemVersion();
        Some((v.majorVersion, v.minorVersion))
    };
    #[cfg(not(target_os = "macos"))]
    let mac_version = None;
    describe(Session::new().and_then(|s| access(&s)), mac_version)
}

#[cfg(not(target_os = "macos"))]
pub fn request_permission() -> Result<()> {
    Err("此系统不支持打开桌面授权设置".into())
}

#[cfg(target_os = "macos")]
pub fn request_permission() -> Result<()> {
    use core_foundation::{
        base::TCFType,
        boolean::CFBoolean,
        dictionary::{CFDictionary, CFDictionaryRef},
        string::{CFString, CFStringRef},
    };
    use std::process::Command;

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        static kAXTrustedCheckOptionPrompt: CFStringRef;
        fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> u8;
    }

    // Request AX as the host app, not via a shell or the CLI's broad permission
    // guide (which also requests screen capture). The prompt is asynchronous.
    // SAFETY: Apple owns this constant. The dictionary retains both CF objects
    // and remains alive for the call. The return value is not a user decision.
    unsafe {
        let key = CFString::wrap_under_get_rule(kAXTrustedCheckOptionPrompt);
        let options = CFDictionary::from_CFType_pairs(&[(key, CFBoolean::true_value())]);
        AXIsProcessTrustedWithOptions(options.as_concrete_TypeRef());
    }

    // A request may only add the app to Recent Requests. Older systems may
    // ignore a repeat prompt. Open the fixed pane in either case.
    const PANE: &str = "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility";
    if Command::new("/usr/bin/open")
        .args(["-b", "com.apple.systempreferences", PANE])
        .status()
        .is_ok_and(|status| status.success())
    {
        Ok(())
    } else {
        Err("无法打开系统设置，请在系统隐私设置中手动授权。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::de::DeserializeOwned;
    use serde_json::{Value, json};

    // The read-only route may not prompt, inspect windows or send input.
    struct StatusOnly(Value);
    impl Driver for StatusOnly {
        fn invoke<T: DeserializeOwned>(
            &self,
            args: &[&str],
            input: Option<&str>,
        ) -> native::Reply<T> {
            assert_eq!(args, ["status"]);
            assert!(input.is_none());
            let response = json!({"version":"2.7","ok":true,"command":"status","data":self.0});
            native::decode("status", true, &serde_json::to_vec(&response).unwrap())
        }
    }

    fn driver(state: &str) -> StatusOnly {
        StatusOnly(json!({
            "version":"1.4.1", "state_root_privacy":{"ok":true},
            "session":{"state":"unlocked"},
            "permissions":{"accessibility":{"state":state,"suggestion":"private"}}
        }))
    }

    #[test]
    fn authorization_uses_the_current_mac_pane_and_reports_limited_scope() {
        for (version, pane) in [
            ((13, 0), "辅助功能"),
            ((26, 6), "辅助功能"),
            ((27, 0), "设备控制和数据访问"),
            ((27, 2), "设备控制和数据访问"),
            ((27, 3), "系统与 App 保护覆盖"),
            ((27, 10), "系统与 App 保护覆盖"),
        ] {
            let report = describe(access(&driver("denied")), Some(version));
            assert_eq!(report.state, State::Denied);
            assert!(report.detail.contains(pane) && report.detail.contains("待办清单"));
            assert!(!report.detail.contains("agent-desktop") && !report.detail.contains("private"));
            let granted = describe(access(&driver("granted")), Some(version));
            assert_eq!(granted.state, State::Granted);
            assert_eq!(granted.detail.contains("目标应用"), version >= (27, 3));
        }
    }

    #[test]
    fn unknown_or_invalid_status_cannot_authorize_an_action() {
        let version = Some((27, 3));
        let mut d = driver("unknown");
        assert_eq!(describe(access(&d), version).state, State::Unknown);
        assert!(ready(&d).is_err());
        d.0["permissions"]["accessibility"]["state"] = json!("granted");
        ready(&d).unwrap();
        for (path, value) in [
            ("/session/state", json!("screen_locked")),
            ("/state_root_privacy/ok", json!(false)),
            ("/version", json!("1.5.0")),
            ("/permissions/accessibility/state", json!("other")),
            ("/permissions/accessibility", Value::Null),
        ] {
            let mut d = driver("granted");
            *d.0.pointer_mut(path).unwrap() = value;
            assert_eq!(describe(access(&d), version).state, State::Unavailable);
            assert!(ready(&d).is_err());
        }
        let denied = describe(Err(native::PERMISSION.into()), version);
        assert_eq!(denied.state, State::Denied);
    }

    #[test]
    fn active_permission_failure_keeps_the_approval_context_and_platform_guidance() {
        let mut detail = format!("确认内容\n{}", native::PERMISSION);
        assert!(permission_failure(&mut detail));
        assert!(detail.starts_with("确认内容\n"));
        if cfg!(target_os = "macos") {
            assert!(detail.ends_with("执行时未获桌面操作权限。"));
        } else {
            assert!(detail.ends_with(native::PERMISSION));
        }
    }

    #[test]
    fn windows_probes_uia_without_offering_mac_settings() {
        let mut d = driver("granted");
        d.0.as_object_mut().unwrap().remove("session");
        let result = serde_json::to_value(describe(access(&d), None)).unwrap();
        assert_eq!(result, json!({"state":"notRequired","detail":""}));
        for state in ["denied", "unknown"] {
            let d = driver(state);
            assert_eq!(describe(access(&d), None).state, State::Unavailable);
            assert!(ready(&d).is_err());
        }
        #[cfg(not(target_os = "macos"))]
        assert!(request_permission().is_err());
    }
}
