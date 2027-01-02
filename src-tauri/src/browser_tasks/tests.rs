use super::plan;
use crate::{
    automation_ai,
    automation_language::parse,
    automation_plan::{Kind, Rule, Trigger},
    storage::Result,
};

#[test]
fn local_browser_actions_are_explicit_and_background_only() -> Result<()> {
    for (input, field, target, text) in [
        ("读取网页", "read", "", ""),
        ("查看「本周工作」", "read", "本周工作", ""),
        ("搜索「项目进度」", "search", "", "项目进度"),
        (
            "在「关键字」搜索「待办标题」",
            "search",
            "关键字",
            "{{待办.标题}}",
        ),
        ("在「标题」填入「联调，复查」", "fill", "标题", "联调，复查"),
        ("点击「下一页」", "click", "下一页", ""),
    ] {
        let prompt = format!("截止前 30 分钟 https://example.org {input}");
        let draft = parse(&prompt)?;
        draft.check_mode(true)?;
        assert!(draft.check_mode(false).is_err());
        assert_eq!((draft.trigger, draft.offset_minutes), (Trigger::Due, -30));
        assert_eq!(draft.steps.len(), 1);
        let step = &draft.steps[0];
        assert_eq!(step.kind, Kind::Browser);
        assert!(step.confirm);
        assert_eq!(
            (
                step.field.as_str(),
                step.target.as_str(),
                step.text.as_str()
            ),
            (field, target, text)
        );
        draft.check_request(&prompt)?;
    }
    assert_eq!(parse("https://example.org")?.steps[0].kind, Kind::OpenUrl);
    let multi = parse(
        "https://example.org 读取网页，然后 https://another.example.org 在「标题」填入「上一步结果」",
    )?;
    assert_eq!(multi.steps[1].url, "https://another.example.org");
    assert_eq!(multi.steps[1].text, "{{上一步.结果}}");
    Ok(())
}

#[test]
fn invalid_browser_clauses_cannot_drop_an_action_or_fall_back_to_foreground() {
    for suffix in [
        "点击「提交」",
        "点击",
        "在「密码」填入「测试」",
        "在「标题」填入「上一步结果」",
        "搜索「{{待办.截止时间}}」",
        "点击「{{上一步.结果}}」",
        "读取网页，打开 https://example.org/",
        "读取网页，然后执行命令",
        "搜索「一个」，点击「删除」",
        "读取网页，点击「确认购买」",
    ] {
        assert!(
            parse(&format!("https://example.org {suffix}")).is_err(),
            "{suffix}"
        );
    }
}

#[test]
fn addresses_reject_obvious_side_effects_and_credentials_without_blocking_queries() {
    for url in [
        "http://example.org",
        "https://user@example.org",
        "https://127.0.0.1",
        "https://localhost",
        "https://private.local",
        "https://example.org:8080",
        "https://example.org/{{待办.标题}}",
        "https://example.org/?access_token=x",
        "https://example.org/#/ok?code=1",
        "https://example.org/api%2Fdelete",
        "https://example.org/?action=sign-out",
        "https://example.org/#/pay",
        "https://example.org/?id=sk-123456789abcdef",
    ] {
        assert!(plan::destination(url).is_err(), "{url}");
    }
    assert!(plan::destination("https://example.org/task-1?keyword=desk-queue").is_ok());
}

