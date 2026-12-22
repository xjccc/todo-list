//! Stable public release contract. This module never imports private keys.
use base64::{Engine, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use url::Url;

pub const MANIFEST_URL: &str =
    "https://github.com/xjccc/todo-list/releases/latest/download/latest.json";
const RELEASE_ROOT: &str = "https://github.com/xjccc/todo-list/releases/download";
pub const MAX_MANIFEST: usize = 128 * 1024;
pub const MAX_PACKAGE: usize = 256 * 1024 * 1024;
const PLATFORMS: [(&str, &str); 4] = [
    ("darwin-aarch64", "macos-universal-notarized.app.tar.gz"),
    ("darwin-x86_64", "macos-universal-notarized.app.tar.gz"),
    ("windows-x86_64-nsis", "windows-x64-signed-setup.exe"),
    ("windows-x86_64-msi", "windows-x64-signed.msi"),
];

pub type ContractResult<T> = Result<T, String>;
fn decode_text(value: &str) -> ContractResult<String> {
    if value.is_empty() || value.len() > 16 * 1024 {
        return Err("签名资料缺失或格式无效".into());
    }
    let bytes = STANDARD
        .decode(value.trim())
        .map_err(|_| "签名资料格式无效")?;
    String::from_utf8(bytes).map_err(|_| "签名资料格式无效".into())
}
pub fn valid_key(key: &str) -> bool {
    decode_text(key)
        .ok()
        .and_then(|value| PublicKey::decode(&value).ok())
        .is_some()
}
pub fn stable_version(value: &str) -> ContractResult<Version> {
    let version = Version::parse(value).map_err(|_| "更新版本格式无效")?;
    if !version.pre.is_empty() || !version.build.is_empty() || version.to_string() != value {
        return Err("仅支持正式稳定版本".into());
    }
    Ok(version)
}
pub fn supported_platform(os: &str, arch: &str, bundle: &str) -> Option<&'static str> {
    match (os, arch, bundle) {
        ("macos", "aarch64", "app") => Some("darwin-aarch64"),
        ("macos", "x86_64", "app") => Some("darwin-x86_64"),
        ("windows", "x86_64", "nsis") => Some("windows-x86_64-nsis"),
        ("windows", "x86_64", "msi") => Some("windows-x86_64-msi"),
        _ => None,
    }
}
pub fn expected_url(version: &str, platform: &str) -> ContractResult<String> {
    stable_version(version)?;
    let suffix = PLATFORMS
        .iter()
        .find(|(name, _)| *name == platform)
        .ok_or("不支持当前安装包平台")?
        .1;
    Ok(format!(
        "{RELEASE_ROOT}/v{version}/todo-list-{version}-{suffix}"
    ))
}
pub fn trusted_transport(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
            )
        )
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Platform {
    pub url: String,
    pub signature: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub version: String,
    pub notes: String,
    pub pub_date: String,
    pub platforms: BTreeMap<String, Platform>,
}
impl Manifest {
    pub fn read(bytes: &[u8], current: &str) -> ContractResult<Option<Self>> {
        if bytes.len() > MAX_MANIFEST {
            return Err("更新清单过大".into());
        }
        let manifest: Self = serde_json::from_slice(bytes).map_err(|_| "更新清单格式无效")?;
        let announced = stable_version(&manifest.version)?;
        let installed = stable_version(current)?;
        if manifest.notes.trim().is_empty()
            || manifest.notes.chars().count() > 4000
            || manifest.pub_date.len() > 32
            || time::OffsetDateTime::parse(
                &manifest.pub_date,
                &time::format_description::well_known::Rfc3339,
            )
            .is_err()
        {
            return Err("更新说明或发布日期无效".into());
        }
        if manifest.platforms.len() != PLATFORMS.len() {
            return Err("更新平台清单不完整".into());
        }
        for (name, _) in PLATFORMS {
            let entry = manifest.platforms.get(name).ok_or("更新平台清单不完整")?;
            if entry.url != expected_url(&manifest.version, name)? {
                return Err("更新包地址、版本或平台不匹配".into());
            }
            let decoded = decode_text(&entry.signature)?;
            Signature::decode(&decoded).map_err(|_| "更新签名格式无效")?;
        }
        if manifest.platforms["darwin-aarch64"].signature
            != manifest.platforms["darwin-x86_64"].signature
        {
            return Err("Mac 通用更新包签名不一致".into());
        }
        if announced < installed {
            return Err("发行清单版本低于当前版本，不允许降级".into());
        }
        if announced == installed {
            return Ok(None);
        }
        Ok(Some(manifest))
    }
}
// Independent release-time verification in addition to Tauri updater's own
// Update::verify and Update::install checks. Verify the global signature before
// trusting the signed version comment.
pub fn verify_package(
    key: &str,
    signature: &str,
    version: &str,
    bytes: &[u8],
) -> ContractResult<()> {
    stable_version(version)?;
    if bytes.is_empty() || bytes.len() > MAX_PACKAGE {
        return Err("更新包为空或超出安全大小".into());
    }
    let public = PublicKey::decode(&decode_text(key)?).map_err(|_| "更新公钥无效")?;
    let sig = Signature::decode(&decode_text(signature)?).map_err(|_| "更新签名格式无效")?;
    public
        .verify(bytes, &sig, true)
        .map_err(|_| "更新包签名不匹配")?;
    let signed = sig
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("version:"))
        .ok_or("更新签名缺少绑定版本")?;
    if signed != version {
        return Err("签名绑定版本与更新版本不一致".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    // Public upstream verifier test vector, never a runtime trust root.
    const TEST_PUBLIC: &str = "untrusted comment: minisign public key: A49EF4746FA6E6D7\nRWTX5qZvdPSepDGWg2bz8n6ArQnBMwgQK1geVosorcbLzcunD+KJ+cYe";
    const TEST_SIGNATURE: &str = "untrusted comment: signature from tauri secret key\nRUTX5qZvdPSepPF2zsjvP/L/TQtBLRnWRvaq+4omK1UEugtQp/USrGiI1v762sDy3id3aor7bRC9ETyeot6lMHHrWoZ5hjUM1Qc=\ntrusted comment: timestamp:1791649051\tfile:payload\tversion:2.0.0\nDDq2CLOEl5cQmC2eJRHlnZPVViOZsu1CjpPKQoei4A/XBfkDqGO0B+QMrcrHgEQ5qV3mne75tdFWhJpqUXh9AA==";
    #[test]
    fn authentic_signature_and_manifest_contract() {
        let key = STANDARD.encode(TEST_PUBLIC);
        let signature = STANDARD.encode(TEST_SIGNATURE);
        assert!(valid_key(&key));
        assert!(verify_package(&key, &signature, "2.0.0", b"test").is_ok());
        assert!(verify_package(&key, &signature, "2.0.1", b"test").is_err());
        assert!(verify_package(&key, &signature, "2.0.0", b"altered").is_err());
        let mut manifest = Manifest {
            version: "2.0.0".into(),
            notes: "fixture".into(),
            pub_date: "2026-12-22T00:00:00Z".into(),
            platforms: PLATFORMS
                .iter()
                .map(|(name, _)| {
                    (
                        name.to_string(),
                        Platform {
                            url: expected_url("2.0.0", name).unwrap(),
                            signature: signature.clone(),
                        },
                    )
                })
                .collect(),
        };
        let data = serde_json::to_vec(&manifest).unwrap();
        assert!(Manifest::read(&data, "1.0.0").unwrap().is_some());
        assert!(Manifest::read(&data, "2.0.0").unwrap().is_none());
        assert!(Manifest::read(&data, "3.0.0").is_err());
        manifest.pub_date = "not-a-date".into();
        assert!(Manifest::read(&serde_json::to_vec(&manifest).unwrap(), "1.0.0").is_err());
    }
    #[test]
    fn versions_platforms_transport() {
        assert!(stable_version("0.1.0").is_ok());
        for bad in ["v0.1.0", "0.1.0-rc.1", "0.1.0+other", "0.01.0", "1.0"] {
            assert!(stable_version(bad).is_err());
        }
        assert_eq!(
            supported_platform("windows", "x86_64", "msi"),
            Some("windows-x86_64-msi")
        );
        assert_eq!(
            supported_platform("windows", "x86_64", "nsis"),
            Some("windows-x86_64-nsis")
        );
        assert_eq!(supported_platform("linux", "x86_64", "app"), None);
        assert_eq!(supported_platform("windows", "x86_64", "other"), None);
        assert!(
            expected_url("0.2.0", "windows-x86_64-msi")
                .unwrap()
                .ends_with("todo-list-0.2.0-windows-x64-signed.msi")
        );
        assert!(trusted_transport(
            &Url::parse("https://release-assets.githubusercontent.com/some?token=ephemeral")
                .unwrap()
        ));
        for bad in [
            "http://github.com",
            "https://fake.github.com",
            "https://user@github.com",
            "https://github.com:444",
            "https://evil.example",
        ] {
            assert!(!trusted_transport(&Url::parse(bad).unwrap()));
        }
    }
    #[test]
    fn malformed_signature_and_manifest_fail_closed() {
        assert!(!valid_key(""));
        assert!(!valid_key("not-a-key"));
        assert!(verify_package("not-a-key", "bad", "0.2.0", b"fixture").is_err());
        assert!(Manifest::read(b"{}", "0.1.0").is_err());
        assert!(Manifest::read(br#"{"version":"0.2.0","platforms":{},"notes":"fixture","pub_date":"2026-12-22T00:00:00Z"}"#,"0.1.0").is_err());
    }
}
