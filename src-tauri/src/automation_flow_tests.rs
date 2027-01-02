//! The same plans must work when typed, drafted by a model or read back from SQLite.
use super::*;
use crate::automation_plan::Rule;

fn rule(steps: Vec<Step>) -> Rule {
    Rule {
        id: "case".into(),
        task_id: "test".into(),
        name: "步骤验证".into(),
        enabled: true,
        background_only: false,
        trigger: Trigger::Manual,
        offset_minutes: 0,
        workitem_id: String::new(),
        require_status: String::new(),
        steps,
    }
}
#[test]
fn every_desktop_intent_round_trips_and_requires_its_own_approval() {
    use Kind::*;
    let cases = [
        ("启动「看板」", AppLaunch),
        ("退出「看板」", AppClose),
        ("在「看板」中切换到窗口", AppFocusWindow),
        ("在「看板」中移动窗口「-20,80」", AppMoveWindow),
        ("在「看板」中调整窗口大小「1024,768」", AppResizeWindow),
        ("在「看板」中最小化窗口", AppMinimize),
        ("在「看板」中最大化窗口", AppMaximize),
        ("在「看板」中还原窗口", AppRestore),
        ("在「看板」中按键「tab」", AppPress),
        ("在「看板」中前台按键「return」", AppForegroundPress),
        ("在「看板」中按坐标点击「100,80」", AppMouseClick),
        ("在「看板」中移动鼠标「100,80」", AppMouseMove),
        ("在「看板」中鼠标滚轮「100,80,-3」", AppMouseWheel),
        ("在「看板」中截取窗口", AppScreenshot),
        ("在「看板」中查看窗口弹层", AppSurfaces),
        ("在「看板」中前台双击「列表项」", AppForegroundDoubleClick),
        ("在「看板」中前台点击「列表项」", AppForegroundClick),
        ("在「看板」中三击「列表项」", AppTripleClick),
        ("在「看板」中右击「列表项」", AppRightClick),
        ("在「看板」中悬停在「列表项」", AppHover),
        ("在「看板」中拖动「首项」到「末项」", AppDrag),
        ("在「看板」中滚动「列表」向下 4", AppScroll),
        ("在「看板」中滚动到「保存」", AppScrollTo),
        ("在「看板」中选择「分组」为「个人」", AppSelect),
        ("在「看板」中前台选择「分组」为「个人」", AppMenuSelect),
        ("在「看板」中切换开关「同步」", AppToggle),
        ("在「看板」中勾选「同步」", AppCheckOn),
        ("在「看板」中取消勾选「同步」", AppCheckOff),
        ("在「看板」中展开「设置」", AppExpand),
        ("在「看板」中收起「设置」", AppCollapse),
        ("在「看板」中清空「名称」", AppClear),
        ("在「看板」中聚焦「名称」", AppFocus),
        ("在「看板」中读取「名称」", AppRead),
        ("在「看板」中等待「名称」", AppWait),
        ("在「看板」中检查「名称」", AppCheck),
        ("在「看板」中点击「提交」", AppClick),
        ("在「看板」的「名称」填入「测试」", AppFill),
        ("在「看板」中如果「名称」等于「测试」才继续", AppRequire),
        ("在「日历」中移除通知「会议」", AppDismiss),
        ("在「日历」中移除全部通知", AppDismissAll),
        (
            "在「日历」中点击通知按钮「会议」的「稍后」",
            AppNotificationAction,
        ),
        ("打开通知中心", AppNotificationCenter),
        ("统计通知数量", AppNotifications),
        ("检查剪贴板长度", AppClipboardRead),
        ("写入剪贴板「任务标题」", AppClipboardSet),
        ("清空剪贴板", AppClipboardClear),
        ("查看显示器", AppDisplays),
        ("检查桌面能力", AppDiagnostics),
    ];
    let mut distinct = Vec::new();
    for (sentence, kind) in cases {
        let local = parse(sentence).unwrap_or_else(|e| panic!("{sentence}: {e}"));
        assert_eq!(local.steps.len(), 1);
        assert!(!local.name.trim().is_empty() && local.name.trim() != "操作");
        if kind == AppClipboardSet {
            assert_eq!(local.name, "写入剪贴板");
        }
        let step = &local.steps[0];
        assert_eq!(step.kind, kind, "{sentence}");
        assert!(kind.is_desktop() && step.confirm && !step.describe(&step.text).is_empty());
        let mut payload = serde_json::to_value(&local).unwrap();
        payload["steps"][0]["confirm"] = false.into();
        let mut ai = crate::automation_ai::parse(&payload.to_string()).unwrap();
        assert_eq!(ai.steps, local.steps);
        rule(local.steps).validate().unwrap();
        ai.steps[0].confirm = false;
        assert!(rule(ai.steps).validate().is_err());
        assert!(!distinct.contains(&kind));
        distinct.push(kind);
    }
}

