use super::*;
use api::Account;
use serde_json::Value;
use std::cell::{Cell, RefCell};

const URL: &str = "https://example.feishu.cn/wiki/parent";
const PAGE: &str = "20270103-成果";
const MEMBER: &str = "成员甲";
const LAYOUT: &str = "事项|阶段|详情|时间\n交付|跟进";
const ROWS: &str =
    r#"[["交付","调整","通过","修复标签","2027/01/03"],["跟进","核对","测试","",""]]"#;

struct Fake {
    auth: Value,
    root: Value,
    nodes: Vec<Value>,
    blocks: Vec<Value>,
    tab: Value,
    extra_tabs: Vec<Value>,
    data: RefCell<Vec<Value>>,
    write_count: Cell<usize>,
    revision: Cell<u64>,
    unscoped: bool,
    malformed: bool,
    stale: bool,
    lost: bool,
    disagree: bool,
    collateral: bool,
}

fn server() -> Fake {
    Fake {
        auth: json!({"brand":"feishu","appId":"cli_ab","identity":"user","identities":{"user":{"available":true,"openId":"ou_user","userName":"甲"}}}),
        root: json!({"node_type":"origin","space_id":"9","node_token":"parent","title":"入口",
            "obj_type":"docx","obj_token":"document"}),
        nodes: vec![
            json!({"title":PAGE,"space_id":"9","parent_node_token":"parent","node_type":"origin","node_token":"child","obj_type":"docx","obj_token":"document"}),
        ],
        blocks: vec![
            json!({"block_type":4,"parent_id":"document","block_id":"h","heading2":{"elements":[{"text_run":{"content":"成员"}},{"text_run":{"content":"甲"}}]}}),
            json!({"block_type":30,"parent_id":"document","block_id":"s","sheet":{"token":"book_tab"}}),
            json!({"block_type":3,"parent_id":"document","block_id":"h2","heading1":{"elements":[{"text_run":{"content":"其他"}}]}}),
            json!({"block_type":30,"parent_id":"document","block_id":"s2","sheet":{"token":"other_unrelated"}}),
        ],
        tab: json!({"sheet_id":"tab","title":MEMBER,"resource_type":"sheet","hidden":false,
            "grid_properties":{"row_count":7,"column_count":5},
            "merges":[{"start_row_index":1,"end_row_index":5,"start_column_index":0,"end_column_index":1},
                      {"start_row_index":3,"end_row_index":4,"start_column_index":2,"end_column_index":4}]}),
        extra_tabs: vec![],
        data: RefCell::new(vec![
            json!([null, "事项", "阶段", "详情", "时间"]),
            json!(["交付", "已有", "通过", "当前事项", "2026-12-29"]),
            json!([null, null, null, "=1+1", null]),
            json!([null, null, null, null, null]),
            json!([null, null, null, null, null]),
            json!(["跟进", null, null, null, null]),
            json!([null, null, null, null, null]),
        ]),
        write_count: 0.into(),
        revision: 7.into(),
        unscoped: false,
        malformed: false,
        stale: false,
        lost: false,
        disagree: false,
        collateral: false,
    }
}

impl Fake {
    fn plan(&self) -> Result<Plan> {
        prepare(self, URL, PAGE, MEMBER, LAYOUT, ROWS)
    }
    fn submit(&self, body: Value) -> Result<Value> {
        self.write_count.set(self.write_count.get() + 1);
        assert_eq!(
            body,
            json!({"valueRanges":[
                {"range":"tab!B5:E5","values":[["调整","通过","修复标签","2027/01/03"]]},
                {"range":"tab!B6:C6","values":[["核对","测试"]]}
            ]})
        );
        let mut cells = self.data.borrow_mut();
        cells[4] = json!([null, "调整", "通过", "修复标签", 46390]);
        cells[5] = json!(["跟进", "核对", "测试", null, null]);
        if self.disagree {
            cells[5][2] = json!("无法确定")
        }
        if self.collateral {
            cells[2][3] = json!("=2+2");
        }
        self.revision.set(8);
        if self.lost {
            return Err("response lost".into());
        }
        Ok(
            json!({"spreadsheetToken":"book","responses":[{"spreadsheetToken":"book","updatedRange":"tab!B5:E5"},
            {"spreadsheetToken":"book","updatedRange":"tab!B6:C6"}]}),
        )
    }
}

