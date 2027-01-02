//! A URL and literal action are required. A browser draft can use a previous
//! receipt as data, never as a new action, destination or element identifier.
use crate::automation_language::{clauses, content, new_step, value};
use crate::{
    automation_ai::Draft,
    automation_plan::{Kind, Step, Trigger},
    storage::Result,
};

const HELP: &str =
    "请写明网址和动作，例如 https://example.org 读取网页，然后用 AI 整理「提取待办」";
const PREVIOUS: &str = "{{上一步.结果}}";

fn named<'a>(input: &'a str, separator: &str) -> Option<(&'a str, &'a str)> {
    let (before, after) = input.split_once(separator)?;
    let target = before.trim().strip_prefix('在')?;
    Some((target, after))
}

fn action(url: &str, body: &str) -> Result<Step> {
    let mut step = new_step(Kind::Browser);
    step.url = url.into();
    let body = body.trim();
    if let Some(rest) = body.strip_prefix("连续读取") {
        step.field = "readBatch".into();
        step.text = rest.split_whitespace().collect::<Vec<_>>().join("\n");
    } else if let Some(rest) = body
        .strip_prefix("读取")
        .or_else(|| body.strip_prefix("查看"))
    {
        let target = rest.trim();
        step.field = "read".into();
        if !matches!(
            target,
            "" | "网页" | "正文" | "页面" | "网页正文" | "页面正文"
        ) {
            step.target = value(target)?.into();
        }
    } else if let Some(target) = body.strip_prefix("点击") {
        step.field = "click".into();
        step.target = value(target)?.into();
    } else if let Some(text) = body.strip_prefix("搜索") {
        step.field = "search".into();
        step.text = content(text)?;
    } else if let Some((target, text)) = named(body, "填入").or_else(|| named(body, "填写")) {
        step.field = "fill".into();
        step.target = value(target)?.into();
        step.text = content(text)?;
    } else if let Some((target, text)) = named(body, "搜索") {
        step.field = "search".into();
        step.target = value(target)?.into();
        step.text = content(text)?;
    } else {
        return Err(HELP.into());
    }
    step.validate()?;
    Ok(step)
}

pub(crate) fn parse(body: &str, trigger: Trigger, offset_minutes: i32) -> Result<Option<Draft>> {
    let body = ["请帮我在", "请在", "帮我在", "在", "请", "帮我"]
        .iter()
        .filter_map(|prefix| body.trim().strip_prefix(prefix).map(str::trim_start))
        .find(|suffix| suffix.starts_with("https://"))
        .unwrap_or(body);
    let parts = clauses(body);
    let Some((url, first)) = parts
        .first()
        .and_then(|part| part.split_once(char::is_whitespace))
    else {
        return Ok(None);
    };
    // Do not claim a list of links or a site-specific Feishu/Yunxiao edit.
    if !url.starts_with("https://")
        || !(["读取", "连续读取", "查看", "点击", "搜索"]
            .iter()
            .any(|v| first.trim_start().starts_with(v))
            || first.trim_start().starts_with('在')
                && ["填入", "填写", "搜索"].iter().any(|v| first.contains(v)))
    {
        return Ok(None);
    }
    let mut current = url;
    let mut steps = Vec::new();
    for (i, part) in parts.into_iter().enumerate() {
        if i >= 8 {
            return Err("每个操作最多 8 步".into());
        }
        let part = part
            .strip_prefix("然后")
            .or_else(|| part.strip_prefix('再'))
            .unwrap_or(part)
            .trim();
        let part = if part.starts_with("https://") {
            let (next, rest) = part.split_once(char::is_whitespace).ok_or(HELP)?;
            current = next;
            rest.trim()
        } else {
            part
        };
        let step = if let Some(rest) = part
            .strip_prefix("用 AI 整理")
            .or_else(|| part.strip_prefix("用AI整理"))
            .or_else(|| part.strip_prefix("AI 整理"))
        {
            let mut model = new_step(Kind::Ai);
            let instruction = if rest.trim().is_empty() {
                "总结以下网页资料"
            } else {
                value(rest)?
            };
            model.text = format!("{instruction}\n{PREVIOUS}");
            model.validate()?;
            model
        } else {
            action(current, part)?
        };
        if i == 0 && step.text.contains(PREVIOUS) {
            return Err("第一步没有上一步结果".into());
        }
        steps.push(step);
    }
    Ok(Some(Draft {
        name: "Chrome 后台网页操作".to_string(),
        steps,
        trigger,
        offset_minutes,
    }))
}
impl Draft {
    pub(crate) fn check_mode(&self, background: bool) -> Result<()> {
        if background {
            crate::automation_plan::validate_background_steps(&self.steps)
        } else if self.steps.iter().any(|s| s.kind == Kind::Browser) {
            Err("请先开启「仅后台操作」再使用浏览器扩展".into())
        } else {
            Ok(())
        }
    }

