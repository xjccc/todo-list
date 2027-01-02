use super::*;
use std::cell::{Cell, RefCell};

struct Fake {
    data: RefCell<Value>,
    tab: Value,
    other: Option<Value>,
    lists: Value,
    revision: Cell<u64>,
    sent: RefCell<Vec<Value>>,
    lost: bool,
    collateral: bool,
    stale: bool,
}

fn server() -> Fake {
    Fake {
        data: RefCell::new(json!([
            ["状态", "姓名", "备注", null],
            ["待处理", "张三", "周二", null],
            ["已完成", "李四", "保留", null],
            [null, null, null, null]
        ])),
        tab: json!({"sheet_id":"tab","title":"工单","hidden":false,"resource_type":"sheet",
            "grid_properties":{"row_count":4,"column_count":4}}),
        other: None,
        lists: json!([{"ranges":["tab!A2:A4"],"dataValidationType":"list","conditionValues":["待处理","已完成"]}]),
        revision: Cell::new(9),
        sent: RefCell::new(vec![]),
        lost: false,
        collateral: false,
        stale: false,
    }
}

fn step(kind: &str, target: &str, field: &str, text: &str) -> Step {
    serde_json::from_value(
        json!({"kind":kind, "url":"https://team.feishu.cn/sheets/book",
        "app":"工单","confirm":true,"target":target,"field":field,"text":text}),
    )
    .unwrap()
}

impl Api for Fake {
    fn account(&self) -> Result<api::Account> {
        api::account(
            &json!({"identity":"user","brand":"feishu","appId":"test","identities":{
            "user":{"available":true,"openId":"test_user","userName":"测试用户"}}}),
        )
    }
    fn call(&self, method: &str, path: &str, params: Value) -> Result<Value> {
        let revision = self.revision.get();
        if method == "POST" {
            assert_eq!(
                path,
                "/open-apis/sheets/v2/spreadsheets/book/values_batch_update"
            );
            self.sent.borrow_mut().push(params.clone());
            let mut responses = Vec::new();
            for item in params["valueRanges"].as_array().unwrap() {
                let address = item["range"].as_str().unwrap();
                let (r, c) = match address {
                    "tab!A2:A2" => (1usize, 0usize),
                    "tab!C2:C2" => (1, 2),
                    "tab!B4:B4" => (3, 1),
                    "tab!A4:A4" => (3, 0),
                    _ => panic!("unexpected write {address}"),
                };
                self.data.borrow_mut()[r][c] = item["values"][0][0].clone();
                responses.push(json!({"spreadsheetToken":"book","updatedRange":address}));
            }
            self.revision.set(revision + 1);
            if self.collateral {
                self.data.borrow_mut()[2][2] = json!("其他更改");
            }
            if self.lost {
                return Err("lost receipt".into());
            }
            return Ok(json!({"spreadsheetToken":"book","responses":responses}));
        }
        assert_eq!(method, "GET");
        Ok(match path {
            "/open-apis/wiki/v2/spaces/get_node" => {
                assert_eq!(params["token"], "entry");
                json!({"node":{"node_type":"origin","node_token":"entry","title":"项目进展","obj_type":"sheet","obj_token":"book"}})
            }
            "/open-apis/docx/v1/documents/doc" => json!({"document":{
                "document_id":"doc", "title":"工单跟进","revision_id":1, "url":"https://team.feishu.cn/docx/doc"
            }}),
            "/open-apis/docx/v1/documents/doc/blocks/doc/children" => {
                json!({"has_more":false,"items":[
                    {"block_type":4,"parent_id":"doc","block_id":"h","heading2":{"elements":[{"text_run":{"content":"项目组"}}]}},
                    {"block_type":30,"parent_id":"doc","block_id":"s","sheet":{"token":"book_tab"}}
                ]})
            }
            "/open-apis/sheets/v3/spreadsheets/book" => {
                json!({"spreadsheet":{"token":"book","title":"项目进展"}})
            }
            "/open-apis/sheets/v3/spreadsheets/book/sheets/query" => {
                let mut tabs = vec![self.tab.clone()];
                tabs.extend(self.other.clone());
                json!({"sheets":tabs})
            }
            "/open-apis/sheets/v2/spreadsheets/book/values/tab!A1:D4" => {
                assert_eq!(params["valueRenderOption"], "Formula");
                json!({"spreadsheetToken":"book","revision":revision,"valueRange":{
                    "range":"tab!A1:D4","majorDimension":"ROWS","values":*self.data.borrow()}})
            }
            "/open-apis/sheets/v2/spreadsheets/book/dataValidation" => {
                assert_eq!(params["range"], "tab!A1:D4");
                json!({"spreadsheetToken":"book","sheetId":"tab","revision":if self.stale {revision+1}else{revision},
                    "dataValidations":self.lists})
            }
            _ => panic!("unexpected path {path}"),
        })
    }
}

