//! Private native bridge shared by trusted, bundled page adapters. No general
//! JavaScript execution or browser state is exposed to the renderer.
use crate::storage::Result;
use serde::Deserialize;
use serde_json::Value;
#[cfg(target_os = "macos")]
use std::time::Duration;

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

#[cfg(target_os = "macos")]
pub(crate) fn invoke(input: Value) -> Result<Reply> {
    use std::process::{Command, Stdio};
    let mut child = Command::new("/usr/bin/osascript")
        .args(["-l", "JavaScript", "-e", include_str!("chrome_driver.js")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "无法启动系统自动化工具")?;
    let data = crate::local_tool::exchange(
        &mut child,
        Some(&input.to_string()),
        Duration::from_secs(25),
        2_000_000,
    );
    let Ok((true, out)) = data else {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Chrome 未正常响应，请检查系统自动化授权及页面状态".into());
    };
    serde_json::from_slice(&out).map_err(|_| INVALID.into())
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn invoke(_: Value) -> Result<Reply> {
    Err("此 Chrome 操作目前仅支持 macOS".into())
}

pub(crate) type Driver<'a> = &'a dyn Fn(Value) -> Result<Reply>;

pub(crate) fn send(driver: Driver, input: Value) -> Result<Reply> {
    let requested_tab = input["tab"].as_str().map(str::to_owned);
    let reply = driver(input)?;
    if let Some(error) = reply.error {
        return Err(error);
    }
    if requested_tab.is_some_and(|tab| tab != reply.tab || reply.opened)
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
