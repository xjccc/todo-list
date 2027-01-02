use super::{Request, clean};
use crate::storage::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

pub(super) trait Api {
    fn account(&self) -> Result<Account>;
    fn call(&self, method: &str, path: &str, params: Value) -> Result<Value>;
}

pub(super) struct Live;

fn parse(raw: &str) -> Result<Value> {
    serde_json::from_str(raw).map_err(|_| "无法读取飞书返回结果，请检查 lark-cli 版本".into())
}

pub(super) fn decode(raw: &str) -> Result<Value> {
    let v = parse(raw)?;
    if v["ok"] != true || v["identity"] != "user" || v["dry_run"] == true || !v["data"].is_object()
    {
        return Err("飞书接口未返回用户身份的有效结果，请检查登录和访问权限".into());
    }
    Ok(v["data"].clone())
}

impl Api for Live {
    fn account(&self) -> Result<Account> {
        let raw = crate::local_tool::lark(&["auth", "status", "--json"], None)?;
        account(&parse(&raw)?)
    }
    fn call(&self, method: &str, path: &str, params: Value) -> Result<Value> {
        let flag = if method == "GET" {
            "--params"
        } else {
            "--data"
        };
        let args = [
            "api", method, path, "--as", "user", "--format", "json", flag, "-",
        ];
        let raw = crate::local_tool::lark(&args, Some(&params.to_string()))?;
        decode(&raw)
    }
}

#[derive(Serialize, PartialEq)]
pub(super) struct Account {
    app: String,
    id: String,
    pub label: String,
}

pub(super) fn account(v: &Value) -> Result<Account> {
    let user = &v["identities"]["user"];
    if v["identity"] != "user" || v["brand"] != "feishu" || user["available"] != true {
        return Err("请在 lark-cli 登录飞书用户账号，机器人身份不可用".into());
    }
    let id = token(&user["openId"])?;
    let label = user["userName"]
        .as_str()
        .filter(|s| clean(s, 80))
        .unwrap_or("用户");
    Ok(Account {
        app: token(&v["appId"])?.into(),
        id: id.into(),
        label: format!("{} · …{}", label, &id[id.len().saturating_sub(6)..]),
    })
}

fn safe_token(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub(super) fn token(v: &Value) -> Result<&str> {
    v.as_str()
        .filter(|s| safe_token(s))
        .ok_or_else(|| "无法核实飞书返回的标识".into())
}

pub(super) struct Address<'a> {
    pub(super) host: &'a str,
    pub(super) wiki: bool,
    pub(super) key: &'a str,
}

pub(super) fn address(url: &str) -> Result<Address<'_>> {
    let err = "请粘贴飞书知识库或电子表格的完整 HTTPS 地址，不带参数和锚点";
    let parsed = Url::parse(url).map_err(|_| err)?;
    let source = url.strip_prefix("https://").ok_or(err)?;
    let (host, path) = source.split_once('/').ok_or(err)?;
    let (kind, key) = path.split_once('/').ok_or(err)?;
    let tenant = host.strip_suffix(".feishu.cn").ok_or(err)?;
    if parsed.host_str() != Some(host)
        || !safe_token(tenant)
        || tenant.contains('_')
        || !safe_token(key)
        || !matches!(kind, "wiki" | "sheets")
    {
        return Err(err.into());
    }
    Ok(Address {
        host,
        wiki: kind == "wiki",
        key,
    })
}

#[derive(Serialize, PartialEq)]
pub(super) struct Target {
    pub account: Account,
    pub tenant: String,
    page: String,
    section: String,
    pub title: String,
    pub book: String,
    pub id: String,
    pub tab: String,
    pub rows: usize,
    pub merges: Vec<Merge>,
}

#[derive(Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Merge {
    pub start_row_index: usize,
    pub end_row_index: usize,
    pub start_column_index: usize,
    pub end_column_index: usize,
}

pub(super) fn list(api: &impl Api, path: &str, mut params: Value) -> Result<Vec<Value>> {
    let mut items = Vec::new();
    let error = "飞书列表信息不完整，无法确认目标唯一";
    for _ in 0..12 {
        let page = api.call("GET", path, params.clone())?;
        items.extend(page["items"].as_array().ok_or(error)?.iter().cloned());
        match page["has_more"].as_bool() {
            Some(false) => return Ok(items),
            Some(true) => {
                let next = page["page_token"]
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 4096)
                    .ok_or(error)?;
                if params["page_token"] == next {
                    return Err(error.into());
                }
                params["page_token"] = json!(next);
            }
            None => return Err(error.into()),
        }
    }
    Err("飞书目录或文档过长，请缩小范围".into())
}

fn only<T>(mut items: impl Iterator<Item = T>, error: &str) -> Result<T> {
    let item = items.next().ok_or(error)?;
    if items.next().is_some() {
        return Err(error.into());
    }
    Ok(item)
}

