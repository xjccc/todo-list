//! Keep private signing material outside the directory shown to the user.
//! Embed only the reviewed runtime files, never tests, Node or a browser.
use super::{Browser, Registration, crx};
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::{
    digest::{SHA256, digest},
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair},
};
use serde_json::json;
use std::{
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

const MANIFEST: &str = include_str!("../../../chrome-extension/manifest.json");
const WRITE_ERROR: &str = "无法保存本机扩展，请检查磁盘空间和目录权限";

pub(super) fn version() -> String {
    let manifest: serde_json::Value = serde_json::from_str(MANIFEST).expect("bundled manifest");
    manifest["version"]
        .as_str()
        .expect("bundled extension version")
        .to_owned()
}

// The installed extension may be offline. Track the prepared files separately
// from the version observed on the signed connection.
pub(super) fn prepared_version(home: &Path) -> Option<String> {
    let install = install_dir(home);
    let folder = install.join("TodoList");
    for dir in [home, &install, &folder] {
        if !dir.symlink_metadata().ok()?.is_dir() {
            return None;
        }
    }
    let path = folder.join("manifest.json");
    let metadata = path.symlink_metadata().ok()?;
    if !metadata.is_file() || metadata.len() > 16384 {
        return None;
    }
    let manifest: serde_json::Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    let version = manifest.get("version")?.as_str()?;
    valid_version(version).then(|| version.to_owned())
}

pub(super) fn valid_version(version: &str) -> bool {
    let mut parts = version.split('.');
    (1..=4).contains(&parts.clone().count())
        && parts.all(|v| !v.is_empty() && v.len() <= 5 && v.bytes().all(|b| b.is_ascii_digit()))
}

pub(super) fn ensure_dir(path: &Path) -> Result<(), String> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .recursive(true)
        .create(path)
        .map_err(|_| WRITE_ERROR)?;
    if !path.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err("扩展目录不能使用符号链接".into());
    }
    Ok(())
}

fn save(path: &Path, data: &[u8]) -> Result<(), String> {
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|_| WRITE_ERROR)?;
    file.write_all(data)
        .and_then(|_| file.sync_all())
        .map_err(|_| WRITE_ERROR.into())
}

fn signing_key(home: &Path) -> Result<EcdsaKeyPair, String> {
    let rng = SystemRandom::new();
    let alg = &ECDSA_P256_SHA256_ASN1_SIGNING;
    let path = home.join("signing.pk8");
    if let Ok(info) = path.symlink_metadata()
        && (!info.is_file() || info.len() > 1024)
    {
        return Err("本机扩展密钥文件无效".into());
    }
    let bytes = match fs::read(&path) {
        Ok(data) => data,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            let new =
                EcdsaKeyPair::generate_pkcs8(alg, &rng).map_err(|_| "无法生成本机扩展密钥")?;
            save(&path, new.as_ref())?;
            new.as_ref().to_vec()
        }
        Err(_) => return Err("无法读取本机扩展密钥".into()),
    };
    EcdsaKeyPair::from_pkcs8(alg, &bytes, &rng).map_err(|_| "本机扩展密钥无效".into())
}

pub(super) fn install_dir(home: &Path) -> PathBuf {
    home.join("install")
}