impl Api for Fake {
    fn account(&self) -> Result<Account> {
        api::account(&self.auth)
    }
    fn call(&self, method: &str, path: &str, params: Value) -> Result<Value> {
        let revision = self.revision.get();
        if method == "POST" {
            assert_eq!(
                path,
                "/open-apis/sheets/v2/spreadsheets/book/values_batch_update"
            );
            return self.submit(params);
        }
        assert_eq!(method, "GET");
        Ok(match path {
            "/open-apis/wiki/v2/spaces/get_node" => {
                assert_eq!(params["token"], "parent");
                json!({"node":self.root})
            }
            "/open-apis/wiki/v2/spaces/9/nodes" => {
                assert_eq!(params["parent_node_token"], "parent");
                if params["page_token"] == "second" {
                    json!({"items":self.nodes,"has_more":false})
                } else {
                    json!({"items":[{"title":"Other"}],"has_more":true,"page_token":"second"})
                }
            }
            "/open-apis/docx/v1/documents/document/blocks/document/children" => {
                json!({"items":self.blocks,"has_more":false})
            }
            "/open-apis/sheets/v3/spreadsheets/book" => {
                json!({"spreadsheet":{"title":PAGE,"token":"book"}})
            }
            "/open-apis/sheets/v3/spreadsheets/book/sheets/query" => {
                let mut tabs = vec![self.tab.clone()];
                tabs.extend_from_slice(&self.extra_tabs);
                json!({"sheets":tabs})
            }
            "/open-apis/sheets/v2/spreadsheets/book/dataValidation" => {
                if self.unscoped {
                    let lists = match params["range"].as_str().unwrap() {
                        "tab!A1:E7" | "tab!C1:C7" => {
                            json!([{"dataValidationType":"list","conditionValues":["测试","通过"]}])
                        }
                        "tab!B1:B7" | "tab!D1:D7" | "tab!E1:E7" => json!([]),
                        other => panic!("unexpected range {other}"),
                    };
                    return Ok(
                        json!({"sheetId":"tab","spreadsheetToken":"book","revision":revision,"dataValidations":lists}),
                    );
                }
                assert_eq!(
                    params,
                    json!({"range":"tab!A1:E7","dataValidationType":"list"})
                );
                json!({"sheetId":"tab","spreadsheetToken":"book","revision":revision,
                    "dataValidations":[{"ranges":["tab!C2:C7"],"dataValidationType":"list","conditionValues":["测试","通过"]}]})
            }
            "/open-apis/sheets/v2/spreadsheets/book/values/tab!A1:E7" => {
                assert_eq!(params["valueRenderOption"], "Formula");
                let range = if self.malformed {
                    "tab!C1:E7"
                } else {
                    "tab!A1:E7"
                };
                let revision = if self.stale { revision + 1 } else { revision };
                json!({"spreadsheetToken":"book","revision":revision,
                    "valueRange":{"majorDimension":"ROWS","range":range,"values":*self.data.borrow()}})
            }
            _ => panic!("unexpected path: {path}"),
        })
    }
}

#[test]
fn paginated_wiki_exact_heading_batch_skip_formula_merged_and_duplicates() {
    let api = server();
    let plan = api.plan().unwrap();
    assert!(plan.detail.contains("交付 · 第 5 行新增"));
    assert!(plan.detail.contains("跟进 · 第 6 行新增"));
    assert!(!plan.detail.contains("当前事项"));
    let result = commit(&api, plan).unwrap();
    assert!(result.contains("核对 2 行"));
    let again = api.plan().unwrap();
    assert!(again.writes.is_empty());
    commit(&api, again).unwrap();
    assert_eq!(api.write_count.get(), 1);
}

#[test]
fn arbitrary_heading_is_exact_and_independent_of_the_embedded_tab_name() {
    let mut api = server();
    api.blocks[0]["heading2"]["elements"] = json!([
        {"text_run":{"content":"发布"}}, {"text_run":{"content":"清单 (Q1)"}}
    ]);
    let plan = prepare(&api, URL, "", "发布清单 (Q1)", LAYOUT, ROWS).unwrap();
    assert!(plan.detail.contains("入口 · 发布清单 (Q1)"));
    assert_eq!(plan.target.tab, MEMBER);
    for heading in ["发布清单", "", " ", "{{周日}}"] {
        assert!(prepare(&api, URL, "", heading, LAYOUT, ROWS).is_err());
    }
    assert_eq!(api.write_count.get(), 0);
}

