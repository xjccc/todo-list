//! A click-through overlay. Only the validated visual parameters cross into
//! this webview. The normal reminder window owns acknowledgement.
use crate::{
    Database,
    assistant_contract::{EffectSpec, parse_effect},
    reminders,
    storage::Result,
};
use serde::{Deserialize, Serialize};
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Clone, Serialize)]
pub struct Show {
    id: u64,
    spec: EffectSpec,
}

struct Active {
    show: Show,
    occurrence: Option<String>,
    wind: bool,
    hit: bool,
}

#[derive(Default)]
struct State {
    generation: u64,
    active: Option<Active>,
}

#[derive(Default)]
pub struct Playback(Mutex<State>);

fn screen(window: &WebviewWindow) -> Result<tauri::Monitor> {
    let primary = window.primary_monitor().ok().flatten();
    let pointed = window.cursor_position().ok().and_then(|point| {
        // On macOS Tao returns cursor coordinates in primary-screen pixels,
        // but looks up displays in global points.
        #[cfg(target_os = "macos")]
        let point = point.to_logical::<f64>(primary.as_ref()?.scale_factor());
        window.monitor_from_point(point.x, point.y).ok().flatten()
    });
    pointed.or(primary).ok_or_else(|| "无法定位提醒屏幕".into())
}

// Leave the middle of the screen clear for the impact. Keep the card on
// the same display, inside its usable area even with a side-mounted Dock.
pub fn position_card(window: &WebviewWindow) -> Result<()> {
    let monitor = screen(window)?;
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let card = window
        .outer_size()
        .map_err(|_| "无法读取提醒卡片尺寸")?
        .to_logical::<f64>(window.scale_factor().map_err(|_| "无法读取屏幕缩放")?);
    let top_left = area.position.to_logical::<f64>(scale);
    let size = area.size.to_logical::<f64>(scale);
    let point = tauri::LogicalPosition::new(
        top_left.x + (size.width - card.width - 20.0).max(0.0),
        top_left.y + (size.height - card.height - 20.0).max(0.0),
    );
    #[cfg(not(target_os = "macos"))]
    let point = point.to_physical::<i32>(scale);
    window
        .set_position(point)
        .map_err(|_| "无法定位提醒卡片".into())
}

fn cover(window: &WebviewWindow, monitor: &tauri::Monitor) -> tauri::Result<()> {
    window.set_ignore_cursor_events(true)?;
    #[cfg(target_os = "macos")]
    {
        let scale = monitor.scale_factor();
        window.set_size(monitor.size().to_logical::<f64>(scale))?;
        window.set_position(monitor.position().to_logical::<f64>(scale))?;
    }
    #[cfg(not(target_os = "macos"))]
    {
        window.set_position(*monitor.position())?;
        window.set_size(*monitor.size())?;
    }
    window.show()
}

fn play(app: &AppHandle, spec: EffectSpec, occurrence: Option<String>) -> Result<()> {
    let window = app.get_webview_window("effect").ok_or("全屏提醒不可用")?;
    let monitor = screen(&window)?;
    let playback = app.state::<Playback>();
    let id = {
        let mut state = playback.0.lock().map_err(|_| "无法启动动效")?;
        if occurrence.is_none()
            && state
                .active
                .as_ref()
                .is_some_and(|a| a.occurrence.is_some())
        {
            return Err("到期提醒正在播放，请稍后预览".into());
        }
        state.generation += 1;
        let id = state.generation;
        state.active = Some(Active {
            show: Show {
                id,
                spec: spec.clone(),
            },
            occurrence,
            wind: false,
            hit: false,
        });
        id
    };
    // A native timeout also closes the overlay if the webview stops painting.
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs_f64(spec.duration() + 1.0)).await;
        let owner = handle.clone();
        let _ = handle.run_on_main_thread(move || finish(&owner, id));
    });
    if cover(&window, &monitor)
        .and_then(|_| window.emit_to("effect", "effect-changed", ()))
        .is_err()
    {
        finish(app, id);
        return Err("不能显示全屏动效".into());
    }
    Ok(())
}

fn screen_spec(text: &str) -> Result<EffectSpec> {
    if text.len() > 4096 {
        return Err("动效配置过长".into());
    }
    parse_effect(text).map_err(|_| "全屏动效参数无效".into())
}

#[tauri::command]
pub fn preview_effect(app: AppHandle, spec: String) -> Result<()> {
    play(&app, screen_spec(&spec)?, None)
}

#[tauri::command]
pub fn play_due_effect(app: AppHandle, spec: String, occurrence: String) -> Result<()> {
    let spec = screen_spec(&spec)?;
    let valid = app.state::<Database>().with(|store| {
        Ok(reminders::current(store, &store.local_minute()?)?
            .is_some_and(|event| event.occurrence == occurrence))
    })?;
    if valid {
        play(&app, spec, Some(occurrence))?;
    }
    Ok(())
}

#[tauri::command]
pub fn effect_current(playback: tauri::State<Playback>) -> Result<Option<Show>> {
    Ok(playback
        .0
        .lock()
        .map_err(|_| "动效读取失败")?
        .active
        .as_ref()
        .map(|a| a.show.clone()))
}

fn finish(app: &AppHandle, id: u64) {
    let playback = app.state::<Playback>();
    let Ok(mut state) = playback.0.lock() else {
        return;
    };
    if state.active.as_ref().is_none_or(|a| a.show.id != id) {
        return;
    }
    state.active = None;
    drop(state);
    if let Some(window) = app.get_webview_window("effect") {
        let _ = window.hide();
        let _ = window.emit_to("effect", "effect-changed", ());
    }
}

