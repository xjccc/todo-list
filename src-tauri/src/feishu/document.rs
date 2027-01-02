//! Append only direct children of the page, in one revision-scoped request.
use super::api::{self, Account, Api, Live, check_domain, list, resolve_node, token};
use super::{clean, fingerprint};
use crate::storage::Result;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use url::Url;

const PAGE_SIZE: usize = 200;
// api::list stops after twelve pages. Leave room to read back the insert.
const MAX_CHILDREN: usize = 12 * PAGE_SIZE;
const CHANGED: &str = "飞书账号、文档版本、追加位置或内容已变化，请重新预览，本次未写入";
const UNCERTAIN: &str = "飞书追加结果不确定，请核对文档，勿重复执行，未自动重试";

pub(crate) struct Plan {
    pub detail: String,
    url: String,
    account: Account,
    doc: Document,
    index: usize,
    ids: Vec<String>,
    lines: Vec<String>,
}

struct Address<'a> {
    host: &'a str,
    kind: &'a str,
    key: &'a str,
}

pub(crate) fn validate(url: &str, heading: &str, text: &str) -> Result<()> {
    address(url, heading)?;
    paragraphs(text).map(drop)
}

pub(super) fn validate_url(url: &str) -> Result<()> {
    address(url, "").map(drop)
}

pub(super) fn linked_document<'a>(
    api: &impl Api,
    url: &'a str,
) -> Result<(&'a str, String, String)> {
    let link = address(url, "")?;
    if link.kind != "docx" {
        return Err("请使用新版飞书文档的直接链接".into());
    }
    let doc = Document::read(api, &link)?;
    Ok((link.host, doc.id, doc.title))
}

fn address<'a>(url: &'a str, heading: &str) -> Result<Address<'a>> {
    let error = "请粘贴飞书知识库或新版文档的完整 HTTPS 纯链接，不带参数和锚点";
    let source = url.strip_prefix("https://").ok_or(error)?;
    let (host, path) = source.split_once('/').ok_or(error)?;
    let (kind, key) = path.split_once('/').ok_or(error)?;
    let tenant = host.strip_suffix(".feishu.cn").ok_or(error)?;
    if !(1..=63).contains(&tenant.len())
        || tenant.starts_with('-')
        || tenant.ends_with('-')
        || !tenant
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        || !matches!(kind, "wiki" | "docx")
        || key.len() > 128
        || token(&json!(key)).is_err()
        || Url::parse(url).map_err(|_| error)?.host_str() != Some(host)
    {
        return Err(error.into());
    }
    if !heading.is_empty()
        && (!clean(heading, 80) || heading.contains("{{") || heading.contains("}}"))
    {
        return Err("请填写 80 字以内的飞书定位标题原文，留空将追加到文档末尾".into());
    }
    Ok(Address { host, kind, key })
}

fn paragraphs(text: &str) -> Result<Vec<String>> {
    if text.chars().count() > 2000 || text.trim().is_empty() {
        return Err("飞书正文需为 1 至 2000 个字符".into());
    }
    let normalized = text.replace("\r\n", "\n");
    if normalized.chars().any(|c| {
        (c.is_control() && c != '\n')
            || matches!(c,
            '\u{061c}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2066}'..='\u{2069}' | '\u{feff}')
    }) {
        return Err("飞书正文含有无效控制字符".into());
    }
    let lines: Vec<_> = normalized.split('\n').map(str::to_owned).collect();
    if lines.len() > 50 {
        return Err("飞书正文单次最多追加 50 段".into());
    }
    Ok(lines)
}

#[derive(Serialize, PartialEq)]
struct Document {
    id: String,
    title: String,
    revision: u64,
}

