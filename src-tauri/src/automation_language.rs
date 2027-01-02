//! The local path recognizes a small, explicit language. Never keep a partial
//! sequence when a clause is ambiguous, and never fall back to a network call.
use crate::{
    automation_ai::Draft,
    automation_plan::{Kind, SessionSource, Step, TableChannel, Trigger},
    storage::Result,
};

const UNRECOGNIZED: &str = "有步骤没看懂。可按示例修改、手动编排，或选择用 AI 起草。";
const TIME_ERROR: &str = "请用数字注明提前或延后的分钟、小时或天数，最多 7 天";

pub(crate) fn timing(input: &str) -> Result<(Trigger, i32, &str)> {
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
        '『' => Some('』'),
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

// Never concatenate the parts around a quoted literal into a new destination.
pub(crate) fn outside_quotes(input: &str) -> String {
    let mut result = String::new();
    let mut next = 0;
    for (i, c) in unquoted(input) {
        if i != next {
            result.push(' ');
        }
        result.push(c);
        next = i + c.len_utf8();
    }
    result
}

pub(crate) fn clauses(input: &str) -> Vec<&str> {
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

pub(crate) fn value(raw: &str) -> Result<&str> {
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
    if inner.contains(['「', '」', '『', '』', '“', '”', '"']) || inner.trim().is_empty() {
        return Err(UNRECOGNIZED.into());
    }
    Ok(inner)
}

pub(crate) fn content(raw: &str) -> Result<String> {
    Ok(match value(raw)? {
        "待办标题" | "任务标题" => "{{待办.标题}}",
        "截止时间" | "到期时间" => "{{待办.截止时间}}",
        "上一步结果" => "{{上一步.结果}}",
        text => text,
    }
    .into())
}

pub(crate) fn new_step(kind: Kind) -> Step {
    Step {
        via: None,
        source: None,
        source_ids: None,
        material: String::new(),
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

// Only separators outside quotes have grammar meaning. Require both operands
// rather than converting a missing choice or condition into a bare click.
fn operands<'a>(s: &'a str, sep: &str) -> Result<(&'a str, &'a str)> {
    let (pos, _) = unquoted(s)
        .find(|(i, _)| s[*i..].starts_with(sep))
        .ok_or(UNRECOGNIZED)?;
    let left = value(&s[..pos])?;
    let right = &s[pos + sep.len()..];
    value(right)?;
    Ok((left, right))
}

fn device(input: &str) -> Result<Option<Step>> {
    let kind = match input {
        "清空剪贴板" => Kind::AppClipboardClear,
        "检查剪贴板长度" => Kind::AppClipboardRead,
        "统计显示器数量" | "查看显示器" => Kind::AppDisplays,
        "打开通知中心" => Kind::AppNotificationCenter,
        "统计通知数量" => Kind::AppNotifications,
        "检查桌面能力" => Kind::AppDiagnostics,
        _ => {
            if let Some(text) = input.strip_prefix("写入剪贴板") {
                let mut step = new_step(Kind::AppClipboardSet);
                step.text = content(text)?;
                step.validate()?;
                return Ok(Some(step));
            }
            return Ok(None);
        }
    };
    Ok(Some(new_step(kind)))
}

const VERBS: &[(&str, Kind)] = &[
    ("填入", Kind::AppFill),
    ("填写", Kind::AppFill),
    ("输入", Kind::AppFill),
    ("前台单击", Kind::AppForegroundClick),
    ("前台双击", Kind::AppForegroundDoubleClick),
    ("前台点击", Kind::AppForegroundClick),
    ("后台按键", Kind::AppPress),
    ("前台按键", Kind::AppForegroundPress),
    ("按键", Kind::AppPress),
    ("按下", Kind::AppPress),
    ("双击", Kind::AppForegroundDoubleClick),
    ("三击", Kind::AppTripleClick),
    ("右键点击", Kind::AppRightClick),
    ("右击", Kind::AppRightClick),
    ("右键", Kind::AppRightClick),
    ("点击通知按钮", Kind::AppNotificationAction),
    ("点击", Kind::AppClick),
    ("检查", Kind::AppCheck),
    ("查找", Kind::AppCheck),
    ("读取", Kind::AppRead),
    ("等待", Kind::AppWait),
    ("如果", Kind::AppRequire),
    ("判断", Kind::AppRequire),
    ("取消勾选", Kind::AppCheckOff),
    ("勾选", Kind::AppCheckOn),
    ("反转勾选", Kind::AppToggle),
    ("切换开关", Kind::AppToggle),
    ("展开", Kind::AppExpand),
    ("收起", Kind::AppCollapse),
    ("折叠", Kind::AppCollapse),
    ("前台选择", Kind::AppMenuSelect),
    ("选择菜单项", Kind::AppMenuSelect),
    ("选择", Kind::AppSelect),
    ("悬停在", Kind::AppHover),
    ("悬停", Kind::AppHover),
    ("拖动", Kind::AppDrag),
    ("拖拽", Kind::AppDrag),
    ("滚动到", Kind::AppScrollTo),
    ("滚动", Kind::AppScroll),
    ("清空", Kind::AppClear),
    ("聚焦", Kind::AppFocus),
    ("切换到窗口", Kind::AppFocusWindow),
    ("激活窗口", Kind::AppFocusWindow),
    ("最大化窗口", Kind::AppMaximize),
    ("最小化窗口", Kind::AppMinimize),
    ("还原窗口", Kind::AppRestore),
    ("调整窗口大小", Kind::AppResizeWindow),
    ("移动窗口", Kind::AppMoveWindow),
    ("移动鼠标", Kind::AppMouseMove),
    ("按坐标点击", Kind::AppMouseClick),
    ("鼠标滚轮", Kind::AppMouseWheel),
    ("截取窗口", Kind::AppScreenshot),
    ("窗口截图", Kind::AppScreenshot),
    ("查看窗口弹层", Kind::AppSurfaces),
    ("移除一条通知", Kind::AppDismiss),
    ("移除应用全部通知", Kind::AppDismissAll),
    ("移除全部通知", Kind::AppDismissAll),
    ("移除通知", Kind::AppDismiss),
];

fn desktop<'a>(input: &'a str, current: &mut &'a str) -> Result<Step> {
    for (verb, kind) in [
        ("启动应用", Kind::AppLaunch),
        ("启动", Kind::AppLaunch),
        ("退出应用", Kind::AppClose),
        ("退出", Kind::AppClose),
    ] {
        if let Some(app) = input.strip_prefix(verb) {
            let mut step = new_step(kind);
            *current = value(app)?;
            step.app = (*current).into();
            step.validate()?;
            if kind == Kind::AppClose {
                *current = "";
            }
            return Ok(step);
        }
    }
    let (input, select_app) = input
        .strip_prefix('在')
        .map_or((input, false), |s| (s.trim(), true));
    for (i, _) in unquoted(input) {
        let (subject, rest) = input.split_at(i);
        if rest.starts_with("输入框") {
            continue;
        }
        let Some((object, kind)) = VERBS
            .iter()
            .find_map(|(verb, k)| rest.strip_prefix(verb).map(|o| (o.trim(), *k)))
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
            let field = if select_app {
                let (app, field) = operands(subject, "的")?;
                *current = app;
                field
            } else {
                subject
            };
            step.target = value(field)?.into();
            step.text = content(object)?;
        } else {
            if select_app {
                *current = value(subject)?;
            } else if !subject.is_empty() {
                return Err(UNRECOGNIZED.into());
            }
            match kind {
                Kind::AppSelect
                | Kind::AppMenuSelect
                | Kind::AppDrag
                | Kind::AppRequire
                | Kind::AppNotificationAction => {
                    let sep = match kind {
                        Kind::AppRequire => "等于",
                        Kind::AppDrag => "到",
                        Kind::AppNotificationAction => "的",
                        _ => "为",
                    };
                    let object = if kind == Kind::AppRequire {
                        object.strip_suffix("才继续").unwrap_or(object)
                    } else {
                        object
                    };
                    let (target, text) = operands(object, sep)?;
                    step.target = target.into();
                    step.text = if kind == Kind::AppRequire {
                        content(text)?
                    } else {
                        value(text)?.into()
                    };
                }
                Kind::AppScroll => {
                    let (pos, _) = unquoted(object)
                        .find(|(_, c)| *c == '向' || c.is_whitespace())
                        .ok_or(UNRECOGNIZED)?;
                    step.target = value(&object[..pos])?.into();
                    step.text = value(&object[pos..])?.into();
                }
                _ if kind.needs_target() => step.target = value(object)?.into(),
                _ if kind.uses_text() => step.text = value(object)?.into(),
                _ if object.is_empty() => {}
                _ => return Err(UNRECOGNIZED.into()),
            }
        }
        step.app = (*current).into();
        step.validate()?;
        return Ok(step);
    }
    Err(UNRECOGNIZED.into())
}

// Keep quoted text intact even when it includes verbs, dates or punctuation.
fn quoted(input: &str) -> Result<(&str, &str)> {
    let input = input.trim_start();
    let first = input.chars().next().ok_or(UNRECOGNIZED)?;
    let end = closing(first).ok_or(UNRECOGNIZED)?;
    let (literal, rest) = input[first.len_utf8()..]
        .split_once(end)
        .ok_or(UNRECOGNIZED)?;
    if literal.trim().is_empty() {
        return Err(UNRECOGNIZED.into());
    }
    Ok((literal, rest.trim_start()))
}

// A link alone is still just an openUrl. A direct edit never needs a
// session, material selection, page naming convention or known sheet layout.
fn feishu_draft(body: &str, trigger: Trigger) -> Result<Option<Draft>> {
    let body = body.trim_start_matches([' ', '，', '。', '\n', '；']);
    let body = body.strip_prefix("打开").unwrap_or(body).trim_start();
    let Some(end) = body.find(|c: char| c.is_whitespace() || "，。；→".contains(c)) else {
        return Ok(None);
    };
    let (url, rest) = body.split_at(end);
    if !url.starts_with("https://") || !url.contains(".feishu.cn/") {
        return Ok(None);
    }
    let rest = rest.trim_start_matches(|c: char| c.is_whitespace() || "，；。→".contains(c));
    let rest = rest.strip_prefix("帮我").unwrap_or(rest).trim_start();
    let (heading, action) = if let Some(raw) = rest.strip_prefix('在')
        && let Ok((heading, next)) = quoted(raw)
        && let Some(action) = next.strip_prefix('下')
    {
        (heading, action.trim_start())
    } else {
        ("", rest)
    };
    let (name, mut step) = if let Some(params) = action.strip_prefix("追加正文") {
        let (text, tail) = quoted(params)?;
        if !tail.trim_end_matches('。').is_empty() {
            return Err(UNRECOGNIZED.into());
        }
        let mut step = new_step(Kind::FeishuDocument);
        step.text = text.into();
        ("追加飞书正文", step)
    } else if let Some(params) = action
        .strip_prefix("新增一行")
        .or_else(|| action.strip_prefix("添加一行"))
    {
        let (pairs, tail) = quoted(params)?;
        if !tail.trim_end_matches('。').is_empty() || pairs.contains('|') {
            return Err(UNRECOGNIZED.into());
        }
        let mut keys = Vec::new();
        let mut values = Vec::new();
        for pair in pairs.split(['，', ',']) {
            let (key, value) = pair.split_once(['=', '：', ':']).ok_or(UNRECOGNIZED)?;
            keys.push(key.trim());
            values.push(value.trim());
        }
        let mut step = new_step(Kind::FeishuAddRow);
        step.field = keys.join("|");
        step.text = values.join("|");
        ("在飞书表格新增一行", step)
    } else if let Some(params) = action
        .strip_prefix("查找内容")
        .or_else(|| action.strip_prefix("完整匹配"))
        .or_else(|| action.strip_prefix("找到"))
        .or_else(|| action.strip_prefix("查找"))
    {
        let params = params.trim_start_matches([' ', '：', ':']);
        let (target, tail) = quoted(params.trim_start())?;
        let tail = tail.trim_start_matches([' ', '，', ',', '\n']);
        let tail = tail
            .strip_prefix("完整匹配")
            .unwrap_or(tail)
            .trim_start_matches([' ', '，', ',', '\n']);
        let tail = tail.strip_prefix("然后").unwrap_or(tail).trim_start();
        let (field, tail) = quoted(tail.strip_prefix(['把', '将', '在']).unwrap_or(tail))?;
        let (kind, name, raw) = if let Some(raw) = tail.strip_prefix("追加") {
            (Kind::FeishuAppendCell, "追加飞书单元格内容", raw)
        } else {
            let raw = tail
                .strip_prefix("改为")
                .or_else(|| tail.strip_prefix("改成"))
                .ok_or(UNRECOGNIZED)?;
            (Kind::FeishuSetCell, "修改飞书单元格", raw)
        };
        let (text, tail) = quoted(raw)?;
        if !tail.trim_end_matches('。').is_empty() {
            return Err(UNRECOGNIZED.into());
        }
        let mut step = new_step(kind);
        step.target = target.into();
        step.field = field.into();
        step.text = text.into();
        (name, step)
    } else {
        return Ok(None);
    };
    if trigger != Trigger::Manual {
        return Err("按链接修改表格或追加内容仅支持手动执行".into());
    }
    step.url = url.into();
    step.app = heading.into();
    if cfg!(target_os = "macos") && !url.contains(".feishu.cn/sheets/") {
        step.via = Some(TableChannel::Chrome);
    }
    step.validate()?;
    Ok(Some(Draft {
        name: name.into(),
        trigger,
        offset_minutes: 0,
        steps: vec![step],
    }))
}

const WEEKLY_FIELDS: &str = "项目名称|项目阶段|工作内容/计划|任务完成时间\n本周工作|下周计划";

// The short form explicitly requests weekly materials. A link by itself
// still means openUrl and must never select tasks or start a session.
fn weekly_draft(body: &str, trigger: Trigger, offset_minutes: i32) -> Result<Option<Draft>> {
    if !body.contains("填写飞书周报") {
        return Ok(None);
    }
    let parts = clauses(body);
    let [source, destination] = parts.as_slice() else {
        return Ok(None);
    };
    let service = match *source {
        "整理本周待办" | "帮我整理本周待办" | "汇总本周待办" => "provider",
        "用 Codex 整理本周待办" => "codex",
        _ => return Ok(None),
    };
    let Some(rest) = destination.strip_prefix("填写飞书周报") else {
        return Ok(None);
    };
    let rest = rest.trim();
    let (url, heading) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
    let mut session = new_step(Kind::Session);
    session.app = service.into();
    session.source = Some(SessionSource::Week);
    session.text = "按业务成果合并同一任务的进展，分别整理本周工作与已有安排的下周计划。只写有依据的阶段和完成日期，缺少信息留空，不把勾选完成当作上线。".into();
    let mut table = new_step(Kind::FeishuTable);
    table.url = url.into();
    if !heading.trim().is_empty() {
        let heading = heading.trim();
        let label = heading
            .strip_prefix("标题")
            .or_else(|| heading.strip_prefix("成员"))
            .ok_or(UNRECOGNIZED)?;
        let (name, tail) = quoted(label.trim_start())?;
        if !tail.is_empty() {
            return Err(UNRECOGNIZED.into());
        }
        table.app = name.into();
    }
    if cfg!(target_os = "macos") && !url.contains(".feishu.cn/sheets/") {
        table.via = Some(TableChannel::Chrome);
    }
    table.field = WEEKLY_FIELDS.into();
    session.validate()?;
    if !url.is_empty() {
        table.validate()?;
    }
    Ok(Some(Draft {
        name: "整理周报并填写飞书".into(),
        trigger,
        offset_minutes,
        steps: vec![session, table],
    }))
}

fn session_action(input: &str) -> Result<Option<Step>> {
    for (prefix, app) in [
        ("新建 Codex 会话", "codex"),
        ("新建Codex会话", "codex"),
        ("新建 AI 会话", "provider"),
        ("新建AI会话", "provider"),
        ("新建会话", "provider"),
    ] {
        if let Some(params) = input.strip_prefix(prefix) {
            let (instruction, mut rest) = quoted(params)?;
            let mut step = new_step(Kind::Session);
            step.text = instruction.into();
            step.app = app.into();
            while !rest.is_empty() {
                if let Some(tail) = rest
                    .strip_prefix("按周选材")
                    .filter(|_| step.source.is_none())
                {
                    step.source = Some(SessionSource::Week);
                    rest = tail.trim_start();
                } else if let Some(text) = rest
                    .strip_prefix("补充")
                    .filter(|_| step.material.is_empty())
                {
                    let (material, tail) = quoted(text)?;
                    step.material = material.into();
                    rest = tail;
                } else if let Some(keyword) =
                    rest.strip_prefix("筛选").filter(|_| step.field.is_empty())
                {
                    let (field, tail) = quoted(keyword)?;
                    step.field = field.into();
                    rest = tail;
                } else if let Some(date) =
                    rest.strip_prefix("日期").filter(|_| step.target.is_empty())
                {
                    let (target, tail) = quoted(date)?;
                    step.target = target.into();
                    rest = tail;
                } else {
                    return Err(UNRECOGNIZED.into());
                }
            }
            step.validate()?;
            return Ok(Some(step));
        }
    }
    let chrome_doc = input.strip_prefix("用 Chrome 追加飞书正文");
    let cli_doc = input.strip_prefix("用飞书 CLI 追加飞书正文");
    if let Some(params) = chrome_doc
        .or(cli_doc)
        .or_else(|| input.strip_prefix("追加飞书正文"))
    {
        let (url, mut rest) = quoted(params)?;
        let mut step = new_step(Kind::FeishuDocument);
        if chrome_doc.is_some() || (cfg!(target_os = "macos") && cli_doc.is_none()) {
            step.via = Some(crate::automation_plan::TableChannel::Chrome);
        }
        step.url = url.into();
        if let Some(value) = rest.strip_prefix("标题") {
            let (heading, tail) = quoted(value)?;
            step.app = heading.into();
            rest = tail;
        }
        let (body, tail) = quoted(rest.strip_prefix("内容").ok_or(UNRECOGNIZED)?)?;
        if !tail.is_empty() {
            return Err(UNRECOGNIZED.into());
        }
        step.text = body.into();
        step.validate()?;
        return Ok(Some(step));
    }
    let chrome = input.strip_prefix("用 Chrome 填写飞书表格");
    if let Some(params) = chrome.or_else(|| input.strip_prefix("填写飞书表格")) {
        let (url, mut rest) = quoted(params)?;
        let mut step = new_step(Kind::FeishuTable);
        step.via = chrome.map(|_| crate::automation_plan::TableChannel::Chrome);
        step.url = url.into();
        if let Some(page) = rest.strip_prefix("页面") {
            let (title, tail) = quoted(page)?;
            step.target = title.into();
            rest = tail;
        }
        if let Some(value) = rest.strip_prefix("标题") {
            let (heading, tail) = quoted(value)?;
            step.app = heading.into();
            rest = tail;
        }
        // Keep the explicit legacy page pattern without applying that layout
        // to unnamed or differently named tables.
        step.field = if rest.is_empty() && step.target == "{{周日}}-周报" {
            WEEKLY_FIELDS.into()
        } else if rest.is_empty() {
            return Err("请注明表格的列和分区。修改指定内容可直接用链接和「找到…」描述".into());
        } else {
            let (headers, tail) = quoted(rest.strip_prefix("列").ok_or(UNRECOGNIZED)?)?;
            let (sections, tail) = quoted(tail.strip_prefix("分区").ok_or(UNRECOGNIZED)?)?;
            if !tail.is_empty() {
                return Err(UNRECOGNIZED.into());
            }
            format!("{headers}\n{sections}")
        };
        step.validate()?;
        return Ok(Some(step));
    }
    Ok(None)
}

fn yunxiao_action(url: &str, input: &str) -> Result<Step> {
    let mut step = new_step(Kind::YunxiaoEdit);
    step.via = Some(TableChannel::Chrome);
    step.url = url.into();
    let input = input
        .strip_prefix("然后")
        .or_else(|| input.strip_prefix('再'))
        .unwrap_or(input)
        .trim_start();
    let (field, raw) = [
        ("在描述中添加", "description"),
        ("追加描述", "description"),
        ("点击评论也添加", "comment"),
        ("点击评论添加", "comment"),
        ("添加评论", "comment"),
        ("状态改为", "status"),
        ("计划开始日期设为", "plannedStart"),
        ("计划完成日期设为", "plannedFinish"),
        ("登记工时", "effort"),
    ]
    .into_iter()
    .find_map(|(prefix, field)| input.strip_prefix(prefix).map(|s| (field, s.trim())))
    .ok_or(UNRECOGNIZED)?;
    step.field = field.into();
    step.text = match field {
        "effort" => {
            let (minutes, rest) = raw.split_once("分钟").ok_or(UNRECOGNIZED)?;
            let day = rest
                .trim_start()
                .strip_prefix("登记日")
                .ok_or(UNRECOGNIZED)?;
            step.target = value(day)?.into();
            value(minutes)?
        }
        "plannedStart" | "plannedFinish" => value(raw)?,
        "status" if matches!(raw, "处理中" | "进行中" | "已完成" | "待处理" | "已取消") => {
            raw
        }
        _ => {
            let (literal, rest) = quoted(raw)?;
            if !rest.is_empty() {
                return Err(UNRECOGNIZED.into());
            }
            literal
        }
    }
    .into();
    step.validate_yunxiao()?;
    Ok(step)
}

// AI may recognize additional wording, but every value must be independently
// recoverable from its own clause. Never search the whole prompt for a value.
fn requested_edit(url: &str, clause: &str) -> Result<Step> {
    if let Ok(step) = yunxiao_action(url, clause) {
        return Ok(step);
    }
    let clause = clause
        .strip_prefix("然后")
        .or_else(|| clause.strip_prefix('再'))
        .unwrap_or(clause)
        .trim_start();
    let mut step = new_step(Kind::YunxiaoEdit);
    step.via = Some(TableChannel::Chrome);
    step.url = url.into();
    if let Some(rest) = clause.strip_prefix("登记")
        && let Some((day, minutes)) = rest.split_once("的工时")
    {
        step.field = "effort".into();
        step.target = value(day)?.into();
        step.text = value(minutes.strip_suffix("分钟").ok_or(UNRECOGNIZED)?)?.into();
    } else {
        let (field, raw) = [
            ("在描述中添加", "description"),
            ("在描述里添加", "description"),
            ("描述中添加", "description"),
            ("描述里添加", "description"),
            ("追加描述", "description"),
            ("描述追加", "description"),
            ("点击评论也添加", "comment"),
            ("点击评论添加", "comment"),
            ("添加评论", "comment"),
            ("发表评论", "comment"),
            ("评论", "comment"),
            ("状态改为", "status"),
            ("状态设为", "status"),
            ("计划开始日期改为", "plannedStart"),
            ("计划开始设为", "plannedStart"),
            ("计划完成日期改为", "plannedFinish"),
            ("计划完成设为", "plannedFinish"),
        ]
        .into_iter()
        .find_map(|(verb, field)| {
            clause
                .strip_prefix(verb)
                .map(|raw| (field, raw.trim_start()))
        })
        .ok_or(UNRECOGNIZED)?;
        let raw = raw.strip_prefix(['：', ':']).unwrap_or(raw).trim_start();
        step.field = field.into();
        step.text = value(raw)?.into();
    }
    step.validate_yunxiao()?;
    Ok(step)
}

// Both a bare URL and a Markdown destination are checked by mentions_link.
// Consume only the leading target, leaving quoted text (including URLs) intact.
fn after_item<'a>(input: &'a str, url: &str) -> Option<&'a str> {
    let input = input.trim_start();
    let input = [
        "请帮我在",
        "请帮我给",
        "帮我在",
        "帮我给",
        "请在",
        "请给",
        "打开",
        "在",
        "给",
        "请",
    ]
    .into_iter()
    .find_map(|p| input.strip_prefix(p))
    .unwrap_or(input)
    .trim_start();
    let rest = if let Some(label) = input.strip_prefix('[') {
        label
            .split_once("](")?
            .1
            .strip_prefix(url)?
            .strip_prefix(')')?
    } else {
        input.strip_prefix(url)?
    }
    .trim_start();
    Some(rest.strip_prefix('中').unwrap_or(rest).trim_start())
}