pub fn cancel_due(app: &AppHandle, occurrence: &str) {
    let id = app.state::<Playback>().0.lock().ok().and_then(|s| {
        let active = s.active.as_ref()?;
        (active.occurrence.as_deref() == Some(occurrence)).then_some(active.show.id)
    });
    if let Some(id) = id {
        let owner = app.clone();
        let _ = app.run_on_main_thread(move || finish(&owner, id));
    }
}

#[tauri::command]
pub fn effect_finished(app: AppHandle, id: u64) {
    finish(&app, id);
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Cue {
    Wind,
    Hit,
}

impl Active {
    fn take_sound(&mut self, id: u64, cue: Cue) -> Option<&'static str> {
        if id != self.show.id || self.hit {
            return None;
        }
        match cue {
            Cue::Wind if self.show.spec.name() == "slap" && !self.wind => {
                self.wind = true;
                Some("Blow")
            }
            Cue::Wind => None,
            Cue::Hit => {
                self.hit = true;
                Some(match self.show.spec.name() {
                    "slap" => "Pop",
                    "bomb" => "Poof",
                    "ring" | "scene" => "Glass",
                    "confetti" => "Tink",
                    _ => return None,
                })
            }
        }
    }
}

#[tauri::command]
pub fn effect_cue(playback: tauri::State<Playback>, id: u64, cue: Cue) -> Result<()> {
    let sound = playback
        .0
        .lock()
        .map_err(|_| "提示音不可用")?
        .active
        .as_mut()
        .and_then(|a| a.take_sound(id, cue));
    if let Some(name) = sound {
        play_system_sound(name)?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn system_sound(name: &str) -> Result<objc2::rc::Retained<objc2_app_kit::NSSound>> {
    use objc2::AnyThread;
    use objc2_app_kit::NSSound;
    use objc2_foundation::NSString;

    let named = |name| NSSound::soundNamed(&NSString::from_str(name));
    let (sound, volume) = match name {
        // This short Dock effect is optional and stays on the user's Mac.
        "Poof" => {
            const POOF: &str = "/System/Library/Components/CoreAudio.component/Contents/SharedSupport/SystemSounds/dock/poof item off dock.aif";
            let burst = NSSound::initWithContentsOfFile_byReference(
                NSSound::alloc(),
                &NSString::from_str(POOF),
                false,
            );
            (burst.or_else(|| named("Pop")), 0.3)
        }
        "Blow" => (named(name), 0.32),
        _ => (named(name), 0.65),
    };
    let sound = sound.ok_or("找不到系统提示音")?;
    sound.setVolume(volume);
    Ok(sound)
}

#[cfg(target_os = "macos")]
fn play_system_sound(name: &str) -> Result<()> {
    let sound = system_sound(name)?;
    sound.stop();
    if sound.play() {
        Ok(())
    } else {
        Err("无法播放系统提示音".into())
    }
}

#[cfg(target_os = "windows")]
fn play_system_sound(name: &str) -> Result<()> {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn MessageBeep(kind: u32) -> i32;
    }
    // Windows uses its configured system notification sound for impact.
    if name != "Blow" {
        // SAFETY: MB_OK is zero, and MessageBeep takes no pointers.
        if unsafe { MessageBeep(0) } == 0 {
            return Err("无法播放系统提示音".into());
        }
    }
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn play_system_sound(_: &str) -> Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn active(effect: &str) -> Active {
        let spec = parse_effect(&format!(
            r#"{{"effect":"{effect}","palette":"gold","duration":2,"count":56}}"#
        ))
        .unwrap();
        Active {
            show: Show { id: 42, spec },
            occurrence: None,
            wind: false,
            hit: false,
        }
    }

    #[test]
    fn cues_are_bound_to_the_live_playback_and_only_fire_once() {
        let mut palm = active("slap");
        assert_eq!(palm.take_sound(41, Cue::Hit), None);
        assert_eq!(palm.take_sound(42, Cue::Wind), Some("Blow"));
        assert_eq!(palm.take_sound(42, Cue::Wind), None);
        assert_eq!(palm.take_sound(42, Cue::Hit), Some("Pop"));
        assert_eq!(palm.take_sound(42, Cue::Hit), None);
        assert_eq!(palm.take_sound(42, Cue::Wind), None);
        for name in ["bomb", "confetti", "ring"] {
            let mut playback = active(name);
            assert!(playback.take_sound(42, Cue::Wind).is_none());
            assert!(playback.take_sound(42, Cue::Hit).is_some());
            assert!(playback.take_sound(42, Cue::Hit).is_none());
        }
    }

    #[test]
    fn generated_scene_uses_the_same_screen_contract_and_one_cue() {
        let example = crate::assistant_contract::EFFECT_SYSTEM
            .lines()
            .nth(1)
            .unwrap();
        let spec = screen_spec(example).unwrap();
        assert_eq!(spec.duration(), 4.0);
        let mut playback = active("ring");
        playback.show.spec = spec;
        assert_eq!(playback.take_sound(42, Cue::Wind), None);
        assert_eq!(playback.take_sound(42, Cue::Hit), Some("Glass"));
        assert_eq!(playback.take_sound(42, Cue::Hit), None);
    }

    #[test]
    fn no_task_or_deadline_in_overlay_payload() {
        let json = serde_json::to_value(active("slap").show).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"id":42,"spec":{"effect":"slap","duration":2.0,"count":56,"palette":"gold"}})
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn system_alerts_are_installed() {
        for name in ["Blow", "Pop", "Tink", "Glass"] {
            assert!(system_sound(name).is_ok(), "{name}");
        }
        let cue = active("bomb").take_sound(42, Cue::Hit).unwrap();
        assert_eq!(cue, "Poof");
        let burst = system_sound(cue).unwrap();
        assert!((0.0..=0.3).contains(&burst.volume()));
    }
}