impl Document {
    fn read(api: &impl Api, link: &Address) -> Result<Self> {
        let id = if link.kind == "wiki" {
            let node = resolve_node(api, link.key, "")?;
            check_domain(&node, link.host)?;
            if node["obj_type"] != "docx" {
                return Err("知识库链接必须指向新版飞书文档".into());
            }
            token(&node["obj_token"])?.to_owned()
        } else {
            link.key.to_owned()
        };
        let data = api.call(
            "GET",
            &format!("/open-apis/docx/v1/documents/{id}"),
            json!({}),
        )?;
        let doc = &data["document"];
        check_domain(doc, link.host)?;
        if doc["document_id"] != id {
            return Err("飞书返回的文档标识与入口不符".into());
        }
        let title = doc["title"]
            .as_str()
            .filter(|s| clean(s, 240))
            .ok_or("无法核实飞书文档标题")?;
        let revision = doc["revision_id"]
            .as_u64()
            .filter(|r| *r > 0)
            .ok_or("无法核实飞书文档版本")?;
        Ok(Self {
            id,
            title: title.into(),
            revision,
        })
    }

    fn path(&self) -> String {
        format!(
            "/open-apis/docx/v1/documents/{0}/blocks/{0}/children",
            self.id
        )
    }

    fn blocks(&self, api: &impl Api) -> Result<Vec<Value>> {
        list(
            api,
            &self.path(),
            json!({
                "document_revision_id":self.revision, "page_size":PAGE_SIZE, "with_descendants":false
            }),
        )
    }
}

fn block_ids<'a>(blocks: &'a [Value], doc: &str) -> Result<Vec<&'a str>> {
    let mut seen = HashSet::new();
    blocks
        .iter()
        .map(|block| {
            let id = token(&block["block_id"])?;
            if block["parent_id"] != doc || id == doc || !seen.insert(id) {
                return Err("飞书文档块层级或标识异常".into());
            }
            Ok(id)
        })
        .collect()
}

struct Position {
    section: Option<(usize, u64)>,
    index: usize,
}

// Scan past the first boundary to catch duplicate headings on later pages.
fn position(blocks: &[Value], name: &str) -> Result<Position> {
    if name.is_empty() {
        return Ok(Position {
            section: None,
            index: blocks.len(),
        });
    }
    let mut section = None;
    let mut index = blocks.len();
    for (i, block) in blocks.iter().enumerate() {
        if let Some((level, text)) = api::heading(block)? {
            if text == name {
                if section.is_some() {
                    return Err("飞书文档有同名顶层标题，无法唯一定位".into());
                }
                section = Some((i, level));
            } else if section.is_some_and(|(_, start)| level <= start) {
                index = index.min(i);
            }
        }
    }
    if section.is_none() {
        return Err("飞书文档中没有匹配的顶层标题".into());
    }
    Ok(Position { section, index })
}

pub(crate) fn preview(url: &str, heading: &str, text: &str) -> Result<Plan> {
    prepare(&Live, url, heading, text)
}

fn prepare(api: &impl Api, url: &str, heading: &str, text: &str) -> Result<Plan> {
    let link = address(url, heading)?;
    let lines = paragraphs(text)?;
    let account = api.account()?;
    let doc = Document::read(api, &link)?;
    let blocks = doc.blocks(api)?;
    if blocks.len() + lines.len() > MAX_CHILDREN {
        return Err("追加后顶层块超过飞书回读范围，本次未写入".into());
    }
    let ids = block_ids(&blocks, &doc.id)?;
    let Position { section, index } = position(&blocks, heading)?;
    let location = match section {
        Some((_, level)) => format!("{level} 级标题「{heading}」章节末尾"),
        None => "文档末尾".into(),
    };
    let digest = fingerprint(json!([
        url, account, doc, heading, section, index, ids, text
    ]));
    let detail = format!(
        "飞书入口域名 {} · 账号 {}\n文档「{}」· 版本 {} · {location}（第 {} 个顶层块起）\n核对标识 {digest}\n待追加纯文本（共 {} 段）\n{}",
        link.host,
        account.label,
        doc.title,
        doc.revision,
        index + 1,
        lines.len(),
        lines.join("\n")
    );
    // The worker compares this complete preview before claiming the action.
    // A historical page can still be readable after the latest revision changes.
    if Document::read(api, &link)? != doc || api.account()? != account {
        return Err(CHANGED.into());
    }
    Ok(Plan {
        detail,
        url: url.into(),
        account,
        doc,
        index,
        ids: ids.into_iter().map(str::to_owned).collect(),
        lines,
    })
}

