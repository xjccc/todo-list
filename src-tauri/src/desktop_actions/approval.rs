//! Bind the entire visible document and its surrounding selection. A browser
//! toolbar can refresh while the user is approving a step in another window.
use super::{CHANGED, Capture, Kind, Node, Result};
use sha2::{Digest, Sha256};

const LABEL: &str = "\n窗口与控件校验码 ";

impl Node {
    // Never prune a branch, a selection or a modal. Even skipped leaves
    // participate in global target resolution and duplicate detection.
    fn incidental(&self) -> bool {
        self.children.is_empty()
            && self.native_id.is_none()
            && self.available_actions.is_empty()
            && matches!(self.role.as_str(), "tooltip" | "helptag" | "progressbar")
            && self
                .states
                .iter()
                .all(|s| matches!(s.as_str(), "focused" | "busy" | "disabled"))
    }

    fn bind(&self, kind: Kind, hash: &mut Sha256, document: Option<&mut Sha256>, toolbar: bool) {
        if self.sensitive() || self.hidden() {
            return;
        }
        // The document's position among other visible controls remains bound.
        // Nested documents, including frames, are part of the outer document.
        if self.document()
            && let Some(page) = document
        {
            hash.update(b"<document>");
            self.bind(kind, page, None, false);
            return;
        }
        if document.is_some() && self.incidental() {
            return;
        }
        // Navigation buttons may become enabled as loading finishes. Their
        // identity (including account labels) must still match. A matching
        // second target anywhere in the window already blocked resolution.
        let outside_button = document.is_some() && toolbar && self.role == "button";
        let mut states: Vec<_> = self
            .states
            .iter()
            .filter(|s| !matches!(s.as_str(), "focused" | "busy"))
            .filter(|s| !outside_button || s.as_str() != "disabled")
            .collect();
        states.sort_unstable();
        hash.update(
            serde_json::json!([
                self.role,
                self.subrole,
                self.name,
                self.native_id,
                states,
                !outside_button && self.eligible(kind)
            ])
            .to_string(),
        );
        let mut document = document;
        for child in &self.children {
            child.bind(
                kind,
                hash,
                document.as_deref_mut(),
                toolbar || self.role == "toolbar",
            );
        }
        hash.update(b"/");
    }
}

fn code(hash: Sha256) -> String {
    hash.finalize()[..12]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub(super) fn stamp(view: &Capture, kind: Kind, scoped: bool) -> Result<String> {
    let mut owner = Sha256::new();
    owner.update(serde_json::to_vec(&(&view.owner, kind)).map_err(|_| CHANGED)?);
    let mut context = owner.clone();
    let mut page = scoped.then(|| owner.clone());
    view.snapshot
        .tree
        .bind(kind, &mut context, page.as_mut(), false);
    let page = page.map(code).unwrap_or_else(|| "-".into());
    Ok(format!("{LABEL}{} {} {page}", code(owner), code(context)))
}

// Only diagnose an already rejected approval. Never grant access based on
// these fields. In particular, a payload may itself contain similar text.
pub(crate) fn change_reason(before: &str, after: &str) -> &'static str {
    const OTHER: &str =
        "确认后操作内容已变化，本步未执行，请重新发起并核对（APPROVAL_CONTENT_CHANGED）";
    let (Some((head, old)), Some((new_head, new))) =
        (before.split_once(LABEL), after.split_once(LABEL))
    else {
        return OTHER;
    };
    let (old, tail) = old.split_once('\n').unwrap_or((old, ""));
    let (new, new_tail) = new.split_once('\n').unwrap_or((new, ""));
    if head != new_head || tail != new_tail {
        return OTHER;
    }
    let old: Vec<_> = old.split_whitespace().collect();
    let new: Vec<_> = new.split_whitespace().collect();
    match (&old[..], &new[..]) {
        ([_], [_, _, _]) => {
            "旧版待确认记录已失效，本步未执行，请重新发起并核对（APPROVAL_EXPIRED）"
        }
        ([a, _, _], [b, _, _]) if a != b => {
            "确认后应用或窗口已变化，本步未执行，请核对目标窗口（WINDOW_CHANGED）"
        }
        ([_, _, a], [_, _, b]) if a != b => {
            "确认后文档或控件已变化，本步未执行，请核对当前页面和目标控件（DOCUMENT_CHANGED）"
        }
        ([_, a, "-"], [_, b, "-"]) if a != b => {
            "确认后窗口内的控件或选中项已变化，本步未执行，请核对标签页和接收人（WINDOW_CONTEXT_CHANGED）"
        }
        ([_, a, _], [_, b, _]) if a != b => {
            "确认后窗口内的控件或选中项已变化，本步未执行，请核对标签页和接收人（OUTER_CONTEXT_CHANGED）"
        }
        _ => OTHER,
    }
}