#[test]
fn control_data_remains_local_and_only_the_next_explicit_consumer_can_use_it() {
    let flow=parse("启动「笔记」，等待「标题」，读取「标题」，在「表单」的「姓名」填入上一步结果，如果「姓名」等于「示例」才继续，点击「保存」").unwrap();
    assert_eq!(flow.steps[3].text, "{{上一步.结果}}");
    assert_eq!(flow.steps[3].app, "表单");
    assert_eq!(flow.steps[1].app, "笔记");
    let mut plan = rule(flow.steps);
    plan.validate().unwrap();
    for k in [
        Kind::Ai,
        Kind::Draft,
        Kind::Wecom,
        Kind::Webhook,
        Kind::AppClipboardSet,
    ] {
        let mut leak = new_step(k);
        leak.text = "收到 {{上一步.结果}}".into();
        plan.steps[3] = leak;
        assert!(plan.validate().unwrap_err().contains("本机填写"));
    }
}
#[test]
fn invalid_operations_cannot_be_reinterpreted_as_a_partial_draft() {
    for prompt in [
        "启动「/tmp/demo」",
        "启动「https://example.org」",
        "在「编辑器」中按键「cmd+q」",
        "在「列表」中拖动「项目」到「项目」",
        "在「应用」中选择「菜单」为「--headed」",
        "在「应用」中滚动「#scroll」向下 101",
        "在「应用」中判断「正文」",
        "在「应用」中点击「提交」，否则删除「旧记录」",
        "在「应用」中前台按键「{{待办.标题}}」",
        "在「工具」中按坐标点击「30,-1」",
    ] {
        assert!(parse(prompt).is_err(), "{prompt}");
    }
}

#[test]
fn wait_fill_compare_and_click_keeps_the_app_and_native_ids() {
    let plan=parse("在「Safari浏览器」中等待「#entry」，在「Safari浏览器」的「#entry」填入「TL-080」，如果「#entry」等于「TL-080」才继续，点击「#check」").unwrap();
    assert_eq!(plan.steps.len(), 4);
    for (index, kind) in [
        Kind::AppWait,
        Kind::AppFill,
        Kind::AppRequire,
        Kind::AppClick,
    ]
    .iter()
    .enumerate()
    {
        let step = &plan.steps[index];
        assert!(step.confirm && step.kind == *kind);
        assert_eq!(step.app, "Safari浏览器");
        assert_eq!(step.target, if index == 3 { "#check" } else { "#entry" });
        assert_eq!(
            step.text,
            if index == 1 || index == 2 {
                "TL-080"
            } else {
                ""
            }
        );
    }
    rule(plan.steps).validate().unwrap();
}

#[test]
fn sessions_compose_with_desktop_and_custom_sheet_layouts() {
    let prompt = "在「笔记」中读取「正文」，然后新建 Codex 会话「提取下列材料中的改动、问题：{{上一步.结果}}」筛选「周例会」日期「2026-12-27」，填写飞书表格「https://team.feishu.cn/wiki/sample」页面「{{周日}}-回顾」标题「工程」列「事项|进展」分区「已处理|跟进中」";
    let chrome = prompt.replace("填写飞书表格", "用 Chrome 填写飞书表格");
    let web = parse(&chrome).unwrap();
    assert_eq!(
        web.steps[2].via,
        Some(crate::automation_plan::TableChannel::Chrome)
    );
    let json = serde_json::to_string(&web).unwrap();
    assert_eq!(crate::automation_ai::parse(&json).unwrap().steps, web.steps);
    assert!(crate::automation_ai::parse(&json.replace("chrome", "other")).is_err());
    rule(web.steps).validate().unwrap();
    assert!(parse(&chrome.replace("/wiki/", "/sheets/")).is_err());
    let draft = parse(prompt).unwrap();
    assert!(draft.steps[2].via.is_none());
    assert_eq!(draft.steps[1].field, "周例会");
    assert_eq!(draft.steps[1].target, "2026-12-27");
    assert_eq!(draft.steps[2].field, "事项|进展\n已处理|跟进中");
    let ai = crate::automation_ai::parse(&serde_json::to_string(&draft).unwrap()).unwrap();
    assert_eq!(draft.steps, ai.steps);
    let mut flow = rule(draft.steps);
    flow.validate().unwrap();
    for index in 0..3 {
        flow.steps[index].confirm = false;
        assert!(flow.validate().is_err());
        flow.steps[index].confirm = true;
    }
    flow.steps.remove(1);
    assert!(flow.validate().is_err());
    for invalid in [
        prompt.replace("12-27", "02-29"),
        prompt.replace("team.feishu.cn", "other.invalid"),
        prompt.replace("筛选", "筛选「另一范围」筛选"),
        prompt.replace("日期", "提交日期"),
        format!("{prompt}并提交"),
    ] {
        assert!(parse(&invalid).is_err(), "{invalid}");
    }
}

