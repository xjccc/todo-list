//! A browser document preview is bound to one tab, document and insertion point.
use super::{clean, document, fingerprint};
use crate::{
    browser::chrome::{Driver, invoke, send},
    storage::Result,
};
use serde::Deserialize;
use serde_json::{Value, json};

const PAGE: &str = include_str!("document_page.js");
const INVALID: &str = "无法核实飞书文档页面，请检查 Chrome 登录和自动化权限";
const UNKNOWN: &str = "无法确认正文是否已经追加。请核对飞书文档，勿重复执行";
const UNSUPPORTED: &str =
    "无法可靠定位可编辑的正文末尾，未写入。请在飞书中手动填写，或在操作中改用飞书 CLI";

pub(crate) struct Plan {
    pub(super) detail: String,
    url: String,
    tab: String,
    heading: String,
    stamp: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, untagged)]
enum Response {
    Preview { title: String, stamp: String },
    Sent { sent: bool },
    Verified { verified: bool },
    Error { error: String },
}

fn evaluate(driver: Driver, tab: &str, payload: Value) -> Result<Response> {
    let op = if payload.get("text").is_some() {
        "write"
    } else {
        "read"
    };
    let reply = send(
        driver,
        json!({"site":"feishuDocument","op":op,"tab":tab,"url":payload["url"],
        "code":format!("({PAGE}\n)({payload})")}),
    )?;
    let raw = reply.result.filter(|s| s.len() <= 300_000).ok_or(INVALID)?;
    serde_json::from_str(&raw).map_err(|_| INVALID.into())
}

pub(super) fn preview(url: &str, heading: &str, text: &str, allow_open: bool) -> Result<Plan> {
    inspect(&invoke, url, heading, text, allow_open)
}

fn inspect(driver: Driver, url: &str, heading: &str, text: &str, allow_open: bool) -> Result<Plan> {
    document::validate(url, heading, text)?;
    let reply = send(
        driver,
        json!({"site":"feishuDocument","op":"open","url":url,"allowOpen":allow_open}),
    )?;
    if reply.result.is_some() {
        return Err(INVALID.into());
    }
    let tab = reply.tab;
    let mut attempt = 0;
    let (title, stamp) = loop {
        if reply.opened || attempt > 0 {
            #[cfg(not(test))]
            std::thread::sleep(std::time::Duration::from_millis(450));
        }
        match evaluate(driver, &tab, json!({"url":url,"heading":heading}))? {
            Response::Preview { title, stamp }
                if clean(&title, 240) && !stamp.is_empty() && stamp.len() <= 262_144 =>
            {
                break (title, stamp);
            }
            Response::Error { error } if error == "NOT_FOUND" && reply.opened && attempt < 8 => {
                attempt += 1
            }
            Response::Error { error } => {
                return Err(match error.as_str() {
                    "AMBIGUOUS" => "文档内存在多个同名标题或编辑区，未写入，请核对位置",
                    "NOT_FOUND" => "请在 Chrome 登录飞书，确认文档已加载并核对定位标题",
                    "UNWRITABLE" => "正文不可编辑，请核对飞书权限",
                    "UNSUPPORTED" => UNSUPPORTED,
                    _ => INVALID,
                }
                .into());
            }
            _ => return Err(INVALID.into()),
        }
    };
    let location = if heading.is_empty() {
        "文档末尾".to_owned()
    } else {
        format!("「{heading}」章节末尾")
    };
    let digest = fingerprint(json!([url, tab, title, heading, stamp, text]));
    let detail = format!(
        "Chrome · 飞书文档「{title}」\n{url}\n追加至{location} · 请核对当前登录身份和正文\n核对标识 {digest}\n待追加纯文本\n{text}"
    );
    Ok(Plan {
        detail,
        url: url.into(),
        tab,
        heading: heading.into(),
        stamp,
        text: text.into(),
    })
}

pub(super) fn apply(plan: Plan) -> Result<String> {
    commit(&invoke, plan)
}

