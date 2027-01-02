//! Built-in automation capabilities. The model can only propose the typed
//! operations advertised for this installation, never supply executable code.
use crate::{
    automation_plan::{Kind, Step},
    storage::{Result, Store},
};
use serde::{Deserialize, Serialize};

pub(crate) const SETTING: &str = "automationPlugins";
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plugins {
    pub desktop: bool,
    pub session: bool,
    pub feishu: bool,
}

impl Default for Plugins {
    fn default() -> Self {
        Self {
            desktop: true,
            session: false,
            feishu: false,
        }
    }
}

impl Plugins {
    pub fn read(store: &Store) -> Result<Self> {
        store.setting(SETTING)
    }

    pub fn require_desktop(self) -> Result<()> {
        if self.desktop {
            Ok(())
        } else {
            Err("桌面操作插件已停用".into())
        }
    }

    pub fn check(self, steps: &[Step]) -> Result<()> {
        for step in steps {
            match step.kind {
                kind if kind.is_desktop() => self.require_desktop()?,
                Kind::Session if !self.session => return Err("新建会话插件已停用".into()),
                kind if !self.feishu
                    && (kind.is_feishu_edit()
                        || matches!(kind, Kind::FeishuTable | Kind::FeishuDocument)) =>
                {
                    return Err("飞书表格插件已停用".into());
                }
                _ => {}
            }
        }
        Ok(())
    }
}
