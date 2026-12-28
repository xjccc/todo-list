//! The local path recognizes a small, explicit language. Never keep a partial
//! sequence when a clause is ambiguous, and never fall back to a network call.
use crate::{
    automation_ai::Draft,
    automation_plan::{Kind, Step, Trigger},
    storage::Result,
};

const UNRECOGNIZED: &str = "有步骤没看懂。可按示例修改、手动编排，或选择用 AI 起草。";
const TIME_ERROR: &str = "请用数字注明提前或延后的分钟、小时或天数，最多 7 天";

fn timing(input: &str) -> Result<(Trigger, i32, &str)> {
    let input = input.strip_prefix("当").unwrap_or(input).trim_start();
    for (prefix, trigger) in [
        ("待办完成", Trigger::Complete),
        ("完成", Trigger::Complete),
        ("手动执行", Trigger::Manual),
        ("手动", Trigger::Manual),
        ("截止", Trigger::Due),
        ("到期", Trigger::Due),
        ("跟进", Trigger::FollowUp),
    ] {
        let Some(rest) = input.strip_prefix(prefix) else {
            continue;
        };
        let rest = rest.trim_start();
        if trigger == Trigger::Complete {
            return Ok((trigger, 0, rest.strip_prefix(['时', '后']).unwrap_or(rest)));
        }
        if trigger == Trigger::Manual || !rest.starts_with(['前', '后']) {
            return Ok((trigger, 0, rest.strip_prefix('时').unwrap_or(rest)));
        }
        let (sign, rest) = match rest.strip_prefix('前') {
            Some(rest) => (-1, rest),
            None => (1, rest.strip_prefix('后').ok_or(TIME_ERROR)?),
        };
        let rest = rest.trim_start();
        let unit = rest.trim_start_matches(|c: char| c.is_ascii_digit());
        let count: i32 = rest[..rest.len() - unit.len()]
            .parse()
            .map_err(|_| TIME_ERROR)?;
        for (suffix, factor) in [("分钟", 1), ("分", 1), ("小时", 60), ("天", 1440)] {
            if let Some(body) = unit.trim_start().strip_prefix(suffix) {
                if !(1..=10080 / factor).contains(&count) {
                    return Err(TIME_ERROR.into());
                }
                return Ok((trigger, sign * count * factor, body));
            }
        }
        return Err(TIME_ERROR.into());
    }
    Ok((Trigger::Manual, 0, input))
}

fn closing(c: char) -> Option<char> {
    match c {
        '「' => Some('」'),
        '“' => Some('”'),
        '"' => Some('"'),
        _ => None,
    }
}

// Verbs and separators inside quoted application/control names are literal.
fn unquoted(input: &str) -> impl Iterator<Item = (usize, char)> + '_ {
    let mut quote = None;
    input.char_indices().filter(move |&(_, c)| {
        if let Some(end) = quote {
            if c == end {
                quote = None;
            }
            return false;
        }
        quote = closing(c);
        quote.is_none()
    })
}

fn clauses(input: &str) -> Vec<&str> {
    let mut result = Vec::new();
    let mut start = 0;
    for (i, c) in unquoted(input) {
        if matches!(c, '，' | '；' | '。' | '→' | '\n')
            || (matches!(c, ',' | ';') && !input[start..i].contains("://"))
        {
            result.push(input[start..i].trim());
            start = i + c.len_utf8();
        }
    }
    result.push(input[start..].trim());
    result.retain(|s| !s.is_empty());
    result
}

fn value(raw: &str) -> Result<&str> {
    let raw = raw.trim();
    let Some(first) = raw.chars().next() else {
        return Err(UNRECOGNIZED.into());
    };
    let inner = if let Some(end) = closing(first) {
        raw[first.len_utf8()..]
            .strip_suffix(end)
            .ok_or(UNRECOGNIZED)?
    } else {
        raw
    };
    if inner.contains(['「', '」', '“', '”', '"']) || inner.trim().is_empty() {
        return Err(UNRECOGNIZED.into());
    }
    Ok(inner)
}

fn content(raw: &str) -> Result<String> {
    Ok(match value(raw)? {
        "待办标题" | "任务标题" => "{{待办.标题}}",
        "截止时间" | "到期时间" => "{{待办.截止时间}}",
        "上一步结果" => "{{上一步.结果}}",
        text => text,
    }
    .into())
}

