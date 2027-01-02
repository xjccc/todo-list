//! Center edition GetWorkitem, GetWorkitemWorkflowInfo, GetWorkitemTypeFieldConfig,
//! UpdateWorkitem and CreateEffortRecord.
use super::{
    Connections, Identifier, Item, Method, RequestBuilder, Status, Workitem, check_id, decode,
    json, send,
};
use crate::storage::{Result, valid_date};
use serde::{Deserialize, Serialize};

const LINK: &str = "https://devops.aliyun.com/projex/project/";

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
enum Category {
    Bug,
    Task,
}

fn workitem_parts<'a>(url: &'a str, invalid: &str) -> Result<(&'a str, &'a str, &'a str)> {
    // Inspect raw segments. URL normalization could otherwise remove ../ or :443.
    let (project, path) = url
        .strip_prefix(LINK)
        .and_then(|s| s.split_once('/'))
        .ok_or(invalid)?;
    let (kind, item) = path.split_once('/').ok_or(invalid)?;
    check_id(project)?;
    check_id(item)?;
    Ok((project, kind, item))
}

// Requirements are manual edits only. They must never acquire automatic
// task/bug start, completion, date or worklog grants by a link paste.
pub(crate) fn validate_edit_url(url: &str) -> Result<()> {
    let invalid = "请粘贴完整的云效需求、任务或缺陷链接";
    match workitem_parts(url, invalid)?.1 {
        "req" | "task" | "bug" => Ok(()),
        _ => Err(invalid.into()),
    }
}

fn workitem_link(url: &str) -> Result<(&str, Category, &str)> {
    let invalid = "请粘贴云效中心版项目中的完整任务或缺陷链接";
    let (project, kind, item) = workitem_parts(url, invalid)?;
    let category = match kind {
        "bug" => Category::Bug,
        "task" => Category::Task,
        _ => return Err(invalid.into()),
    };
    Ok((project, category, item))
}

pub fn parse_bug_url(url: &str) -> Result<(String, String)> {
    let (project, _, item) = workitem_link(url)?;
    Ok((project.into(), item.into()))
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum BugAction {
    Start,
    Finish,
}

struct Change<'a> {
    action: BugAction,
    date: &'a str,
    minutes: Option<u32>,
}