pub(crate) fn check_yunxiao_literals(description: &str, steps: &[Step]) -> Result<()> {
    const MISMATCH: &str = "无法逐项核对云效原文，请按顺序明确字段、内容和登记日，或手动编排";
    let first = steps
        .iter()
        .find(|s| s.kind == Kind::YunxiaoEdit)
        .ok_or(MISMATCH)?;
    let url = first.url.as_str();
    let body = after_item(description, url).ok_or(MISMATCH)?;
    let mut proposed = steps.iter();
    let mut parts = clauses(body).into_iter();
    while let Some(clause) = parts.next() {
        if clause
            .strip_prefix("目标仍为")
            .is_some_and(|s| s.trim() == url)
        {
            continue;
        }
        let Some(step) = proposed.next() else {
            return Err(MISMATCH.into());
        };
        if step.kind == Kind::Session {
            let table = proposed
                .next()
                .filter(|s| s.kind == Kind::FeishuTable)
                .ok_or(MISMATCH)?;
            let report = match clause.strip_prefix('再').unwrap_or(clause) {
                "整理本周待办" | "整理本周工作" => parts.next().ok_or(MISMATCH)?,
                _ => clause,
            };
            let intent = outside_quotes(report);
            if table.url.is_empty()
                || !intent.contains(&table.url)
                || !crate::automation_ai::requests_table(&intent)
                || ["描述", "评论", "登记", "状态", "计划开始", "计划完成"]
                    .iter()
                    .any(|word| intent.contains(word))
            {
                return Err(MISMATCH.into());
            }
            continue;
        }
        let expected = requested_edit(url, clause).map_err(|_| MISMATCH)?;
        if *step != expected {
            return Err(MISMATCH.into());
        }
    }
    if proposed.next().is_some() {
        return Err(MISMATCH.into());
    }
    Ok(())
}