fn commit(driver: Driver, plan: Plan) -> Result<String> {
    let write =
        json!({"url":plan.url,"heading":plan.heading,"expected":plan.stamp,"text":plan.text});
    // After dispatch even a transport failure may mean a write. Never retry it.
    match evaluate(driver, &plan.tab, write) {
        Ok(Response::Sent { sent: true }) => {}
        Ok(Response::Error { error }) if error == "CHANGED" => {
            return Err("文档或追加位置已变化，请核对原文，勿重复操作".into());
        }
        _ => return Err(UNKNOWN.into()),
    }
    let check = json!({"url":plan.url,"heading":plan.heading,"verify":plan.text});
    #[cfg(not(test))]
    std::thread::sleep(std::time::Duration::from_millis(400));
    match evaluate(driver, &plan.tab, check) {
        Ok(Response::Verified { verified: true }) => {
            Ok("已追加正文并回读核对页面，请在飞书确认保存状态".into())
        }
        _ => Err(UNKNOWN.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::chrome::Reply;
    use std::cell::Cell;
    const URL: &str = "https://team.feishu.cn/docx/Test";
    const TAB: &str = "1/2/3";
    fn response(result: Option<Value>) -> Result<Reply> {
        Ok(Reply {
            tab: TAB.into(),
            opened: false,
            error: None,
            result: result.map(|v| v.to_string()),
        })
    }
    fn plan(tab: &str, stamp: &str, allow: bool) -> Result<Plan> {
        inspect(
            &|r| {
                assert_eq!(r["site"], "feishuDocument");
                assert_eq!(r["url"], URL);
                if r["op"] == "open" {
                    assert_eq!(r["allowOpen"], allow);
                    let mut result = response(None)?;
                    result.tab = tab.into();
                    return Ok(result);
                }
                assert_eq!(r["op"], "read");
                assert_eq!(r["tab"], tab);
                assert!(!r["code"].as_str().unwrap().contains("待追加样本"));
                let mut result = response(Some(json!({"title":"记录","stamp":stamp})))?;
                result.tab = tab.into();
                Ok(result)
            },
            URL,
            "研发",
            "待追加样本",
            allow,
        )
    }
    #[test]
    fn preview_is_read_only_and_bound_to_a_single_target() -> Result<()> {
        let initial = plan(TAB, "v1", true)?;
        assert_eq!(initial.detail, plan(TAB, "v1", false)?.detail);
        assert_ne!(initial.detail, plan("1/2/4", "v1", false)?.detail);
        assert_ne!(initial.detail, plan(TAB, "v2", false)?.detail);
        assert!(
            inspect(
                &|_| panic!(),
                "https://other.invalid/docx/Test",
                "",
                "正文",
                true
            )
            .is_err()
        );
        for reason in [
            "NOT_FOUND",
            "UNWRITABLE",
            "UNSUPPORTED",
            "AMBIGUOUS",
            "private",
        ] {
            let driver = |r: Value| {
                if r["op"] == "open" {
                    response(None)
                } else {
                    assert_eq!(r["op"], "read");
                    response(Some(json!({"error":reason})))
                }
            };
            assert!(
                matches!(inspect(&driver,URL,"","样本",false),Err(e) if !e.contains("private"))
            );
        }
        Ok(())
    }
    #[test]
    fn dispatch_once_on_the_confirmed_tab_and_require_readback() -> Result<()> {
        for mode in [
            "ok",
            "lost",
            "stale",
            "unknown",
            "bad_readback",
            "wrong_tab",
        ] {
            let calls = Cell::new(0);
            let result = commit(
                &|r| {
                    assert_eq!(r["tab"], TAB);
                    assert_eq!(r["url"], URL);
                    assert_eq!(r["site"], "feishuDocument");
                    calls.set(calls.get() + 1);
                    if calls.get() == 1 {
                        assert_eq!(r["op"], "write");
                        return match mode {
                            "lost" => Err("private".into()),
                            "stale" => response(Some(json!({"error":"CHANGED"}))),
                            "unknown" => response(Some(json!({"sent":true,"other":true}))),
                            _ => response(Some(json!({"sent":true}))),
                        };
                    }
                    assert_eq!(r["op"], "read");
                    let mut reply = response(Some(json!({"verified":mode!="bad_readback"})))?;
                    if mode == "wrong_tab" {
                        reply.tab = "1/2/4".into()
                    }
                    Ok(reply)
                },
                plan(TAB, "v1", false)?,
            );
            assert_eq!(result.is_ok(), mode == "ok");
            assert_eq!(
                calls.get(),
                if matches!(mode, "lost" | "stale" | "unknown") {
                    1
                } else {
                    2
                }
            );
        }
        Ok(())
    }
}
