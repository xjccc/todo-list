//! A model can suggest an editable draft, but it cannot enable or run it.
use crate::{
    automation_plan::{Kind, Step, Trigger},
    storage::Result,
};
use serde::{Deserialize, Serialize};

const BASE: &str = concat!(
    "将用户的自动化意图整理成单个 JSON 草案。只输出 JSON，不执行操作。不要猜测链接、ID、人员、标签或凭据。缺少参数留空。",
    r#"格式 {"name":"催办","trigger":"due","offsetMinutes":-30,"steps":[{"kind":"draft","text":"{{待办.标题}}进度如何？","confirm":true}]}。"#,
    "trigger 仅 due 截止、followUp 跟进、complete 完成、manual 手动。offsetMinutes 负值提前，正值延后，绝对值不超过10080，后两种触发固定为0。",
    "步骤1到8个，每步 confirm 必须 true。draft 个人微信草稿、wecom 企微群通知、webhook 已配置回调、ai 生成文字，用 text。",
);
const DESKTOP: &str = concat!(
    "已打开的应用支持 appCheck（仅检查控件是否存在）、appClick（点击）、appFill（填写）。",
    "用户明确要求改变控件状态时，用 appCheckOn（勾选）、appCheckOff（取消勾选）、appExpand（展开）、appCollapse（收起）。",
    "达到目标状态就不再触发。禁止用点击代替状态操作，也不要把检查指令改成写入。意图不明时不要猜测目标状态。",
    "均优先后台。控件操作使用 app 应用名和 target 完整控件名或 #标识，appFill 另用 text。不要以坐标代替名称。",
    "把口语动作转成对应操作，保留用户给出的应用名、控件名、#标识和正文。只有用户明确给出标识才用 #。不要把动作词和通用后缀当作控件名，不自行扩写按钮名称。本机将按可见控件核对候选。",
    "控件还可用 appFocus 聚焦、appWait 等待出现、appRead 读取普通输入框、appClear 清空、appScrollTo 滚动到、appToggle 明确反转一次。",
    "另需 text 的控件动作：appRequire 值相等才继续，不符跳过余下，appSelect 后台选择选项，appScroll 滚动如 down 3。",
    "仅在用户明确指定前台动作时使用 appForegroundClick、appForegroundDoubleClick 双击、appTripleClick、appRightClick、appHover、appMenuSelect 选菜单项(text)、appDrag 拖到同窗目标名(text)。",
    "应用动作只用 app，不用 target：appLaunch 启动已安装应用，appClose 退出应用，appFocusWindow 切窗口，appMinimize、appMaximize、appRestore、appScreenshot 窗口截图、appSurfaces 弹层。",
    "另需 text 参数：appMoveWindow 位置、appResizeWindow 尺寸、appMouseClick 坐标点击、appMouseMove 移鼠标均用整数对如 120,80。appMouseWheel 用 x,y,行数。禁止猜坐标。appPress 后台按键、appForegroundPress 前台按键仅允许常用导航和快捷键，如 tab、cmd+f、ctrl+s。",
    "本机步骤不用 app 和 target：appClipboardRead 仅检查长度、appClipboardSet 写剪贴板(text)、appClipboardClear、appDisplays、appDiagnostics、appNotificationCenter 打开通知中心、appNotifications 数量。",
    "appDismissAll 只用 app(指定来源的全部通知)，appDismiss 还要 target 通知标题，appNotificationAction 还要 text 按钮名称。不得自行添加截图、清除、读取、剪贴板、通知、退出或前台动作。",
    "桌面仅 appFill、appRequire、appClipboardSet 的 text 可含变量。appRead 原文只可用于 appFill、appRequire，或用户明确授权在新会话整理时传给 session。无法安全表达的请求返回空 steps，不能省略条件。",
    r#"例如在应用中填入待办标题再保存可用 [{"kind":"appFill","app":"笔记","target":"正文","text":"{{待办.标题}}","confirm":true},{"kind":"appClick","app":"笔记","target":"保存","confirm":true}]。"#,
);
const VARIABLES: &str = concat!(
    "openUrl 用 url，fill 用 url、field 和 text。createWorkitem 用 projectId、typeId、assignee 和 text 标题。pipeline 用 pipelineId、repo、tag。",
    "text 可用 {{待办.标题}} {{待办.截止时间}} {{云效.状态}} {{云效.编号}} {{云效.标题}}，非首步还可用 {{上一步.结果}}。不输出凭据、脚本。"
);