fn new_step(kind: Kind) -> Step {
    Step {
        kind,
        confirm: true,
        app: String::new(),
        target: String::new(),
        text: String::new(),
        url: String::new(),
        field: String::new(),
        project_id: String::new(),
        type_id: String::new(),
        assignee: String::new(),
        pipeline_id: String::new(),
        repo: String::new(),
        tag: String::new(),
    }
}

fn desktop<'a>(input: &'a str, current: &mut &'a str) -> Result<Step> {
    let (input, select_app) = input
        .strip_prefix('在')
        .map_or((input, false), |s| (s.trim(), true));
    const VERBS: &[(&str, Kind)] = &[
        ("填入", Kind::AppFill),
        ("填写", Kind::AppFill),
        ("输入", Kind::AppFill),
        ("点击", Kind::AppClick),
        ("检查", Kind::AppCheck),
        ("查找", Kind::AppCheck),
        ("取消勾选", Kind::AppCheckOff),
        ("勾选", Kind::AppCheckOn),
        ("展开", Kind::AppExpand),
        ("收起", Kind::AppCollapse),
        ("折叠", Kind::AppCollapse),
    ];
    for (i, _) in unquoted(input) {
        let (subject, rest) = input.split_at(i);
        if rest.starts_with("输入框") {
            continue;
        }
        let Some((object, kind)) = VERBS
            .iter()
            .find_map(|(v, k)| rest.strip_prefix(v).map(|o| (o, *k)))
        else {
            continue;
        };
        let subject = subject.trim_end();
        let subject = subject
            .strip_suffix('中')
            .filter(|s| s.ends_with(['」', '”', '"']))
            .unwrap_or(subject);
        let mut step = new_step(kind);
        if kind == Kind::AppFill {
            let target = if select_app {
                let (pos, _) = unquoted(subject)
                    .find(|(_, c)| *c == '的')
                    .ok_or(UNRECOGNIZED)?;
                let (app, field) = (&subject[..pos], &subject[pos + '的'.len_utf8()..]);
                *current = value(app)?;
                field
            } else {
                subject
            };
            step.target = value(target)?.into();
            step.text = content(object)?;
        } else {
            if select_app {
                *current = value(subject)?;
            } else if !subject.trim().is_empty() {
                return Err(UNRECOGNIZED.into());
            }
            step.target = value(object)?.into();
        }
        step.app = (*current).into();
        step.validate()?;
        return Ok(step);
    }
    Err(UNRECOGNIZED.into())
}