pub(crate) fn apply(plan: Plan) -> Result<String> {
    commit(&Live, plan, crate::local_tool::lark)
}

fn commit(
    api: &impl Api,
    plan: Plan,
    run: impl FnOnce(&[&str], Option<&str>) -> Result<String>,
) -> Result<String> {
    // CLI api rejects '?' in paths. Only the body uses stdin. No reads between
    // the worker's authorization and this single dispatch.
    let path = plan.doc.path();
    let query = json!({"document_revision_id":plan.doc.revision}).to_string();
    let args = [
        "api", "POST", &path, "--as", "user", "--format", "json", "--params", &query, "--data", "-",
    ];
    let children: Vec<_> = plan
        .lines
        .iter()
        .map(|line| {
            json!({
                "block_type":2, "text":{"elements":[{"text_run":{"content":line}}]}
            })
        })
        .collect();
    let body = json!({"index":plan.index, "children":children});
    let count = plan.lines.len();
    run(&args, Some(&body.to_string()))
        .and_then(|raw| api::decode(&raw))
        .and_then(|receipt| verify(api, plan, &receipt))
        .map_err(|_| UNCERTAIN)?;
    Ok(format!("飞书文档已追加并回读核对 {count} 段正文"))
}

fn check_text(blocks: &[Value], lines: &[String]) -> Result<()> {
    if blocks.len() != lines.len() {
        return Err(UNCERTAIN.into());
    }
    for (block, line) in blocks.iter().zip(lines) {
        let runs = block["text"]["elements"].as_array().ok_or(UNCERTAIN)?;
        let mut text = String::new();
        for run in runs {
            text.push_str(run["text_run"]["content"].as_str().ok_or(UNCERTAIN)?);
        }
        if block["block_type"] != 2 || text != *line {
            return Err(UNCERTAIN.into());
        }
    }
    Ok(())
}