pub(super) fn resolve_node(api: &impl Api, key: &str, title: &str) -> Result<Value> {
    let result = api.call(
        "GET",
        "/open-apis/wiki/v2/spaces/get_node",
        json!({"token":key}),
    )?;
    let root = &result["node"];
    if root["node_token"] != key || root["node_type"] != "origin" {
        return Err("飞书知识库入口不一致或为快捷方式".into());
    }
    if title.is_empty() || root["title"] == title {
        return Ok(root.clone());
    }
    let space = token(&root["space_id"])?;
    let nodes = list(
        api,
        &format!("/open-apis/wiki/v2/spaces/{space}/nodes"),
        json!({"parent_node_token":key,"page_size":50}),
    )?;
    let node = only(
        nodes.into_iter().filter(|v| v["title"] == title),
        "直属目录中找不到唯一同名飞书页面",
    )?;
    if node["space_id"] != space
        || node["parent_node_token"] != key
        || node["node_type"] != "origin"
    {
        return Err("飞书子页面的目录或类型不匹配".into());
    }
    Ok(node)
}

pub(super) fn heading(block: &Value) -> Result<Option<(u64, String)>> {
    let block_type = block["block_type"]
        .as_u64()
        .ok_or("无法核实飞书文档块类型")?;
    if !(3..=11).contains(&block_type) {
        return Ok(None);
    }
    let level = block_type - 2;
    let runs = block[format!("heading{level}")]["elements"]
        .as_array()
        .ok_or("飞书标题格式无效")?;
    let mut text = String::new();
    for run in runs {
        let Some(s) = run["text_run"]["content"].as_str() else {
            // A mention/image is still a heading boundary, never a text match.
            return Ok(Some((level, String::new())));
        };
        text.push_str(s);
    }
    Ok(Some((level, text.trim().into())))
}

fn embedded(api: &impl Api, doc: &str, name: &str) -> Result<(String, String, String)> {
    let path = format!("/open-apis/docx/v1/documents/{doc}/blocks/{doc}/children");
    let blocks = list(
        api,
        &path,
        json!({"page_size":200,"with_descendants":false}),
    )?;
    let mut found = None;
    let mut sheets = Vec::new();
    let mut inside = name.is_empty();
    for block in &blocks {
        if block["parent_id"] != doc {
            return Err("飞书文档块层级不符".into());
        }
        if name.is_empty() {
            // This listing omits descendants, so a child could hide another sheet.
            if let Some(children) = block.get("children")
                && !children.as_array().is_some_and(Vec::is_empty)
            {
                return Err("页面含未核实的子块，无法确认表格唯一，请指定定位标题".into());
            }
            // A native table or bitable also makes a page-wide choice unsafe.
            let kind = block["block_type"]
                .as_u64()
                .ok_or("无法核实飞书文档块类型")?;
            if matches!(kind, 18 | 31) {
                return Err("页面含多维表格或普通文档表格，请指定定位标题".into());
            }
        } else if let Some((level, text)) = heading(block)? {
            if text == name {
                if found.is_some() {
                    return Err("飞书文档存在同名标题，请核对范围".into());
                }
                found = Some((level, token(&block["block_id"])?));
                inside = true;
            } else if found.is_some_and(|(previous, _)| level <= previous) {
                inside = false;
            }
        }
        if inside && block["block_type"] == 30 {
            sheets.push(block);
        }
    }
    let (section, error) = if name.is_empty() {
        ("", "页面需要唯一的嵌入电子表格，请核对链接或指定定位标题")
    } else {
        let (_, section) = found.ok_or("没有匹配的飞书文档标题")?;
        (
            section,
            "标题下需要唯一的嵌入电子表格，普通文档表格或图片无法填写",
        )
    };
    let block = only(sheets.into_iter(), error)?;
    let combined = token(&block["sheet"]["token"])?;
    let (book, id) = combined
        .rsplit_once('_')
        .filter(|(key, id)| safe_token(key) && safe_token(id))
        .ok_or("无法核实嵌入表格标识")?;
    Ok((
        book.into(),
        id.into(),
        format!("{}:{}", section, token(&block["block_id"])?),
    ))
}

pub(super) fn check_domain(info: &Value, host: &str) -> Result<()> {
    if let Some(link) = info["url"].as_str().filter(|s| !s.is_empty()) {
        let url = Url::parse(link).map_err(|_| "飞书返回了无效的文档地址")?;
        if url.scheme() != "https" || url.host_str() != Some(host) {
            return Err("飞书返回的文档域名与入口不符，请核对组织和登录账号".into());
        }
    }
    Ok(())
}

pub(super) fn resolve(api: &impl Api, request: &Request) -> Result<Target> {
    let (target, width) = resolve_table(api, &request.url, &request.title, &request.heading)?;
    if width <= request.layout.headers.len() {
        return Err("飞书工作表列数不足".into());
    }
    Ok(target)
}