// Consume the complete edit request before the general URL and desktop grammars.
// In particular, “点击评论” must never become a separate click on the active app.
fn yunxiao_draft(body: &str, trigger: Trigger) -> Result<Option<Draft>> {
    let body = body.trim_start_matches([' ', '，', '。', '\n', '；']);
    let change = ["请帮我把", "帮我把", "请把", "把"]
        .into_iter()
        .find_map(|prefix| body.strip_prefix(prefix));
    let body = change
        .or_else(|| body.strip_prefix("打开"))
        .unwrap_or(body)
        .trim_start();
    if !body.starts_with("https://devops.aliyun.com/") {
        return Ok(None);
    }
    let Some(end) = body.find(|c: char| c.is_whitespace() || "，。；→".contains(c)) else {
        return Ok(None);
    };
    let (url, rest) = body.split_at(end);
    let rest = if change.is_some() {
        rest.trim_start().strip_prefix('的').ok_or(UNRECOGNIZED)?
    } else {
        rest
    };
    let parts = clauses(rest);
    if parts.is_empty() || parts.iter().all(|part| part.starts_with("https://")) {
        return Ok(None);
    }
    if trigger != Trigger::Manual {
        return Err("编辑云效工作项仅支持手动执行，请调整描述或选择用 AI 起草。".into());
    }
    if parts.len() > 8 {
        return Err("每个操作最多 8 步".into());
    }
    let steps = parts
        .into_iter()
        .map(|part| yunxiao_action(url, part))
        .collect::<Result<Vec<_>>>()
        .map_err(|_| UNRECOGNIZED)?;
    Ok(Some(Draft {
        name: "编辑云效工作项".into(),
        trigger,
        offset_minutes: 0,
        steps,
    }))
}

