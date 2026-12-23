//! One explicit download and a second explicit installation confirmation.
//! No updater IPC from the plugin is granted to the webview; native commands
//! own the offer, cancellation, verification and database fence.
use crate::{
    Database,
    quick_entry_gate::QuickEntryGate,
    shortcut::ShortcutRuntime,
    storage::Result,
    update_contract::{self, Manifest, ManifestAvailability},
};
use reqwest::{Client, Url};
use serde::Serialize;
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Notify;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Idle,
    Checking,
    NoRelease,
    Current,
    Available,
    Downloading,
    Ready,
    Cancelled,
    Failed,
    Installing,
}
impl Phase {
    fn busy(self) -> bool {
        matches!(self, Self::Checking | Self::Downloading | Self::Installing)
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Offer {
    version: String,
    notes: String,
    published_at: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    current_version: String,
    enabled: bool,
    reason: Option<String>,
    auto_check: bool,
    phase: Phase,
    offer: Option<Offer>,
    received: u64,
    total: Option<u64>,
    message: Option<String>,
    backup_name: Option<String>,
    quick_entry_blocked: bool,
}
#[derive(Default)]
struct Cancel {
    cancelled: AtomicBool,
    notify: Notify,
}
impl Cancel {
    fn stop(&self) {
        self.cancelled.store(true, Ordering::Release);
        self.notify.notify_one();
    }
    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }
    async fn wait(&self) {
        if !self.is_cancelled() {
            self.notify.notified().await;
        }
    }
}
struct Session {
    status: Status,
    platform: Option<&'static str>,
    candidate: Option<Update>,
    payload: Option<Vec<u8>>,
    cancel: Option<Arc<Cancel>>,
}
pub struct Updates {
    session: Mutex<Session>,
    quick_entry: Arc<QuickEntryGate>,
}

fn native_platform() -> Option<&'static str> {
    use tauri::utils::{config::BundleType, platform::bundle_type};
    let bundle = match bundle_type()? {
        BundleType::App => "app",
        BundleType::Nsis => "nsis",
        BundleType::Msi => "msi",
        _ => return None,
    };
    update_contract::supported_platform(std::env::consts::OS, std::env::consts::ARCH, bundle)
}
fn configured_key(app: &AppHandle) -> Option<String> {
    let config = app.config();
    let cfg = config.plugins.0.get("updater")?;
    let key = cfg.get("pubkey")?.as_str()?;
    let endpoints = cfg.get("endpoints")?.as_array()?;
    if cfg.get("requireSignedVersion")?.as_bool() != Some(true)
        || cfg.get("allowDowngrades")?.as_bool() != Some(false)
        || endpoints.len() != 1
        || endpoints[0].as_str() != Some(update_contract::MANIFEST_URL)
        || !update_contract::valid_key(key)
    {
        return None;
    }
    Some(key.trim().to_owned())
}
impl Updates {
    pub fn new(app: &AppHandle) -> Self {
        let current = app.package_info().version.to_string();
        let platform = native_platform();
        let reason = if configured_key(app).is_none() {
            Some("当前安装包未配置可信更新公钥，可从源码或正式安装包手动更新。".into())
        } else if platform.is_none() {
            Some("当前系统或安装包不支持应用内更新，请安装正式 Mac 或 Windows 应用。".into())
        } else if update_contract::stable_version(&current).is_err() {
            Some("当前不是稳定发行版本，应用内更新已禁用。".into())
        } else {
            None
        };
        let auto = app
            .state::<Database>()
            .with(|s| s.setting::<bool>("update-auto-check"))
            .unwrap_or(false);
        Self {
            session: Mutex::new(Session {
                status: Status {
                    current_version: current,
                    enabled: reason.is_none(),
                    reason,
                    auto_check: auto,
                    phase: Phase::Idle,
                    offer: None,
                    received: 0,
                    total: None,
                    message: None,
                    backup_name: None,
                    quick_entry_blocked: false,
                },
                platform,
                candidate: None,
                payload: None,
                cancel: None,
            }),
            quick_entry: app.state::<ShortcutRuntime>().gate.clone(),
        }
    }
    fn snapshot(&self, session: &Session) -> Status {
        let mut status = session.status.clone();
        status.quick_entry_blocked = self.quick_entry.blocks_installation();
        status
    }
    fn with<T>(&self, op: impl FnOnce(&mut Session) -> Result<T>) -> Result<T> {
        let mut s = self.session.lock().map_err(|_| "更新状态暂不可用")?;
        op(&mut s)
    }
}
#[tauri::command]
pub fn update_status(state: State<Updates>) -> Result<Status> {
    state.with(|s| Ok(state.snapshot(s)))
}
#[tauri::command]
pub fn set_auto_check(
    state: State<Updates>,
    database: State<Database>,
    enabled: bool,
) -> Result<Status> {
    state.with(|s| {
        if s.status.phase == Phase::Installing {
            return Err("安装期间无法修改设置".into());
        }
        if enabled && !s.status.enabled {
            return Err("当前不能启用应用内更新".into());
        }
        database.with(|db| db.save_setting("update-auto-check", &enabled))?;
        s.status.auto_check = enabled;
        Ok(state.snapshot(s))
    })
}

