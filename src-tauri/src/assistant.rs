//! Native effects: OS credential storage and one explicit HTTPS request.
use crate::{Database, assistant_contract::*, storage::Result};
use reqwest::Client;
use std::{
    collections::HashSet,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod secret {
    use super::*;
    fn entry(config: &Config) -> Result<keyring::Entry> {
        keyring::Entry::new("wang.xjccc.todolist.ai", &config.credential_slot()?)
            .map_err(|_| "系统凭据库暂不可用".into())
    }
    pub fn supported() -> bool {
        true
    }
    pub fn has(config: &Config) -> bool {
        entry(config)
            .and_then(|e| e.get_password().map_err(|_| "凭据未保存".into()))
            .is_ok()
    }
    pub fn get(config: &Config) -> Result<String> {
        entry(config)?
            .get_password()
            .map_err(|_| "无法读取系统凭据，请在设置中保存 API Key".into())
    }
    pub fn save(config: &Config, key: &str) -> Result<()> {
        entry(config)?
            .set_password(key)
            .map_err(|_| "系统凭据库保存失败".into())
    }
    pub fn clear(config: &Config) -> Result<()> {
        match entry(config)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("无法删除系统凭据".into()),
        }
    }
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod secret {
    use super::*;
    pub fn supported() -> bool {
        false
    }
    pub fn has(_: &Config) -> bool {
        false
    }
    pub fn get(_: &Config) -> Result<String> {
        Err("当前系统没有配置可用的系统凭据库".into())
    }
    pub fn save(_: &Config, _: &str) -> Result<()> {
        Err("当前系统不支持安全保存 API Key".into())
    }
    pub fn clear(_: &Config) -> Result<()> {
        Ok(())
    }
}
fn settings(config: Config) -> AiSettings {
    let credential_saved = secret::has(&config);
    AiSettings {
        config,
        credential_saved,
        credential_supported: secret::supported(),
    }
}
#[tauri::command]
pub fn read_ai_settings(database: tauri::State<Database>) -> Result<AiSettings> {
    Ok(settings(database.with(|s| s.setting("ai-config"))?))
}
#[tauri::command]
pub fn save_ai_settings(database: tauri::State<Database>, config: Config) -> Result<AiSettings> {
    config.validate_settings()?;
    database.with(|s| s.save_setting("ai-config", &config))?;
    Ok(settings(config))
}
#[tauri::command]
pub fn save_ai_key(database: tauri::State<Database>, key: String) -> Result<AiSettings> {
    let config: Config = database.with(|s| s.setting("ai-config"))?;
    config.endpoint()?;
    if key.trim().is_empty() || key.len() > 4096 || key.chars().any(|c| c.is_whitespace()) {
        return Err("API Key 格式无效".into());
    }
    secret::save(&config, &key)?;
    Ok(settings(config))
}
#[tauri::command]
pub fn clear_ai_key(database: tauri::State<Database>) -> Result<AiSettings> {
    let config: Config = database.with(|s| s.setting("ai-config"))?;
    secret::clear(&config)?;
    Ok(settings(config))
}
#[derive(Default)]
pub struct Requests {
    seen: Mutex<HashSet<String>>,
    busy: AtomicBool,
}
struct BusyGuard<'a>(&'a AtomicBool);
impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release)
    }
}
#[tauri::command]
pub async fn generate_ai(
    database: tauri::State<'_, Database>,
    requests: tauri::State<'_, Requests>,
    request_id: String,
    request: Request,
    approved: bool,
) -> Result<Proposal> {
    if !approved {
        return Err("需先确认发送内容".into());
    }
    if request_id.len() != 32 || !request_id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("请求标识无效".into());
    }
    validate_request(&request)?;
    let config: Config = database.with(|s| s.setting("ai-config"))?;
    if config != request.config {
        return Err("AI 设置发生变化，请重新确认发送内容".into());
    }
    let tasks = database.with(|s| s.tasks())?;
    if request.tasks.iter().any(|task| !tasks.contains(task)) {
        return Err("待办内容发生变化，请重新确认发送".into());
    }
    if requests.busy.swap(true, Ordering::AcqRel) {
        return Err("已有 AI 请求正在处理，请稍后再试".into());
    }
    let _guard = BusyGuard(&requests.busy);
    {
        let mut seen = requests.seen.lock().map_err(|_| "AI 请求暂不可用")?;
        if seen.len() >= 10000 {
            return Err("本次运行请求记录已满，请重启应用".into());
        }
        if !seen.insert(request_id.clone()) {
            return Err("该请求已经提交；不会自动重复收费".into());
        }
    }
    let key = secret::get(&config)?;
    let client = Client::builder()
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| "无法初始化 HTTPS 请求")?;
    let payload = payload(&request)?;
    let mut response = client
        .post(config.endpoint()?)
        .bearer_auth(key)
        .json(&payload)
        .send()
        .await
        .map_err(|_| "连接 AI 服务失败或超时；可能已产生用量，不会自动重试")?;
    match response.status().as_u16() {
        200..=299 => {}
        401 | 403 => return Err("AI 认证失败，请检查 API Key 和模型权限".into()),
        402 | 429 => return Err("AI 额度不足或请求受限".into()),
        _ => return Err("AI 服务暂不可用，未执行任何本地操作".into()),
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "读取 AI 回复失败，不会自动重试")?
    {
        if bytes.len().saturating_add(chunk.len()) > 256 * 1024 {
            return Err("AI 回复超过安全大小限制".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let json: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "AI 服务回复格式错误")?;
    let text = json
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .ok_or("AI 未返回有效内容")?;
    parse_plan(text, &request, &request_id)
}
