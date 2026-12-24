#[path = "../src/update_contract.rs"]
mod update_contract;
use std::{fs, path::PathBuf};

// Runs only after explicit release package verification/stage, with public key (not private).
// Normal CI uses no key and never calls this test.
#[test]
#[ignore = "requires updater-signed release artifacts and pinned public key"]
fn verified_release_artifacts() {
    let key = std::env::var("DESKTOP_UPDATER_PUBLIC_KEY").expect("public verification key missing");
    assert!(
        update_contract::valid_key(&key),
        "configured public key invalid"
    );
    let path = PathBuf::from(
        std::env::var_os("TODO_SIGNED_PACKAGE_DIR").expect("package directory missing"),
    );
    let v = env!("CARGO_PKG_VERSION");
    let suffixes = match std::env::consts::OS {
        "macos" => vec!["macos-universal-notarized.app.tar.gz"],
        "windows" => match std::env::var("WINDOWS_SIGNING_MODE").as_deref() {
            Ok("signed") => vec!["windows-x64-signed-setup.exe", "windows-x64-signed.msi"],
            Ok("unsigned") => vec!["windows-x64-unsigned-setup.exe", "windows-x64-unsigned.msi"],
            _ => panic!("Expected explicit Windows Authenticode release mode"),
        },
        _ => panic!("No release package platform"),
    };
    for suffix in suffixes {
        let name = format!("todo-list-{v}-{suffix}");
        let bytes = fs::read(path.join(&name)).expect("updater artifact missing");
        let signature = fs::read_to_string(path.join(format!("{name}.sig")))
            .expect("updater signature missing");
        update_contract::verify_package(key.trim(), signature.trim(), v, &bytes)
            .expect("artifact signing key or signed version mismatch");
    }
}