#[test]
fn model_draft_cannot_add_an_extra_action_or_guess_a_site() -> Result<()> {
    let json = r#"{"name":"查询","trigger":"manual","steps":[{"kind":"browser","field":"click","url":"https://example.org/","target":"下一页","confirm":true}]}"#;
    let mut draft = automation_ai::parse(json)?;
    let prompt = "https://example.org/ 点击「下一页」";
    draft.check_request(prompt)?;
    draft.check_request("请在 https://example.org/ 点击「下一页」")?;
    for input in [
        "https://example.org/ 读取「下一页」",
        "https://example.org/ 不要点击「下一页」",
        "https://example.org/ab 点击「下一页」",
        "点击「https://example.org/ 下一页」",
        "点击「下一页」",
        "请在 https://example.org/ 点击「上一页」",
        "https://example.org/ 点击「下一页」，再读取网页",
    ] {
        assert!(draft.check_request(input).is_err(), "{input}");
    }
    for unsafe_field in [
        r#""confirm":false"#,
        r#""app":"Chrome""#,
        r#""sourceIds":["id"]"#,
    ] {
        assert!(automation_ai::parse(&json.replace(r#""confirm":true"#, unsafe_field)).is_err());
    }
    assert!(
        draft
            .check_request("请在 https://example.org/ 点击「下一页」，再读取网页")
            .is_err()
    );
    assert!(
        draft
            .check_request("请在 https://example.org/ 点击「下一页的图标」")
            .is_err()
    );
    draft.steps.push(draft.steps[0].clone());
    assert!(draft.check_request(prompt).is_err());
    assert!(
        draft
            .check_request("请在 https://example.org/ 点击「下一页」")
            .is_err()
    );
    Ok(())
}

#[test]
fn rule_boundary_rejects_foreground_or_executable_consumers() -> Result<()> {
    let mut rule:Rule=serde_json::from_str(r#"{"id":"read","taskId":"local","name":"提取待办","trigger":"manual","enabled":true,"offsetMinutes":0,"workitemId":"","requireStatus":"","steps":[]}"#).unwrap();
    rule.steps = parse("https://example.org 读取网页，然后用 AI 整理「提取待办」")?.steps;
    assert!(rule.validate().is_err());
    rule.background_only = true;
    rule.validate()?;
    rule.steps[1].kind = Kind::Session;
    rule.steps[1].app = "codex".into();
    assert!(rule.validate().is_err());
    rule.steps[1].app = "provider".into();
    rule.validate()?;
    rule.steps.push(serde_json::from_str(r#"{"kind":"feishuTable","via":"chrome","url":"https://example.feishu.cn/wiki/test","target":"本周","field":"姓名|记录\n本周|下周","app":"姓名"}"#).unwrap());
    assert!(rule.validate().unwrap_err().contains("网页资料"));
    rule.steps.truncate(1);
    rule.steps[0].confirm = false;
    assert!(rule.validate().is_err());
    Ok(())
}

#[test]
fn browser_request_cannot_be_replaced_or_leak_task_variables() -> Result<()> {
    let prompt = "https://example.org 读取网页，然后用 AI 整理「提取待办」";
    let mut draft = parse(prompt)?;
    draft.check_request(prompt)?;
    draft.steps[1].text.push_str(" {{待办.标题}}");
    assert!(draft.check_request(prompt).is_err());
    assert!(
        draft
            .check_request("帮我读取 https://example.org 然后提取待办")
            .is_err()
    );
    let other = automation_ai::parse(
        r#"{"name":"替换","trigger":"manual","steps":[{"kind":"appFill","app":"笔记","target":"正文","text":"例子","confirm":true}]}"#,
    )?;
    assert!(other.check_request("https://example.org 读取网页").is_err());
    Ok(())
}

#[test]
fn copied_web_text_still_requires_an_approved_destination() -> Result<()> {
    let mut rule:Rule=serde_json::from_str(r#"{"id":"read","taskId":"local","name":"提取待办","trigger":"manual","enabled":true,"backgroundOnly":true,"offsetMinutes":0,"workitemId":"","requireStatus":"","steps":[
        {"kind":"browser","field":"read","url":"https://example.org/"},
        {"kind":"draft","text":"{{上一步.结果}}"},
        {"kind":"appFill","app":"笔记","target":"正文","text":"{{上一步.结果}}"}
    ]}"#).unwrap();
    assert!(rule.uses_web_data(2));
    assert!(rule.validate().is_err());
    rule.steps[1].text = "用户文字".into();
    assert!(!rule.uses_web_data(2));
    rule.validate()
}
