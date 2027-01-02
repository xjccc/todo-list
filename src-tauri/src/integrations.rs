//! Only the main window can manage connections. The scheduler receives an
//! immutable credential snapshot, never a URL or token supplied by a rule.
use crate::storage::Result;
use reqwest::{Client, RequestBuilder, Response};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use std::{
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::WebviewWindow;
use url::Url;

#[path = "integrations/yunxiao.rs"]
mod yunxiao;
#[path = "integrations/yunxiao_chrome.rs"]
pub(crate) mod yunxiao_chrome;
pub(crate) use yunxiao::validate_edit_url;
pub use yunxiao::{BugAction, BugPreview, BugReceipt, parse_bug_url};
pub use yunxiao::{Item, PipelineState, check_id, check_pipeline};

#[cfg(test)]
#[path = "integrations/tests.rs"]
mod tests;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub organization_id: String,
    pub has_token: bool,
    pub has_wecom: bool,
    pub has_webhook: bool,
    pub revision: String,
}

#[derive(Default, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Credentials {
    organization_id: String,
    token: String,
    wecom: String,
    webhook: String,
    revision: String,
}

// One entry avoids partial updates across multiple credential slots. Keep
// Connections opaque: neither Debug nor Serialize must expose it to IPC/logs.
pub struct Connections(Credentials);
static CREDENTIAL_LOCK: Mutex<()> = Mutex::new(());
const CHANGED: &str = "连接设置已变化，请刷新后重新确认";

#[cfg(any(target_os = "macos", target_os = "windows"))]
mod vault {
    use super::*;
    fn entry() -> Result<keyring::Entry> {
        keyring::Entry::new("wang.xjccc.todolist.automation", "connections-v1")
            .map_err(|_| "系统凭据库暂不可用".into())
    }
    pub fn read() -> Result<Credentials> {
        match entry()?.get_secret() {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "连接设置格式异常".into()),
            Err(keyring::Error::NoEntry) => Ok(Credentials::default()),
            Err(_) => Err("无法读取连接设置，请解锁系统凭据库或检查权限".into()),
        }
    }
    pub fn write(values: &Credentials) -> Result<()> {
        let bytes = serde_json::to_vec(values).map_err(|_| "连接设置格式异常")?;
        #[cfg(target_os = "windows")]
        if bytes.len() > 2560 {
            return Err("连接地址和令牌总长度超过 Windows 凭据限制".into());
        }
        entry()?
            .set_secret(&bytes)
            .map_err(|_| "无法保存连接设置，请检查系统凭据库".into())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod vault {
    use super::*;
    pub fn read() -> Result<Credentials> {
        Ok(Credentials::default())
    }
    pub fn write(_: &Credentials) -> Result<()> {
        Err("当前平台不支持安全保存自动化连接".into())
    }
}

fn check_main(window: &WebviewWindow) -> Result<()> {
    if window.label() != "main" {
        return Err("仅主窗口可管理自动化连接".into());
    }
    Ok(())
}

pub fn load() -> Result<Connections> {
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "连接设置暂不可用")?;
    let values = vault::read()?;
    values.validate()?;
    Ok(Connections(values))
}

#[tauri::command]
pub async fn integration_profile(window: WebviewWindow) -> Result<Profile> {
    check_main(&window)?;
    Ok(load()?.0.profile())
}

