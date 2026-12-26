//! Pure registration policy; native system registration is injected so failure
//! and rollback semantics are testable without taking over a real hotkey.
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct ShortcutConfig {
    pub enabled: bool,
    pub key: String,
}
impl Default for ShortcutConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            key: "Space".into(),
        }
    }
}

pub fn allowed_key(key: &str) -> bool {
    key == "Space"
        || matches!(key, "F6" | "F7" | "F8" | "F9" | "F10" | "F11" | "F12")
        || (key.len() == 1 && key != "Q" && key.as_bytes()[0].is_ascii_uppercase())
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum ShortcutKind {
    #[default]
    QuickEntry,
    Cycle,
}

impl ShortcutKind {
    pub fn setting(self) -> &'static str {
        match self {
            Self::QuickEntry => "quick_entry_shortcut",
            Self::Cycle => "window_cycle_shortcut",
        }
    }
    pub fn accelerator(self, key: &str) -> String {
        match self {
            Self::QuickEntry => format!("CommandOrControl+Shift+{key}"),
            Self::Cycle => format!("CommandOrControl+Alt+{key}"),
        }
    }
    pub fn default_config(self) -> ShortcutConfig {
        match self {
            Self::QuickEntry => ShortcutConfig::default(),
            Self::Cycle => ShortcutConfig {
                enabled: false,
                key: "S".into(),
            },
        }
    }
    pub fn accepts(self, config: &ShortcutConfig) -> bool {
        allowed_key(&config.key)
            || (self == Self::Cycle && !config.enabled && config.key.is_empty())
    }
}

pub trait Registration {
    fn register(&mut self, key: &str) -> Result<(), String>;
    fn unregister(&mut self, key: &str) -> Result<(), String>;
}

#[derive(Default)]
pub struct ShortcutPolicy {
    kind: ShortcutKind,
    pub config: ShortcutConfig,
    pub active: Option<String>,
    registered: BTreeSet<String>,
    pub warning: Option<String>,
}
impl ShortcutPolicy {
    pub fn new(kind: ShortcutKind) -> Self {
        Self {
            kind,
            config: kind.default_config(),
            ..Default::default()
        }
    }
    fn register(&mut self, backend: &mut impl Registration, key: &str) -> Result<(), String> {
        if !self.registered.contains(key) {
            backend.register(key)?;
            self.registered.insert(key.into());
        }
        Ok(())
    }
    fn unregister(&mut self, backend: &mut impl Registration, key: &str) -> Result<(), String> {
        if self.registered.contains(key) {
            backend.unregister(key)?;
            self.registered.remove(key);
        }
        Ok(())
    }
    fn restore_prior(&mut self, backend: &mut impl Registration, prior: Option<&str>) -> bool {
        let mut restored = true;
        if let Some(key) = prior {
            restored = self.register(backend, key).is_ok();
        }
        for key in self.registered.clone() {
            if prior != Some(key.as_str()) && self.unregister(backend, &key).is_err() {
                restored = false;
            }
        }
        self.active = prior
            .filter(|key| self.registered.contains(*key))
            .map(str::to_owned);
        restored
    }