fn verify(api: &impl Api, mut plan: Plan, receipt: &Value) -> Result<()> {
    let created = receipt["children"].as_array().ok_or(UNCERTAIN)?;
    check_text(created, &plan.lines)?;
    let added = block_ids(created, &plan.doc.id)?;
    // A revision-scoped edit is not guaranteed to reject concurrent changes.
    // Treat a jump as ambiguous even when no top-level block was moved.
    plan.doc.revision = plan.doc.revision.checked_add(1).ok_or(UNCERTAIN)?;
    if receipt["document_revision_id"] != plan.doc.revision {
        return Err(UNCERTAIN.into());
    }
    if Document::read(api, &address(&plan.url, "")?)? != plan.doc {
        return Err(UNCERTAIN.into());
    }
    let blocks = plan.doc.blocks(api)?;
    let start = plan.index;
    plan.ids
        .splice(start..start, added.into_iter().map(str::to_owned));
    if block_ids(&blocks, &plan.doc.id)? != plan.ids || api.account()? != plan.account {
        return Err(UNCERTAIN.into());
    }
    check_text(&blocks[start..start + plan.lines.len()], &plan.lines)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    const WIKI: &str = "https://team.feishu.cn/wiki/Node";
    const DIRECT: &str = "https://team.feishu.cn/docx/Doc";
    const CHILDREN: &str = "/open-apis/docx/v1/documents/Doc/blocks/Doc/children";

    struct Fake {
        user: &'static str,
        node: Value,
        doc: Value,
        blocks: Vec<Value>,
        reads: Cell<usize>,
        change_during_list: bool,
    }

    fn paragraph(id: &str, text: &str) -> Value {
        json!({"parent_id":"Doc", "block_id":id,"block_type":2,
            "text":{"elements":[{"text_run":{"content":text}}]}})
    }

    fn server() -> Fake {
        Fake {
            user: "ou_first_123456",
            node: json!({"node_type":"origin","node_token":"Node","obj_type":"docx","obj_token":"Doc"}),
            doc: json!({"document_id":"Doc","title":"周报","revision_id":7}),
            blocks: vec![
                json!({"parent_id":"Doc","block_id":"a","block_type":4,"heading2":{"elements":[{"text_run":{"content":"进"}},{"text_run":{"content":"度"}}]}}),
                json!({"parent_id":"Doc","block_id":"b","block_type":5,"heading3":{"elements":[{"text_run":{"content":"子标题"}}]}}),
                paragraph("c", "旧正文"),
                json!({"parent_id":"Doc","block_id":"d","block_type":3,"heading1":{"elements":[{"mention_user":{}}]}}),
            ],
            reads: Cell::new(0),
            change_during_list: false,
        }
    }

    impl Api for Fake {
        fn account(&self) -> Result<Account> {
            self.reads.set(self.reads.get() + 1);
            api::account(
                &json!({"brand":"feishu","appId":"cli_hidden","identity":"user",
                "identities":{"user":{"available":true,"openId":self.user,"userName":"小明"}}}),
            )
        }

        fn call(&self, method: &str, path: &str, params: Value) -> Result<Value> {
            self.reads.set(self.reads.get() + 1);
            assert_eq!(method, "GET");
            match path {
                "/open-apis/wiki/v2/spaces/get_node" => {
                    assert_eq!(params, json!({"token":"Node"}));
                    Ok(json!({"node":self.node}))
                }
                "/open-apis/docx/v1/documents/Doc" => {
                    let mut doc = self.doc.clone();
                    if self.change_during_list && self.reads.get() > 3 {
                        doc["revision_id"] = json!(8);
                    }
                    Ok(json!({"document":doc}))
                }
                CHILDREN => {
                    assert_eq!(params["document_revision_id"], self.doc["revision_id"]);
                    assert_eq!(params["with_descendants"], false);
                    let cut = self.blocks.len().min(2);
                    if params["page_token"] == "p2" {
                        Ok(json!({"items":self.blocks[cut..],"has_more":false}))
                    } else {
                        assert!(params["page_token"].is_null());
                        Ok(
                            json!({"items":self.blocks[..cut],"has_more":cut<self.blocks.len(),"page_token":"p2"}),
                        )
                    }
                }
                _ => panic!("unexpected request {path}"),
            }
        }
    }

    fn response(created: &[Value]) -> String {
        json!({"ok":true,"identity":"user","data":{"document_revision_id":8,"children":created}})
            .to_string()
    }

    #[test]
    fn pure_links_and_literal_headings_only() {
        assert!(validate(WIKI, "进度", "文字").is_ok());
        assert!(validate(DIRECT, "", "文字").is_ok());
        for url in [
            "https://team.feishu.cn/wiki/",
            "https://team.feishu.cn/docx/a?b",
            "https://team.feishu.cn/docx/a#b",
            "https://team.feishu.cn/docx/a/b",
            "http://team.feishu.cn/docx/a",
            "https://team.feishu.cn/sheets/a",
            "https://team.feishu.cn.evil/docx/a",
            "https://x@team.feishu.cn/docx/a",
            "https://-team.feishu.cn/wiki/a",
            "https://team.feishu.cn/wiki/a%2fb",
        ] {
            assert!(validate(url, "", "文字").is_err(), "{url}");
        }
        for name in [" ", "进\n度", "{{标题}}", "进\u{202e}度"] {
            assert!(validate(WIKI, name, "文字").is_err());
        }
    }

    #[test]
    fn validates_all_content_before_any_reads() {
        let api = server();
        for text in [
            " ",
            "\n",
            "1\r2",
            "1\0",
            "a\u{202e}b",
            "a\t",
            "a\u{200b}",
            &"文".repeat(2001),
            &"a\n".repeat(50),
        ] {
            assert!(prepare(&api, DIRECT, "", text).is_err());
        }
        assert_eq!(api.reads.get(), 0);
        assert_eq!(paragraphs(&"a\n".repeat(49)).unwrap().len(), 50);
    }

    #[test]
    fn preview_shows_every_character_and_binds_private_identity() {
        let mut api = server();
        let text = format!("{}尾", "文".repeat(1999));
        let preview = |a: &Fake| prepare(a, WIKI, "进度", &text).unwrap().detail;
        let detail = preview(&api);
        assert!(detail.ends_with(&text));
        for shown in ["小明", "周报", "版本 7", "进度", "第 4 个", "核对标识"] {
            assert!(detail.contains(shown));
        }
        for hidden in ["旧正文", "cli_hidden", api.user, "子标题"] {
            assert!(!detail.contains(hidden));
        }
        assert_eq!(detail, preview(&api));
        api.user = "ou_other_123456";
        assert_ne!(detail, preview(&api));
        api.user = "ou_first_123456";
        api.blocks[0]["block_id"] = json!("replaced");
        assert_ne!(detail, preview(&api));
        api = server();
        api.doc["revision_id"] = json!(8);
        assert_ne!(detail, preview(&api));
        api = server();
        let altered = prepare(&api, WIKI, "进度", &text.replace('尾', "末")).unwrap();
        assert_ne!(detail.lines().nth(2), altered.detail.lines().nth(2));
    }

    #[test]
    fn reserves_space_for_complete_readback() {
        let mut api = server();
        api.blocks = (0..MAX_CHILDREN - 1)
            .map(|n| paragraph(&n.to_string(), "旧"))
            .collect();
        assert!(prepare(&api, DIRECT, "", "甲").is_ok());
        assert!(prepare(&api, DIRECT, "", "甲\n乙").is_err());
    }

    #[test]
    fn rejects_mismatched_target_and_unstable_revision() {
        for (key, value) in [
            ("obj_type", "sheet"),
            ("node_type", "shortcut"),
            ("node_token", "else"),
            ("obj_token", "bad/id"),
            ("url", "https://other.feishu.cn/wiki/Node"),
        ] {
            let mut api = server();
            api.node[key] = json!(value);
            assert!(prepare(&api, WIKI, "", "x").is_err());
        }
        for (key, value) in [
            ("document_id", json!("else")),
            ("revision_id", json!(0)),
            ("url", json!("https://other.feishu.cn/docx/Doc")),
            ("title", json!("a\nb")),
        ] {
            let mut api = server();
            api.doc[key] = value;
            assert!(prepare(&api, DIRECT, "", "x").is_err());
        }
        let mut api = server();
        api.change_during_list = true;
        assert!(prepare(&api, DIRECT, "", "x").is_err());
    }

    #[test]
    fn fails_closed_on_ambiguous_section_or_invalid_tree() {
        let mut api = server();
        assert!(prepare(&api, WIKI, "没找到", "x").is_err());
        let mut duplicate = api.blocks[0].clone();
        duplicate["block_id"] = json!("another");
        api.blocks.push(duplicate);
        assert!(prepare(&api, WIKI, "进度", "x").is_err());
        api.blocks.pop();
        api.blocks[2]["parent_id"] = json!("nested");
        assert!(prepare(&api, WIKI, "进度", "x").is_err());
        api.blocks[2] = paragraph("b", "重复标识");
        assert!(prepare(&api, DIRECT, "", "x").is_err());
    }

    #[test]
    fn dispatches_first_with_separate_query_and_stdin_then_verifies_new_blocks() {
        let mut api = server();
        let plan = prepare(&api, WIKI, "进度", " 甲 \r\n\n# 乙").unwrap();
        assert!(plan.detail.ends_with(" 甲 \n\n# 乙"));
        let created = [
            paragraph("x", " 甲 "),
            paragraph("y", ""),
            paragraph("z", "# 乙"),
        ];
        api.doc["revision_id"] = json!(8);
        api.blocks.splice(3..3, created.clone());
        let before = api.reads.get();
        let result = commit(&api, plan, |args, stdin| {
            assert_eq!(api.reads.get(), before);
            assert_eq!(
                args,
                [
                    "api",
                    "POST",
                    CHILDREN,
                    "--as",
                    "user",
                    "--format",
                    "json",
                    "--params",
                    r#"{"document_revision_id":7}"#,
                    "--data",
                    "-"
                ]
            );
            assert_eq!(
                serde_json::from_str::<Value>(stdin.unwrap()).unwrap(),
                json!({"index":3,"children":[
                    {"block_type":2,"text":{"elements":[{"text_run":{"content":" 甲 "}}]}},
                    {"block_type":2,"text":{"elements":[{"text_run":{"content":""}}]}},
                    {"block_type":2,"text":{"elements":[{"text_run":{"content":"# 乙"}}]}}
                ]})
            );
            Ok(response(&created))
        })
        .unwrap();
        assert!(result.contains("3 段"));
        assert!(api.reads.get() > before);
    }

    #[test]
    fn empty_heading_appends_after_last_child_including_empty_document() {
        for len in [0, 4] {
            let mut api = server();
            api.blocks.truncate(len);
            let plan = prepare(&api, DIRECT, "", "末尾").unwrap();
            assert!(plan.detail.contains("文档末尾"));
            api.doc["revision_id"] = json!(8);
            let added = paragraph("new", "末尾");
            api.blocks.push(added.clone());
            commit(&api, plan, |_, stdin| {
                assert_eq!(
                    serde_json::from_str::<Value>(stdin.unwrap()).unwrap()["index"],
                    len
                );
                Ok(response(&[added]))
            })
            .unwrap();
        }
    }

    #[test]
    fn uncertain_outcomes_never_trigger_a_second_write_or_leak_details() {
        for fault in [
            "lost",
            "dry_run",
            "receipt",
            "revision",
            "revision_jump",
            "wrong_id",
            "content",
            "shift",
            "account",
            "old_missing",
        ] {
            let mut api = server();
            let plan = prepare(&api, DIRECT, "进度", "新增").unwrap();
            api.doc["revision_id"] = json!(8);
            let added = paragraph("new", "新增");
            api.blocks.insert(3, added.clone());
            match fault {
                "revision" | "revision_jump" => api.doc["revision_id"] = json!(9),
                "wrong_id" => api.blocks[3]["block_id"] = json!("else"),
                "content" => api.blocks[3] = paragraph("new", "错字"),
                "shift" => api.blocks.swap(3, 4),
                "account" => api.user = "ou_other_123456",
                "old_missing" => {
                    api.blocks.remove(0);
                }
                _ => {}
            }
            let mut writes = 0;
            let error = commit(&api, plan, |_, _| {
                writes += 1;
                match fault {
                    "lost" => Err("private".into()),
                    "revision_jump" => Ok(json!({"ok":true,"identity":"user","data":{
                        "document_revision_id":9,"children":[added]}})
                    .to_string()),
                    "dry_run" => Ok(
                        json!({"ok":true,"identity":"user","dry_run":true,"data":{}}).to_string(),
                    ),
                    "receipt" => Ok(response(&[paragraph("new", "private")])),
                    _ => Ok(response(&[added])),
                }
            })
            .unwrap_err();
            assert_eq!(writes, 1);
            assert_eq!(error, UNCERTAIN, "{fault}");
        }
    }
}