#[test]
fn ordinary_sheet_changes_exact_cells_and_rechecks_every_untouched_field() {
    let api = server();
    let change = step("feishuSetCell", "张三", "状态", "已完成");
    let first = inspect(&api, &change).unwrap();
    assert!(first.detail.contains("待处理") && first.detail.contains("已完成"));
    assert!(!first.detail.contains("李四"));
    api.revision.set(10);
    let fresh = inspect(&api, &change).unwrap();
    assert_ne!(fresh.detail, first.detail);
    assert!(api.sent.borrow().is_empty());
    commit(&api, fresh).unwrap();
    assert_eq!(
        api.sent.borrow()[0],
        json!({"valueRanges":[{"range":"tab!A2:A2","values":[["已完成"]]}]})
    );
    let mut append = step("feishuAppendCell", "张三", "备注", "已确认");
    append.url = "https://team.feishu.cn/wiki/entry".into();
    let add = step("feishuAddRow", "", "姓名|状态", "王五|待处理");
    for item in [&append, &add] {
        commit(&api, inspect(&api, item).unwrap()).unwrap();
        let again = inspect(&api, item).unwrap();
        assert!(again.writes.is_empty());
        commit(&api, again).unwrap();
    }
    assert_eq!(api.sent.borrow().len(), 3);
    assert_eq!(
        api.data.borrow()[1],
        json!(["已完成", "张三", "周二已确认", null])
    );
    assert_eq!(
        api.data.borrow()[2],
        json!(["已完成", "李四", "保留", null])
    );
    assert_eq!(api.data.borrow()[3], json!(["待处理", "王五", null, null]));
}

#[test]
fn malformed_ambiguous_or_protected_sheet_never_dispatches() {
    let change = step("feishuSetCell", "张三", "状态", "已完成");
    for index in 0..9 {
        let mut api = server();
        match index {
            0 => api.tab["hidden"] = json!(true),
            1 => api.other = Some(api.tab.clone()),
            2 => {
                api.tab["merges"] = json!([{"start_row_index":1,"end_row_index":3,"start_column_index":0,"end_column_index":1}])
            }
            3 => api.data.borrow_mut()[1][0] = json!("=1+1"),
            4 => api.data.borrow_mut()[2][1] = json!("张三"),
            5 => api.data.borrow_mut()[3] = json!([null, null, null]),
            6 => api.lists[0]["conditionValues"] = json!(["等待"]),
            7 => api.tab["grid_properties"]["column_count"] = json!(65),
            _ => api.stale = true,
        }
        assert!(inspect(&api, &change).is_err(), "case {index}");
        assert!(api.sent.borrow().is_empty());
    }
    assert_eq!(grid::column(25), "Z");
    assert_eq!(grid::column(26), "AA");
    assert_eq!(grid::column(63), "BL");
}

#[test]
fn uncertain_post_never_retries() {
    for lost in [true, false] {
        let mut api = server();
        api.lost = lost;
        api.collateral = !lost;
        let change = step("feishuSetCell", "张三", "状态", "已完成");
        let plan = inspect(&api, &change).unwrap();
        assert!(commit(&api, plan).unwrap_err().contains("勿重复"));
        assert_eq!(api.sent.borrow().len(), 1);
        assert_eq!(api.data.borrow()[1][0], "已完成");
    }
}

#[test]
fn automatic_sheet_type_conversion_never_creates_a_duplicate_row() {
    let api = server();
    api.data.borrow_mut()[1][1] = json!(46390);
    for key in ["2027-01-03", "046390"] {
        let request = step("feishuAddRow", "", "姓名|状态", &format!("{key}|待处理"));
        assert!(inspect(&api, &request).is_err());
    }
    assert!(api.sent.borrow().is_empty());
}

#[test]
fn direct_document_uses_the_named_section_and_checks_the_link_domain() {
    let api = server();
    let mut request = step("feishuSetCell", "张三", "状态", "已完成");
    request.url = "https://team.feishu.cn/docx/doc".into();
    assert!(inspect(&api, &request).is_err());
    request.app = "项目组".into();
    let plan = inspect(&api, &request).unwrap();
    assert!(plan.detail.contains("项目组") && plan.detail.contains("工单跟进"));
    assert!(api.sent.borrow().is_empty());
    commit(&api, plan).unwrap();
    assert_eq!(api.sent.borrow().len(), 1);
    request.url = "https://another.feishu.cn/docx/doc".into();
    assert!(inspect(&api, &request).is_err());
}