    /// Acquire the new key first; an occupied key cannot silently erase the
    /// previous preference. Only a successful OS transition plus DB write
    /// promotes the desired configuration.
    pub fn change(
        &mut self,
        desired: ShortcutConfig,
        backend: &mut impl Registration,
        persist: impl FnOnce(&ShortcutConfig) -> Result<(), String>,
    ) -> Result<(), String> {
        if !self.kind.accepts(&desired) {
            return Err("快捷键不支持此按键；保留系统组合键".into());
        }
        let previous = self.active.clone();
        let target = desired.enabled.then(|| desired.key.clone());
        let result = (|| {
            if let Some(key) = &target {
                self.register(backend, key)?;
            }
            for key in self.registered.clone() {
                if target.as_deref() != Some(key.as_str()) {
                    self.unregister(backend, &key)?;
                }
            }
            persist(&desired)?;
            Ok::<(), String>(())
        })();
        if let Err(error) = result {
            if !self.restore_prior(backend, previous.as_deref()) {
                self.warning = Some("快捷键回滚未完整确认。仅已确认的绑定可触发，请重新打开设置或退出重启释放注册。".into());
                return Err(format!(
                    "{error}；{}",
                    self.warning.as_deref().unwrap_or_default()
                ));
            }
            self.warning = Some(error.clone());
            return Err(error);
        }
        self.config = desired;
        self.active = target;
        self.warning = None;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Default)]
    struct Mock {
        held: BTreeSet<String>,
        conflict: Option<String>,
        fail_remove: Option<String>,
        registers: usize,
    }
    impl Registration for Mock {
        fn register(&mut self, key: &str) -> Result<(), String> {
            if self.conflict.as_deref() == Some(key) {
                return Err("系统登记失败或键已占用".into());
            }
            self.registers += 1;
            assert!(self.held.insert(key.into()), "重复登记");
            Ok(())
        }
        fn unregister(&mut self, key: &str) -> Result<(), String> {
            if self.fail_remove.as_deref() == Some(key) {
                return Err("注销失败".into());
            }
            assert!(self.held.remove(key));
            Ok(())
        }
    }
    fn config(key: &str, enabled: bool) -> ShortcutConfig {
        ShortcutConfig {
            enabled,
            key: key.into(),
        }
    }
    #[test]
    fn only_explicit_enable_and_repeat_not_registered_again() {
        let (mut policy, mut backend) = (ShortcutPolicy::default(), Mock::default());
        policy
            .change(config("Space", false), &mut backend, |_| Ok(()))
            .unwrap();
        assert_eq!(backend.registers, 0);
        policy
            .change(config("Space", true), &mut backend, |_| Ok(()))
            .unwrap();
        policy
            .change(config("Space", true), &mut backend, |_| Ok(()))
            .unwrap();
        assert_eq!(backend.registers, 1);
        policy
            .change(config("A", true), &mut backend, |_| Ok(()))
            .unwrap();
        assert_eq!(backend.held, BTreeSet::from(["A".to_owned()]));
        policy
            .change(config("A", false), &mut backend, |_| Ok(()))
            .unwrap();
        assert!(backend.held.is_empty());
        assert!(policy.active.is_none());
    }
    #[test]
    fn conflict_and_persistence_failure_restore_prior() {
        let (mut policy, mut backend) = (ShortcutPolicy::default(), Mock::default());
        policy
            .change(config("Space", true), &mut backend, |_| Ok(()))
            .unwrap();
        backend.conflict = Some("A".into());
        assert!(
            policy
                .change(config("A", true), &mut backend, |_| panic!(
                    "conflict can't persist"
                ))
                .is_err()
        );
        assert_eq!(policy.active.as_deref(), Some("Space"));
        assert_eq!(policy.config, config("Space", true));
        backend.conflict = None;
        assert!(
            policy
                .change(config("F8", true), &mut backend, |_| Err("写入失败".into()))
                .is_err()
        );
        assert_eq!(backend.held, BTreeSet::from(["Space".to_owned()]));
        assert_eq!(policy.active.as_deref(), Some("Space"));
    }
    #[test]
    fn unregister_failure_preserves_old_and_releases_new() {
        let (mut policy, mut backend) = (ShortcutPolicy::default(), Mock::default());
        policy
            .change(config("Space", true), &mut backend, |_| Ok(()))
            .unwrap();
        backend.fail_remove = Some("Space".into());
        assert!(
            policy
                .change(config("F8", true), &mut backend, |_| panic!(
                    "not persisted"
                ))
                .is_err()
        );
        assert_eq!(backend.held, BTreeSet::from(["Space".to_owned()]));
        assert_eq!(policy.active.as_deref(), Some("Space"));
    }
    #[test]
    fn cycle_shortcut_defaults_to_local_and_rolls_back_conflicts() {
        let mut cycle = ShortcutPolicy::new(ShortcutKind::Cycle);
        let mut backend = Mock::default();
        assert_eq!(cycle.config, config("S", false));
        assert_ne!(
            ShortcutKind::Cycle.setting(),
            ShortcutKind::QuickEntry.setting()
        );
        assert_eq!(
            ShortcutKind::Cycle.accelerator("S"),
            "CommandOrControl+Alt+S"
        );
        cycle
            .change(config("K", false), &mut backend, |_| Ok(()))
            .unwrap();
        assert_eq!(backend.registers, 0);
        cycle
            .change(config("K", true), &mut backend, |_| Ok(()))
            .unwrap();
        backend.conflict = Some("S".into());
        assert!(
            cycle
                .change(config("S", true), &mut backend, |_| panic!())
                .is_err()
        );
        assert_eq!(cycle.active.as_deref(), Some("K"));
        assert!(
            cycle
                .change(config("", true), &mut backend, |_| panic!())
                .is_err()
        );
        cycle
            .change(config("", false), &mut backend, |_| Ok(()))
            .unwrap();
        assert!(backend.held.is_empty());
        assert!(!ShortcutKind::QuickEntry.accepts(&config("", false)));
    }

    #[test]
    fn arbitrary_system_chords_not_allowed() {
        for key in [
            "Cmd+Space",
            "Win+Space",
            "Tab",
            "Q",
            "Esc",
            "3",
            "Ctrl+Alt+Delete",
            "q",
            "",
        ] {
            assert!(!allowed_key(key), "{key}");
        }
        assert_eq!(
            ShortcutKind::QuickEntry.accelerator("Space"),
            "CommandOrControl+Shift+Space"
        );
    }
}