// A link-based edit uses the actual shape of the sheet, with no assumed
// section column, parent directory, week or preconfigured list of columns.
pub(super) fn resolve_table(
    api: &impl Api,
    url: &str,
    page_title: &str,
    heading: &str,
) -> Result<(Target, usize)> {
    let account = api.account()?;
    let (host, page, title, book, embedded_id, section) =
        if page_title.is_empty() && url.contains(".feishu.cn/docx/") {
            let (host, doc, title) = super::document::linked_document(api, url)?;
            let (book, id, section) = embedded(api, &doc, heading)?;
            (host, doc, title, book, Some(id), section)
        } else {
            let Address { host, wiki, key } = address(url)?;
            let (page, title, book, embedded_id, section) = if wiki {
                let node = resolve_node(api, key, page_title)?;
                check_domain(&node, host)?;
                let page = token(&node["node_token"])?.to_string();
                let title = node["title"]
                    .as_str()
                    .filter(|s| clean(s, 240))
                    .ok_or("飞书页面标题不完整")?
                    .to_string();
                let obj = token(&node["obj_token"])?;
                match node["obj_type"].as_str() {
                    Some("sheet") => (page, title, obj.into(), None, String::new()),
                    Some("docx") => {
                        let (book, id, section) = embedded(api, obj, heading)?;
                        (page, title, book, Some(id), format!("{obj}:{section}"))
                    }
                    _ => return Err("该飞书页面需要是新版文档或电子表格".into()),
                }
            } else {
                let response = api.call(
                    "GET",
                    &format!("/open-apis/sheets/v3/spreadsheets/{key}"),
                    json!({}),
                )?;
                let info = &response["spreadsheet"];
                check_domain(info, host)?;
                let title = info["title"]
                    .as_str()
                    .filter(|s| clean(s, 240))
                    .ok_or("飞书表格缺少标题")?;
                if info["token"] != key || !page_title.is_empty() && title != page_title {
                    return Err("飞书电子表格的标识或标题不匹配".into());
                }
                (key.into(), title.into(), key.into(), None, String::new())
            };
            (host, page, title, book, embedded_id, section)
        };
    let data = api.call(
        "GET",
        &format!("/open-apis/sheets/v3/spreadsheets/{book}/sheets/query"),
        json!({}),
    )?;
    let tabs = data["sheets"].as_array().ok_or("无法读取飞书工作表")?;
    let tab = only(
        tabs.iter().filter(|t| match &embedded_id {
            Some(id) => t["sheet_id"] == *id,
            None => heading.is_empty() || t["title"] == heading,
        }),
        "未定位到唯一的飞书工作表",
    )?;
    let title_tab = tab["title"]
        .as_str()
        .filter(|s| clean(s, 240))
        .ok_or("飞书工作表缺少名称")?;
    let size = &tab["grid_properties"];
    let rows = size["row_count"]
        .as_u64()
        .filter(|r| (2..=5000).contains(r))
        .ok_or("飞书工作表需在 2 至 5000 行以内")? as usize;
    let width = size["column_count"].as_u64().ok_or("飞书工作表缺少列数")? as usize;
    let id = token(&tab["sheet_id"])?;
    if width == 0
        || tab["hidden"] != false
        || tab["resource_type"] != "sheet"
        || tabs.iter().filter(|entry| entry["sheet_id"] == id).count() != 1
        || data
            .get("has_more")
            .is_some_and(|more| more.as_bool() != Some(false))
    {
        return Err("飞书工作表不可见、类型不符或列数不足".into());
    }
    let mut merges: Vec<Merge> = if tab["merges"].is_null() {
        vec![]
    } else {
        serde_json::from_value(tab["merges"].clone()).map_err(|_| "无法确认合并单元格范围")?
    };
    merges.sort_unstable();
    if merges.iter().any(|m| {
        m.start_row_index >= m.end_row_index
            || m.end_row_index > rows
            || m.start_column_index >= m.end_column_index
            || m.end_column_index > width
    }) {
        return Err("飞书合并单元格范围异常".into());
    }
    Ok((
        Target {
            account,
            tenant: host.into(),
            page,
            section,
            title,
            book,
            id: id.into(),
            tab: title_tab.into(),
            rows,
            merges,
        },
        width,
    ))
}

// A failed or lost receipt is not permission to resend. Both callers
// independently reread the sheet, even when the acknowledgement is invalid.
pub(super) fn send_ranges(api: &impl Api, target: &Target, ranges: &[Value]) -> bool {
    let sent = api.call(
        "POST",
        &format!(
            "/open-apis/sheets/v2/spreadsheets/{}/values_batch_update",
            target.book
        ),
        json!({"valueRanges":ranges}),
    );
    sent.as_ref().is_ok_and(|v| {
        v["spreadsheetToken"] == target.book
            && v["responses"].as_array().is_some_and(|rs| {
                rs.len() == ranges.len()
                    && rs.iter().zip(ranges).all(|(r, w)| {
                        r["spreadsheetToken"] == target.book && r["updatedRange"] == w["range"]
                    })
            })
    })
}
