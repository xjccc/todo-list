use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::hmac;
use std::{
    io::{Read, Write},
    net::TcpStream,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

struct Sandbox(PathBuf);
impl Sandbox {
    fn create() -> Self {
        Self(std::env::temp_dir().join(format!("todo-extension-{}", getrandom::u64().unwrap())))
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn generated_packages_are_local_minimal_and_reusable() {
    let dir = Sandbox::create();
    let mut local = Local::restore(dir.0.clone());
    assert!(!dir.0.exists());
    for browser in BROWSERS {
        let path = local.prepare(browser).unwrap();
        let install = package::install_dir(&local.home(browser));
        let folder = install.join("TodoList");
        if browser == Browser::Qq {
            assert_eq!(path, install.join("TodoList.crx"));
            assert!(fs::read(&path).unwrap().starts_with(b"Cr24"));
        } else if browser == Browser::Chrome {
            assert_eq!(path, install.join("TodoList.zip"));
            let mut zip = zip::ZipArchive::new(fs::File::open(&path).unwrap()).unwrap();
            assert_eq!(zip.len(), 14);
            for entry in fs::read_dir(&folder).unwrap() {
                let entry = entry.unwrap();
                let mut content = vec![];
                zip.by_name(entry.file_name().to_str().unwrap())
                    .unwrap()
                    .read_to_end(&mut content)
                    .unwrap();
                assert_eq!(content, fs::read(entry.path()).unwrap());
            }
            assert!(!install.join("TodoList.crx").exists());
        } else {
            assert_eq!(path, folder);
            assert!(!install.join("TodoList.crx").exists());
        }
        let manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(folder.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest["version"], package::version());
        assert_eq!(manifest["icons"], manifest["action"]["default_icon"]);
        for size in [16u32, 32, 48, 128] {
            let file = manifest["icons"][size.to_string()].as_str().unwrap();
            let png = fs::read(folder.join(file)).unwrap();
            assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
            assert_eq!(&png[16..20], &size.to_be_bytes());
            assert_eq!(&png[20..24], &size.to_be_bytes());
        }
        if browser == Browser::Chrome {
            assert_eq!(
                manifest["permissions"],
                serde_json::json!(["activeTab", "scripting", "alarms", "storage", "tabGroups"])
            );
            assert_eq!(
                manifest["optional_host_permissions"],
                serde_json::json!(["https://*/*"])
            );
            assert!(folder.join("browser-task.js").is_file());
            assert!(folder.join("browser-page.js").is_file());
        } else {
            assert_eq!(
                manifest["permissions"],
                serde_json::json!(["activeTab", "scripting", "alarms"])
            );
            assert!(manifest.get("optional_host_permissions").is_none());
            assert!(!folder.join("browser-task.js").exists());
        }
        assert_eq!(
            manifest["host_permissions"],
            serde_json::json!(["http://127.0.0.1/*"])
        );
        assert!(manifest.get("content_scripts").is_none());
        assert_eq!(
            fs::read_dir(&folder).unwrap().count(),
            if browser == Browser::Chrome { 14 } else { 11 }
        );
        assert!(folder.join("connection.js").is_file());
        assert!(!folder.join("signing.pk8").exists());
        let old = local.links[&browser].registration.clone();
        assert_eq!(path, local.prepare(browser).unwrap());
        assert_eq!(old.secret, local.links[&browser].registration.secret);
        assert!(local.links[&browser].version().is_none());
        assert!(
            !serde_json::to_string(&local.status())
                .unwrap()
                .contains(&old.secret)
        );
    }
    assert_ne!(
        local.links[&Browser::Edge].registration.id,
        local.links[&Browser::Chrome].registration.id
    );
    assert!(serde_json::from_str::<Browser>("\"../chrome\"").is_err());
    assert!(serde_json::from_str::<Target>("\"https://example.org\"").is_err());
}

fn signed_request(config: &Registration, timestamp: u128) -> String {
    let path = format!("/presence/1.0.0/{timestamp}");
    let key = hmac::Key::new(hmac::HMAC_SHA256, &STANDARD.decode(&config.secret).unwrap());
    let proof: String = hmac::sign(&key, path.as_bytes())
        .as_ref()
        .iter()
        .map(|n| format!("{n:02x}"))
        .collect();
    format!(
        "POST {path}/{proof} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: chrome-extension://{}\r\nContent-Length: 0\r\n\r\n",
        config.port, config.id
    )
}

fn accepted(port: u16, request: &str) -> bool {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut reply = String::new();
    stream.read_to_string(&mut reply).unwrap();
    reply.starts_with("HTTP/1.1 204 ")
}

#[test]
fn only_fresh_local_verified_receipts_count_and_disconnect_rotates_secret() {
    let dir = Sandbox::create();
    let mut local = Local::restore(dir.0.clone());
    let browser = Browser::Chrome;
    local.prepare(browser).unwrap();
    let config = local.links[&browser].registration.clone();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis();
    let valid = signed_request(&config, now);
    for bad in [
        valid.replace("chrome-extension://", "https://"),
        valid.replace("127.0.0.1", "example.org"),
        valid.replace("1.0.0/", "2.0.0/"),
        valid.replace("POST ", "GET "),
        valid.replace("Length: 0", "Length: 1"),
        signed_request(&config, now - 60_000),
    ] {
        assert!(!accepted(config.port, &bad));
        assert!(local.links[&browser].version().is_none());
    }
    assert!(accepted(config.port, &valid));
    assert!(!accepted(config.port, &valid));
    assert_eq!(local.links[&browser].version().as_deref(), Some("1.0.0"));
    local.disconnect(browser).unwrap();
    assert!(!local.status().browsers[0].prepared);
    assert!(Local::restore(dir.0.clone()).links.is_empty());
    local.prepare(browser).unwrap();
    let new = &local.links[&browser].registration;
    assert_ne!(config.secret, new.secret);
    assert_eq!(config.id, new.id);
    assert!(!accepted(
        new.port,
        &valid.replace(&format!(":{}", config.port), &format!(":{}", new.port))
    ));
}

#[test]
fn restart_recovers_without_claiming_online_and_busy_port_is_revocable() {
    let dir = Sandbox::create();
    let mut local = Local::restore(dir.0.clone());
    local.prepare(Browser::Edge).unwrap();
    let port = local.links[&Browser::Edge].registration.port;
    let mut busy = Local::restore(dir.0.clone());
    assert!(busy.status().browsers[1].recovery_failed);
    drop(local);
    let mut restored = Local::restore(dir.0.clone());
    for _ in 0..50 {
        if restored.links.contains_key(&Browser::Edge) {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
        restored = Local::restore(dir.0.clone());
    }
    let link = &restored.links[&Browser::Edge];
    assert_eq!(link.registration.port, port);
    assert!(link.version().is_none());
    busy.disconnect(Browser::Edge).unwrap();
    assert!(!busy.status().browsers[1].prepared);
    assert!(!restored.active(Browser::Edge));
}

#[test]
fn missing_signing_identity_cannot_silently_break_a_live_pairing() {
    let dir = Sandbox::create();
    let mut local = Local::restore(dir.0.clone());
    let browser = Browser::Chrome;
    local.prepare(browser).unwrap();
    let path = package::install_dir(&local.home(browser)).join("TodoList/manifest.json");
    let original = fs::read(&path).unwrap();
    fs::remove_file(local.home(browser).join("signing.pk8")).unwrap();
    assert!(local.prepare(browser).is_err());
    assert_eq!(fs::read(path).unwrap(), original);
}

#[test]
fn upgrade_stages_files_without_changing_pairing_or_claiming_a_live_update() {
    let dir = Sandbox::create();
    let mut local = Local::restore(dir.0.clone());
    let browser = Browser::Chrome;
    let path = local.prepare(browser).unwrap();
    let folder = path.parent().unwrap().join("TodoList");
    let config = fs::read(folder.join("connection.json")).unwrap();
    let manifest = folder.join("manifest.json");
    let newer = br#"{"version":"1.10.0"}"#;
    fs::write(&manifest, newer).unwrap();
    assert!(local.prepare(browser).unwrap_err().contains("较新"));
    assert_eq!(fs::read(&manifest).unwrap(), newer);
    fs::write(&manifest, br#"{"version":"1.1.0"}"#).unwrap();
    assert_eq!(
        local.status().browsers[0].prepared_version.as_deref(),
        Some("1.1.0")
    );
    assert_eq!(local.prepare(browser).unwrap(), path);
    let status = local.status();
    assert_eq!(
        status.browsers[0].prepared_version.as_ref(),
        Some(&status.version)
    );
    assert!(status.browsers[0].connected_version.is_none());
    assert_eq!(fs::read(folder.join("connection.json")).unwrap(), config);
    let before = fs::read(&manifest).unwrap();
    let key = local.home(browser).join("signing.pk8");
    fs::write(&key, b"invalid").unwrap();
    assert!(local.prepare(browser).is_err());
    assert_eq!(fs::read(&manifest).unwrap(), before);
    assert_eq!(fs::read(folder.join("connection.json")).unwrap(), config);
}