#[test]
fn unique_embedded_sheet_binds_the_block_and_verifies_the_protected_rows() {
    let mut api = server();
    api.blocks = vec![api.blocks[1].clone()];
    let direct = |api: &Fake| prepare(api, URL, "", "", LAYOUT, ROWS);
    let first = direct(&api).unwrap();
    assert!(first.detail.contains("入口 · 页面唯一表格"));
    assert!(first.detail.contains("交付 · 第 5 行新增"));
    assert!(prepare(&api, URL, PAGE, "", LAYOUT, ROWS).is_ok());
    assert!(prepare(&api, URL, "", "缺失", LAYOUT, ROWS).is_err());
    api.blocks[0]["block_id"] = json!("moved");
    assert_ne!(direct(&api).unwrap().detail, first.detail);
    api.blocks[0]["block_id"] = json!("s");
    let fresh = direct(&api).unwrap();
    assert_eq!(fresh.detail, first.detail);
    assert_eq!(api.write_count.get(), 0);
    assert!(commit(&api, fresh).unwrap().contains("核对 2 行"));
    assert_eq!(api.data.borrow()[2][3], "=1+1");
    assert!(direct(&api).unwrap().writes.is_empty());
    assert_eq!(api.write_count.get(), 1);
}

#[test]
fn page_wide_selection_never_guesses_by_layout_or_an_empty_heading() {
    let mut api = server();
    let direct = |api: &Fake| prepare(api, URL, "", "", LAYOUT, ROWS);
    api.blocks[0]["heading2"]["elements"] = json!([{"mention_user":{}}]);
    assert!(direct(&api).is_err());
    api.blocks.pop();
    assert!(direct(&api).is_ok());
    for kind in [18, 31] {
        api.blocks
            .push(json!({"parent_id":"document","block_type":kind}));
        assert!(direct(&api).is_err());
        api.blocks.pop();
    }
    for (row, col) in [(0, 1), (1, 0), (4, 4)] {
        let original = api.data.borrow()[row][col].clone();
        api.data.borrow_mut()[row][col] = json!("变化");
        assert!(direct(&api).is_err());
        api.data.borrow_mut()[row][col] = original;
    }
    api.blocks.clear();
    assert!(direct(&api).is_err());
    assert_eq!(api.write_count.get(), 0);
}

#[test]
fn page_wide_selection_stops_when_a_second_sheet_can_be_nested() {
    let mut api = server();
    let nested_sheet = api.blocks.pop().unwrap();
    let direct = |api: &Fake| prepare(api, URL, "", "", LAYOUT, ROWS);
    api.blocks[2]["children"] = json!([]);
    assert!(direct(&api).is_ok());

    // The top-level children response only exposes the nested sheet's ID.
    api.blocks[2]["children"] = json!([nested_sheet["block_id"]]);
    assert!(direct(&api).is_err());
    assert!(api.plan().is_ok());
    api.blocks[2]["children"] = json!("malformed");
    assert!(direct(&api).is_err());
    assert_eq!(api.write_count.get(), 0);
}

#[test]
fn unnamed_tab_requires_a_single_visible_sheet_and_rechecks_after_dispatch() {
    let mut api = server();
    api.root["obj_type"] = json!("sheet");
    api.root["obj_token"] = json!("book");
    let url = "https://example.feishu.cn/sheets/book";
    let direct = |api: &Fake, url| prepare(api, url, "", "", LAYOUT, ROWS);
    let plan = direct(&api, url).unwrap();
    assert!(direct(&api, URL).is_ok());
    api.tab["hidden"] = json!(true);
    assert!(direct(&api, url).is_err());
    api.tab["hidden"] = json!(false);
    api.extra_tabs
        .push(json!({"sheet_id":"other","title":"另表","hidden":true}));
    assert!(direct(&api, url).is_err());
    assert!(direct(&api, URL).is_err());
    assert!(prepare(&api, url, "", MEMBER, LAYOUT, ROWS).is_ok());
    assert_eq!(api.write_count.get(), 0);
    let other = api.extra_tabs.pop().unwrap();
    api.submit(json!({"valueRanges":plan.ranges})).unwrap();
    assert!(verify(&api, &plan).is_ok());
    api.extra_tabs.push(other);
    assert!(verify(&api, &plan).is_err());
    assert_eq!(api.write_count.get(), 1);
}