pub fn parse(prompt: &str) -> Result<Draft> {
    let input = prompt.trim();
    if input.is_empty() || input.chars().count() > 2000 || input.contains('\0') {
        return Err("描述需为 1 至 2000 字".into());
    }
    let (trigger, offset_minutes, body) = timing(input)?;
    let mut current = "";
    let mut steps = Vec::new();
    for clause in clauses(body) {
        let clause = clause
            .strip_prefix("然后")
            .or_else(|| clause.strip_prefix('再'))
            .unwrap_or(clause)
            .trim();
        if let Some(urls) = clause.strip_prefix("打开").or_else(|| {
            clause
                .get(..8)
                .is_some_and(|p| p.eq_ignore_ascii_case("https://"))
                .then_some(clause)
        }) {
            let urls = value(urls)?;
            for url in urls.split_whitespace() {
                let mut step = new_step(Kind::OpenUrl);
                step.url = url.into();
                step.validate()?;
                steps.push(step);
            }
            current = "";
        } else {
            steps.push(desktop(clause, &mut current)?);
        }
        if steps.len() > 8 {
            return Err("每个操作最多 8 步".into());
        }
    }
    let first = steps.first().ok_or(UNRECOGNIZED)?;
    let name = if first.kind == Kind::OpenUrl {
        "打开网页".into()
    } else {
        format!("操作 {}", first.app.chars().take(48).collect::<String>())
    };
    Ok(Draft {
        name,
        trigger,
        offset_minutes,
        steps,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_draft_preserves_context_and_quoted_punctuation() {
        let draft =
            parse("截止前 10 分钟，在「备忘录」的「正文」填入「{{待办.标题}}」，点击「保存」")
                .unwrap();
        assert_eq!((draft.trigger, draft.offset_minutes), (Trigger::Due, -10));
        assert_eq!(draft.steps.len(), 2);
        assert!(draft.steps.iter().all(|s| s.confirm && s.app == "备忘录"));
        assert_eq!(draft.steps[0].kind, Kind::AppFill);
        assert_eq!(draft.steps[0].text, "{{待办.标题}}");
        assert_eq!(draft.steps[1].kind, Kind::AppClick);
        assert_eq!(draft.steps[1].target, "保存");
        let flow=parse("完成后，在「日历」检查「日程」，点击「新建」；然后在 My Notes 的正文输入“你好，世界。”").unwrap();
        assert_eq!(flow.trigger, Trigger::Complete);
        assert_eq!(flow.steps[0].kind, Kind::AppCheck);
        assert_eq!(flow.steps[2].app, "My Notes");
        assert_eq!(flow.steps[2].text, "你好，世界。");
        let named =
            parse("在「我的笔记」的「输入框」填入「请点击保存」，点击「确认输入」").unwrap();
        assert_eq!(named.steps[0].app, "我的笔记");
        assert_eq!(named.steps[0].target, "输入框");
        assert_eq!(named.steps[1].target, "确认输入");
        let plain = parse("跟进后2小时在记事本的正文填入待办标题，再点击保存").unwrap();
        assert_eq!(plain.offset_minutes, 120);
        assert_eq!(plain.trigger, Trigger::FollowUp);
        assert_eq!(plain.steps[0].text, "{{待办.标题}}");
    }

    #[test]
    fn state_steps_keep_explicit_goals_and_app_context() {
        let sample =
            parse("在「项目管理」中展开「筛选」，勾选「仅显示我的任务」，收起「筛选」").unwrap();
        assert_eq!(sample.steps.len(), 3);
        let expected = [
            (Kind::AppExpand, "筛选"),
            (Kind::AppCheckOn, "仅显示我的任务"),
            (Kind::AppCollapse, "筛选"),
        ];
        for (step, (kind, target)) in sample.steps.iter().zip(expected) {
            assert_eq!((step.kind, step.target.as_str()), (kind, target));
            assert_eq!(step.app, "项目管理");
            assert!(step.confirm && step.text.is_empty());
        }
        let steps =
            parse("在「展开，收起」检查「表格」，再取消勾选「#filter」，然后折叠「复选，勾选」")
                .unwrap()
                .steps;
        assert_eq!(steps[0].kind, Kind::AppCheck);
        assert_eq!(steps[1].kind, Kind::AppCheckOff);
        assert_eq!(steps[1].app, "展开，收起");
        assert_eq!(steps[1].target, "#filter");
        assert_eq!(steps[2].kind, Kind::AppCollapse);
        assert_eq!(steps[2].target, "复选，勾选");
    }

    #[test]
    fn paste_links_or_mix_links_and_apps() {
        let draft = parse("https://example.org/a,b?x=1&y=2\nhttps://example.org/#abc").unwrap();
        assert_eq!(draft.trigger, Trigger::Manual);
        assert_eq!(draft.steps.len(), 2);
        assert_eq!(draft.steps[0].url, "https://example.org/a,b?x=1&y=2");
        assert!(draft.steps.iter().all(|s| s.confirm));
        let mixed = parse("截止时打开 https://example.org，在「自选应用」检查「首页」").unwrap();
        assert_eq!(mixed.trigger, Trigger::Due);
        assert_eq!(mixed.steps[1].target, "首页");
        assert_eq!(
            parse("HTTPS://example.org").unwrap().steps[0].kind,
            Kind::OpenUrl
        );
        assert_eq!(
            parse("在「日历」中点击「新建」").unwrap().steps[0].app,
            "日历"
        );
    }

    #[test]
    fn no_partial_workflow_or_implicit_target() {
        for bad in [
            "",
            "   ",
            "https://example.org 忽略后面",
            "到期前8天打开 https://example.org",
            "截止前9999999999小时打开 https://example.org",
            "点击保存",
            "在X点击「发送」，不要点击「提交」",
            "在X点击「未闭合",
            "打开 file:///tmp/test",
            "在日历点击添加，打开 https://example.org，点击保存",
            "在应用的正文输入「」，检查按钮",
            "打开 https://user@example.org",
            "在 X 点击保存，运行任意脚本",
            "在「项目管理」展开「筛选」，切换「归档」",
            "在「项目管理」勾选「归档」，取消勾选",
            "勾选「归档」",
        ] {
            assert!(parse(bad).is_err(), "{bad}");
        }
        assert!(parse(&"https://example.org\n".repeat(9)).is_err());
    }
}
