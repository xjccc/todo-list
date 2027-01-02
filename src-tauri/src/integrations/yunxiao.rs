//! Yunxiao center edition OpenAPI v1. All API paths stay on the documented
//! host, including when a pipeline references a repository on another server.
use super::{Connections, client, decode, https, send};
use crate::storage::Result;
use reqwest::{Method, RequestBuilder, header::HeaderValue};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const BASE: &str = "https://openapi-rdc.aliyuncs.com/oapi/v1";

#[path = "yunxiao_lifecycle.rs"]
mod lifecycle;
pub(crate) use lifecycle::validate_edit_url;
pub use lifecycle::{BugAction, BugPreview, BugReceipt, parse_bug_url};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub id: String,
    pub number: String,
    pub title: String,
    pub status: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PipelineState {
    Running,
    Success,
    Failed,
}

pub fn check_id(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 128
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err("云效 ID 无效，请使用字母、数字、短横线或下划线".into());
    }
    Ok(())
}

fn pipeline_id(pipeline: &str) -> Result<u64> {
    pipeline
        .parse::<u64>()
        .ok()
        .filter(|id| *id > 0 && pipeline == id.to_string())
        .ok_or_else(|| "流水线 ID 必须是正整数".into())
}

pub fn check_pipeline(pipeline: &str, repo: &str, tag: &str) -> Result<()> {
    pipeline_id(pipeline)?;
    let url = https(repo)?;
    if repo.len() > 2048 || url.query().is_some() || url.path() == "/" {
        return Err("请填写完整且不含凭据或查询参数的 HTTPS 仓库地址".into());
    }
    if tag.len() > 255
        || tag.starts_with('-')
        || tag.ends_with('.')
        || tag.contains("..")
        || tag
            .split('/')
            .any(|s| s.is_empty() || s.starts_with('.') || s.ends_with(".lock"))
        || !tag
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '+' | '/'))
    {
        return Err("请填写明确的发布标签，例如 v1.8.0".into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Workitem {
    id: String,
    subject: String,
    serial_number: String,
    status: Status,
    logical_status: Option<String>,
    space: Option<Identifier>,
}
#[derive(Deserialize)]
struct Identifier {
    id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    id: Option<String>,
    display_name: Option<String>,
    name: Option<String>,
}

impl Status {
    fn label(&self) -> Option<&str> {
        self.display_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or(self.name.as_deref())
    }
}

impl Workitem {
    fn checked(self) -> Result<Item> {
        check_id(&self.id)?;
        let status = self.status.label().ok_or("工作项缺少状态")?.to_owned();
        for (field, limit) in [
            (&self.serial_number, 128),
            (&self.subject, 2000),
            (&status, 128),
        ] {
            if field.trim().is_empty()
                || field.chars().count() > limit
                || field.chars().any(char::is_control)
            {
                return Err("工作项的编号、标题或状态无效".into());
            }
        }
        if self.logical_status.is_some_and(|s| s != "normal") {
            return Err("工作项已归档或不可用".into());
        }
        Ok(Item {
            id: self.id,
            number: self.serial_number,
            title: self.subject,
            status,
        })
    }
}

fn search_body(project_id: &str, keyword: &str) -> Result<Value> {
    check_id(project_id)?;
    let keyword = keyword.trim();
    if keyword.chars().count() > 200 || keyword.chars().any(char::is_control) {
        return Err("工作项搜索词无效，最多 200 字".into());
    }
    let mut body = json!({
        "spaceId": project_id, "spaceType":"Project", "category":"Task,Req,Bug",
        "orderBy":"gmtCreate", "sort":"desc", "page":1, "perPage":20
    });
    if !keyword.is_empty() {
        // The API expects a JSON string, not an embedded conditions object.
        body["conditions"] = json!(
            json!({"conditionGroups":[[{
                "fieldIdentifier":"subject","operator":"CONTAINS","value":[keyword],
                "toValue":null,"className":"string","format":"input"
            }]]})
            .to_string()
        );
    }
    Ok(body)
}

fn search_items(bytes: &[u8], project_id: &str) -> Result<Vec<Item>> {
    let items: Vec<Workitem> = decode(bytes)?;
    if items.len() > 20 {
        return Err("云效返回的工作项数量超出预期".into());
    }
    items
        .into_iter()
        .filter(|item| item.logical_status.as_deref() != Some("archived"))
        .map(|item| {
            if item
                .space
                .as_ref()
                .is_none_or(|space| space.id != project_id)
            {
                return Err("云效返回的工作项与项目不一致".into());
            }
            item.checked()
        })
        .collect()
}

fn pipeline_body(repo: &str, tag: &str) -> Value {
    let params = json!({"runningTags":{(repo):tag}});
    json!({"params":params.to_string()})
}

fn pipeline_result(bytes: &[u8], id: u64, run: u64) -> Result<PipelineState> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Run {
        pipeline_id: u64,
        pipeline_run_id: u64,
        status: String,
    }
    let reply: Run = decode(bytes)?;
    if reply.pipeline_id != id || reply.pipeline_run_id != run {
        return Err("云效返回的流水线或运行编号不一致".into());
    }
    match reply.status.as_str() {
        "RUNNING" => Ok(PipelineState::Running),
        "SUCCESS" => Ok(PipelineState::Success),
        "FAIL" => Ok(PipelineState::Failed),
        _ => Err("流水线状态未知，请在云效核对结果".into()),
    }
}

impl Connections {
    fn request(&self, product: &str, path: &str, body: Option<Value>) -> Result<RequestBuilder> {
        match body {
            Some(data) => Ok(self.api_request(Method::POST, product, path)?.json(&data)),
            None => self.api_request(Method::GET, product, path),
        }
    }

    // Only private, fixed API paths reach this function. Dynamic path
    // components must be validated before formatting.
    fn api_request(&self, method: Method, product: &str, path: &str) -> Result<RequestBuilder> {
        self.ready("workitem")?;
        let org = &self.0.organization_id;
        check_id(org)?;
        let endpoint = format!("{BASE}/{product}/organizations/{org}/{path}");
        let request = client()?.request(method, endpoint);
        let mut header = HeaderValue::from_str(&self.0.token).map_err(|_| "云效访问令牌无效")?;
        header.set_sensitive(true);
        Ok(request.header("x-yunxiao-token", header))
    }

    pub(super) async fn search(&self, project_id: &str, keyword: &str) -> Result<Vec<Item>> {
        let body = search_body(project_id, keyword)?;
        let request = self.request("projex", "workitems:search", Some(body))?;
        search_items(&send(request).await?, project_id)
    }

    pub async fn get(&self, id: &str) -> Result<Item> {
        check_id(id)?;
        let request = self.request("projex", &format!("workitems/{id}"), None)?;
        let item: Workitem = decode(&send(request).await?)?;
        if item.id != id {
            return Err("返回的云效工作项与关联 ID 不一致".into());
        }
        item.checked()
    }

    pub async fn create(
        &self,
        project_id: &str,
        type_id: &str,
        assignee: &str,
        title: &str,
    ) -> Result<String> {
        for id in [project_id, type_id, assignee] {
            check_id(id)?;
        }
        if title.trim().is_empty()
            || title.chars().count() > 2000
            || title.chars().any(char::is_control)
        {
            return Err("工作项标题为空、过长或包含控制字符".into());
        }
        let body = json!({"spaceId":project_id,"workitemTypeId":type_id,"assignedTo":assignee,"subject":title});
        let request = self.request("projex", "workitems", Some(body))?;
        let created: Identifier = decode(&send(request).await?)?;
        check_id(&created.id)?;
        Ok(created.id)
    }

    pub async fn launch(&self, pipeline: &str, repo: &str, tag: &str) -> Result<u64> {
        check_pipeline(pipeline, repo, tag)?;
        let request = self.request(
            "flow",
            &format!("pipelines/{pipeline}/runs"),
            Some(pipeline_body(repo, tag)),
        )?;
        let run: u64 = decode(&send(request).await?)?;
        if run == 0 {
            return Err("流水线运行编号无效，请核对结果".into());
        }
        Ok(run)
    }

    pub async fn poll(&self, pipeline: &str, run: u64) -> Result<PipelineState> {
        let id = pipeline_id(pipeline)?;
        if run == 0 {
            return Err("流水线运行编号无效".into());
        }
        let request = self.request("flow", &format!("pipelines/{id}/runs/{run}"), None)?;
        pipeline_result(&send(request).await?, id, run)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::integrations::Credentials;
    #[test]
    fn project_search_quotes_the_filter_and_rejects_invalid_ids() {
        let query = "项目\"A\\B";
        let body = search_body("project", query).unwrap();
        let conditions: Value = serde_json::from_str(body["conditions"].as_str().unwrap()).unwrap();
        assert_eq!(conditions["conditionGroups"][0][0]["value"][0], query);
        assert!(
            search_body("project", "")
                .unwrap()
                .get("conditions")
                .is_none()
        );
        for bad in ["", "a/b", "..", "a?x=y", "a#b", "bad%2F", "a b"] {
            assert!(check_id(bad).is_err());
        }
    }

    #[test]
    fn search_keeps_only_available_items_from_the_requested_project() {
        let response = json!([
            {"id":"w-1", "serialNumber":"BMS-01", "subject":"联调",
                "space":{"id":"project"}, "status":{"name":"进行中","displayName":"开发中"}},
            {"id":"w-2", "serialNumber":"BMS-02", "subject":"验收",
                "space":{"id":"project"}, "status":{"name":"验收中"}},
            {"id":"w-3", "serialNumber":"BMS-03", "subject":"旧",
                "space":{"id":"project"}, "status":{"name":"已完成"}, "logicalStatus":"archived"}
        ])
        .to_string();
        let items = search_items(response.as_bytes(), "project").unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].status, "开发中");
        assert_eq!(items[1].status, "验收中");
        assert!(search_items(response.as_bytes(), "other").is_err());
        assert!(search_items(br#"[{"id":"w-1"}]"#, "project").is_err());
    }

    #[test]
    fn launch_requires_explicit_repo_and_tag_and_never_uses_repo_as_api_host() {
        let repo = "https://code.example.invalid/repo.git";
        check_pipeline("123", repo, "v1.2.3").unwrap();
        for tag in ["", " ", "a/b/../c", "v1\nx", "foo.lock", "a//b", "v1#"] {
            assert!(check_pipeline("123", repo, tag).is_err());
        }
        for id in ["0", "001", "+3", "2/3", ""] {
            assert!(check_pipeline(id, repo, "v1").is_err());
        }
        assert!(check_pipeline("123", "https://example.invalid/x?token=abc", "v1").is_err());
        let body = pipeline_body(repo, "v1");
        let params: Value = serde_json::from_str(body["params"].as_str().unwrap()).unwrap();
        assert_eq!(params["runningTags"][repo], "v1");
        let c = Connections(Credentials {
            organization_id: "org".into(),
            token: "pt-fixture".into(),
            ..Credentials::default()
        });
        let request = c
            .request("flow", "pipelines/123/runs", Some(body))
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(
            request.url().as_str(),
            "https://openapi-rdc.aliyuncs.com/oapi/v1/flow/organizations/org/pipelines/123/runs"
        );
        assert!(request.headers()["x-yunxiao-token"].is_sensitive());
    }

    #[test]
    fn only_a_matching_completed_run_can_report_success() {
        for (status, expected) in [
            ("SUCCESS", PipelineState::Success),
            ("FAIL", PipelineState::Failed),
            ("RUNNING", PipelineState::Running),
        ] {
            let bytes = json!({"pipelineId":123,"pipelineRunId":42,"status":status}).to_string();
            assert_eq!(
                pipeline_result(bytes.as_bytes(), 123, 42).unwrap(),
                expected
            );
            assert!(pipeline_result(bytes.as_bytes(), 123, 43).is_err());
            assert!(pipeline_result(bytes.as_bytes(), 321, 42).is_err());
        }
        assert!(
            pipeline_result(
                br#"{"pipelineId":123,"pipelineRunId":42,"status":"UNKNOWN"}"#,
                123,
                42
            )
            .is_err()
        );
    }
}