fn build(
    dir: &Path,
    browser: Browser,
    key: &EcdsaKeyPair,
    config: &Registration,
) -> Result<(), String> {
    let mut manifest: serde_json::Value =
        serde_json::from_str(MANIFEST).map_err(|_| "扩展清单无效")?;
    manifest["key"] = json!(STANDARD.encode(crx::public_key_der(key)));
    manifest["permissions"]
        .as_array_mut()
        .ok_or("扩展权限无效")?
        .push(json!("alarms"));
    if browser == Browser::Chrome {
        manifest["name"] = json!("待办清单 · 后台网页操作");
        manifest["description"] =
            json!("仅在授权站点执行已确认的后台步骤。点击扩展管理网站权限、暂停或继续任务。");
        manifest["action"]["default_title"] = json!("待办清单 · 任务与网站权限");
        manifest["permissions"] =
            json!(["activeTab", "scripting", "alarms", "storage", "tabGroups"]);
        // The extension must ask from its popup for each individual origin.
        manifest["optional_host_permissions"] = json!(["https://*/*"]);
    }
    manifest["background"] = json!({"service_worker":"connection.js"});
    manifest["host_permissions"] = json!(["http://127.0.0.1/*"]);
    manifest["content_security_policy"] = json!({
        "extension_pages":format!("script-src 'self'; object-src 'none'; connect-src 'self' http://127.0.0.1:{}",config.port)
    });
    let manifest = manifest.to_string();
    let config = serde_json::to_vec(config).map_err(|_| "无法配置本机连接")?;
    let mut files: Vec<(&str, &[u8])> = vec![
        ("manifest.json", manifest.as_bytes()),
        ("connection.json", &config),
        (
            "icon-16.png",
            include_bytes!("../../../chrome-extension/icon-16.png"),
        ),
        (
            "icon-32.png",
            include_bytes!("../../../chrome-extension/icon-32.png"),
        ),
        (
            "icon-48.png",
            include_bytes!("../../../chrome-extension/icon-48.png"),
        ),
        (
            "icon-128.png",
            include_bytes!("../../../chrome-extension/icon-128.png"),
        ),
        (
            "popup-tools.js",
            include_bytes!("../../../chrome-extension/popup-tools.js"),
        ),
        (
            "connection.js",
            include_bytes!("../../../chrome-extension/connection.js"),
        ),
        (
            "popup.html",
            include_bytes!("../../../chrome-extension/popup.html"),
        ),
        (
            "popup.js",
            include_bytes!("../../../chrome-extension/popup.js"),
        ),
        (
            "prefill.js",
            include_bytes!("../../../chrome-extension/prefill.js"),
        ),
    ];
    if browser == Browser::Chrome {
        files.push((
            "browser-grants.js",
            include_bytes!("../../../chrome-extension/browser-grants.js"),
        ));
        files.push((
            "browser-page.js",
            include_bytes!("../../../chrome-extension/browser-page.js"),
        ));
        files.push((
            "browser-task.js",
            include_bytes!("../../../chrome-extension/browser-task.js"),
        ));
    }
    let unpacked = dir.join("TodoList");
    ensure_dir(&unpacked)?;
    for (name, content) in &files {
        save(&unpacked.join(name), content)?;
    }
    match browser {
        Browser::Chrome => save(&dir.join("TodoList.zip"), &crx::archive(&files)?)?,
        Browser::Qq => save(&dir.join("TodoList.crx"), &crx::pack(key, &files)?)?,
        Browser::Edge => {}
    }
    Ok(())
}

// Use a stable directory for unpacked extensions. Do not touch the live
// directory until every asset including the QQ signature is ready.
pub(super) fn prepare(
    home: &Path,
    browser: Browser,
    port: u16,
    previous: Option<&Registration>,
) -> Result<Registration, String> {
    ensure_dir(home)?;
    let key = signing_key(home)?;
    let id: String = digest(&SHA256, &crx::public_key_der(&key)).as_ref()[..16]
        .iter()
        .flat_map(|b| [b >> 4, b & 15])
        .map(|n| (b'a' + n) as char)
        .collect();
    let config = if let Some(old) = previous {
        if old.id != id || old.port != port {
            return Err("本机扩展标识已改变，请先断开再重新准备".into());
        }
        old.clone()
    } else {
        let mut secret = [0; 32];
        getrandom::fill(&mut secret).map_err(|_| "无法生成本机配对信息")?;
        Registration {
            id,
            port,
            secret: STANDARD.encode(secret),
        }
    };
    let nonce = getrandom::u64().map_err(|_| WRITE_ERROR)?;
    let stage = home.join(format!("staging-{nonce}"));
    let backup = home.join(format!("previous-{nonce}"));
    let live = install_dir(home);
    fs::create_dir(&stage).map_err(|_| WRITE_ERROR)?;
    let result = (|| {
        build(&stage, browser, &key, &config)?;
        if live.exists() {
            fs::rename(&live, &backup).map_err(|_| "请关闭占用扩展目录的程序后重试")?;
        }
        if fs::rename(&stage, &live).is_err() {
            if backup.exists() {
                fs::rename(&backup, &live).map_err(|_| "恢复原目录失败，请重新准备扩展")?;
            }
            return Err(WRITE_ERROR.into());
        }
        // Only remove our own known files. Preserve anything the user added.
        if backup.exists() {
            let old = backup.join("TodoList");
            if old.symlink_metadata().is_ok_and(|m| m.is_dir())
                && backup.symlink_metadata().is_ok_and(|m| m.is_dir())
            {
                for name in [
                    "manifest.json",
                    "connection.json",
                    "connection.js",
                    "browser-page.js",
                    "browser-task.js",
                    "popup.html",
                    "icon-16.png",
                    "icon-32.png",
                    "icon-48.png",
                    "icon-128.png",
                    "popup-tools.js",
                    "browser-grants.js",
                    "popup.js",
                    "prefill.js",
                ] {
                    let _ = fs::remove_file(old.join(name));
                }
                let _ = fs::remove_dir(old);
                let _ = fs::remove_file(backup.join("TodoList.crx"));
                let _ = fs::remove_file(backup.join("TodoList.zip"));
                let _ = fs::remove_dir(backup);
            }
        }
        Ok(config)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(stage);
    }
    result
}
