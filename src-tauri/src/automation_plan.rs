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
    pub confirm: bool,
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

impl Kind {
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
        matches!(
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

impl Step {
    fn validate(&self) -> Result<()> {
        if self.kind.required_confirmation() && !self.confirm {
            return Err("此操作必须逐次确认".into());
        }
        if self.text.len() > 8000
            || self.url.len() > 4096
            || self.repo.len() > 4096
            || [
                &self.field,
                &self.project_id,
                &self.type_id,
                &self.assignee,
                &self.pipeline_id,
                &self.tag,
            ]
            .iter()
            .any(|v| v.len() > 512)
        {
            return Err("参数长度超限".into());
        }
        match self.kind {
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
        if matches!(self.kind, Kind::OpenUrl | Kind::Pipeline | Kind::Finish) {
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