#[test]
fn first_column_dates_match_on_rerun_and_stop_on_conflicts() {
    let api = server();
    let rows = r#"[["交付","2027-01-03","通过","当前事项",""]]"#;
    let plan = || prepare(&api, URL, PAGE, MEMBER, LAYOUT, rows);
    for key in [json!(46390), json!("2027/1/3"), json!("2027年1月3日")] {
        api.data.borrow_mut()[1] = json!(["交付", key, "通过", "当前事项", null]);
        let again = plan().unwrap();
        assert!(again.writes.is_empty());
        commit(&api, again).unwrap();
        api.data.borrow_mut()[1][3] = json!("不同事项");
        assert!(plan().is_err());
    }
    api.data.borrow_mut()[1][3] = json!("当前事项");
    api.data.borrow_mut()[2] = json!([null, 46390, "通过", "当前事项", null]);
    assert!(plan().is_err());
    assert_eq!(api.write_count.get(), 0);
}

#[test]
fn chrome_date_keys_are_unique_within_each_section() {
    let layout = "日期|事项\n交付|跟进";
    let rows = r#"[["交付","2027-01-03","甲"],["跟进","2027/1/3","乙"]]"#;
    assert!(from_rows(URL, PAGE, MEMBER, layout, &rows.replace("跟进", "交付")).is_err());
    let request = from_rows(URL, PAGE, MEMBER, layout, rows).unwrap();
    let cells: Vec<Vec<String>> = serde_json::from_value(json!([
        ["", "日期", "事项"],
        ["交付", "2027/1/3", "甲"],
        ["", "", ""],
        ["跟进", "", ""]
    ]))
    .unwrap();
    let (writes, _) = grid::Sheet::page_plan(&request, &cells).unwrap();
    assert_eq!(writes.len(), 1);
    assert_eq!(writes[0].index, 3);
}

#[test]
fn direct_spreadsheet_requires_exact_title_and_visible_tab() {
    let url = "https://example.feishu.cn/sheets/book";
    let mut api = server();
    assert!(prepare(&api, url, PAGE, MEMBER, LAYOUT, ROWS).is_ok());
    assert!(prepare(&api, url, "别的", MEMBER, LAYOUT, ROWS).is_err());
    assert!(prepare(&api, url, PAGE, "未知", LAYOUT, ROWS).is_err());
    api.tab["hidden"] = json!(true);
    assert!(prepare(&api, url, "", MEMBER, LAYOUT, ROWS).is_err());
}

#[test]
fn never_fills_beyond_merged_section_or_backfills_dividers() {
    let mut api = server();
    api.tab["merges"][0]["end_row_index"] = json!(4);
    assert!(api.plan().is_err());
    api.tab["merges"][0]["end_row_index"] = json!(5);
    api.data.borrow_mut()[6][1] = json!("此前填写");
    assert!(api.plan().is_err());
    assert_eq!(api.write_count.get(), 0);
}

#[test]
fn detects_unrelated_formula_change_after_write() {
    let mut api = server();
    api.collateral = true;
    let plan = api.plan().unwrap();
    assert!(commit(&api, plan).is_err());
    assert_eq!(api.write_count.get(), 1);
}

#[test]
fn checks_account_domain_and_disallows_shortcuts() {
    let mut api = server();
    api.nodes[0]["url"] = json!("https://other.feishu.cn/wiki/child");
    assert!(api.plan().is_err());
    api.nodes[0]["url"] = json!("https://example.feishu.cn/wiki/child");
    api.nodes[0]["node_type"] = json!("shortcut");
    assert!(api.plan().is_err());
    api.nodes[0]["node_type"] = json!("origin");
    api.auth["brand"] = json!("lark");
    assert!(api.plan().is_err());
}

#[test]
fn ambiguous_page_heading_block_and_parent_all_stop() {
    let mut api = server();
    api.nodes.push(api.nodes[0].clone());
    assert!(api.plan().is_err());
    api.nodes.pop();
    api.blocks.push(api.blocks[0].clone());
    assert!(api.plan().is_err());
    api.blocks.pop();
    api.blocks.insert(1, api.blocks[1].clone());
    assert!(api.plan().is_err());
    api.blocks.remove(1);
    api.nodes[0]["parent_node_token"] = json!("another");
    assert!(api.plan().is_err());
}

