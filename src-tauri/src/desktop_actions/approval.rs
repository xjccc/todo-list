//! Bind the full document and its surrounding context. The compact hints are
//! diagnostic only: authorization always compares the entire rendered detail.
use super::{CHANGED, Capture, Kind, Node, Result};
use sha2::{Digest, Sha256};

const LABEL: &str = "\n窗口与控件校验码 ";

impl Node {
    // Target discovery and approval must see precisely the same candidates,
    // including an off-screen scroll destination and its ancestors.
    pub(super) fn excluded(&self, kind: Kind) -> bool {
        self.sensitive()
            || self
                .states
                .iter()
                .any(|s| s == "hidden" || (s == "offscreen" && kind != Kind::AppScrollTo))
    }

    // v1.4.1 advertises these affordances even on non-interactive elements.
    // Unknown actions, references, identifiers and semantic states fail closed.
    fn passive(&self) -> bool {
        self.ref_id.is_none()
            && self.native_id.is_none()
            && self
                .available_actions
                .iter()
                .all(|a| matches!(a.as_str(), "ScrollTo" | "RightClick" | "SetFocus"))
            && self
                .states
                .iter()
                .all(|s| matches!(s.as_str(), "focused" | "busy" | "disabled"))
    }

    fn presentation_only(&self) -> bool {
        if !self.passive() {
            return false;
        }
        if matches!(self.role.as_str(), "tooltip" | "helptag" | "progressbar") {
            return self.children.is_empty();
        }
        self.anonymous()
            && match self.role.as_str() {
                "group" => self.children.len() <= 1 && !self.states.iter().any(|s| s == "disabled"),
                "scrollbar" | "separator" => self.children.is_empty(),
                _ => false,
            }
    }

    fn anonymous(&self) -> bool {
        self.name.as_deref().is_none_or(str::is_empty)
            && self.subrole.is_none()
            && self.value.is_none()
            && self.description.is_none()
            && self.hint.is_none()
            && self.placeholder.is_none()
    }

    // Focus can regroup several commands and expose previously absent icons.
    // Keep all semantic descendants and anything carrying provider content.
    fn toolbar_nodes<'a>(&'a self, nodes: &mut Vec<&'a Node>) {
        if self.passive() && self.anonymous() {
            if matches!(self.role.as_str(), "group" | "layoutitem")
                && !self.states.iter().any(|s| s == "disabled")
            {
                for child in &self.children {
                    child.toolbar_nodes(nodes);
                }
                return;
            }
            if self.role == "image" && self.children.is_empty() {
                return;
            }
        }
        nodes.push(self);
    }

    fn plain_command(&self) -> bool {
        self.role == "button"
            && self.children.is_empty()
            && self.subrole.is_none()
            && self.value.is_none()
            && self.native_id.is_none()
            && self.description.is_none()
            && self.placeholder.is_none()
            && self.hint.is_none()
            && self.name.as_ref().is_some_and(|s| !s.is_empty())
            && self.available_actions == ["Click"]
            && self.states.iter().all(|s| s == "disabled")
    }

    fn toolbar_contents(&self) -> Vec<&Node> {
        let mut nodes = Vec::new();
        for child in &self.children {
            child.toolbar_nodes(&mut nodes);
        }
        // Only adjacent command buttons may trade places. A tab, selection,
        // identifier or any other semantic node remains an ordering boundary.
        for run in nodes.chunk_by_mut(|a, b| a.plain_command() && b.plain_command()) {
            run.sort_unstable_by(|a, b| a.name.cmp(&b.name));
        }
        nodes
    }

    // Only normalize explicitly identified, passive live output in the
    // document between steps. Other static text can identify a recipient.
    fn feedback(&self, inherited: bool) -> bool {
        if !matches!(
            self.role.as_str(),
            "group"
                | "status"
                | "statictext"
                | "text"
                | "output"
                | "description"
                | "generic"
                | "definition"
        ) || self
            .states
            .iter()
            .any(|s| !matches!(s.as_str(), "focused" | "busy"))
            || self
                .available_actions
                .iter()
                .any(|a| !matches!(a.as_str(), "ScrollTo" | "RightClick" | "SetFocus"))
        {
            return false;
        }
        if let Some(id) = &self.native_id {
            let name = id.value.to_ascii_lowercase();
            return id.kind == "ax_dom_identifier"
                && (matches!(name.as_str(), "status" | "counter" | "inputs" | "clicks")
                    || ["-status", "_status", "-counter", "_counter", "focus"]
                        .iter()
                        .any(|suffix| name.ends_with(suffix)));
        }
        inherited || matches!(self.role.as_str(), "status" | "output")
    }

    fn bind(
        &self,
        kind: Kind,
        hash: &mut Sha256,
        mut outer: Option<&mut Outer>,
        toolbar: bool,
        live: Option<bool>,
    ) {
        if self.excluded(kind) {
            return;
        }
        if let Some(scope) = outer.as_deref_mut() {
            if self.document() {
                hash.update(b"<document>");
                scope.structure.update(b"<document>");
                // Bind every visible node inside, including nested documents.
                let live = (scope.layout == Layout::Flow).then_some(false);
                self.bind(kind, &mut scope.page, None, false, live);
                return;
            }
            if self.presentation_only() {
                // Unwrap, never discard children. Global resolution and duplicate
                // checks have already inspected the original tree.
                if let Some(child) = self.children.first() {
                    child.bind(kind, hash, outer, toolbar, live);
                }
                return;
            }
        }
        let live = live.map(|parent| self.feedback(parent));
        let outside_button = outer.is_some() && toolbar && self.role == "button";
        let mut states: Vec<_> = self
            .states
            .iter()
            .filter(|s| !matches!(s.as_str(), "focused" | "busy"))
            .filter(|s| !outside_button || s.as_str() != "disabled")
            .collect();
        states.sort_unstable();
        let token = serde_json::json!([
            self.role,
            self.subrole,
            if live == Some(true) {
                None
            } else {
                self.name.as_ref()
            },
            self.native_id,
            states,
            !outside_button && self.eligible(kind)
        ])
        .to_string();
        hash.update(&token);
        // AppCheck alone cannot distinguish two same-name controls trading
        // actions. Bind eligibility to each identified node, never its transient ref.
        let flow = live.is_some()
            || outer
                .as_ref()
                .is_some_and(|scope| scope.layout == Layout::Flow);
        if flow && self.native_id.is_some() {
            hash.update(
                [Kind::AppFill, Kind::AppRequire, Kind::AppClick]
                    .map(|action| u8::from(self.eligible(action))),
            );
        }
        let toolbar = toolbar || self.role == "toolbar";
        if let Some(scope) = outer.as_deref_mut() {
            scope.observe(self, &states, toolbar, &token);
        }
        if toolbar
            && outer
                .as_ref()
                .is_some_and(|scope| scope.layout != Layout::Exact)
        {
            for child in self.toolbar_contents() {
                child.bind(kind, hash, outer.as_deref_mut(), toolbar, live);
            }
        } else {
            for child in &self.children {
                child.bind(kind, hash, outer.as_deref_mut(), toolbar, live);
            }
        }
        if let Some(scope) = outer {
            scope.structure.update(b"/");
        }
        hash.update(b"/");
    }
}