#[tauri::command]
pub async fn integration_save(
    window: WebviewWindow,
    organization_id: String,
    token: Option<String>,
    wecom: Option<String>,
    webhook: Option<String>,
    expected_revision: String,
) -> Result<()> {
    check_main(&window)?;
    let _guard = CREDENTIAL_LOCK.lock().map_err(|_| "连接设置暂不可用")?;
    let prior = vault::read()?;
    let next = prior.updated(organization_id, token, wecom, webhook, &expected_revision)?;
    if next != prior {
        vault::write(&next)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn integration_search(
    window: WebviewWindow,
    project_id: String,
    keyword: String,
) -> Result<Vec<Item>> {
    check_main(&window)?;
    let connections = load()?;
    let items = connections.search(&project_id, &keyword).await?;
    if connections.revision() != load()?.revision() {
        return Err(CHANGED.into());
    }
    Ok(items)
}

impl Credentials {
    fn profile(&self) -> Profile {
        Profile {
            organization_id: self.organization_id.clone(),
            has_token: !self.token.is_empty(),
            has_wecom: !self.wecom.is_empty(),
            has_webhook: !self.webhook.is_empty(),
            revision: self.revision.clone(),
        }
    }

    fn updated(
        &self,
        organization_id: String,
        token: Option<String>,
        wecom: Option<String>,
        webhook: Option<String>,
        expected_revision: &str,
    ) -> Result<Self> {
        if self.revision != expected_revision {
            return Err(CHANGED.into());
        }
        let same_org = self.organization_id == organization_id;
        let mut next = Self {
            organization_id,
            token: token.unwrap_or_else(|| {
                if same_org {
                    self.token.clone()
                } else {
                    String::new()
                }
            }),
            wecom: wecom.unwrap_or_else(|| self.wecom.clone()),
            webhook: webhook.unwrap_or_else(|| self.webhook.clone()),
            revision: self.revision.clone(),
        };
        next.validate()?;
        if *self != next {
            // Do not re-use a previous revision when the user clears credentials
            // or their OS vault is reset. No token-derived hash crosses IPC.
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| "系统时间无效")?
                .as_nanos();
            let incremented = self
                .revision
                .parse::<u128>()
                .unwrap_or(0)
                .checked_add(1)
                .ok_or("连接版本无效")?;
            next.revision = now.max(incremented).to_string();
        }
        Ok(next)
    }

    fn validate(&self) -> Result<()> {
        if !self.organization_id.is_empty() {
            yunxiao::check_id(&self.organization_id)?;
        }
        if !self.token.is_empty()
            && (self.organization_id.is_empty()
                || self.token.len() > 4096
                || !self.token.bytes().all(|b| b.is_ascii_graphic()))
        {
            return Err("请检查云效组织 ID 和个人访问令牌".into());
        }
        if !self.wecom.is_empty() {
            let url = https(&self.wecom)?;
            let mut params = url.query_pairs();
            if url.host_str() != Some("qyapi.weixin.qq.com")
                || url.port().is_some()
                || url.path() != "/cgi-bin/webhook/send"
                || !matches!(params.next(), Some((name, value)) if name == "key" && !value.trim().is_empty())
                || params.next().is_some()
            {
                return Err("请粘贴完整的企业微信群机器人 Webhook 地址".into());
            }
        }
        if !self.webhook.is_empty() {
            https(&self.webhook)?;
        }
        Ok(())
    }
}

impl Connections {
    pub fn revision(&self) -> &str {
        &self.0.revision
    }

    pub fn ready(&self, kind: &str) -> Result<()> {
        match kind {
            "workitem" | "createWorkitem" | "pipeline" if self.0.token.is_empty() => {
                Err("请先配置云效组织 ID 和个人访问令牌".into())
            }
            "wecom" if self.0.wecom.is_empty() => Err("请先配置企业微信群机器人".into()),
            "webhook" if self.0.webhook.is_empty() => Err("请先配置 Webhook 地址".into()),
            "workitem" | "createWorkitem" | "pipeline" | "wecom" | "webhook" => Ok(()),
            _ => Err("未知的自动化连接".into()),
        }
    }

    pub async fn wecom(&self, text: &str) -> Result<()> {
        self.ready("wecom")?;
        if text.trim().is_empty() || text.len() > 2048 {
            return Err("企微消息不能为空且最多 2048 字节".into());
        }
        let body = json!({"msgtype":"text","text":{"content":text}});
        let request = client()?.post(https(&self.0.wecom)?).json(&body);
        wecom_result(&send(request).await?)
    }

    pub async fn webhook(&self, text: &str) -> Result<()> {
        self.ready("webhook")?;
        if text.trim().is_empty() || text.len() > 65536 {
            return Err("Webhook 内容为空或过长".into());
        }
        let request = client()?
            .post(https(&self.0.webhook)?)
            .json(&json!({"text":text}));
        // A generic webhook has no common application-level receipt.
        check_status(&send_request(request).await?)
    }
}

fn wecom_result(bytes: &[u8]) -> Result<()> {
    #[derive(Deserialize)]
    struct Reply {
        errcode: i64,
    }
    let reply: Reply = decode(bytes)?;
    if reply.errcode != 0 {
        return Err(format!("企微机器人拒绝了消息（错误码 {}）", reply.errcode));
    }
    Ok(())
}

fn https(raw: &str) -> Result<Url> {
    let invalid = "请输入不含登录信息、空格和片段的完整 HTTPS 地址";
    if raw.len() > 4096
        || !raw.starts_with("https://")
        || raw
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
    {
        return Err(invalid.into());
    }
    let url = Url::parse(raw).map_err(|_| invalid)?;
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid.into());
    }
    Ok(url)
}

fn client() -> Result<Client> {
    Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "无法初始化自动化 HTTPS 请求".into())
}

fn decode<T: DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    serde_json::from_slice(bytes).map_err(|_| "自动化服务响应格式异常，请核对结果".into())
}

async fn send_request(request: RequestBuilder) -> Result<Response> {
    // reqwest errors can include full webhook URLs; never return them or the
    // vendor's raw response to the UI, history or logs.
    request
        .send()
        .await
        .map_err(|_| "连接失败或超时，请核对结果".into())
}

fn check_status(response: &Response) -> Result<()> {
    match response.status().as_u16() {
        200..=299 => Ok(()),
        401 | 403 => Err("认证失败或权限不足，请检查自动化连接".into()),
        status => Err(format!("自动化服务返回 HTTP {status}，请核对结果")),
    }
}

async fn send(request: RequestBuilder) -> Result<Vec<u8>> {
    read_receipt(send_request(request).await?).await
}

async fn read_receipt(mut response: Response) -> Result<Vec<u8>> {
    check_status(&response)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "响应中断，请核对结果")? {
        if bytes.len().saturating_add(chunk.len()) > 1024 * 1024 {
            return Err("响应超过大小限制，请核对结果".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
