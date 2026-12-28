//! Definitions shared by the editor, durable queue and worker.
use crate::{
    browser, integrations,
    storage::{Result, Task},
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Trigger {
    Due,
    FollowUp,
    Complete,
    Manual,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Draft,
    OpenUrl,
    AppCheck,
    AppClick,
    AppFill,
    AppCheckOn,
    AppCheckOff,
    AppExpand,
    AppCollapse,
    Fill,
    Wecom,
    Webhook,
    Ai,
    CreateWorkitem,
    Pipeline,
    Finish,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub kind: Kind,
    #[serde(default = "require_confirmation")]
    pub confirm: bool,
    #[serde(default)]
    pub app: String,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub field: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub type_id: String,
    #[serde(default)]
    pub assignee: String,
    #[serde(default)]
    pub pipeline_id: String,
    #[serde(default)]
    pub repo: String,
    #[serde(default)]
    pub tag: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    pub task_id: String,
    pub name: String,
    pub enabled: bool,
    pub trigger: Trigger,
    pub offset_minutes: i32,
    pub workitem_id: String,
    pub require_status: String,
    pub steps: Vec<Step>,
}

fn require_confirmation() -> bool {
    true
}

impl Kind {
    pub fn is_desktop_state(self) -> bool {
        matches!(
            self,
            Self::AppCheckOn | Self::AppCheckOff | Self::AppExpand | Self::AppCollapse
        )
    }

    pub fn is_desktop(self) -> bool {
        self.is_desktop_state() || matches!(self, Self::AppCheck | Self::AppClick | Self::AppFill)
    }

    pub fn uses_text(self) -> bool {
        if self.is_desktop() {
            return self == Self::AppFill;
        }
        !matches!(self, Self::OpenUrl | Self::Pipeline | Self::Finish)
    }

    pub fn connection(self) -> Option<&'static str> {
        match self {
            Self::Wecom => Some("wecom"),
            Self::Webhook => Some("webhook"),
            Self::CreateWorkitem => Some("createWorkitem"),
            Self::Pipeline => Some("pipeline"),
            _ => None,
        }
    }
    pub fn required_confirmation(self) -> bool {
        self.is_desktop()
            || matches!(
                self,
                Self::CreateWorkitem | Self::Pipeline | Self::Fill | Self::Ai
            )
    }
}

fn check_text(text: &str) -> Result<()> {
    if text.trim().is_empty() || text.chars().count() > 2000 || text.contains('\0') {
        return Err("操作正文需为 1 至 2000 个字符".into());
    }
    Ok(())
}

impl Rule {
    pub fn connected(&self) -> bool {
        !self.workitem_id.is_empty() || self.steps.iter().any(|s| s.kind.connection().is_some())
    }
    pub fn validate(&self) -> Result<()> {
        if self.name.trim().is_empty()
            || self.name.chars().count() > 80
            || self.name.contains(char::is_control)
            || !(1..=8).contains(&self.steps.len())
            || self.require_status.chars().count() > 128
            || !(-10080..=10080).contains(&self.offset_minutes)
            || (matches!(self.trigger, Trigger::Complete | Trigger::Manual)
                && self.offset_minutes != 0)
            || (self.task_id.is_empty() && self.enabled)
        {
            return Err("请核对操作名称、步骤、绑定任务及触发时间".into());
        }
        if !self.workitem_id.is_empty() {
            integrations::check_id(&self.workitem_id)?;
        } else if !self.require_status.is_empty() {
            return Err("状态条件需要关联云效工作项".into());
        }
        let mut can_read_item = !self.workitem_id.is_empty();
        for (i, step) in self.steps.iter().enumerate() {
            if step.kind == Kind::Finish
                && (i + 1 != self.steps.len()
                    || self.require_status.trim().is_empty()
                    || self.trigger == Trigger::Complete)
            {
                return Err("完成待办必须是最后一步，需明确云效状态且不能用完成触发".into());
            }
            step.validate()
                .map_err(|e| format!("第 {} 步：{e}", i + 1))?;
            expand(&step.text, |key| match key {
                "待办.标题" | "待办.截止时间" => Ok(""),
                "云效.状态" | "云效.编号" | "云效.标题" if can_read_item => Ok(""),
                "上一步.结果" if i > 0 => Ok(""),
                _ => Err("无效的变量，请检查关联工作项及步骤顺序".into()),
            })?;
            can_read_item |= step.kind == Kind::CreateWorkitem;
        }
        Ok(())
    }
}