// These parallel summaries let a rejected card identify the kind of change
// without retaining or sending the surrounding labels, values or a node list.
struct Outer {
    layout: Layout,
    page: Sha256,
    modal: Sha256,
    selection: Sha256,
    structure: Sha256,
    identity: Sha256,
    toolbar: Sha256,
}

impl Outer {
    fn new(owner: &Sha256, layout: Layout) -> Self {
        Self {
            layout,
            page: owner.clone(),
            modal: owner.clone(),
            selection: owner.clone(),
            structure: owner.clone(),
            identity: owner.clone(),
            toolbar: owner.clone(),
        }
    }

    fn observe(&mut self, node: &Node, states: &[&String], toolbar: bool, token: &str) {
        self.structure
            .update(serde_json::json!([node.role, node.subrole]).to_string());
        self.identity
            .update(serde_json::json!([node.name, node.native_id]).to_string());
        if matches!(
            node.role.as_str(),
            "dialog" | "alertdialog" | "sheet" | "popover"
        ) || states.iter().any(|s| s.as_str() == "modal")
        {
            self.modal.update(token);
        }
        if states.iter().any(|s| {
            matches!(
                s.as_str(),
                "selected" | "checked" | "pressed" | "indeterminate"
            )
        }) {
            self.selection.update(token);
        }
        if toolbar {
            self.toolbar.update(token);
        }
    }

    fn finish(self, bound: &mut String) -> String {
        bound.push_str(".v2");
        for field in [
            self.modal,
            self.selection,
            self.structure,
            self.identity,
            self.toolbar,
        ] {
            bound.push('.');
            bound.push_str(&code(field)[..6]);
        }
        code(self.page)
    }
}

