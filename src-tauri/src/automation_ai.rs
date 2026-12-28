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
    "已打开的应用支持 appCheck（仅检查控件是否存在）、appClick（点击）、appFill（填写）。",
    "用户明确要求改变控件状态时，用 appCheckOn（勾选）、appCheckOff（取消勾选）、appExpand（展开）、appCollapse（收起）。",
    "达到目标状态就不再触发。禁止用点击代替状态操作，也不要把检查指令改成写入。意图不明时不要猜测目标状态。",
    "每个应用步骤都要填写 app 应用名和 target 控件名称或 #标识，仅 appFill 还需要 text。保留精确名称，缺失的名称留空供选择，禁止坐标、按键或命令。",
    r#"例如在应用中填入待办标题再保存可用 [{"kind":"appFill","app":"笔记","target":"正文","text":"{{待办.标题}}","confirm":true},{"kind":"appClick","app":"笔记","target":"保存","confirm":true}]。"#,
    "openUrl 用 url，fill 用 url、field 和 text。createWorkitem 用 projectId、typeId、assignee 和 text 标题。pipeline 用 pipelineId、repo、tag。",
    "text 可用 {{待办.标题}} {{待办.截止时间}} {{云效.状态}} {{云效.编号}} {{云效.标题}}，非首步还可用 {{上一步.结果}}。不输出凭据、脚本。"
);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft {
    pub name: String,
    pub trigger: Trigger,
    #[serde(default)]
    pub offset_minutes: i32,
    pub steps: Vec<Step>,
}

pub fn parse(raw: &str) -> Result<Draft> {
    let raw = crate::assistant_contract::generated_json_body(raw)?;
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
        if !step.kind.uses_text() {
            step.text.clear();
        }
        if step.kind.is_desktop() {
            if !step.app.is_empty() {
                Step::validate_app(&step.app)?;
            }
            if !step.target.is_empty() {
                Step::validate_target(&step.target)?;
            }
        } else {
            step.app.clear();
            step.target.clear();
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
        // The model cannot choose cloud credentials, assignees or release targets.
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

#[test]
fn compatible_model_can_draft_desktop_steps_but_cannot_execute_them() {
    let result = r#"{"name":"汇总","trigger":"manual","steps":[
      {"kind":"appFill","app":"My Notes","target":"Body","text":"{{待办.标题}}","confirm":false},
      {"kind":"appClick","app":"My Notes","target":"Save","text":"hidden"},
      {"kind":"appCheck","app":"My Notes","target":"Saved"}
    ]}"#;
    let fenced = format!("```json\n{result}\n```");
    let draft = parse(&fenced).unwrap();
    assert_eq!(draft.steps.len(), 3);
    assert_eq!(draft.steps[0].app, "My Notes");
    assert_eq!(draft.steps[1].target, "Save");
    assert!(draft.steps[1].text.is_empty());
    assert!(
        draft
            .steps
            .iter()
            .all(|s| s.confirm && s.validate().is_ok())
    );
    assert!(parse(&result.replace("Body", "Body\\nOther")).is_err());
    assert!(parse(&result.replace("My Notes", "--help")).is_err());
    assert!(parse(&result.replace("appClick", "shell")).is_err());
    assert!(parse(&format!("{fenced} extra")).is_err());
    let missing = parse(&result.replace("My Notes", "")).unwrap();
    assert!(missing.steps[0].validate().is_err());
}

#[test]
fn state_drafts_only_keep_an_explicit_goal_and_its_target() {
    for (name, kind) in [
        ("appCheckOn", Kind::AppCheckOn),
        ("appCheckOff", Kind::AppCheckOff),
        ("appExpand", Kind::AppExpand),
        ("appCollapse", Kind::AppCollapse),
    ] {
        let raw = serde_json::json!({"name":"筛选","trigger":"manual","steps":[{
            "kind":name,"app":"任务","target":"#filter","confirm":false,
            "text":"hidden","url":"https://example.org","field":"hidden","pipelineId":"12"
        }]})
        .to_string();
        let step = parse(&raw).unwrap().steps.remove(0);
        assert_eq!(step.kind, kind);
        assert_eq!(step.target, "#filter");
        assert!(step.confirm && step.text.is_empty() && step.validate().is_ok());
        assert!(parse(&raw.replace(name, "appToggle")).is_err());
        assert!(parse(&raw.replace(name, "appPress")).is_err());
    }
}
