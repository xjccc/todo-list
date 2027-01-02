//! Local installation assistance, separate from the existing Chrome/Apple Events
//! and cloud integrations. An extension receipt never authorizes a webpage write.
mod crx;
mod package;
mod platform;
mod presence;
pub(crate) mod references;
mod transport;
pub(crate) use transport::{BrowserError, BrowserJob};
#[cfg(test)]
mod tests;
#[cfg(test)]
mod transport_tests;

use crate::storage::Result;
use presence::Link;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::{State, WebviewWindow};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Browser {
    Chrome,
    Edge,
    Qq,
}

const BROWSERS: [Browser; 3] = [Browser::Chrome, Browser::Edge, Browser::Qq];

impl Browser {
    fn directory(self) -> &'static str {
        match self {
            Self::Chrome => "chrome",
            Self::Edge => "edge",
            Self::Qq => "qq",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Target {
    Manager,
    Files,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserStatus {
    browser: Browser,
    installed: bool,
    prepared: bool,
    recovery_failed: bool,
    install_path: Option<PathBuf>,
    connected_version: Option<String>,
    prepared_version: Option<String>,
    updating_blocked: bool,
    profile_mismatch: bool,
}

#[derive(Serialize)]
pub struct Status {
    version: String,
    browsers: Vec<BrowserStatus>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Registration {
    port: u16,
    id: String,
    secret: String,
}

struct Local {
    root: PathBuf,
    links: HashMap<Browser, Link>,
}

impl Local {
    fn home(&self, browser: Browser) -> PathBuf {
        self.root.join(browser.directory())
    }

    fn install_path(&self, browser: Browser) -> PathBuf {
        let file = match browser {
            Browser::Chrome => "TodoList.zip",
            Browser::Qq => "TodoList.crx",
            Browser::Edge => "TodoList",
        };
        package::install_dir(&self.home(browser)).join(file)
    }

    fn active(&self, browser: Browser) -> bool {
        let home = self.home(browser);
        self.root.symlink_metadata().is_ok_and(|m| m.is_dir())
            && home.symlink_metadata().is_ok_and(|m| m.is_dir())
            && home
                .join("enabled")
                .symlink_metadata()
                .is_ok_and(|m| m.is_file())
    }

    fn restore(root: PathBuf) -> Self {
        let mut local = Self {
            root,
            links: HashMap::new(),
        };
        for browser in BROWSERS {
            let home = local.home(browser);
            if !local.active(browser) {
                continue;
            }
            // Do not block normal app startup on an unavailable port. Only an
            // explicit re-prepare may replace the existing pairing information.
            if let Ok(link) = resume(&home, browser) {
                local.links.insert(browser, link);
            }
        }
        local
    }

    fn prepare(&mut self, browser: Browser) -> Result<PathBuf> {
        package::ensure_dir(&self.root)?;
        let home = self.home(browser);
        let current = package::version();
        let connected = self.links.get(&browser).and_then(|link| {
            link.mailbox
                .as_ref()
                .and_then(|m| m.outdated_version())
                .or_else(|| link.version())
        });
        if [package::prepared_version(&home), connected]
            .iter()
            .flatten()
            .any(|v| version_parts(v) > version_parts(&current))
        {
            return Err("现有扩展较新，请先更新待办清单，未覆盖扩展文件".into());
        }
        if let Some(link) = self.links.get(&browser) {
            if link.mailbox.as_ref().is_some_and(|mail| mail.busy()) {
                return Err("Chrome 任务尚未结束，请稍后再更新扩展".into());
            }
            let config = &link.registration;
            package::prepare(&home, browser, config.port, Some(config))?;
        } else {
            let listener = presence::bind(0)?;
            let port = listener
                .local_addr()
                .map_err(|_| "无法读取本机端口")?
                .port();
            let registration = package::prepare(&home, browser, port, None)?;
            let link = Link::start(listener, registration, browser, &home, true)?;
            if !self.active(browser) {
                fs::File::create_new(home.join("enabled")).map_err(|_| "无法启用本机扩展")?;
            }
            self.links.insert(browser, link);
        }
        Ok(self.install_path(browser))
    }

    fn disconnect(&mut self, browser: Browser) -> Result<()> {
        if self.active(browser)
            && let Err(e) = fs::remove_file(self.home(browser).join("enabled"))
            && e.kind() != std::io::ErrorKind::NotFound
        {
            return Err("无法停用连接，请检查本机目录权限".into());
        }
        self.links.remove(&browser);
        Ok(())
    }

    fn status(&self) -> Status {
        let browsers = BROWSERS
            .into_iter()
            .map(|browser| {
                let link = self.links.get(&browser);
                let recovery_failed = link.is_none() && self.active(browser);
                let mail = link.and_then(|l| l.mailbox.as_ref());
                BrowserStatus {
                    browser,
                    installed: platform::installed(browser),
                    prepared: link.is_some() || recovery_failed,
                    recovery_failed,
                    install_path: link.map(|_| self.install_path(browser)),
                    prepared_version: link
                        .and_then(|_| package::prepared_version(&self.home(browser))),
                    connected_version: mail
                        .and_then(|m| m.outdated_version())
                        .or_else(|| link.and_then(Link::version)),
                    updating_blocked: mail.is_some_and(|m| m.busy()),
                    profile_mismatch: link
                        .and_then(|link| link.mailbox.as_ref())
                        .is_some_and(|mail| mail.mismatch()),
                }
            })
            .collect();
        Status {
            version: package::version(),
            browsers,
        }
    }
}

fn version_parts(value: &str) -> [u32; 4] {
    let mut result = [0; 4];
    for (slot, part) in result.iter_mut().zip(value.split('.')) {
        *slot = part.parse().unwrap_or_default();
    }
    result
}

fn resume(home: &Path, browser: Browser) -> Result<Link> {
    let path = package::install_dir(home).join("TodoList/connection.json");
    if !package::install_dir(home)
        .symlink_metadata()
        .is_ok_and(|m| m.is_dir())
        || !package::install_dir(home)
            .join("TodoList")
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir())
        || !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 512)
    {
        return Err("请重新准备扩展".into());
    }
    let config: Registration = serde_json::from_slice(&fs::read(path).map_err(|_| "未找到扩展")?)
        .map_err(|_| "请重新准备扩展")?;
    if config.port < 1024 {
        return Err("本机端口无效".into());
    }
    Link::start(presence::bind(config.port)?, config, browser, home, false)
}

// Serialize file replacement, pairing and revocation. Network tasks never
// acquire this lock or touch task data.
#[derive(Clone)]
pub struct Connections(Arc<Mutex<Local>>);

impl Connections {
    pub fn new(data_dir: PathBuf) -> Self {
        Self(Arc::new(Mutex::new(Local::restore(
            data_dir.join("browser-extensions"),
        ))))
    }

    fn chrome_mailbox(&self) -> Option<Arc<transport::Mailbox>> {
        self.0
            .lock()
            .ok()?
            .links
            .get(&Browser::Chrome)?
            .mailbox
            .clone()
    }

    pub(crate) fn binding(&self) -> Option<String> {
        self.chrome_mailbox()?.binding()
    }

    #[cfg(test)]
    pub(crate) async fn dispatch(
        &self,
        job: BrowserJob,
    ) -> std::result::Result<String, BrowserError> {
        let binding = self.binding();
        self.dispatch_bound(job, binding.as_deref()).await
    }

    pub(crate) async fn dispatch_bound(
        &self,
        job: BrowserJob,
        binding: Option<&str>,
    ) -> std::result::Result<String, BrowserError> {
        let mailbox = self
            .chrome_mailbox()
            .ok_or_else(|| BrowserError::Blocked(transport::RECONFIRM.into()))?;
        mailbox.dispatch(job, binding).await
    }

    pub(crate) fn cancel(&self, run: &str) -> bool {
        self.chrome_mailbox().is_some_and(|mail| mail.cancel(run))
    }

    pub(crate) fn waiting_job(&self) -> Option<String> {
        self.chrome_mailbox()?.waiting_job()
    }

    pub(crate) fn progress(&self, run: &str) -> Option<String> {
        self.chrome_mailbox()?.progress(run)
    }

    fn main(&self, window: &WebviewWindow) -> Result<MutexGuard<'_, Local>> {
        if window.label() != "main" {
            return Err("仅主窗口可以管理浏览器扩展".into());
        }
        self.0.lock().map_err(|_| "扩展连接暂不可用".into())
    }
}

#[tauri::command]
pub async fn browser_extension_status(
    window: WebviewWindow,
    state: State<'_, Connections>,
) -> Result<Status> {
    Ok(state.main(&window)?.status())
}

#[tauri::command]
pub async fn browser_extension_prepare(
    window: WebviewWindow,
    state: State<'_, Connections>,
    browser: Browser,
) -> Result<PathBuf> {
    state.main(&window)?.prepare(browser)
}

#[tauri::command]
pub async fn browser_extension_disconnect(
    window: WebviewWindow,
    state: State<'_, Connections>,
    browser: Browser,
) -> Result<()> {
    state.main(&window)?.disconnect(browser)
}

#[tauri::command]
pub async fn browser_extension_open(
    window: WebviewWindow,
    state: State<'_, Connections>,
    browser: Browser,
    target: Target,
) -> Result<()> {
    let directory = {
        let local = state.main(&window)?;
        if !local.links.contains_key(&browser) {
            return Err("请先准备本机扩展".into());
        }
        package::install_dir(&local.home(browser))
    };
    match target {
        Target::Manager => platform::open_manager(browser),
        Target::Files => platform::reveal(&directory),
    }
}
