#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[tauri::command]
fn sqlite_version() -> &'static str {
    rusqlite::version()
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![sqlite_version])
        .run(tauri::generate_context!())
        .expect("无法启动待办清单");
}