fn code(hash: Sha256) -> String {
    hash.finalize()[..12]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[derive(Clone, Copy, PartialEq)]
enum Layout {
    Exact,
    AfterFocus,
    Flow,
}

pub(super) fn stamp(view: &Capture, kind: Kind, scoped: bool) -> Result<String> {
    bind_view(view, kind, scoped.then_some(Layout::Exact))
}

// Only compare two live, uniquely located web fields around our own focus
// request. Never normalize a stored approval, preflight or click this way.
pub(super) fn check_after_focus(before: &Capture, after: &Capture) -> Result<()> {
    let focused = |view| bind_view(view, Kind::AppFill, Some(Layout::AfterFocus));
    let (before, after) = (focused(before)?, focused(after)?);
    if before != after {
        return Err(focus_reason(&before, &after));
    }
    Ok(())
}

pub(super) fn flow_stamp(view: &Capture) -> Result<String> {
    bind_view(view, Kind::AppCheck, Some(Layout::Flow))
}

fn bind_view(view: &Capture, kind: Kind, layout: Option<Layout>) -> Result<String> {
    let mut owner = Sha256::new();
    owner.update(serde_json::to_vec(&(&view.owner, kind)).map_err(|_| CHANGED)?);
    let mut context = owner.clone();
    let mut outer = layout.map(|mode| Outer::new(&owner, mode));
    view.snapshot
        .tree
        .bind(kind, &mut context, outer.as_mut(), false, None);
    let mut bound = code(context);
    let page = if let Some(scope) = outer {
        scope.finish(&mut bound)
    } else {
        "-".into()
    };
    Ok(format!("{LABEL}{} {bound} {page}", code(owner)))
}

// Never infer authority from a parsed label: a user payload may also contain it.
// Classify an already rejected comparison using fixed, non-sensitive messages.
fn difference(before: &str, after: &str) -> (&'static str, &'static str) {
    const OTHER: (&str, &str) = ("操作内容已变化，请核对填写方式", "APPROVAL_CONTENT_CHANGED");
    const EXPIRED: (&str, &str) = (
        "旧版确认卡已失效，请核对原步骤后跳过旧卡",
        "APPROVAL_EXPIRED",
    );
    let (Some((head, old)), Some((new_head, new))) =
        (before.split_once(LABEL), after.split_once(LABEL))
    else {
        return OTHER;
    };
    let (old, tail) = old.split_once('\n').unwrap_or((old, ""));
    let (new, new_tail) = new.split_once('\n').unwrap_or((new, ""));
    let old: Vec<_> = old.split_whitespace().collect();
    let new: Vec<_> = new.split_whitespace().collect();
    // A legacy document stamp cannot be restored by changing windows.
    // Whole-window cards (page "-") still use the original format.
    if let [_, context, page] = &old[..]
        && *page != "-"
        && !context.contains(".v2.")
    {
        return EXPIRED;
    }
    if head != new_head || tail != new_tail {
        return OTHER;
    }
    match (&old[..], &new[..]) {
        ([_], [_, _, _]) => EXPIRED,
        ([a, _, _], [b, _, _]) if a != b => ("应用或窗口已变化", "WINDOW_CHANGED"),
        ([_, _, a], [_, _, b]) if a != b => ("文档或控件已变化", "DOCUMENT_CHANGED"),
        ([_, a, "-"], [_, b, "-"]) if a != b => {
            ("窗口内的控件或选中项已变化", "WINDOW_CONTEXT_CHANGED")
        }
        ([_, a, _], [_, b, _]) if a != b => {
            let (Some((_, a)), Some((_, b))) = (a.split_once(".v2."), b.split_once(".v2.")) else {
                return EXPIRED;
            };
            (outer_difference(a, b), "OUTER_CONTEXT_CHANGED")
        }
        _ => OTHER,
    }
}

fn outer_difference(before: &str, after: &str) -> &'static str {
    let old: Vec<_> = before.split('.').collect();
    let new: Vec<_> = after.split('.').collect();
    let ([modal, selection, structure, identity, toolbar], [m, s, tree, id, bar]) =
        (&old[..], &new[..])
    else {
        return "文档外的控件已变化";
    };
    if modal != m {
        "文档外的对话框或弹层已变化"
    } else if selection != s {
        "文档外的选中项已变化，请核对标签页和接收人"
    } else if structure != tree {
        if toolbar != bar {
            "工具栏和外层结构已变化"
        } else {
            "文档外的控件结构已变化"
        }
    } else if identity != id {
        if toolbar != bar {
            "工具栏控件的名称或标识已变化"
        } else {
            "文档外的名称或标识已变化，请核对接收人"
        }
    } else if toolbar != bar {
        "工具栏控件的状态已变化"
    } else {
        "文档外的控件状态或操作能力已变化"
    }
}

pub(crate) fn recheck_reason(before: &str, after: &str) -> String {
    let (reason, code) = difference(before, after);
    format!("重新核对时发现{reason}（{code}）")
}

pub(crate) fn change_reason(before: &str, after: &str) -> String {
    let (reason, code) = difference(before, after);
    format!("确认后复核时发现{reason}，本步未执行（{code}）")
}

pub(super) fn dispatch_reason(before: &str, after: &str) -> String {
    let (reason, code) = difference(before, after);
    format!("发送指令前发现{reason}，本步未执行（{code}）")
}

pub(super) fn focus_reason(before: &str, after: &str) -> String {
    let (reason, code) = difference(before, after);
    format!("聚焦后发现{reason}，未发送正文（{code}）")
}