    pub(crate) fn check_browser_request(
        &self,
        description: &str,
        intent: &str,
        local: Option<&Draft>,
    ) -> Result<()> {
        const ERROR: &str = "浏览器草案与原文不一致。请在描述中明确写出网址、动作、控件名称和内容，或改用手动编排。";
        // A locally recognized command already has an exact, checkable
        // interpretation. Preserve the requested sites, timing and order.
        if let Some(local) = local {
            return if local.trigger == self.trigger
                && local.offset_minutes == self.offset_minutes
                && local.steps == self.steps
            {
                Ok(())
            } else {
                Err(ERROR.into())
            };
        }
        // For less structured wording allow one explicit site and one
        // operation, followed by an optional analysis. Do not guess a sequence.
        let (trigger, offset, _) = crate::automation_language::timing(description.trim())?;
        if trigger != self.trigger
            || offset != self.offset_minutes
            || self.steps.len() > 2
            || self
                .steps
                .get(1)
                .is_some_and(|s| s.kind != Kind::Ai || !s.text.contains(PREVIOUS))
        {
            return Err(ERROR.into());
        }
        let words = intent
            .split(|c: char| c.is_whitespace() || "，。；：！？、（）<>".contains(c))
            .collect::<Vec<_>>();
        let verbs = words
            .iter()
            .filter(|w| !w.contains("://"))
            .copied()
            .collect::<Vec<_>>()
            .join(" ");
        let has = |keys: &[&str]| keys.iter().any(|v| verbs.contains(v));
        if intent.matches("://").count() != 1
            || has(&[
                "不要",
                "不能",
                "禁止",
                "请勿",
                "无需",
                "不允许",
                "别点",
                "不点",
                "不填",
                "不搜",
                "不读",
            ])
        {
            return Err(ERROR.into());
        }
        for (i, step) in self.steps.iter().enumerate() {
            if i == 0 && step.text.contains(PREVIOUS) {
                return Err(ERROR.into());
            }
            if step.kind == Kind::Ai
                && i > 0
                && has(&[
                    "整理", "分析", "提取", "汇总", "总结", "概括", "摘要", "生成", "AI",
                ])
            {
                let instruction = step.text.replace(PREVIOUS, "");
                if instruction.contains(['{', '}'])
                    || instruction.trim().is_empty()
                    || !description.contains(instruction.trim())
                    || step.text.matches(PREVIOUS).count() != 1
                {
                    return Err(ERROR.into());
                }
                continue;
            }
            if step.kind != Kind::Browser
                || !words.contains(&step.url.as_str())
                || !description.contains(&step.target)
            {
                return Err(ERROR.into());
            }
            let requested = match step.field.as_str() {
                "read" => has(&[
                    "读", "浏览", "查看", "获取", "查询", "检查", "整理", "提取", "汇总", "总结",
                    "分析", "概括", "摘要",
                ]),
                "search" => has(&["搜索", "搜一下", "查找", "检索"]),
                "click" => has(&["点击", "点开", "按下"]),
                "fill" => has(&["填入", "填写", "输入", "预填"]),
                _ => false,
            };
            let requested_text = description.contains(&step.text)
                || step.text == "{{待办.标题}}" && has(&["待办标题", "任务标题"]);
            if !requested || !requested_text {
                return Err(ERROR.into());
            }
        }
        Ok(())
    }
}
