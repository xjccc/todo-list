//! A model can suggest an editable draft, but it cannot enable or run it.
use crate::{
    automation_plan::{Kind, Step, Trigger},
    storage::Result,
};
use serde::{Deserialize, Serialize};

pub const PROMPT: &str = concat!(
    "将用户的自动化意图整理成单个 JSON 草案。只输出 JSON，不执行操作。不要猜测链接、ID、人员、标签或凭据。缺少参数留空。",
    r#"格式 {"name":"催办","trigger":"due","offsetMinutes":-30,"steps":[{"kind":"draft","text":"{{待办.标题}}进度如何？","confirm":true}]}。"#,
    "trigger 仅 due 截止、followUp 跟进、complete 完成、manual 手动。offsetMinutes 负值提前，正值延后，绝对值不超过10080，后两种触发固定为0。",
    "步骤1到8个，每步 confirm 必须 true。draft 个人微信草稿、wecom 企微群通知、webhook 已配置回调、ai 生成文字，用 text。",
    "openUrl 用 url，fill 用 url、field 和 text。createWorkitem 用 projectId、typeId、assignee 和 text 标题。pipeline 用 pipelineId、repo、tag。",
    "text 可用 {{待办.标题}} {{待办.截止时间}} {{云效.状态}} {{云效.编号}} {{云效.标题}}，非首步还可用 {{上一步.结果}}。不输出凭据、脚本。"
);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft {
    name: String,
    trigger: Trigger,
    offset_minutes: i32,
    steps: Vec<Step>,
}

pub fn parse(raw: &str) -> Result<Draft> {
    let mut draft: Draft =
        serde_json::from_str(raw).map_err(|_| "AI 草案格式不正确，未修改操作")?;
    if draft.name.trim().is_empty()
        || draft.name.chars().count() > 80
        || draft.name.contains(char::is_control)
        || !(1..=8).contains(&draft.steps.len())
        || !(-10080..=10080).contains(&draft.offset_minutes)
        || (matches!(draft.trigger, Trigger::Manual | Trigger::Complete)
            && draft.offset_minutes != 0)
    {
        return Err("AI 草案缺少有效的操作名称、步骤或触发时间".into());
    }
    for step in &mut draft.steps {
        step.confirm = true;
        if matches!(step.kind, Kind::OpenUrl | Kind::Pipeline | Kind::Finish) {
            step.text.clear();
        }
        if step.kind != Kind::Fill {
            step.field.clear();
        }
        if !matches!(step.kind, Kind::OpenUrl | Kind::Fill) {
            step.url.clear();
        }
        if step.text.chars().count() > 2000 || step.text.contains('\0') {
            return Err("AI 草案正文无效或超过 2000 字".into());
        }
        // Identity, destination and release parameters are entered by the user.
        // Even with a well-formed response, never bind an AI-selected destination.
        step.project_id.clear();
        step.type_id.clear();
        step.assignee.clear();
        step.pipeline_id.clear();
        step.repo.clear();
        step.tag.clear();
        if !step.url.is_empty() {
            crate::browser::validate_url(&step.url)?;
        }
        if !step.field.is_empty() {
            crate::browser::validate_field(&step.field)?;
        }
    }
    Ok(draft)
}

#[test]
fn ai_only_returns_unbound_confirmed_steps() {
    let raw = r#"{"name":"发布","trigger":"due","offsetMinutes":0,"steps":[{"kind":"pipeline","confirm":false,"pipelineId":"12","tag":"prod","text":"{{云效.状态}}","field":"hidden"}]}"#;
    let draft = parse(raw).unwrap();
    assert!(draft.steps[0].confirm);
    assert!(draft.steps[0].text.is_empty() && draft.steps[0].field.is_empty());
    assert!(draft.steps[0].pipeline_id.is_empty() && draft.steps[0].tag.is_empty());
    assert!(parse(&raw.replace("pipeline\"", "execute\"")).is_err());
    assert!(parse(&raw.replace("false", "false,\"enabled\":true")).is_err());
}
