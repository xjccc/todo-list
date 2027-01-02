//! Bind a single append or comment to one visible editor and one approval.
use super::{CHANGED, Driver, INVALID, PAGE, Page, Snapshot, invoke, pause, send};
use crate::{automation_plan::Step, storage::Result};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const SCRIPT: &str = include_str!("yunxiao_notes.js");

pub(crate) struct Plan {
    pub(crate) detail: String,
    step: Step,
    tab: String,
    item: Snapshot,
    before: String,
}

impl Plan {
    fn call(&self, driver: Driver, phase: &str) -> Result<Value> {
        let args = json!({"url":self.step.url,"item":self.item,"field":self.step.field,"phase":phase,
            "before":self.before,"text":self.step.text});
        let reply = send(
            driver,
            json!({"op":if matches!(phase,"read"|"verify"){"read"}else{"write"},
            "site":"yunxiao","url":self.step.url,"tab":self.tab,
            "code":format!("({SCRIPT}\n)({args},({PAGE}\n))")}),
        )?;
        let data = reply.result.filter(|s| s.len() <= 32768).ok_or(INVALID)?;
        let result: Value = serde_json::from_str(&data).map_err(|_| INVALID)?;
        if let Some(error) = result.get("error") {
            return Err(match error.as_str() {
                Some("login") if matches!(phase, "open" | "read") => super::LOGIN_REQUIRED,
                Some("draft") => "云效编辑器已有草稿或内容已变化，请先核对原文",
                Some("ambiguous") => "无法唯一定位当前工作项的编辑器或提交按钮",
                Some("rich") => "原文含复杂富文本，无法核对追加位置",
                Some("caret") => "无法核实描述的插入位置",
                _ => CHANGED,
            }
            .into());
        }
        Ok(result)
    }
}

impl Plan {
    pub(crate) fn page_binding(&self) -> (&str, &str) {
        (&self.tab, &self.item.stamp)
    }
}

pub(crate) fn preview(step: &Step, allow_open: bool) -> Result<Plan> {
    inspect(&invoke, step, allow_open)
}
fn inspect(driver: Driver, step: &Step, allow_open: bool) -> Result<Plan> {
    step.validate_yunxiao()?;
    if !matches!(step.field.as_str(), "description" | "comment") || step.text.trim() != step.text {
        return Err("请核对云效描述或评论内容".into());
    }
    let reply = send(
        driver,
        json!({"site":"yunxiao","op":"open","url":step.url,"allowOpen":allow_open}),
    )?;
    let page = Page::from_reply(driver, &step.url, reply);
    let item = page.read_before_edit(true)?;
    if item.blocked.is_some() {
        return Err(item.blocker().unwrap_or(INVALID).into());
    }
    let mut plan = Plan {
        detail: String::new(),
        step: step.clone(),
        tab: page.tab,
        item,
        before: String::new(),
    };
    let result = plan.call(driver, "read")?;
    plan.before = result["before"]
        .as_str()
        .filter(|s| s.len() <= 16000)
        .ok_or(INVALID)?
        .into();
    let summary = if step.field == "comment" {
        let rows: Vec<String> = serde_json::from_str(&plan.before).map_err(|_| INVALID)?;
        format!(
            "已有 {} 条动态，将公开提交一条评论，可能通知相关人员",
            rows.len()
        )
    } else if step.url.rsplit('/').nth(1) == Some("req")
        && (plan.before == "目标：" || plan.before.starts_with("目标：\n"))
        && step.text.starts_with("目标：")
        && step.text.chars().count() > 3
        && !step.text.contains(['\n', '\r'])
    {
        "填入原描述的空白目标行，保留其余段落".into()
    } else {
        format!("保留原描述 {} 字，追加到末尾", plan.before.chars().count())
    };
    let digest = Sha256::digest(json!([step, plan.tab, plan.item, plan.before]).to_string());
    let digest = URL_SAFE_NO_PAD.encode(digest);
    plan.detail = format!(
        "{} · {} · {}\n{summary}\n核对标识 {digest}",
        plan.item.number, plan.item.title, plan.item.status
    );
    Ok(plan)
}

pub(crate) fn apply(plan: Plan, guard: impl Fn() -> Result<()>) -> Result<String> {
    commit(&invoke, plan, guard).map_err(|err| {
        if err == super::LOGIN_REQUIRED {
            err
        } else {
            format!("{err}。请核对云效原文、草稿和提交结果，勿重复操作")
        }
    })
}
fn commit(driver: Driver, plan: Plan, guard: impl Fn() -> Result<()>) -> Result<String> {
    for phase in ["open", "insert", "submit", "verify", "verify"] {
        for attempt in 0..8 {
            guard()?;
            let receipt = plan.call(driver, phase)?;
            if receipt == json!({"ok":true}) {
                break;
            }
            // Only a wait receipt emitted before interaction permits polling.
            if receipt != json!({"wait":true}) || phase == "open" || attempt == 7 {
                return Err(format!(
                    "未核实云效{}",
                    match phase {
                        "open" => "编辑器打开结果",
                        "insert" => "编辑位置",
                        "submit" => "待提交内容，未点击提交",
                        _ => "保存后的页面内容",
                    }
                ));
            }
            pause();
        }
        pause();
    }
    Ok(if plan.step.field == "comment" {
        "云效页面已显示一条新增的同文评论，请在云效核对最终保存状态"
    } else {
        "已核对云效描述追加结果"
    }
    .into())
}