// The REST reference documents text, while the Yunxiao SDK also returns epoch milliseconds.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
enum Modified {
    Timestamp(String),
    Milliseconds(u64),
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BugPreview {
    pub item: Item,
    pub project_id: String,
    pub action: BugAction,
    pub date: String,
    pub minutes: Option<u32>,
    pub planned_start: Option<String>,
    pub planned_finish: Option<String>,
    pub target_status: String,
    pub start_status: String,
    pub done_status: String,
    pub start_id: String,
    pub done_id: String,
    pub current_id: String,
    pub detail: String,
    organization_id: String,
    revision: String,
    // Older previews were Bug-only and always wrote the creation day at start.
    category: Option<Category>,
    type_id: String,
    modified: Option<Modified>,
    start_field: String,
    finish_field: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BugReceipt {
    pub updated: bool,
    pub effort_id: Option<String>,
    pub message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bug {
    #[serde(flatten)]
    workitem: Workitem,
    category_id: Category,
    workitem_type: Identifier,
    gmt_modified: Option<Modified>,
    custom_field_values: Option<Vec<CustomField>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomField {
    field_id: String,
    values: Option<Vec<FieldValue>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FieldValue {
    display_value: Option<String>,
    identifier: Option<String>,
}

#[derive(Deserialize)]
struct Workflow {
    statuses: Vec<Status>,
}

#[derive(Deserialize)]
struct Field {
    id: String,
    name: String,
    format: Option<String>,
}

fn unique<T>(mut candidates: impl Iterator<Item = T>, message: &str) -> Result<T> {
    let one = candidates.next().ok_or(message)?;
    if candidates.next().is_some() {
        return Err(message.into());
    }
    Ok(one)
}

impl Status {
    fn checked_id(&self) -> Result<&str> {
        let id = self.id.as_deref().ok_or("云效状态缺少 ID")?;
        check_id(id)?;
        Ok(id)
    }
}

impl Workflow {
    fn start_status(&self, category: Category) -> Result<&'static str> {
        if category == Category::Bug {
            return Ok("处理中");
        }
        unique(
            ["进行中", "处理中"]
                .into_iter()
                .filter(|label| self.statuses.iter().any(|s| s.label() == Some(*label))),
            "云效任务工作流须能唯一匹配「进行中」或「处理中」",
        )
    }

    fn id_for(&self, label: &str) -> Result<String> {
        let status = unique(
            self.statuses.iter().filter(|s| s.label() == Some(label)),
            "云效工作流缺少所需状态或存在同名状态，请核对",
        )?;
        let id = status.checked_id()?;
        if self
            .statuses
            .iter()
            .filter(|s| s.id.as_deref() == Some(id))
            .count()
            != 1
        {
            return Err("云效工作流状态 ID 重复，请核对".into());
        }
        Ok(id.into())
    }
}

fn date_field(fields: &[Field], names: &[&str]) -> Result<String> {
    let field = unique(
        fields.iter().filter(|f| names.contains(&f.name.as_str())),
        "云效缺少计划日期字段或存在同名字段，请核对项目配置",
    )?;
    check_id(&field.id)?;
    // UpdateWorkitem uses the ID as a top-level key in the same object as status.
    if !field
        .format
        .as_deref()
        .is_some_and(|v| v.eq_ignore_ascii_case("date"))
        || fields.iter().filter(|f| f.id == field.id).count() != 1
        || matches!(
            field.id.as_str(),
            "status"
                | "operatorId"
                | "subject"
                | "description"
                | "assignedTo"
                | "priority"
                | "labels"
                | "sprint"
                | "versions"
                | "participants"
                | "verifier"
                | "trackers"
                | "formatType"
                | "workitemTypeId"
                | "spaceId"
                | "id"
        )
    {
        return Err("云效计划日期字段类型或标识异常，无法安全更新".into());
    }
    Ok(field.id.clone())
}

impl Bug {
    fn check(&self, project: &str, category: Category, id: &str) -> Result<()> {
        if self.workitem.id != id
            || self
                .workitem
                .space
                .as_ref()
                .is_none_or(|space| space.id != project)
            || self.category_id != category
            || self.workitem.logical_status.as_deref() != Some("normal")
        {
            return Err("云效工作项与链接的项目、类型、编号不符或已归档".into());
        }
        check_id(&self.workitem_type.id)?;
        self.workitem.status.checked_id()?;
        if let Some(Modified::Timestamp(raw)) = &self.gmt_modified
            && (raw.len() > 128 || raw.chars().any(char::is_control))
        {
            return Err("云效修改时间格式异常".into());
        }
        Ok(())
    }

    fn date(&self, id: &str) -> Result<Option<String>> {
        let entry = unique(
            self.custom_field_values
                .iter()
                .flatten()
                .filter(|v| v.field_id == id),
            "云效计划日期字段缺失或重复，请先核对",
        )?;
        // Only an explicit empty array or empty display/ID pair proves the date is unset.
        let values = entry
            .values
            .as_deref()
            .ok_or("云效计划日期值缺失，请先核对")?;
        if values.len() > 1 {
            return Err("云效计划日期有多个值，请先核对".into());
        }
        let Some(value) = values.first() else {
            return Ok(None);
        };
        if value.display_value.as_deref() == Some("") && value.identifier.as_deref() == Some("") {
            return Ok(None);
        }
        // Date values may have an opaque identifier alongside their display text.
        let day = value
            .display_value
            .as_deref()
            .filter(|s| !s.is_empty())
            .or(value.identifier.as_deref())
            .filter(|s| valid_date(s))
            .ok_or("无法核实云效计划日期，请在云效中核对")?;
        if value
            .identifier
            .as_deref()
            .is_some_and(|id| valid_date(id) && id != day)
        {
            return Err("云效计划日期与显示日期不一致，请核对".into());
        }
        Ok(Some(day.into()))
    }
}

impl BugPreview {
    pub(crate) fn matches_url(&self, url: &str) -> Result<bool> {
        let (project, category, item) = workitem_link(url)?;
        Ok(project == self.project_id && category == self.category() && item == self.item.id)
    }

    pub fn effective_start(&self) -> &str {
        if self.category.is_none() && self.action == BugAction::Start {
            return &self.date;
        }
        self.planned_start.as_deref().unwrap_or(&self.date)
    }

    fn category(&self) -> Category {
        self.category.unwrap_or(Category::Bug)
    }

    pub(crate) fn revision(&self) -> &str {
        &self.revision
    }

    pub(crate) fn same_binding(&self, other: &Self) -> bool {
        self.organization_id == other.organization_id
            && self.revision == other.revision
            && self.project_id == other.project_id
            && self.category() == other.category()
            && self.item.id == other.item.id
            && self.item.title == other.item.title
            && self.item.number == other.item.number
            && self.type_id == other.type_id
            && self.start_status == other.start_status
            && self.done_status == other.done_status
            && self.start_id == other.start_id
            && self.done_id == other.done_id
            && self.start_field == other.start_field
            && self.finish_field == other.finish_field
    }

    fn build(
        connection: &Connections,
        project_id: String,
        bug: Bug,
        workflow: Workflow,
        fields: Vec<Field>,
        change: Change<'_>,
    ) -> Result<Self> {
        let Change {
            action,
            date,
            minutes,
        } = change;
        let current_id = bug.workitem.status.checked_id()?.to_owned();
        let start_status = workflow.start_status(bug.category_id)?;
        let done_status = "已完成";
        let start_id = workflow.id_for(start_status)?;
        let done_id = workflow.id_for(done_status)?;
        let start_field = date_field(&fields, &["计划开始时间", "计划开始日期", "计划开始"])?;
        let finish_field = date_field(
            &fields,
            &[
                "计划完成时间",
                "计划完成日期",
                "计划完成",
                "计划结束时间",
                "计划结束日期",
            ],
        )?;
        let planned_start = bug.date(&start_field)?;
        let planned_finish = bug.date(&finish_field)?;
        let item = bug.workitem.checked()?;
        if workflow.id_for(&item.status)? != current_id {
            return Err("云效工作项状态与工作流不一致，请重新核对".into());
        }
        if current_id == done_id || (action == BugAction::Finish && current_id != start_id) {
            return Err("工作项状态已变化，未修改状态或登记工时，请在云效中核对".into());
        }
        let (target_status, dates) = match action {
            BugAction::Start => {
                let start = planned_start.as_deref().unwrap_or(date);
                if planned_finish.as_deref().is_some_and(|end| end < start) {
                    return Err("计划完成日期早于计划开始日期，请核对".into());
                }
                let detail = match &planned_start {
                    Some(day) => format!("保留计划开始日期 {day}"),
                    None => format!("计划开始 未设置 → {date}"),
                };
                (start_status, detail)
            }
            BugAction::Finish => {
                if planned_start.as_deref().is_none_or(|start| start > date) {
                    return Err("计划开始日期缺失或晚于完成日期，请核对".into());
                }
                let previous = planned_finish.as_deref().unwrap_or("未设置");
                (done_status, format!("计划完成 {previous} → {date}"))
            }
        };
        let mut detail = format!(
            "云效工作项 {} · {}\n{} → {target_status}\n{dates}",
            item.number, item.title, item.status
        );
        if let Some(minutes) = minutes {
            detail.push_str(&format!("\n按 {date} 登记一笔实际工时，共 {minutes} 分钟"));
        }
        Ok(Self {
            item,
            project_id,
            action,
            date: date.into(),
            minutes,
            planned_start,
            planned_finish,
            target_status: target_status.into(),
            start_status: start_status.into(),
            done_status: done_status.into(),
            start_id,
            done_id,
            current_id,
            detail,
            organization_id: connection.0.organization_id.clone(),
            revision: connection.revision().into(),
            category: Some(bug.category_id),
            type_id: bug.workitem_type.id,
            modified: bug.gmt_modified,
            start_field,
            finish_field,
        })
    }

    fn target(&self) -> (&str, &str, &str) {
        match self.action {
            BugAction::Start => (&self.start_id, &self.start_field, self.effective_start()),
            BugAction::Finish => (&self.done_id, &self.finish_field, &self.date),
        }
    }

    fn verify(&self, updated: Bug) -> Result<()> {
        updated.check(&self.project_id, self.category(), &self.item.id)?;
        let (status, field, day) = self.target();
        // A workflow transition can change the other date as a side effect.
        // Never register effort if the confirmed interval was not preserved.
        let (other_field, unchanged) = match self.action {
            BugAction::Start => (&self.finish_field, &self.planned_finish),
            BugAction::Finish => (&self.start_field, &self.planned_start),
        };
        if updated.workitem_type.id != self.type_id
            || updated.workitem.subject != self.item.title
            || updated.workitem.serial_number != self.item.number
            || updated.workitem.status.checked_id()? != status
            || updated.date(field)?.as_deref() != Some(day)
            || &updated.date(other_field)? != unchanged
            || updated.workitem.checked()?.status != self.target_status
        {
            return Err("云效回读的状态或计划日期与预期不符".into());
        }
        Ok(())
    }
}

impl Connections {
    pub async fn preview_bug(
        &self,
        url: &str,
        action: BugAction,
        date: &str,
        minutes: Option<u32>,
    ) -> Result<BugPreview> {
        self.read_bug_preview(url, action, date, minutes, &send)
            .await
    }

    async fn read_bug_preview(
        &self,
        url: &str,
        action: BugAction,
        date: &str,
        minutes: Option<u32>,
        dispatch: &impl AsyncFn(RequestBuilder) -> Result<Vec<u8>>,
    ) -> Result<BugPreview> {
        if !valid_date(date)
            || !matches!(
                (action, minutes),
                (BugAction::Start, None) | (BugAction::Finish, Some(1..))
            )
        {
            return Err("计划日期或实际工时无效，请核对后手动处理".into());
        }
        let (project, category, id) = workitem_link(url)?;
        let path = format!("workitems/{id}");
        let bug: Bug = decode(&dispatch(self.request("projex", &path, None)?).await?)?;
        bug.check(project, category, id)?;
        let workflow = dispatch(
            self.request("projex", &format!("{path}/workflow"), None)?
                .header("X-Tenant-Id", self.0.organization_id.as_str()),
        )
        .await?;
        let config = format!(
            "projects/{project}/workitemTypes/{}/fields",
            bug.workitem_type.id
        );
        let fields = dispatch(self.request("projex", &config, None)?).await?;
        BugPreview::build(
            self,
            project.into(),
            bug,
            decode(&workflow)?,
            decode(&fields)?,
            Change {
                action,
                date,
                minutes,
            },
        )
    }

    pub(crate) async fn apply_current_bug(
        &self,
        preview: &BugPreview,
        current: impl Fn() -> Result<()>,
    ) -> Result<BugReceipt> {
        self.apply_verified(preview, &send, || {
            if super::super::load()?.revision() != self.revision() {
                return Err("云效连接已变化，请重新核对".into());
            }
            current()
        })
        .await
    }

    // Err means no mutation was attempted. Once PUT is attempted every exit
    // carries a receipt, including partial success and a lost HTTP response.
    async fn apply_verified(
        &self,
        preview: &BugPreview,
        dispatch: &impl AsyncFn(RequestBuilder) -> Result<Vec<u8>>,
        current: impl Fn() -> Result<()>,
    ) -> Result<BugReceipt> {
        check_id(&preview.project_id)?;
        check_id(&preview.item.id)?;
        if preview.organization_id != self.0.organization_id
            || preview.revision() != self.revision()
        {
            return Err("云效组织或连接已变化，未提交，请重新核对".into());
        }
        let kind = match preview.category() {
            Category::Bug => "bug",
            Category::Task => "task",
        };
        let url = format!("{LINK}{}/{kind}/{}", preview.project_id, preview.item.id);
        let fresh = self
            .read_bug_preview(
                &url,
                preview.action,
                &preview.date,
                preview.minutes,
                dispatch,
            )
            .await?;
        if &fresh != preview {
            return Err("云效工作项、状态、日期或连接已变化，未提交，请重新核对".into());
        }
        let path = format!("workitems/{}", fresh.item.id);
        let (status, field, day) = fresh.target();
        let mut payload = json!({"status":status});
        if fresh.action == BugAction::Finish || fresh.planned_start.is_none() {
            payload[field] = json!(day);
        }
        let put = self
            .api_request(Method::PUT, "projex", &path)?
            .json(&payload);
        let read = self.request("projex", &path, None)?;
        let effort = fresh
            .minutes
            .map(|minutes| {
                let payload = json!({
                    "actualTime": f64::from(minutes)/60.0,
                    "gmtStart":fresh.date,
                    "gmtEnd":fresh.date
                });
                self.request("projex", &format!("{path}/effortRecords"), Some(payload))
                    .map(|request| (request, minutes))
            })
            .transpose()?;
        current()?;
        let updated = async {
            dispatch(put).await?;
            fresh.verify(decode(&dispatch(read).await?)?)
        }
        .await;
        if let Err(reason) = updated {
            return Ok(BugReceipt {
                updated: false,
                effort_id: None,
                message: format!(
                    "状态与计划日期未能核实，未登记工时。{reason}。请核对云效，勿重复操作"
                ),
            });
        }
        let mut receipt = BugReceipt {
            updated: true,
            effort_id: None,
            message: format!(
                "已核对云效工作项 {} 的状态「{}」及计划日期 {}",
                fresh.item.number, fresh.target_status, day
            ),
        };
        if let Some((request, minutes)) = effort {
            let result = async {
                current()?;
                let record: Identifier = decode(&dispatch(request).await?)?;
                check_id(&record.id)?;
                Ok::<_, String>(record.id)
            }
            .await;
            match result {
                Ok(id) => {
                    receipt
                        .message
                        .push_str(&format!("，已登记实际工时 {minutes} 分钟，记录 ID {id}"));
                    receipt.effort_id = Some(id);
                }
                Err(reason) => receipt.message.push_str(&format!(
                    "。实际工时未能核实，{reason}。请人工核对，勿重复登记"
                )),
            }
        }
        Ok(receipt)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::integrations::Credentials;
    use serde_json::Value;
    use std::{cell::RefCell, collections::VecDeque};

    const URL: &str = "https://devops.aliyun.com/projex/project/my-project/bug/issue-7";
    const DAY: &str = "2026-12-29";

    fn connection() -> Connections {
        Connections(Credentials {
            organization_id: "org".into(),
            token: "test-only".into(),
            revision: "r1".into(),
            ..Default::default()
        })
    }

    fn item(id: &str, label: &str, dates: Value) -> Value {
        json!({
            "id":"issue-7","space":{"id":"my-project"},"categoryId":"Bug","logicalStatus":"normal",
            "serialNumber":"QA-7","subject":"示例","workitemType":{"id":"defect"},
            "status":{"id":id,"displayName":label},"gmtModified":1704567891000_u64,
            "customFieldValues":dates
        })
    }

    fn open() -> Value {
        item(
            "open",
            "待处理",
            json!([{"fieldId":"plan-a","values":[]},{"fieldId":"plan-b","values":[]}]),
        )
    }

    fn active() -> Value {
        item(
            "doing",
            "处理中",
            json!([
                {"fieldId":"plan-a","values":[{"displayValue":"2026-12-28"}]},
                {"fieldId":"plan-b","values":[]}
            ]),
        )
    }

    fn done() -> Value {
        item(
            "done",
            "已完成",
            json!([
                {"fieldId":"plan-a","values":[{"displayValue":"2026-12-28"}]},
                {"fieldId":"plan-b","values":[{"identifier":DAY}]}
            ]),
        )
    }

    fn workflow() -> Value {
        json!({"statuses":[{"name":"待处理","id":"open"},{"displayName":"处理中","name":"旧名","id":"doing"},{"name":"已完成","id":"done"}]})
    }

    fn fields() -> Value {
        json!([{"name":"计划完成时间","id":"plan-b","format":"date"},{"name":"计划开始时间","id":"plan-a","format":"Date"},{"name":"无关","id":"other"}])
    }

    fn preview(item: Value, flow: Value, config: Value, action: BugAction) -> Result<BugPreview> {
        preview_on(item, flow, config, action, DAY)
    }

    fn preview_on(
        item: Value,
        flow: Value,
        config: Value,
        action: BugAction,
        date: &str,
    ) -> Result<BugPreview> {
        let bug: Bug = decode(item.to_string().as_bytes())?;
        bug.check("my-project", Category::Bug, "issue-7")?;
        BugPreview::build(
            &connection(),
            "my-project".into(),
            bug,
            decode(flow.to_string().as_bytes())?,
            decode(config.to_string().as_bytes())?,
            Change {
                action,
                date,
                minutes: (action == BugAction::Finish).then_some(90),
            },
        )
    }

    #[test]
    fn accepts_only_canonical_bug_and_task_links() {
        for url in [URL.to_owned(), URL.replace("/bug/", "/task/")] {
            assert_eq!(
                parse_bug_url(&url).unwrap(),
                ("my-project".into(), "issue-7".into())
            );
        }
        for link in [
            URL.replace("https", "http"),
            URL.replace(".com/", ".com:443/"),
            URL.replace(".com/", ".com.evil/"),
            URL.replace("devops", "user@devops"),
            URL.replace("/bug/", "/Task/"),
            URL.replace("/bug/", "/req/"),
            URL.replace("/bug/", "/task/extra/bug/"),
            URL.replace("/bug/", "/task//"),
            URL.replace("/bug/", "/task/../"),
            URL.replace("/bug/", "/task/") + "?x=y",
            URL.replace("/bug/", "/../bug/"),
            format!("{URL}?x=y"),
            format!("{URL}#more"),
            format!("{URL}/"),
            format!("{URL}%2Fother"),
            format!("{URL}\n"),
        ] {
            assert!(parse_bug_url(&link).is_err(), "{link}");
        }
    }

    #[test]
    fn requirement_links_are_edit_only() {
        let url = URL.replace("/bug/", "/req/");
        validate_edit_url(&url).unwrap();
        assert!(parse_bug_url(&url).is_err());
        for bad in [
            format!("{url}?query"),
            format!("{url}#anchor"),
            format!("{url}/"),
            url.replace("/req/", "/Req/"),
            url.replace("/req/", "/req/../req/"),
            url.replace(".com/", ".com:443/"),
            url.replace("issue-7", "%2Fother"),
            url.replace("my-project", ""),
        ] {
            assert!(validate_edit_url(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn rejects_wrong_project_type_archive_or_transition() {
        for (key, other) in [
            ("space", json!({"id":"another"})),
            ("id", json!("issue-8")),
            ("categoryId", json!("Task")),
            ("logicalStatus", json!("archived")),
            ("workitemType", json!({"id":"invalid/path"})),
        ] {
            let mut bug = active();
            bug[key] = other;
            assert!(preview(bug, workflow(), fields(), BugAction::Finish).is_err());
        }
        assert!(preview(done(), workflow(), fields(), BugAction::Finish).is_err());
        assert!(preview(done(), workflow(), fields(), BugAction::Start).is_err());
        assert!(preview(open(), workflow(), fields(), BugAction::Finish).is_err());
    }

    #[test]
    fn planned_end_aliases_still_require_a_unique_field() {
        for name in ["计划结束时间", "计划结束日期"] {
            let mut config = fields();
            config[0]["name"] = json!(name);
            assert!(preview(open(), workflow(), config.clone(), BugAction::Start).is_ok());
            config
                .as_array_mut()
                .unwrap()
                .push(json!({"name":"计划完成日期","id":"extra","format":"date"}));
            assert!(preview(open(), workflow(), config, BugAction::Start).is_err());
        }
    }

    #[test]
    fn rejects_ambiguous_mappings_and_unreadable_dates() {
        let mut flow = workflow();
        flow["statuses"][2]["displayName"] = json!("处理中");
        assert!(preview(active(), flow, fields(), BugAction::Finish).is_err());
        let mut flow = workflow();
        flow["statuses"][2]["id"] = json!("doing");
        assert!(preview(active(), flow, fields(), BugAction::Finish).is_err());
        for (key, value) in [
            ("format", "string"),
            ("id", "status"),
            ("id", "plan-b"),
            ("name", "计划完成时间"),
        ] {
            let mut config = fields();
            config[1][key] = json!(value);
            assert!(preview(active(), workflow(), config, BugAction::Finish).is_err());
        }
        let mut bug = active();
        bug["customFieldValues"][0]["values"][0]["displayValue"] = json!("2026-02-29");
        assert!(preview(bug, workflow(), fields(), BugAction::Finish).is_err());
    }

    #[test]
    fn rejects_missing_or_reversed_intervals_before_writing() {
        for values in [json!([]), json!([{"identifier":"2026-12-30"}])] {
            let mut bug = active();
            bug["customFieldValues"][0]["values"] = values;
            assert!(preview(bug, workflow(), fields(), BugAction::Finish).is_err());
        }
        let mut bug = open();
        bug["customFieldValues"][1]["values"] = json!([{"identifier":"2026-12-28"}]);
        assert!(preview(bug.clone(), workflow(), fields(), BugAction::Start).is_err());
        bug["customFieldValues"][0]["values"] = json!([{"identifier":"2026-12-27"}]);
        let plan = preview(bug, workflow(), fields(), BugAction::Start).unwrap();
        assert_eq!(plan.effective_start(), "2026-12-27");
        assert_eq!(plan.date, DAY);
    }

    #[tokio::test]
    async fn legacy_bug_start_used_creation_day_even_when_a_date_was_already_set() {
        let plan = preview(active(), workflow(), fields(), BugAction::Start).unwrap();
        let mut saved = serde_json::to_value(&plan).unwrap();
        assert_eq!(plan.effective_start(), "2026-12-28");
        saved.as_object_mut().unwrap().remove("category");
        let old: BugPreview = serde_json::from_value(saved).unwrap();
        assert_eq!(old.effective_start(), DAY);
        // An unexecuted old approval must not silently switch date policies.
        let (reply, calls) = exercise(&old, active(), vec![]).await;
        assert!(reply.is_err() && calls.iter().all(|c| c.0 == Method::GET));
        let mut current = active();
        current["customFieldValues"][0]["values"][0]["displayValue"] = json!(DAY);
        let finish = preview(current, workflow(), fields(), BugAction::Finish).unwrap();
        assert!(old.same_binding(&finish));
        assert_eq!(finish.planned_start.as_deref(), Some(old.effective_start()));
    }

    #[tokio::test]
    async fn malformed_dates_and_zero_effort_do_not_send_any_request() {
        for (action, day, minutes) in [
            (BugAction::Finish, "2026-02-29", Some(60)),
            (BugAction::Start, DAY, Some(10)),
            (BugAction::Finish, DAY, Some(0)),
            (BugAction::Finish, DAY, None),
        ] {
            let reply = connection()
                .read_bug_preview(URL, action, day, minutes, &async |_| {
                    panic!("unexpected request")
                })
                .await;
            assert!(reply.is_err());
        }
    }

    #[test]
    fn missing_or_null_dates_cannot_be_approved_as_unset() {
        let mut missing = open();
        missing.as_object_mut().unwrap().remove("customFieldValues");
        assert!(preview(missing, workflow(), fields(), BugAction::Start).is_err());
        for dates in [
            Value::Null,
            json!([]),
            json!([{"fieldId":"plan-b","values":[]}]),
            json!([{"fieldId":"plan-a","values":[]}]),
            json!([{"fieldId":"plan-a","values":[]},{"fieldId":"plan-b"}]),
            json!([{"fieldId":"plan-a","values":null},{"fieldId":"plan-b","values":[]}]),
        ] {
            let bug = item("open", "待处理", dates);
            assert!(preview(bug, workflow(), fields(), BugAction::Start).is_err());
        }
    }

    #[test]
    fn explicit_empty_date_pairs_are_unset_but_unknown_values_still_stop_approval() {
        let mut bug = item(
            "open",
            "待处理",
            json!([
                {"fieldId":"plan-a","values":[{"displayValue":"","identifier":""}]},
                {"fieldId":"plan-b","values":[{"displayValue":"","identifier":""}]}
            ]),
        );
        let plan = preview(bug.clone(), workflow(), fields(), BugAction::Start).unwrap();
        assert_eq!((plan.planned_start, plan.planned_finish), (None, None));
        for invalid in [
            json!({}),
            json!({"displayValue":"","identifier":"unreadable"}),
            json!({"displayValue":"2026-12-27","identifier":"2026-12-28"}),
        ] {
            bug["customFieldValues"][0]["values"][0] = invalid;
            assert!(preview(bug.clone(), workflow(), fields(), BugAction::Start).is_err());
        }
    }

    type Call = (Method, String, Option<Value>);

    async fn task_preview(item: Value, flow: Value, action: BugAction) -> Result<BugPreview> {
        let replies = RefCell::new([item, flow, fields()].into_iter());
        connection()
            .read_bug_preview(
                &URL.replace("/bug/", "/task/"),
                action,
                DAY,
                (action == BugAction::Finish).then_some(90),
                &async |_| {
                    Ok(replies
                        .borrow_mut()
                        .next()
                        .unwrap()
                        .to_string()
                        .into_bytes())
                },
            )
            .await
    }

    #[tokio::test]
    async fn task_workflow_requires_a_unique_start_and_consistent_status_id() {
        let mut task = open();
        task["categoryId"] = json!("Task");
        let mut flow = workflow();
        flow["statuses"][1]["displayName"] = json!("进行中");
        let plan = task_preview(task.clone(), flow.clone(), BugAction::Start)
            .await
            .unwrap();
        assert_eq!(plan.target_status, "进行中");
        assert_eq!(plan.effective_start(), DAY);
        assert!(preview(open(), flow.clone(), fields(), BugAction::Start).is_err());
        flow["statuses"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"another", "name":"处理中"}));
        assert!(
            task_preview(task.clone(), flow, BugAction::Start)
                .await
                .is_err()
        );
        task["status"]["id"] = json!("doing");
        assert!(
            task_preview(task, workflow(), BugAction::Start)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn task_category_must_match_at_preview_before_put_and_before_effort() {
        assert!(
            task_preview(active(), workflow(), BugAction::Finish)
                .await
                .is_err()
        );
        let mut task = active();
        task["categoryId"] = json!("Task");
        let plan = task_preview(task.clone(), workflow(), BugAction::Finish)
            .await
            .unwrap();
        let plan: BugPreview = serde_json::from_value(serde_json::to_value(plan).unwrap()).unwrap();
        let bug = preview(active(), workflow(), fields(), BugAction::Start).unwrap();
        assert!(!plan.same_binding(&bug));
        let (reply, calls) = exercise(&plan, active(), vec![]).await;
        assert!(reply.is_err() && calls.iter().all(|c| c.0 == Method::GET));
        for (category, expected) in [("Bug", false), ("Task", true)] {
            let mut after = done();
            after["categoryId"] = json!(category);
            let mut replies = vec![Ok(vec![]), Ok(after.to_string().into_bytes())];
            if expected {
                replies.push(Ok(br#"{"id":"record-42"}"#.to_vec()));
            }
            let (reply, calls) = exercise(&plan, task.clone(), replies).await;
            let receipt = reply.unwrap();
            assert_eq!(receipt.updated, expected);
            assert_eq!(receipt.effort_id.is_some(), expected);
            assert_eq!(calls[3].2, Some(json!({"status":"done","plan-b":DAY})));
        }
    }

    async fn exercise(
        plan: &BugPreview,
        before: Value,
        responses: Vec<Result<Vec<u8>>>,
    ) -> (Result<BugReceipt>, Vec<Call>) {
        exercise_checked(plan, before, responses, || Ok(())).await
    }

    // Record requests after reqwest has constructed the actual headers and body.
    async fn exercise_checked(
        plan: &BugPreview,
        before: Value,
        responses: Vec<Result<Vec<u8>>>,
        current: impl Fn() -> Result<()>,
    ) -> (Result<BugReceipt>, Vec<Call>) {
        let mut results: VecDeque<_> = [before, workflow(), fields()]
            .into_iter()
            .map(|v| Ok(v.to_string().into_bytes()))
            .collect();
        results.extend(responses);
        let replies = RefCell::new(results);
        let calls = RefCell::new(vec![]);
        let exchange = async |builder: RequestBuilder| {
            let r = builder.build().unwrap();
            let path = r
                .url()
                .as_str()
                .strip_prefix("https://openapi-rdc.aliyuncs.com/oapi/v1/projex/organizations/org/")
                .unwrap();
            assert!(r.headers()["x-yunxiao-token"].is_sensitive());
            if path.ends_with("/workflow") {
                assert_eq!(r.headers()["x-tenant-id"], "org");
            }
            let body = r.body().map(|b| decode(b.as_bytes().unwrap()).unwrap());
            calls
                .borrow_mut()
                .push((r.method().clone(), path.into(), body));
            replies
                .borrow_mut()
                .pop_front()
                .expect("unexpected request or retry")
        };
        let result = connection().apply_verified(plan, &exchange, current).await;
        (result, calls.into_inner())
    }

    #[tokio::test]
    async fn start_resolves_dynamic_fields_and_requires_readback_before_success() {
        let before = open();
        let plan = preview(before.clone(), workflow(), fields(), BugAction::Start).unwrap();
        let mut after = active();
        after["customFieldValues"][0]["values"][0]["displayValue"] = json!(DAY);
        let (reply, calls) = exercise(
            &plan,
            before,
            vec![Ok(vec![]), Ok(after.to_string().into_bytes())],
        )
        .await;
        let receipt = reply.unwrap();
        assert!(receipt.updated && receipt.effort_id.is_none());
        assert_eq!(calls.len(), 5);
        assert_eq!(calls[0], (Method::GET, "workitems/issue-7".into(), None));
        assert_eq!(
            calls[1],
            (Method::GET, "workitems/issue-7/workflow".into(), None)
        );
        assert_eq!(
            calls[2],
            (
                Method::GET,
                "projects/my-project/workitemTypes/defect/fields".into(),
                None
            )
        );
        assert_eq!(
            calls[3],
            (
                Method::PUT,
                "workitems/issue-7".into(),
                Some(json!({"status":"doing","plan-a":DAY}))
            )
        );
        assert_eq!(calls[4], calls[0]);
    }

    #[tokio::test]
    async fn start_omits_an_existing_date_and_verifies_it_was_preserved() {
        let mut before = open();
        before["customFieldValues"] = active()["customFieldValues"].take();
        let plan = preview(before.clone(), workflow(), fields(), BugAction::Start).unwrap();
        assert_eq!(plan.date, DAY);
        for (day, expected) in [("2026-12-28", true), (DAY, false)] {
            let mut after = active();
            after["customFieldValues"][0]["values"][0]["displayValue"] = json!(day);
            let (reply, calls) = exercise(
                &plan,
                before.clone(),
                vec![Ok(vec![]), Ok(after.to_string().into_bytes())],
            )
            .await;
            assert_eq!(calls[3].2, Some(json!({"status":"doing"})));
            let receipt = reply.unwrap();
            assert_eq!(receipt.updated, expected);
            if expected {
                assert!(receipt.message.contains(day));
            }
        }
    }

    #[tokio::test]
    async fn cross_day_finish_replaces_the_previous_end_and_logs_on_the_checked_day() {
        let mut before = active();
        before["customFieldValues"][1]["values"] = json!([{"identifier":"2026-12-31"}]);
        let plan = preview(before.clone(), workflow(), fields(), BugAction::Finish).unwrap();
        let mut start = before.clone();
        start["status"] = json!({"id":"open","name":"待处理"});
        let start =
            preview_on(start, workflow(), fields(), BugAction::Start, "2026-12-28").unwrap();
        assert!(start.date < plan.date);
        assert!(start.same_binding(&plan));
        assert_eq!(plan.planned_start.as_deref(), Some(start.effective_start()));
        let (reply, calls) = exercise(
            &plan,
            before,
            vec![
                Ok(vec![]),
                Ok(done().to_string().into_bytes()),
                Ok(br#"{"id":"record-42"}"#.to_vec()),
            ],
        )
        .await;
        assert!(reply.unwrap().updated);
        assert_eq!(calls[3].2, Some(json!({"status":"done","plan-b":DAY})));
        assert_eq!(
            calls[5].2,
            Some(json!({"actualTime":1.5,"gmtStart":DAY,"gmtEnd":DAY}))
        );
    }

    #[tokio::test]
    async fn complete_logs_one_total_on_finish_day_after_readback() {
        let plan = preview(active(), workflow(), fields(), BugAction::Finish).unwrap();
        assert_eq!(plan.planned_start.as_deref(), Some("2026-12-28"));
        let saved = serde_json::to_string(&plan).unwrap();
        assert!(!saved.contains("test-only"));
        assert_eq!(serde_json::from_str::<BugPreview>(&saved).unwrap(), plan);
        let (reply, calls) = exercise(
            &plan,
            active(),
            vec![
                Ok(vec![]),
                Ok(done().to_string().into_bytes()),
                Ok(br#"{"id":"record-42"}"#.to_vec()),
            ],
        )
        .await;
        let receipt = reply.unwrap();
        assert!(receipt.updated);
        assert_eq!(receipt.effort_id.as_deref(), Some("record-42"));
        assert!(receipt.message.contains("90 分钟"));
        assert_eq!(calls.len(), 6);
        assert_eq!(calls[3].2, Some(json!({"status":"done","plan-b":DAY})));
        assert_eq!(calls[4], calls[0]);
        assert_eq!(
            calls[5],
            (
                Method::POST,
                "workitems/issue-7/effortRecords".into(),
                Some(json!({"actualTime":1.5,"gmtStart":DAY,"gmtEnd":DAY}))
            )
        );
    }

    #[tokio::test]
    async fn transition_that_changes_the_other_date_stops_before_effort() {
        let mut started = active();
        started["customFieldValues"] = json!([
            {"fieldId":"plan-a","values":[{"displayValue":DAY}]},
            {"fieldId":"plan-b","values":[{"displayValue":"2026-12-31"}]}
        ]);
        let mut finished = done();
        finished["customFieldValues"][0]["values"] = json!([]);
        for (action, before, after) in [
            (BugAction::Start, open(), started),
            (BugAction::Finish, active(), finished),
        ] {
            let plan = preview(before.clone(), workflow(), fields(), action).unwrap();
            let (reply, calls) = exercise(
                &plan,
                before,
                vec![Ok(vec![]), Ok(after.to_string().into_bytes())],
            )
            .await;
            let receipt = reply.unwrap();
            assert!(!receipt.updated && receipt.effort_id.is_none());
            assert!(calls.iter().all(|c| c.0 != Method::POST));
        }
    }

    #[tokio::test]
    async fn missing_dates_stop_before_update_or_effort_even_when_previously_unset() {
        let before = active();
        let plan = preview(before.clone(), workflow(), fields(), BugAction::Finish).unwrap();
        let mut incomplete = before.clone();
        incomplete["customFieldValues"][1]["values"] = Value::Null;
        let (reply, calls) = exercise(&plan, incomplete, vec![]).await;
        assert!(reply.is_err() && calls.iter().all(|c| c.0 == Method::GET));

        let mut after = done();
        after["customFieldValues"].as_array_mut().unwrap().remove(0);
        let (reply, calls) = exercise(
            &plan,
            before,
            vec![Ok(vec![]), Ok(after.to_string().into_bytes())],
        )
        .await;
        let receipt = reply.unwrap();
        assert!(!receipt.updated && receipt.effort_id.is_none());
        assert_eq!(calls.len(), 5);
        assert!(calls.iter().all(|c| c.0 != Method::POST));
    }

    #[tokio::test]
    async fn stale_preview_refuses_before_writing() {
        let plan = preview(active(), workflow(), fields(), BugAction::Finish).unwrap();
        let mut changed = active();
        changed["gmtModified"] = json!("2026-12-29T00:10:21Z");
        let (reply, calls) = exercise(&plan, changed, vec![]).await;
        assert!(reply.is_err());
        assert!(calls.iter().all(|c| c.0 == Method::GET));
    }

    #[tokio::test]
    async fn binding_survives_start_but_not_a_different_connection_or_field() {
        let start = preview(open(), workflow(), fields(), BugAction::Start).unwrap();
        let mut finish = preview(active(), workflow(), fields(), BugAction::Finish).unwrap();
        assert!(finish.same_binding(&start));
        let mut renamed = finish.clone();
        renamed.item.title = "已改名".into();
        assert!(!renamed.same_binding(&start));
        finish.finish_field = "other".into();
        assert!(!finish.same_binding(&start));
        finish.revision = "new-connection".into();
        let (reply, calls) = exercise(&finish, active(), vec![]).await;
        assert!(reply.is_err() && calls.is_empty());
    }

    #[tokio::test]
    async fn cancellation_before_put_or_between_writes_never_posts_hours() {
        let plan = preview(active(), workflow(), fields(), BugAction::Finish).unwrap();
        let (reply, calls) =
            exercise_checked(&plan, active(), vec![], || Err("已撤销".into())).await;
        assert!(reply.is_err() && calls.iter().all(|c| c.0 == Method::GET));

        let checked = std::cell::Cell::new(false);
        let (reply, calls) = exercise_checked(
            &plan,
            active(),
            vec![Ok(vec![]), Ok(done().to_string().into_bytes())],
            || {
                if checked.replace(true) {
                    Err("已撤销".into())
                } else {
                    Ok(())
                }
            },
        )
        .await;
        let receipt = reply.unwrap();
        assert!(
            receipt.updated && receipt.effort_id.is_none() && receipt.message.contains("已撤销")
        );
        assert!(calls.iter().all(|c| c.0 != Method::POST));
    }

    #[tokio::test]
    async fn lost_update_bad_readback_and_unknown_effort_stop_without_retry() {
        let plan = preview(active(), workflow(), fields(), BugAction::Finish).unwrap();
        let mut mismatch = done();
        mismatch["customFieldValues"] = json!([]);
        for (responses, updated) in [
            (vec![Err("连接中断".into())], false),
            (
                vec![Ok(vec![]), Ok(active().to_string().into_bytes())],
                false,
            ),
            (
                vec![Ok(vec![]), Ok(mismatch.to_string().into_bytes())],
                false,
            ),
            (
                vec![
                    Ok(vec![]),
                    Ok(done().to_string().into_bytes()),
                    Err("超时".into()),
                ],
                true,
            ),
            (
                vec![
                    Ok(vec![]),
                    Ok(done().to_string().into_bytes()),
                    Ok(br#"{"id":"invalid/id"}"#.to_vec()),
                ],
                true,
            ),
        ] {
            let (reply, calls) = exercise(&plan, active(), responses).await;
            let receipt = reply.unwrap();
            assert_eq!(receipt.updated, updated);
            assert!(receipt.effort_id.is_none());
            assert!(receipt.message.contains("勿重复"));
            assert_eq!(calls.iter().filter(|c| c.0 == Method::PUT).count(), 1);
            assert_eq!(
                calls.iter().filter(|c| c.0 == Method::POST).count(),
                usize::from(updated)
            );
        }
    }
}