fn begin(s: &mut Session, phase: Phase) -> Arc<Cancel> {
    let cancel = Arc::new(Cancel::default());
    s.cancel = Some(cancel.clone());
    s.status.phase = phase;
    s.status.message = None;
    s.status.received = 0;
    s.status.total = None;
    cancel
}
fn fail(s: &mut Session, message: String) {
    s.status.phase = Phase::Failed;
    s.status.message = Some(message);
    s.status.offer = None;
    s.candidate = None;
    s.payload = None;
    s.cancel = None;
}
fn cancelled(s: &mut Session) {
    s.status.phase = Phase::Cancelled;
    s.status.message = Some("已取消更新，本机清单未更改。".into());
    s.status.offer = None;
    s.candidate = None;
    s.payload = None;
    s.cancel = None;
}
fn client(timeout: Duration) -> Result<Client> {
    Client::builder()
        .timeout(timeout)
        .connect_timeout(Duration::from_secs(15))
        .user_agent(concat!("todo-list/", env!("CARGO_PKG_VERSION")))
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 || !update_contract::trusted_transport(attempt.url()) {
                attempt.error("不可信的更新重定向")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|_| "无法启动 HTTPS 更新请求".into())
}
enum Fetch {
    NoRelease,
    Bytes(Vec<u8>),
}
async fn fetch(
    url: Url,
    limit: usize,
    timeout: Duration,
    cancel: &Cancel,
    updates: Option<&Updates>,
) -> Result<Fetch> {
    if !update_contract::trusted_transport(&url) {
        return Err("更新地址不可信".into());
    }
    let client = client(timeout)?;
    let mut response = tokio::select! {
        _=cancel.wait()=>return Err("已取消".into()),
        response=client.get(url).send()=>response.map_err(|_|"更新服务暂不可用或网络请求超时")?,
    };
    let status = response.status().as_u16();
    if updates.is_none() && matches!(status, 404 | 204) {
        return Ok(Fetch::NoRelease);
    }
    if status != 200 {
        return Err("更新服务暂不可用，未下载或安装新版本".into());
    }
    let total = response.content_length();
    if total.is_some_and(|n| n > limit as u64) {
        return Err("远端更新文件超过安全大小限制".into());
    }
    if let Some(updates) = updates {
        updates.with(|s| {
            s.status.total = total;
            Ok(())
        })?;
    }
    let mut bytes = Vec::new();
    loop {
        let chunk = tokio::select! {
            _=cancel.wait()=>return Err("已取消".into()),
            result=response.chunk()=>result.map_err(|_|"下载更新中断，可重新检查并重试")?,
        };
        let Some(chunk) = chunk else { break };
        if bytes.len().saturating_add(chunk.len()) > limit {
            return Err("远端更新文件超过安全大小限制".into());
        }
        bytes.extend_from_slice(&chunk);
        if let Some(updates) = updates {
            updates.with(|s| {
                s.status.received = bytes.len() as u64;
                Ok(())
            })?;
        }
    }
    if total.is_some_and(|n| n != bytes.len() as u64) || bytes.is_empty() {
        return Err("更新文件不完整".into());
    }
    Ok(Fetch::Bytes(bytes))
}
enum Check {
    NoRelease,
    NoPlatform,
    Current,
    Available(Update, Offer),
}
#[tauri::command]
pub async fn check_update(app: AppHandle, state: State<'_, Updates>) -> Result<Status> {
    let (cancel, platform, current) = state.with(|s| {
        if !s.status.enabled {
            return Err(s
                .status
                .reason
                .clone()
                .unwrap_or_else(|| "应用内更新未启用".into()));
        }
        if s.status.phase.busy() {
            return Err("已有更新操作进行中".into());
        }
        let platform = s.platform.ok_or("不支持当前安装包")?;
        s.candidate = None;
        s.payload = None;
        s.status.offer = None;
        s.status.backup_name = None;
        let c = begin(s, Phase::Checking);
        Ok((c, platform, s.status.current_version.clone()))
    })?;
    let checked: Result<Check> = async {
        let url = Url::parse(update_contract::MANIFEST_URL).map_err(|_| "更新配置无效")?;
        let body = match fetch(
            url,
            update_contract::MAX_MANIFEST,
            Duration::from_secs(25),
            &cancel,
            None,
        )
        .await?
        {
            Fetch::NoRelease => return Ok(Check::NoRelease),
            Fetch::Bytes(body) => body,
        };
        let manifest = match Manifest::read(&body, &current, platform)? {
            ManifestAvailability::NoPlatform => return Ok(Check::NoPlatform),
            ManifestAvailability::Current => return Ok(Check::Current),
            ManifestAvailability::Available(manifest) => manifest,
        };
        let expected = manifest
            .platforms
            .get(platform)
            .ok_or("当前平台不在发布清单内")?;
        // restore_update applies the official version comparator and requires
        // the artifact version in the trusted minisign comment.
        let json = serde_json::to_value(&manifest).map_err(|_| "更新清单格式无效")?;
        let key = configured_key(&app).ok_or("可信更新公钥未配置")?;
        let updater = app
            .updater_builder()
            .target(platform.to_string())
            .pubkey(key)
            .build()
            .map_err(|_| "系统更新机制不可用")?;
        let update = updater
            .restore_update(json)
            .map_err(|_| "更新平台或清单不可用")?
            .ok_or("更新版本与当前版本不匹配")?;
        if update.version != manifest.version
            || update.download_url.as_str() != expected.url
            || update.signature != expected.signature
        {
            return Err("更新包平台或版本不一致".into());
        }
        Ok(Check::Available(
            update,
            Offer {
                version: manifest.version,
                notes: manifest.notes,
                published_at: manifest.pub_date,
            },
        ))
    }
    .await;
    state.with(|s| {
        s.cancel = None;
        if cancel.is_cancelled() {
            cancelled(s);
        } else {
            match checked {
                Ok(Check::NoRelease) => {
                    s.status.phase = Phase::NoRelease;
                    s.status.message = Some("暂无包含更新清单的稳定公开版本。".into());
                }
                Ok(Check::NoPlatform) => {
                    s.status.phase = Phase::NoRelease;
                    s.status.message = Some("当前公开版本暂无适用于此系统和安装包的更新。".into());
                }
                Ok(Check::Current) => {
                    s.status.phase = Phase::Current;
                    s.status.message = Some("已是最新正式版本。".into());
                }
                Ok(Check::Available(update, offer)) => {
                    s.status.phase = Phase::Available;
                    s.status.offer = Some(offer);
                    s.candidate = Some(update);
                }
                Err(error) => fail(s, error),
            }
        }
        Ok(state.snapshot(s))
    })
}
#[tauri::command]
pub async fn download_update(
    state: State<'_, Updates>,
    version: String,
    confirmed: bool,
) -> Result<Status> {
    if !confirmed {
        return Err("请先确认下载更新".into());
    }
    let (cancel, update) = state.with(|s| {
        if s.status.phase != Phase::Available {
            return Err("请先检查并选择可用更新".into());
        }
        let update = s.candidate.take().ok_or("更新信息已失效")?;
        if update.version != version {
            s.candidate = Some(update);
            return Err("版本发生变化，请重新检查".into());
        }
        Ok((begin(s, Phase::Downloading), update))
    })?;
    let downloaded: Result<Vec<u8>> = async {
        let data = match fetch(
            update.download_url.clone(),
            update_contract::MAX_PACKAGE,
            Duration::from_secs(300),
            &cancel,
            Some(&state),
        )
        .await?
        {
            Fetch::Bytes(data) => data,
            _ => return Err("未获取到更新文件".into()),
        };
        if cancel.is_cancelled() {
            return Err("已取消".into());
        }
        update
            .verify(&data)
            .map_err(|_| "更新包数字签名或绑定版本不匹配，已拒绝安装")?;
        Ok(data)
    }
    .await;
    state.with(|s| {
        s.cancel = None;
        if cancel.is_cancelled() {
            cancelled(s);
        } else {
            match downloaded {
                Ok(data) => {
                    s.status.phase = Phase::Ready;
                    s.status.message =
                        Some("更新包签名及版本已验证，确认后将先备份再安装。".into());
                    s.payload = Some(data);
                    s.candidate = Some(update);
                }
                Err(error) => fail(s, error),
            }
        }
        Ok(state.snapshot(s))
    })
}
#[tauri::command]
pub fn cancel_update(state: State<Updates>) -> Result<Status> {
    state.with(|s| {
        if s.status.phase == Phase::Installing {
            return Err("已开始备份与安装，不能取消".into());
        }
        if let Some(cancel) = &s.cancel {
            cancel.stop();
        } else {
            cancelled(s);
        }
        Ok(state.snapshot(s))
    })
}
#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: State<'_, Updates>,
    database: State<'_, Database>,
    version: String,
    confirmed: bool,
) -> Result<Status> {
    if !confirmed {
        return Err("请确认备份、安装并重启".into());
    }
    // Claim before consuming the Ready candidate or starting the backup. An
    // open, submitting or hidden-pending quick window is never discarded.
    let quick_lease = state
        .quick_entry
        .begin_install()
        .ok_or("请先处理快速录入窗，再安装更新")?;
    let (update, bytes, current) = state.with(|s| {
        if s.status.phase != Phase::Ready {
            return Err("没有通过校验的待安装更新".into());
        }
        let update = s.candidate.take().ok_or("更新失效，请重新检查")?;
        if update.version != version {
            s.candidate = Some(update);
            return Err("版本发生变化，请重新检查".into());
        }
        let bytes = s.payload.take().ok_or("缺少已校验更新包")?;
        s.status.phase = Phase::Installing;
        s.status.message = Some("正在备份完整本机数据库，完成后安装并重启…".into());
        Ok((update, bytes, s.status.current_version.clone()))
    })?;
    let result: Result<()> = (|| {
        // The official installer re-verifies too. No backup for invalid bytes.
        update
            .verify(&bytes)
            .map_err(|_| "更新包签名或版本无效，未安装")?;
        let lease = database.prepare_upgrade(&current, &version)?;
        state.with(|s| {
            s.status.backup_name = Some(lease.filename.clone());
            s.status.message = Some("升级前数据库备份已完成并通过完整性验证，正在安装…".into());
            Ok(())
        })?;
        update
            .install(&bytes)
            .map_err(|_| "系统安装失败或已被拒绝，升级备份保留")?;
        // Keep writes fenced until termination. Windows' installer normally
        // exits the app itself; macOS requires explicit restart after success.
        lease.keep_until_restart();
        Ok(())
    })();
    match result {
        Ok(()) => {
            quick_lease.keep_until_restart();
            app.restart();
        }
        Err(error) => {
            // A failed installation must not keep quick entry fenced.
            drop(quick_lease);
            state.with(|s| {
                fail(s, error);
                Ok(state.snapshot(s))
            })
        }
    }
}
