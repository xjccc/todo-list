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
const MAC_PLATFORMS: [(&str, &str); 2] = [
    ("darwin-aarch64", "macos-universal-notarized.app.tar.gz"),
    ("darwin-x86_64", "macos-universal-notarized.app.tar.gz"),
];
const PLATFORMS: [(&str, &str); 4] = [
    MAC_PLATFORMS[0],
    MAC_PLATFORMS[1],
    ("windows-x86_64-nsis", "windows-x64-signed-setup.exe"),
    ("windows-x86_64-msi", "windows-x64-signed.msi"),
];
const UNSIGNED_PLATFORMS: [(&str, &str); 4] = [
    MAC_PLATFORMS[0],
    MAC_PLATFORMS[1],
    ("windows-x86_64-nsis", "windows-x64-unsigned-setup.exe"),
    ("windows-x86_64-msi", "windows-x64-unsigned.msi"),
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
#[cfg(test)]
fn expected_url(version: &str, platform: &str) -> ContractResult<String> {
    stable_version(version)?;
    let suffix = PLATFORMS
        .iter()
        .find(|(name, _)| *name == platform)
        .ok_or("不支持当前安装包平台")?
        .1;
    Ok(release_url(version, suffix))
}
fn release_url(version: &str, suffix: &str) -> String {
    format!("{RELEASE_ROOT}/v{version}/todo-list-{version}-{suffix}")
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
pub enum ManifestAvailability {
    NoPlatform,
    Current,
    Available(Manifest),
}
impl Manifest {
    pub fn read(
        bytes: &[u8],
        current: &str,
        platform: &str,
    ) -> ContractResult<ManifestAvailability> {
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
        // A stable release may contain the Mac universal package alone, or
        // both platforms with one consistent Windows Authenticode policy.
        // Both full layouts still require cryptographic updater signatures.
        let required_platforms: &[(&str, &str)] = match manifest.platforms.len() {
            count if count == MAC_PLATFORMS.len() => &MAC_PLATFORMS,
            count if count == PLATFORMS.len() => &PLATFORMS,
            _ => return Err("更新平台清单不完整".into()),
        };
        if required_platforms
            .iter()
            .any(|(name, _)| !manifest.platforms.contains_key(*name))
        {
            return Err("更新平台清单不完整".into());
        }
        let layout_matches = |layout: &[(&str, &str)]| {
            layout.iter().all(|&(name, suffix)| {
                manifest
                    .platforms
                    .get(name)
                    .is_some_and(|entry| entry.url == release_url(&manifest.version, suffix))
            })
        };
        if !layout_matches(required_platforms)
            && (required_platforms.len() != UNSIGNED_PLATFORMS.len()
                || !layout_matches(&UNSIGNED_PLATFORMS))
        {
            return Err("更新包地址、版本或平台不匹配".into());
        }
        for &(name, _) in required_platforms {
            let entry = manifest.platforms.get(name).ok_or("更新平台清单不完整")?;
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
        if !PLATFORMS.iter().any(|(name, _)| *name == platform) {
            return Err("不支持当前安装包平台".into());
        }
        if !manifest.platforms.contains_key(platform) {
            return Ok(ManifestAvailability::NoPlatform);
        }
        if announced == installed {
            return Ok(ManifestAvailability::Current);
        }
        Ok(ManifestAvailability::Available(manifest))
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
    fn fixture_manifest(platforms: &[(&str, &str)]) -> Manifest {
        let signature = STANDARD.encode(TEST_SIGNATURE);
        Manifest {
            version: "2.0.0".into(),
            notes: "fixture".into(),
            pub_date: "2026-12-22T00:00:00Z".into(),
            platforms: platforms
                .iter()
                .map(|(name, suffix)| {
                    (
                        name.to_string(),
                        Platform {
                            url: release_url("2.0.0", suffix),
                            signature: signature.clone(),
                        },
                    )
                })
                .collect(),
        }
    }
    fn read_for(
        manifest: &Manifest,
        current: &str,
        platform: &str,
    ) -> ContractResult<ManifestAvailability> {
        Manifest::read(&serde_json::to_vec(manifest).unwrap(), current, platform)
    }
    #[test]
    fn authentic_signature_and_manifest_contract() {
        let key = STANDARD.encode(TEST_PUBLIC);
        let signature = STANDARD.encode(TEST_SIGNATURE);
        assert!(valid_key(&key));
        assert!(verify_package(&key, &signature, "2.0.0", b"test").is_ok());
        assert!(verify_package(&key, &signature, "2.0.1", b"test").is_err());
        assert!(verify_package(&key, &signature, "2.0.0", b"altered").is_err());
        let mut manifest = fixture_manifest(&PLATFORMS);
        for (platform, _) in PLATFORMS {
            assert!(matches!(
                read_for(&manifest, "1.0.0", platform),
                Ok(ManifestAvailability::Available(_))
            ));
            assert!(matches!(
                read_for(&manifest, "2.0.0", platform),
                Ok(ManifestAvailability::Current)
            ));
            assert!(read_for(&manifest, "3.0.0", platform).is_err());
        }
        manifest.pub_date = "not-a-date".into();
        assert!(read_for(&manifest, "1.0.0", "darwin-x86_64").is_err());
    }
    #[test]
    fn full_unsigned_manifest_retains_updater_signature_requirements() {
        let manifest = fixture_manifest(&UNSIGNED_PLATFORMS);
        for (platform, suffix) in UNSIGNED_PLATFORMS {
            match read_for(&manifest, "1.0.0", platform).unwrap() {
                ManifestAvailability::Available(offer) => {
                    assert_eq!(offer.platforms[platform].url, release_url("2.0.0", suffix))
                }
                _ => panic!("platform must receive its exact update"),
            }
            assert!(matches!(
                read_for(&manifest, "2.0.0", platform),
                Ok(ManifestAvailability::Current)
            ));
            assert!(read_for(&manifest, "3.0.0", platform).is_err());
        }
        let mut tampered = manifest.clone();
        tampered
            .platforms
            .get_mut("windows-x86_64-msi")
            .unwrap()
            .signature = "bad".into();
        assert!(read_for(&tampered, "1.0.0", "windows-x86_64-msi").is_err());
        assert!(read_for(&tampered, "1.0.0", "darwin-aarch64").is_err());
    }
    #[test]
    fn full_manifest_cannot_mix_windows_authenticode_modes() {
        for (base, alternate) in [
            (&PLATFORMS, &UNSIGNED_PLATFORMS),
            (&UNSIGNED_PLATFORMS, &PLATFORMS),
        ] {
            for &(platform, suffix) in &alternate[2..] {
                let mut manifest = fixture_manifest(base);
                manifest.platforms.get_mut(platform).unwrap().url = release_url("2.0.0", suffix);
                for target in ["darwin-aarch64", "windows-x86_64-msi"] {
                    assert!(read_for(&manifest, "1.0.0", target).is_err());
                    assert!(read_for(&manifest, "2.0.0", target).is_err());
                }
            }
        }
    }
    #[test]
    fn full_unsigned_manifest_rejects_unapproved_urls_and_aliases() {
        let valid_url = release_url("2.0.0", "windows-x64-unsigned.msi");
        for invalid in [
            release_url("2.0.1", "windows-x64-unsigned.msi"),
            release_url("2.0.0", "windows-x64-unsigned-setup.exe"),
            valid_url.replace("github.com", "other.example"),
            format!("{valid_url}?download=1"),
            release_url("2.0.0", "windows-x64-unverified.msi"),
        ] {
            let mut manifest = fixture_manifest(&UNSIGNED_PLATFORMS);
            manifest
                .platforms
                .get_mut("windows-x86_64-msi")
                .unwrap()
                .url = invalid;
            assert!(read_for(&manifest, "1.0.0", "windows-x86_64-msi").is_err());
        }
        let mut manifest = fixture_manifest(&UNSIGNED_PLATFORMS);
        let removed = manifest.platforms.remove("windows-x86_64-msi").unwrap();
        assert!(read_for(&manifest, "1.0.0", "darwin-aarch64").is_err());
        manifest.platforms.insert("unknown".into(), removed);
        assert!(read_for(&manifest, "1.0.0", "darwin-aarch64").is_err());
    }
    #[test]
    fn mac_only_manifest_offers_both_architectures_but_never_windows() {
        let manifest = fixture_manifest(&MAC_PLATFORMS);
        for (platform, _) in MAC_PLATFORMS {
            match read_for(&manifest, "1.0.0", platform).unwrap() {
                ManifestAvailability::Available(offer) => {
                    assert_eq!(offer.version, "2.0.0");
                    assert_eq!(
                        offer.platforms[platform].url,
                        expected_url("2.0.0", platform).unwrap()
                    );
                }
                _ => panic!("Mac must receive its exact universal update"),
            }
            assert!(matches!(
                read_for(&manifest, "2.0.0", platform),
                Ok(ManifestAvailability::Current)
            ));
        }
        for platform in ["windows-x86_64-nsis", "windows-x86_64-msi"] {
            for installed in ["1.0.0", "2.0.0"] {
                assert!(matches!(
                    read_for(&manifest, installed, platform),
                    Ok(ManifestAvailability::NoPlatform)
                ));
            }
            assert!(read_for(&manifest, "3.0.0", platform).is_err());
        }
        assert!(read_for(&manifest, "1.0.0", "linux-x86_64").is_err());
    }
    #[test]
    fn partial_mixed_and_unknown_platform_sets_fail_closed() {
        // Neither a single Mac alias nor a Windows-only/mixed subset is a
        // supported stable release.
        for platforms in [
            &PLATFORMS[..1],
            &PLATFORMS[2..],
            &PLATFORMS[1..3],
            &PLATFORMS[..3],
        ] {
            let manifest = fixture_manifest(platforms);
            assert!(read_for(&manifest, "1.0.0", "darwin-aarch64").is_err());
            assert!(read_for(&manifest, "2.0.0", "windows-x86_64-nsis").is_err());
        }
        for platforms in [&MAC_PLATFORMS[..], &PLATFORMS[..]] {
            let mut manifest = fixture_manifest(platforms);
            manifest.platforms.insert(
                "unknown".into(),
                manifest.platforms.get("darwin-x86_64").unwrap().clone(),
            );
            assert!(read_for(&manifest, "1.0.0", "darwin-aarch64").is_err());
            // A constant count must not disguise the missing required alias.
            manifest.platforms.remove("darwin-x86_64");
            assert!(read_for(&manifest, "1.0.0", "darwin-aarch64").is_err());
        }
    }
    #[test]
    fn mac_only_manifest_still_requires_matching_urls_and_signatures() {
        let mut tampered = fixture_manifest(&MAC_PLATFORMS);
        tampered.platforms.get_mut("darwin-aarch64").unwrap().url =
            expected_url("2.0.1", "darwin-aarch64").unwrap();
        assert!(read_for(&tampered, "1.0.0", "darwin-aarch64").is_err());
        let mut tampered = fixture_manifest(&MAC_PLATFORMS);
        tampered
            .platforms
            .get_mut("darwin-aarch64")
            .unwrap()
            .signature = "bad".into();
        assert!(read_for(&tampered, "1.0.0", "windows-x86_64-msi").is_err());
        let mut tampered = fixture_manifest(&MAC_PLATFORMS);
        let alternate = STANDARD.encode(TEST_SIGNATURE.replace("version:2.0.0", "version:2.0.1"));
        assert!(Signature::decode(&decode_text(&alternate).unwrap()).is_ok());
        tampered
            .platforms
            .get_mut("darwin-aarch64")
            .unwrap()
            .signature = alternate;
        assert!(read_for(&tampered, "2.0.0", "windows-x86_64-nsis").is_err());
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
        assert!(Manifest::read(b"{}", "0.1.0", "darwin-x86_64").is_err());
        assert!(Manifest::read(br#"{"version":"0.2.0","platforms":{},"notes":"fixture","pub_date":"2026-12-22T00:00:00Z"}"#,"0.1.0", "darwin-x86_64").is_err());
    }
}