pub(crate) fn prompt(plugins: crate::plugins::Plugins) -> String {
    let mut instructions = String::from(BASE);
    instructions.push_str("以下是这台设备已启用的能力。仅使用列出的 kind，做不到时返回空 steps，禁止自行替换执行方式。");
    if plugins.desktop {
        instructions.push_str(DESKTOP);
    }
    if plugins.session {
        instructions.push_str("session 新建独立文字会话。app 必须是 provider 当前 AI 或用户指定的 codex 本机 Codex CLI，text 是整理要求。仅在用户明确要求按周汇总待办时设置 source 为 week，仅在用户给出标题关键词时填 field。业务任务、工作成果等描述不能当作字面关键词。否则省略 source 和 field。不要生成 sourceIds 或 material。target 可为用户给定的 YYYY-MM-DD 报告日期，默认取待办截止日或本次执行日。若明确要求处理上一步结果，在 text 中使用 {{上一步.结果}}。");
        if plugins.feishu {
            instructions.push_str(r#"feishuTable 仅紧跟 session。url 取用户给出的飞书 wiki 或 sheets 链接，app 填写定位标题或工作表名，target 是精确页面名，可用 {{周日}} 表示当周周日 YYYYMMDD。field 为两行，每行用 | 分隔，第一行列名，第二行分区名。周报可用 "项目名称|项目阶段|工作内容/计划|任务完成时间\n本周工作|下周计划"。表格内容由新会话生成，无需 text。明确要求通过 Chrome 填写时在 feishuTable 增加 "via":"chrome"，仅支持飞书 wiki。否则省略 via。模型只生成行，不要增加浏览器或桌面点击步骤。"#);
        }
    }
    instructions.push_str(VARIABLES);
    instructions
}

pub(crate) fn template_prompt(plugins: crate::plugins::Plugins) -> String {
    let mut instructions = prompt(plugins);
    instructions.push_str(concat!(
        "本次起草可复用的操作模板，使用简短的通用名称。未指定触发时机用 manual。",
        "用 {{待办.标题}}、{{待办.截止时间}} 表达随待办变化的内容，保留用户明确给出的固定文字。",
        "不绑定具体待办、人员或账号。不补写示例链接、日期、控件、工作项或个人资料。缺少的参数留空供使用者补充。",
        "禁止添加自动保存、启用、执行或授权字段。"
    ));
    instructions
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft {
    pub name: String,
    pub trigger: Trigger,
    #[serde(default)]
    pub offset_minutes: i32,
    pub steps: Vec<Step>,
}

impl Draft {
    // Unbound templates may need personal details later. Check the structure
    // before preview without demanding a real link, account or work item.
    pub(crate) fn check_template(&self, description: &str) -> Result<()> {
        for (i, step) in self.steps.iter().enumerate() {
            if step.kind == Kind::Finish {
                return Err("按云效状态完成待办需要手动绑定工作项和状态，请使用手动编排".into());
            }
            if step.kind == Kind::FeishuTable && (i == 0 || self.steps[i - 1].kind != Kind::Session)
            {
                return Err("模板中填写飞书表格前需先新建会话，请调整描述".into());
            }
            if i == 0 && step.text.contains("{{上一步.结果}}") {
                return Err("模板第一步不能使用上一步的结果，请调整描述".into());
            }
            if !step.url.is_empty() && !mentions_link(description, &step.url) {
                return Err("模板包含描述中未提供的链接，请核对描述后再生成".into());
            }
        }
        Ok(())
    }
}

// Compare whole destinations, including the path and query. A shorter prefix
// or a link nested in a redirect must not become the template's target.
fn mentions_link(description: &str, link: &str) -> bool {
    let Ok(destination) = url::Url::parse(link) else {
        return false;
    };
    let mut labels = markdown_labels(description).into_iter().peekable();
    let separator = |c: char| c.is_whitespace() || "，。；：！？、（）「」《》“”<>`\"".contains(c);
    let mut offset = 0;
    let mut skip_until = 0;
    for word in description.split_inclusive(separator) {
        let base = offset;
        offset += word.len();
        let word = word.trim_end_matches(separator);
        let lower = word.to_ascii_lowercase();
        for (start, _) in lower.match_indices("https://") {
            let index = base + start;
            if index < skip_until {
                continue;
            }
            while labels.peek().is_some_and(|label| label.end <= index) {
                labels.next();
            }
            if labels.peek().is_some_and(|label| label.contains(&index)) {
                continue;
            }
            let candidate = &word[start..];
            let raw = if word[..start].ends_with("](") {
                let Some((target, consumed)) = inline_destination(&description[index..]) else {
                    break;
                };
                skip_until = index + consumed;
                target
            } else if word[..start].ends_with('(') {
                candidate.strip_suffix(')').unwrap_or(candidate)
            } else {
                candidate
            };
            if url::Url::parse(raw).is_ok_and(|provided| provided == destination) {
                return true;
            }
            // Later URLs in the same token may be nested redirect parameters.
            break;
        }
    }
    false
}

// Stop at the matching Markdown delimiter, preserving parentheses in the path.
fn inline_destination(text: &str) -> Option<(&str, usize)> {
    let mut depth = 0;
    for (i, c) in text.char_indices() {
        match c {
            '(' => depth += 1,
            ')' if depth == 0 => return Some((&text[..i], i + 1)),
            ')' => depth -= 1,
            c if c.is_whitespace() => {
                // A Markdown title is descriptive text, never another destination.
                let title = text[i..].trim_start();
                let tail = match title.chars().next()? {
                    ')' => title,
                    quote @ ('"' | '\'' | '(') => {
                        let close = if quote == '(' { ')' } else { quote };
                        title[1..].split_once(close)?.1.trim_start()
                    }
                    _ => return None,
                };
                return (depth == 0 && tail.starts_with(')'))
                    .then_some((&text[..i], text.len() - tail.len() + 1));
            }
            _ => {}
        }
    }
    None
}

// Track label positions without rewriting the original URL or its query.
fn markdown_labels(description: &str) -> Vec<std::ops::Range<usize>> {
    let mut labels = Vec::new();
    let mut brackets = Vec::new();
    let mut chars = description.char_indices();
    while let Some((i, c)) = chars.next() {
        if c == '\\' {
            chars.next();
        } else if c == '[' {
            brackets.push(i);
        } else if c == ']'
            && let Some(start) = brackets.pop()
        {
            while labels
                .last()
                .is_some_and(|label: &std::ops::Range<usize>| label.start > start)
            {
                labels.pop();
            }
            labels.push(start..i);
        }
    }
    labels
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
        if !step.material.is_empty() || step.source_ids.is_some() {
            return Err("AI 草案不能代选待办或代填补充材料，请在编辑时自行选择".into());
        }
        if step.source.is_some() && step.kind != Kind::Session {
            return Err("仅新建会话可指定待办来源".into());
        }
        if step.kind == Kind::AppToggle && !step.text.is_empty() {
            return Err("反转开关只接受明确控件，不接受额外参数".into());
        }
        if !step.kind.uses_text() {
            step.text.clear();
        }
        if step.kind.is_desktop() {
            if (step.kind.is_system() && !step.app.is_empty())
                || (!step.kind.needs_target() && !step.target.is_empty())
                || (!step.kind.accepts_template() && step.text.contains("{{"))
            {
                return Err("桌面步骤与目标或参数不匹配".into());
            }
            if (step.kind.is_system() || !step.app.is_empty())
                && (!step.kind.needs_target() || !step.target.is_empty())
                && (!step.kind.uses_text() || !step.text.is_empty())
            {
                crate::desktop_actions::validate_parameters(step)?;
            }
            if !step.app.is_empty() {
                Step::validate_app(&step.app)?;
            }
            if !step.target.is_empty() {
                Step::validate_target(&step.target)?;
            }
        } else if !matches!(step.kind, Kind::Session | Kind::FeishuTable) {
            step.app.clear();
            step.target.clear();
        }
        if step.via.is_some() && step.kind != Kind::FeishuTable {
            return Err("仅飞书表格可指定填写渠道".into());
        }
        if !matches!(step.kind, Kind::Fill | Kind::Session | Kind::FeishuTable) {
            step.field.clear();
        }
        if !matches!(step.kind, Kind::OpenUrl | Kind::Fill | Kind::FeishuTable) {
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
        if matches!(step.kind, Kind::Session | Kind::FeishuTable) {
            if step.app.len() > 512
                || step.field.len() > 512
                || step.target.len() > 512
                || step.url.len() > 4096
            {
                return Err("会话或表格参数过长".into());
            }
            if step.kind == Kind::Session
                && !step.app.is_empty()
                && !matches!(step.app.as_str(), "provider" | "codex")
            {
                return Err("不支持这个会话服务".into());
            }
        }
        if !step.url.is_empty() {
            crate::browser::validate_url(&step.url)?;
        }
        if step.kind == Kind::Fill && !step.field.is_empty() {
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

#[test]
fn ai_templates_stay_unbound_and_use_only_the_requested_destination() {
    let plugins = crate::plugins::Plugins {
        desktop: false,
        session: true,
        feishu: true,
    };
    let instructions = template_prompt(plugins);
    assert!(instructions.contains("可复用") && instructions.contains("feishuTable"));
    assert!(!instructions.contains("appFill"));
    let raw = r#"{"name":"周报","trigger":"manual","steps":[{"kind":"session","app":"codex","text":"整理本周工作","source":"week","confirm":false},{"kind":"feishuTable","via":"chrome","target":"{{周日}}-周报"}]}"#;
    let draft = parse(raw).unwrap();
    assert!(draft.check_template("每周整理好周报后填表").is_ok());
    assert!(draft.steps[0].confirm && draft.steps[1].url.is_empty());
    assert!(
        crate::plugins::Plugins::default()
            .check(&draft.steps)
            .is_err()
    );
    let link = parse(r#"{"name":"查看","trigger":"manual","steps":[{"kind":"openUrl","url":"https://example.org/task"}]}"#).unwrap();
    assert!(
        link.check_template("完成时打开 https://example.org/task。")
            .is_ok()
    );
    assert!(
        link.check_template("打开 https://example.org/tasks")
            .is_err()
    );
    assert!(
        link.check_template("打开 [项目](HTTPS://example.org/task)")
            .is_ok()
    );
    assert!(
        link.check_template("打开 https://example.org/task?type=1")
            .is_err()
    );
    assert!(
        link.check_template("打开 https://other.org/?go=https://example.org/task")
            .is_err()
    );
    assert!(link.check_template("打开网页").is_err());
    assert!(
        link.check_template("打开[https://example.org/task](https://example.org/task)")
            .is_ok()
    );
    assert!(
        link.check_template("打开[https://example.org/task](https://other.org/task)")
            .is_err()
    );
}

#[test]
fn ai_template_only_counts_urls_outside_markdown_labels() {
    let titled = r#"打开[项目](https://example.org/task "说明 https://other.org/ 旧地址")"#;
    assert!(mentions_link(titled, "https://example.org/task"));
    assert!(!mentions_link(titled, "https://other.org/"));
    for path in ["task", "a(b)c"] {
        let url = format!("https://example.org/{path}");
        let description = format!("打开[项目]({url}).");
        assert!(mentions_link(&description, &url));
        assert!(!mentions_link(&description, &format!("{url}).")));
    }
    let raw = "https://example.org/?next=[https://other.org/]";
    assert!(mentions_link(raw, raw));
    assert!(!mentions_link(raw, "https://example.org/?next=[]"));
    assert!(!mentions_link(raw, "https://other.org/"));
    for description in [
        "打开[旧地址 https://example.org/task 已迁移](https://other.org/task)",
        "打开[旧地址 https://example.org/task 已迁移][新地址]\n\n[新地址]: https://other.org/task",
        "打开[旧地址 https://example.org/task 已迁移]\n\n[旧地址 https://example.org/task 已迁移]: https://other.org/task",
        r"打开[旧地址 https://example.org/task [说明] \]](https://other.org/task)",
    ] {
        assert!(!mentions_link(description, "https://example.org/task"));
        assert!(mentions_link(description, "https://other.org/task"));
    }
}

#[test]
fn ai_template_rejects_steps_with_missing_dependencies() {
    for step in [
        r#"{"kind":"feishuTable"}"#,
        r#"{"kind":"finish"}"#,
        r#"{"kind":"draft","text":"{{上一步.结果}}"}"#,
    ] {
        let raw = format!(r#"{{"name":"整理","trigger":"manual","steps":[{step}]}}"#);
        assert!(parse(&raw).unwrap().check_template("整理").is_err());
    }
}
