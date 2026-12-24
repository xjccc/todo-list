use serde::Serialize;
use tauri::WebviewWindow;

/// Report which supported native material the platform accepted. This is
/// deliberately not a promise that the OS currently draws visible translucency.
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WindowMaterial {
    Opaque,
    LiquidGlass,
    Vibrancy,
    Mica,
}

/// Native material is negotiated separately for each window. A successful
/// main-window material must not imply a successful quick-entry material.
pub struct QuickMaterial(pub WindowMaterial);
pub struct ReminderMaterial(pub WindowMaterial);

#[cfg(target_os = "macos")]
pub fn apply(window: &WebviewWindow) -> WindowMaterial {
    use window_vibrancy::{
        Error, LiquidGlassOptions, NSGlassEffectViewStyle, NSVisualEffectMaterial,
        apply_liquid_glass, apply_vibrancy, clear_liquid_glass,
    };
    let radius = if window.label() == "quick-entry" {
        22.0
    } else {
        16.0
    };
    let options = LiquidGlassOptions::new(NSGlassEffectViewStyle::Clear)
        .radius(radius)
        .opaque(false)
        .interactive(false);
    match apply_liquid_glass(window, options) {
        Ok(()) => WindowMaterial::LiquidGlass,
        // NSGlassEffectView needs macOS 26. Older supported systems use
        // the platform's established NSVisualEffectView material instead.
        Err(Error::UnsupportedPlatformVersion(_)) => {
            match apply_vibrancy(window, NSVisualEffectMaterial::Sidebar, None, Some(radius)) {
                Ok(()) => WindowMaterial::Vibrancy,
                Err(error) => {
                    eprintln!("窗口材质不可用：{error}");
                    WindowMaterial::Opaque
                }
            }
        }
        Err(error) => {
            let _ = clear_liquid_glass(window);
            eprintln!("窗口玻璃材质不可用：{error}");
            WindowMaterial::Opaque
        }
    }
}

#[cfg(target_os = "windows")]
pub fn apply(window: &WebviewWindow) -> WindowMaterial {
    match window_vibrancy::apply_mica(window, None) {
        Ok(()) => WindowMaterial::Mica,
        Err(error) => {
            eprintln!("窗口 Mica 材质不可用：{error}");
            WindowMaterial::Opaque
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn apply(_window: &WebviewWindow) -> WindowMaterial {
    WindowMaterial::Opaque
}
