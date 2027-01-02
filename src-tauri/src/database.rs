//! Serialize local data operations and freeze the exact database during installation.
use crate::{
    storage::{Result, Store},
    update_contract::stable_version,
};
use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Default)]
struct Slot {
    store: Option<Store>,
    installing: bool,
}
// The worker can recheck cancellation between blocking calls. Every clone
// shares the same connection, installation lock and temporary approvals.
#[derive(Clone)]
pub struct Database {
    path: PathBuf,
    slot: Arc<Mutex<Slot>>,
}
impl Database {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            slot: Arc::default(),
        }
    }
    fn open<'a>(&self, slot: &'a mut Slot) -> Result<&'a mut Store> {
        if slot.store.is_none() {
            if let Some(parent) = self.path.parent() {
                fs::create_dir_all(parent).map_err(|_| "无法打开本机数据目录")?;
            }
            slot.store = Some(Store::open(&self.path)?);
        }
        slot.store.as_mut().ok_or_else(|| "数据库暂时不可用".into())
    }
    pub fn with<T>(&self, operation: impl FnOnce(&mut Store) -> Result<T>) -> Result<T> {
        let mut slot = self.slot.lock().map_err(|_| "数据库暂时不可用")?;
        if slot.installing {
            return Err("正在安装更新，暂不允许更改本机数据".into());
        }
        operation(self.open(&mut slot)?)
    }
    pub fn prepare_upgrade(&self, current: &str, target: &str) -> Result<UpgradeLease<'_>> {
        let installed = stable_version(current)?;
        let next = stable_version(target)?;
        if next <= installed {
            return Err("拒绝非更高版本的更新".into());
        }
        let parent = self.path.parent().ok_or("无法确定本机数据目录")?;
        let directory = parent.join("pre-update-backups");
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "本机时间无效")?
            .as_nanos();
        let filename = format!(
            "pre-update-v{current}-to-v{target}-{time}-{}.sqlite3",
            std::process::id()
        );
        let path = directory.join(&filename);
        let mut slot = self.slot.lock().map_err(|_| "数据库暂时不可用")?;
        if slot.installing {
            return Err("已有更新安装中".into());
        }
        // Serialize behind any in-flight mutation; once the lock drops, the
        // installing flag still rejects all new task/settings/receipt writes.
        slot.installing = true;
        let backed = (|| {
            fs::create_dir_all(&directory).map_err(|_| "无法创建升级备份目录")?;
            self.open(&mut slot)?.verified_upgrade_backup(&path)
        })();
        match backed {
            Ok(()) => {
                // Close every handle to the source DB before handing off to installer.
                slot.store.take();
                Ok(UpgradeLease {
                    database: self,
                    filename,
                    keep_locked: false,
                })
            }
            Err(message) => {
                slot.installing = false;
                Err(message)
            }
        }
    }
    pub fn installing(&self) -> bool {
        self.slot.lock().map(|slot| slot.installing).unwrap_or(true)
    }
}
pub struct UpgradeLease<'a> {
    database: &'a Database,
    pub filename: String,
    keep_locked: bool,
}
impl UpgradeLease<'_> {
    pub fn keep_until_restart(mut self) {
        self.keep_locked = true;
    }
}
impl Drop for UpgradeLease<'_> {
    fn drop(&mut self) {
        if !self.keep_locked {
            if let Ok(mut slot) = self.database.slot.lock() {
                slot.installing = false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Mutation;
    #[test]
    fn upgrade_gate_validated_copy_and_failure_unlock() {
        let time = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("todo-upgrade-gate-{}-{time}", std::process::id()));
        let database = Database::new(root.join("tasks.sqlite3"));
        database
            .with(|s| {
                s.apply(
                    "one",
                    "2026-12-22",
                    &Mutation::Create {
                        id: "staged".into(),
                        title: "合成待办".into(),
                        due_date: Some("2026-12-23".into()),
                        due_time: Some("10:00".into()),
                    },
                )?;
                s.save_setting("fixture", &"local-only")
            })
            .unwrap();
        fs::write(root.join("pre-update-backups"), b"blocked").unwrap();
        assert!(database.prepare_upgrade("0.1.0", "0.2.0").is_err());
        assert!(!database.installing());
        assert_eq!(database.with(|s| s.tasks()).unwrap().len(), 1);
        fs::remove_file(root.join("pre-update-backups")).unwrap();
        let lease = database.prepare_upgrade("0.1.0", "0.2.0").unwrap();
        assert!(database.installing());
        assert!(
            database
                .with(|s| s.apply(
                    "two",
                    "2026-12-22",
                    &Mutation::Create {
                        id: "late".into(),
                        title: "不可写".into(),
                        due_date: None,
                        due_time: None,
                    }
                ))
                .is_err()
        );
        let backup = Store::open(&root.join("pre-update-backups").join(&lease.filename)).unwrap();
        let tasks = backup.tasks().unwrap();
        assert_eq!(tasks[0].id, "staged");
        assert_eq!(tasks[0].due_time.as_deref(), Some("10:00"));
        assert_eq!(backup.setting::<String>("fixture").unwrap(), "local-only");
        drop(backup);
        drop(lease);
        assert!(!database.installing());
        assert!(
            database
                .with(|s| s.apply(
                    "one",
                    "2026-12-22",
                    &Mutation::Create {
                        id: "staged".into(),
                        title: "合成待办".into(),
                        due_date: Some("2026-12-23".into()),
                        due_time: Some("10:00".into()),
                    }
                ))
                .is_ok()
        );
        drop(database);
        fs::remove_dir_all(root).unwrap();
    }
}