#[test]
fn document_content_and_location_are_independent_of_weekly_selection() {
    use crate::plugins::Plugins;
    for (where_to, expected) in [("", ""), ("标题「版本记录」", "版本记录")] {
        let input =
            format!("追加飞书正文「https://team.feishu.cn/docx/demo」{where_to}内容「本次已复核」");
        let draft = parse(&input).unwrap();
        assert_eq!(draft.steps[0].kind, Kind::FeishuDocument);
        assert_eq!(draft.steps[0].via.is_some(), cfg!(target_os = "macos"));
        let chrome = parse(&format!("用 Chrome {input}")).unwrap();
        assert!(chrome.steps[0].via.is_some());
        rule(chrome.steps).validate().unwrap();
        let cli = parse(&format!("用飞书 CLI {input}")).unwrap();
        assert!(cli.steps[0].via.is_none());
        rule(cli.steps).validate().unwrap();
        assert_eq!(draft.steps[0].app, expected);
        assert!(draft.steps[0].source.is_none());
        let ai = crate::automation_ai::parse(&serde_json::to_string(&draft).unwrap()).unwrap();
        assert_eq!(ai.steps, draft.steps);
        assert!(Plugins::default().check(&draft.steps).is_err());
        Plugins {
            feishu: true,
            ..Default::default()
        }
        .check(&draft.steps)
        .unwrap();
        let mut flow = rule(draft.steps);
        flow.validate().unwrap();
        flow.steps[0].confirm = false;
        assert!(flow.validate().is_err());
        assert!(parse(&input.replace("team.feishu.cn", "other.invalid")).is_err());
        assert!(parse(&input.replace("/docx/", "/sheets/")).is_err());
        flow.steps[0].confirm = true;
        for invalid in ["分段\n".repeat(50), "制\t表".to_owned()] {
            flow.steps[0].text = invalid;
            assert!(flow.validate().is_err());
        }
    }
    let draft = parse("新建 AI 会话「整理会议结论」补充「继续联调」，填写飞书表格「https://team.feishu.cn/wiki/demo」列「事项|进展」分区「会议结论」").unwrap();
    assert!(draft.steps[0].source.is_none());
    assert!(draft.steps[1].app.is_empty());
    rule(draft.steps).validate().unwrap();
}

#[test]
fn model_cannot_invoke_disabled_plugins_or_pick_a_program() {
    use crate::plugins::Plugins;
    let mut plugins = Plugins {
        desktop: false,
        ..Default::default()
    };
    let mut session = parse("新建 AI 会话「摘要」").unwrap().steps;
    assert_eq!(session[0].app, "provider");
    let prompt = crate::automation_ai::prompt(plugins);
    for kind in ["appRead", "appClick", "feishuTable", "session"] {
        assert!(!prompt.contains(kind));
    }
    assert!(plugins.check(&session).is_err());
    plugins.session = true;
    assert!(plugins.check(&session).is_ok());
    assert!(!crate::automation_ai::prompt(plugins).contains("feishuTable"));
    plugins.feishu = true;
    assert!(crate::automation_ai::prompt(plugins).contains("feishuTable"));
    let mut post = new_step(Kind::Webhook);
    post.text = "{{上一步.结果}}".into();
    post.confirm = false;
    session.push(post);
    assert!(rule(session.clone()).validate().is_err());
    session[1].confirm = true;
    rule(session.clone()).validate().unwrap();
    session[0].app = "/tmp/not-a-provider".into();
    assert!(rule(session).validate().is_err());
}