pub fn parse(prompt: &str) -> Result<Draft> {
    let input = prompt.trim();
    if input.is_empty() || input.chars().count() > 2000 || input.contains('\0') {
        return Err("描述需为 1 至 2000 字".into());
    }
    let (trigger, offset_minutes, body) = timing(input)?;
    if let Some(draft) = crate::browser_tasks::language::parse(body, trigger, offset_minutes)? {
        return Ok(draft);
    }
    if let Some(draft) = feishu_draft(body, trigger)? {
        return Ok(draft);
    }
    if let Some(draft) = weekly_draft(body, trigger, offset_minutes)? {
        return Ok(draft);
    }
    if let Some(draft) = yunxiao_draft(body, trigger)? {
        return Ok(draft);
    }
    let mut current = "";
    let mut steps = Vec::new();
    for clause in clauses(body) {
        let clause = clause
            .strip_prefix("然后")
            .or_else(|| clause.strip_prefix('再'))
            .unwrap_or(clause)
            .trim();
        if let Some(step) = session_action(clause)? {
            if step.kind == Kind::FeishuTable
                && !matches!(
                    steps.last(),
                    Some(Step {
                        kind: Kind::Session,
                        ..
                    })
                )
            {
                return Err("填写飞书表格的前一步必须是新建会话".into());
            }
            steps.push(step);
            current = "";
        } else if let Some(system) = device(clause)? {
            steps.push(system);
            current = "";
        } else if let Some(urls) = clause.strip_prefix("打开").or_else(|| {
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
    let name = match first.kind {
        Kind::Session if steps.iter().any(|s| s.kind == Kind::FeishuTable) => {
            "整理并填写飞书表格".into()
        }
        Kind::Session if first.app == "codex" => "新建 Codex 会话".into(),
        Kind::Session => "新建 AI 会话".into(),
        Kind::FeishuDocument => "追加飞书正文".into(),
        Kind::OpenUrl => "打开网页".into(),
        Kind::AppClipboardSet => "写入剪贴板".into(),
        Kind::AppClipboardClear => "清空剪贴板".into(),
        Kind::AppClipboardRead => "检查剪贴板长度".into(),
        Kind::AppDisplays => "统计显示器数量".into(),
        Kind::AppNotifications => "统计通知数量".into(),
        Kind::AppNotificationCenter => "打开通知中心".into(),
        Kind::AppDiagnostics => "检查桌面能力".into(),
        _ => format!("操作 {}", first.app.chars().take(48).collect::<String>()),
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
    fn yunxiao_notes_keep_the_same_url_order_and_literal_text() {
        for category in ["task", "bug"] {
            let url = format!("https://devops.aliyun.com/projex/project/p/{category}/a-1");
            let prompt = format!("{url} 在描述中添加「测试」，点击评论也添加「测试」");
            let draft = parse(&prompt).unwrap();
            assert_eq!((draft.trigger, draft.offset_minutes), (Trigger::Manual, 0));
            assert_eq!(draft.steps.len(), 2);
            for (step, field) in draft.steps.iter().zip(["description", "comment"]) {
                assert_eq!(step.kind, Kind::YunxiaoEdit);
                assert_eq!(step.via, Some(TableChannel::Chrome));
                assert!(step.confirm && step.target.is_empty() && step.app.is_empty());
                assert_eq!(step.url, url);
                assert_eq!(step.field, field);
                assert_eq!(step.text, "测试");
            }
            let ai = crate::automation_ai::parse(&serde_json::to_string(&draft).unwrap()).unwrap();
            ai.check_request(&prompt).unwrap();
            assert_eq!(ai.steps, draft.steps);
            assert_eq!(parse(&url).unwrap().steps[0].kind, Kind::OpenUrl);
            let draft = parse(&format!(
                "手动执行，{url}\n追加描述“保存，再点击。”；再添加评论「待办标题」"
            ))
            .unwrap();
            assert_eq!(draft.steps[0].text, "保存，再点击。");
            assert_eq!(draft.steps[1].text, "待办标题");
        }
    }

    #[test]
    fn yunxiao_edits_do_not_fall_back_to_clicks_or_partial_drafts() {
        let url = "https://devops.aliyun.com/projex/project/p/bug/b";
        let draft = parse(&format!("{url} 状态改为「处理中」，计划开始日期设为2026-01-01，计划完成日期设为2026-01-02，登记工时30分钟 登记日2026-01-02")).unwrap();
        assert_eq!(draft.steps[3].target, "2026-01-02");
        assert_eq!(draft.steps[3].text, "30");
        for bad in [
            format!("截止时{url} 添加评论「测试」"),
            format!("{url}?q=1 添加评论「测试」"),
            format!("{url} 在描述中添加「测试」，点击保存"),
            format!("{url} 在描述中添加「测试」，点击评论也添加"),
            format!("{url} 在描述中添加「测试」并删除"),
            format!("{url} 登记工时20分钟"),
            format!("{url} 添加评论「测试」，在浏览器点击「保存」"),
        ] {
            assert!(
                parse(&bad).err().is_some_and(|e| e.contains("AI 起草")),
                "{bad}"
            );
        }
        assert!(parse(&format!("{url} {}", "添加评论「测试」，".repeat(9))).is_err());
    }

    #[test]
    fn casual_status_changes_keep_the_literal_target_and_every_step() {
        let url = "https://devops.aliyun.com/projex/project/p/task/t1";
        let prompt = format!("帮我把 {url} 的状态改为处理中，再添加评论「已接手」");
        let draft = parse(&prompt).unwrap();
        assert_eq!(draft.trigger, Trigger::Manual);
        assert_eq!(draft.steps.len(), 2);
        for (step, (field, text)) in draft
            .steps
            .iter()
            .zip([("status", "处理中"), ("comment", "已接手")])
        {
            assert!(step.confirm && step.url == url && step.kind == Kind::YunxiaoEdit);
            assert_eq!((step.field.as_str(), step.text.as_str()), (field, text));
        }
        draft.check_request(&prompt).unwrap();
        assert!(
            draft
                .check_request(&prompt.replace("处理中", "已完成"))
                .is_err()
        );
        assert!(parse(&format!("把 {url} 的状态改为「处理中」")).is_ok());
        for bad in [
            "处理中并评论",
            "处理中，再删除",
            "处理中，完成后联动",
            "处理中，添加评论「」",
        ] {
            assert!(parse(&format!("把 {url} 的状态改为{bad}")).is_err());
        }
    }

    #[test]
    fn direct_feishu_edits_preserve_the_current_page_and_user_literals() {
        let url = "https://team.feishu.cn/wiki/demo";
        for (instruction, kind, app, target, field, text) in [
            (
                "找到「张三」，把「状态」改为「已完成」",
                Kind::FeishuSetCell,
                "",
                "张三",
                "状态",
                "已完成",
            ),
            (
                "在「项目组」下找到「张三」，在「备注」追加「已确认」",
                Kind::FeishuAppendCell,
                "项目组",
                "张三",
                "备注",
                "已确认",
            ),
            (
                "新增一行「姓名=张三，状态=待处理」",
                Kind::FeishuAddRow,
                "",
                "",
                "姓名|状态",
                "张三|待处理",
            ),
            (
                "在「会议记录」下追加正文「已确认」",
                Kind::FeishuDocument,
                "会议记录",
                "",
                "",
                "已确认",
            ),
        ] {
            let prompt = format!("{url} {instruction}");
            let draft = parse(&prompt).unwrap();
            assert_eq!(draft.steps.len(), 1);
            let step = &draft.steps[0];
            assert_eq!((draft.trigger, draft.offset_minutes), (Trigger::Manual, 0));
            assert_eq!(step.kind, kind);
            assert_eq!(step.url, url);
            assert_eq!(step.app, app);
            assert_eq!(step.target, target);
            assert_eq!(step.field, field);
            assert_eq!(step.text, text);
            assert!(step.confirm && step.source.is_none() && step.source_ids.is_none());
            let ai = crate::automation_ai::parse(&serde_json::to_string(&draft).unwrap()).unwrap();
            ai.check_request(&prompt).unwrap();
            assert!(parse(&format!("{prompt}，再删除表格")).is_err());
            assert!(parse(&format!("截止时，{prompt}")).is_err());
        }
        for invalid in [
            "找到「张三」，把「状态」改为「=1」",
            "新增一行「姓名=张三，姓名=李四」",
            "新增一行「姓名=张三，状态」",
            "找到「张三」，不要把「状态」改为「已完成」",
            "找到「张三」，把「状态」改为「已完成」，在「备注」追加「已确认」",
        ] {
            assert!(parse(&format!("{url} {invalid}")).is_err(), "{invalid}");
        }
        assert_eq!(parse(url).unwrap().steps[0].kind, Kind::OpenUrl);
    }

    #[test]
    fn weekly_shortcut_builds_a_reviewable_session_and_table() {
        let url = "https://team.feishu.cn/wiki/demo";
        let prompt = format!("截止前 1 小时，整理本周待办，填写飞书周报 {url} 成员「测试成员」");
        let mut draft = parse(&prompt).unwrap();
        assert_eq!((draft.trigger, draft.offset_minutes), (Trigger::Due, -60));
        let [session, table] = draft.steps.as_slice() else {
            panic!("expected two steps")
        };
        assert!(session.confirm && table.confirm);
        assert_eq!(session.kind, Kind::Session);
        assert_eq!(session.source, Some(SessionSource::Week));
        assert_eq!(session.app, "provider");
        assert!(session.field.is_empty() && session.source_ids.is_none());
        assert!(!session.text.contains("测试成员") && !session.text.contains(url));
        assert_eq!(table.kind, Kind::FeishuTable);
        assert_eq!(table.url, url);
        assert_eq!(table.app, "测试成员");
        assert!(table.target.is_empty());
        assert_eq!(
            table.field,
            "项目名称|项目阶段|工作内容/计划|任务完成时间\n本周工作|下周计划"
        );
        assert_eq!(table.via.is_some(), cfg!(target_os = "macos"));
        assert!(
            crate::plugins::Plugins::default()
                .check(&draft.steps)
                .is_err()
        );
        draft.check_request(&prompt).unwrap();
        draft.steps[1].app = "其他成员".into();
        assert!(draft.check_request(&prompt).is_err());
        let sheet = parse("用 Codex 整理本周待办，填写飞书周报 https://team.feishu.cn/sheets/demo")
            .unwrap();
        assert_eq!(sheet.steps[0].app, "codex");
        assert!(sheet.steps[1].via.is_none());
        let incomplete = parse("整理本周待办，填写飞书周报").unwrap();
        assert!(incomplete.steps[1].validate().is_err());
        assert_eq!(parse(url).unwrap().steps[0].kind, Kind::OpenUrl);
        for bad in [
            "?x=1",
            " 成员「甲」 成员「乙」",
            "，再发消息",
            " https://team.feishu.cn/wiki/other",
        ] {
            assert!(parse(&format!("整理本周待办，填写飞书周报 {url}{bad}")).is_err());
        }
    }

    #[test]
    fn weekly_sources_are_explicit_and_manual_material_stays_user_provided() {
        let input = "新建 Codex 会话「整理业务任务」按周选材 日期「2026-12-27」补充「整理联调结果，跟进进度」";
        let draft = parse(input).unwrap();
        let step = &draft.steps[0];
        assert_eq!(step.source, Some(SessionSource::Week));
        assert_eq!(step.material, "整理联调结果，跟进进度");
        assert!(step.field.is_empty() && step.source_ids.is_none());
        assert!(crate::automation_ai::parse(&serde_json::to_string(&draft).unwrap()).is_err());
        let explicit = parse("新建 AI 会话「整理」按周选材 筛选「周会」").unwrap();
        let generated =
            crate::automation_ai::parse(&serde_json::to_string(&explicit).unwrap()).unwrap();
        assert_eq!(generated.steps, explicit.steps);
        for invalid in ["按周选材", "补充「另一条」"] {
            assert!(parse(&format!("{input}{invalid}")).is_err());
        }
    }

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

#[cfg(test)]
#[path = "automation_flow_tests.rs"]
mod flow_tests;
