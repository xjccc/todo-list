// Exercise the actual compiled Tauri context, not a mocked invoke handler.
use tauri::{Context, Wry, ipc::Origin};

#[test]
fn generated_acl_isolates_quick_entry_from_all_main_commands() {
    let mut context: Context<Wry> = tauri::generate_context!();
    let authority = context.runtime_authority_mut();
    let main: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
    let quick: serde_json::Value =
        serde_json::from_str(include_str!("../capabilities/quick-entry.json")).unwrap();
    let local = Origin::Local;
    let remote = Origin::Remote {
        url: "https://example.invalid/".parse().unwrap(),
    };

    for (capability, allowed_window, blocked_window) in [
        (&main, "main", "quick-entry"),
        (&quick, "quick-entry", "main"),
    ] {
        for permission in capability["permissions"].as_array().unwrap() {
            let permission = permission.as_str().unwrap();
            let command = if let Some(command) = permission.strip_prefix("allow-") {
                command.replace('-', "_")
            } else if let Some(event) = permission.strip_prefix("core:event:allow-") {
                format!("plugin:event|{event}")
            } else {
                panic!("Unexpected permission {permission}");
            };
            assert!(
                authority
                    .resolve_access(&command, allowed_window, allowed_window, &local)
                    .is_some(),
                "{command} should be allowed for {allowed_window}"
            );
            assert!(
                authority
                    .resolve_access(&command, blocked_window, blocked_window, &local)
                    .is_none(),
                "{command} should be denied for {blocked_window}"
            );
            assert!(
                authority
                    .resolve_access(&command, allowed_window, allowed_window, &remote)
                    .is_none(),
                "{command} should be denied for remote origin"
            );
        }
    }
    assert!(
        authority
            .resolve_access("plugin:event|emit", "quick-entry", "quick-entry", &local)
            .is_none()
    );
    assert!(
        authority
            .resolve_access("unknown_command", "quick-entry", "quick-entry", &local)
            .is_none()
    );
}