#[test]
fn preview_invalidated_by_new_content_revision_or_account() {
    for change in 0..4 {
        let mut api = server();
        let plan = api.plan().unwrap();
        match change {
            0 => api.auth["identities"]["user"]["openId"] = json!("ou_changed"),
            1 => api.revision.set(9),
            2 => api.data.borrow_mut()[4][1] = json!("对方已填"),
            _ => api.blocks[0]["block_id"] = json!("new"),
        }
        // Same comparison as authorize_preview for an approved work item.
        assert!(!api.plan().is_ok_and(|fresh| fresh.detail == plan.detail));
        assert_eq!(api.write_count.get(), 0);
    }
}

#[test]
fn mixed_read_versions_truncation_or_wrong_scope_are_not_blank_cells() {
    let mut api = server();
    api.malformed = true;
    assert!(api.plan().is_err());
    api.malformed = false;
    api.stale = true;
    assert!(api.plan().is_err());
    api.stale = false;
    api.data.borrow_mut().pop();
    assert!(api.plan().is_err());
}

#[test]
fn lost_receipt_or_mismatch_never_replays() {
    for lost in [true, false] {
        let mut api = server();
        api.lost = lost;
        api.disagree = !lost;
        let plan = api.plan().unwrap();
        assert!(commit(&api, plan).unwrap_err().contains("勿重复"));
        assert_eq!(api.write_count.get(), 1);
    }
}

#[test]
fn no_overwrite_when_duplicate_or_header_changed() {
    let api = server();
    api.data.borrow_mut()[1][1] = json!("调整");
    assert!(api.plan().is_err());
    api.data.borrow_mut()[1][1] = json!("其他");
    api.data.borrow_mut()[0][2] = json!("状态");
    assert!(api.plan().is_err());
}

#[test]
fn rejects_model_supplied_ranges_formulas_duplicate_keys_and_unknown_choices() {
    let api = server();
    for rows in [
        r#"[["交付","=SUM(A1:A7)","测试","",""]]"#,
        r#"[["交付","甲","测试","",""],["交付","甲","通过","",""]]"#,
        r#"[["未知","甲","测试","",""]]"#,
        r#"[["交付","甲","不存在","",""]]"#,
        r#"[{"range":"A1:A5","values":[]}]"#,
        r#"[["交付"]]"#,
        r#"[["交付","甲","测试","\n=1+1",""]]"#,
    ] {
        assert!(prepare(&api, URL, PAGE, MEMBER, LAYOUT, rows).is_err());
    }
    assert_eq!(api.write_count.get(), 0);
}

#[test]
fn accepts_variable_title_but_never_unresolved_or_untrusted_address() {
    assert!(validate(URL, "{{周日}}-成果", MEMBER, LAYOUT).is_ok());
    for url in [
        "https://example.feishu.cn/wiki/../x",
        "https://example.feishu.cn:443/wiki/token",
        "https://example.feishu.cn/wiki/a?x=2",
        "https://example.feishu.cn.evil.invalid/wiki/a",
        "https://example.feishu.cn/wiki/a%20b",
        "http://example.feishu.cn/wiki/a",
        "https://a@example.feishu.cn/wiki/a",
    ] {
        assert!(validate(url, PAGE, MEMBER, LAYOUT).is_err());
    }
    assert!(prepare(&server(), URL, "{{周日}}", MEMBER, LAYOUT, ROWS).is_err());
    assert!(validate(URL, PAGE, MEMBER, "重复|重复\n甲").is_err());
}

#[test]
fn cli_requires_successful_user_envelope() {
    assert!(api::decode(r#"{"ok":true,"identity":"user","data":{}}"#).is_ok());
    for invalid in [
        r#"{"ok":true,"identity":"bot","data":{}}"#,
        r#"{"ok":false,"identity":"user","data":{}}"#,
        r#"{"ok":true,"identity":"user","data":{},"dry_run":true}"#,
    ] {
        assert!(api::decode(invalid).is_err());
    }
}

#[test]
fn dropdown_without_range_is_scoped_to_its_own_column() {
    let mut api = server();
    api.unscoped = true;
    let plan = api.plan().unwrap();
    assert!(
        prepare(
            &api,
            URL,
            PAGE,
            MEMBER,
            LAYOUT,
            &ROWS.replace("通过", "上线")
        )
        .is_err()
    );
    commit(&api, plan).unwrap();
    assert_eq!(api.write_count.get(), 1);
}