fn valid_label(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.chars().count() <= limit
        && !value.contains("{{")
        && !value.chars().any(|c| {
            c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

impl Step {
    pub fn validate_app(app: &str) -> Result<()> {
        if !valid_label(app, 128) || app.starts_with('-') {
            return Err("请填写当前运行的应用名称，最多 128 字".into());
        }
        Ok(())
    }

    pub fn validate_target(target: &str) -> Result<()> {
        if !valid_label(target, 160) {
            return Err("请填写控件名称，最多 160 字".into());
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<()> {
        if self.kind.required_confirmation() && !self.confirm {
            return Err("此操作必须逐次确认".into());
        }
        if !self.kind.is_desktop() && (!self.app.is_empty() || !self.target.is_empty()) {
            return Err("仅应用操作可设置应用和控件".into());
        }
        let extra_fields = [
            &self.field,
            &self.project_id,
            &self.type_id,
            &self.assignee,
            &self.pipeline_id,
            &self.tag,
        ];
        if self.text.len() > 8000
            || self.url.len() > 4096
            || self.repo.len() > 4096
            || extra_fields.iter().any(|v| v.len() > 512)
        {
            return Err("参数长度超限".into());
        }
        match self.kind {
            kind if kind.is_desktop() => {
                Self::validate_app(&self.app)?;
                Self::validate_target(&self.target)?;
                if kind.is_desktop_state()
                    && (!self.url.is_empty()
                        || !self.repo.is_empty()
                        || extra_fields.iter().any(|v| !v.is_empty()))
                {
                    return Err("设置控件状态只需指定应用和控件".into());
                }
                if kind.uses_text() {
                    check_text(&self.text)?;
                } else if !self.text.is_empty() {
                    return Err("此控件操作无需正文".into());
                }
                Ok(())
            }
            Kind::Finish => Ok(()),
            Kind::OpenUrl => browser::validate_url(&self.url),
            Kind::Fill => {
                browser::validate_url(&self.url)?;
                browser::validate_field(&self.field)?;
                check_text(&self.text)
            }
            Kind::CreateWorkitem => {
                for id in [&self.project_id, &self.type_id, &self.assignee] {
                    integrations::check_id(id)?;
                }
                check_text(&self.text)
            }
            Kind::Pipeline => {
                integrations::check_pipeline(&self.pipeline_id, &self.repo, &self.tag)
            }
            _ => check_text(&self.text),
        }
    }
    pub fn render(
        &self,
        task: &Task,
        item: Option<&integrations::Item>,
        previous: &str,
    ) -> Result<String> {
        if !self.kind.uses_text() {
            return Ok(String::new());
        }
        let deadline = match (&task.due_date, &task.due_time) {
            (Some(day), Some(clock)) => format!("{day} {clock}"),
            (Some(day), None) => day.clone(),
            _ => "无截止时间".into(),
        };
        let text = expand(&self.text, |key| match key {
            "待办.标题" => Ok(&task.title),
            "待办.截止时间" => Ok(&deadline),
            "上一步.结果" => Ok(previous),
            "云效.状态" => item
                .map(|v| v.status.as_str())
                .ok_or_else(|| "缺少工作项状态".into()),
            "云效.编号" => item
                .map(|v| v.number.as_str())
                .ok_or_else(|| "缺少工作项编号".into()),
            "云效.标题" => item
                .map(|v| v.title.as_str())
                .ok_or_else(|| "缺少工作项标题".into()),
            _ => Err("未知变量".into()),
        })?;
        check_text(&text)?;
        if self.kind == Kind::Wecom && text.len() > 2048 {
            return Err("企微群消息最多 2048 字节".into());
        }
        if self.kind == Kind::CreateWorkitem && text.chars().any(char::is_control) {
            return Err("工作项标题需为单行".into());
        }
        Ok(text)
    }
    pub fn describe(&self, text: &str) -> String {
        match self.kind {
            Kind::Finish => "按云效状态完成本地待办，重复待办将按原规则生成下一期".into(),
            Kind::AppCheck => "检查控件是否存在，未找到则停止".into(),
            Kind::AppClick => "点击控件，可能立即触发应用内操作".into(),
            Kind::AppCheckOn => "勾选控件，已勾选时不重复操作".into(),
            Kind::AppCheckOff => "取消勾选，未勾选时不重复操作".into(),
            Kind::AppExpand => "展开控件，已展开时不重复操作".into(),
            Kind::AppCollapse => "收起控件，已收起时不重复操作".into(),
            Kind::AppFill => format!("默认后台替换，应用可能自动保存\n{text}"),
            Kind::Draft => format!("生成个人微信草稿，需自行发送\n{text}"),
            Kind::OpenUrl => format!("用 Chrome 打开 {}", self.url),
            Kind::Fill => format!(
                "准备 Chrome 预填内容，需粘贴到扩展\n{} · {}\n{text}",
                self.url, self.field
            ),
            Kind::Wecom => format!("发送至已配置的企微群\n{text}"),
            Kind::Webhook => format!("POST 至已配置的 Webhook\n{text}"),
            Kind::Ai => format!("发送到 AI，可能收费\n{text}"),
            Kind::CreateWorkitem => format!(
                "创建云效工作项 · 项目 {} · 类型 {} · 负责人 {}\n{text}",
                self.project_id, self.type_id, self.assignee
            ),
            Kind::Pipeline => format!(
                "运行云效流水线 {}\n{} · 标签 {}",
                self.pipeline_id, self.repo, self.tag
            ),
        }
    }
}

// A returned value is data. Never expand another expression embedded in it.
fn expand<'a>(mut template: &str, resolve: impl Fn(&str) -> Result<&'a str>) -> Result<String> {
    let mut rendered = String::new();
    while let Some((prefix, rest)) = template.split_once("{{") {
        let (key, tail) = rest.split_once("}}").ok_or("模板变量缺少结束标记")?;
        rendered.push_str(prefix);
        rendered.push_str(resolve(key)?);
        if rendered.len() > 8000 {
            return Err("替换变量后的内容过长".into());
        }
        template = tail;
    }
    rendered.push_str(template);
    Ok(rendered)
}

#[test]
fn state_actions_are_confirmed_and_bound_only_to_the_named_control() {
    use serde_json::json;
    for (kind, action) in [
        (Kind::AppCheckOn, "勾选"),
        (Kind::AppCheckOff, "取消勾选"),
        (Kind::AppExpand, "展开"),
        (Kind::AppCollapse, "收起"),
    ] {
        assert!(kind.is_desktop() && kind.is_desktop_state() && kind.required_confirmation());
        assert!(!kind.uses_text() && kind.connection().is_none());
        let raw = json!({"kind":kind,"app":"看板","target":"#filter"});
        let step: Step = serde_json::from_value(raw.clone()).unwrap();
        assert!(step.confirm && step.validate().is_ok());
        assert!(step.describe("").starts_with(action));
        for (key, value) in [
            ("confirm", json!(false)),
            ("app", json!("")),
            ("target", json!("")),
            ("target", json!("{{待办.标题}}")),
            ("text", json!("ignored")),
            ("url", json!("https://example.org")),
            ("repo", json!("ignored")),
            ("pipelineId", json!("1")),
        ] {
            let mut invalid = raw.clone();
            invalid[key] = value;
            assert!(
                serde_json::from_value::<Step>(invalid)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
        let mut coordinates = raw;
        coordinates["x"] = json!(32);
        assert!(serde_json::from_value::<Step>(coordinates).is_err());
    }
    for legacy in [Kind::AppCheck, Kind::AppClick, Kind::AppFill] {
        assert!(legacy.is_desktop() && !legacy.is_desktop_state());
        assert_eq!(legacy.uses_text(), legacy == Kind::AppFill);
    }
}
