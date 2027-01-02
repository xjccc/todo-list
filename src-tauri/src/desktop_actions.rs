//! Resolve an open application, then require a unique accessible target.
//! A confirmation binds the process, window and control, never an expiring ref.
use crate::{
    automation_plan::{Kind, Step},
    storage::Result,
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::collections::BTreeMap;

#[path = "desktop_actions/controls.rs"]
mod controls;
#[path = "desktop_actions/native.rs"]
mod native;
#[path = "desktop_actions/permission.rs"]
mod permission;
#[path = "desktop_actions/system.rs"]
mod system;
#[path = "desktop_actions/window_ops.rs"]
mod window_ops;
pub(crate) use native::clear_window_state;
pub use native::init;
pub(crate) use window_ops::grid_paste::GridWindow;

fn fingerprint(bytes: &[u8]) -> String {
    bytes.iter().take(12).map(|b| format!("{b:02x}")).collect()
}
use native::{Driver, Session};
pub(crate) use permission::permission_failure;
use permission::ready;
pub use permission::{DesktopPermission, permission, request_permission};

const CHANGED: &str = "应用、窗口或控件已变化，请重新核对后执行";
const UNSUPPORTED: &str = "请选择支持的桌面控件操作";

#[path = "desktop_actions/diagnostics.rs"]
mod diagnostics;
#[path = "desktop_actions/discovery.rs"]
mod discovery;
pub use discovery::{DesktopInfo, info};
use discovery::{Owner, Problem};

#[path = "desktop_actions/approval.rs"]
mod approval;
pub(crate) use approval::{change_reason, recheck_reason};

#[path = "desktop_actions/background.rs"]
mod background;
#[path = "desktop_actions/flow.rs"]
pub(crate) mod flow;
#[path = "desktop_actions/focused_value.rs"]
mod focused_value;
#[path = "desktop_actions/foreground.rs"]
mod foreground;
#[path = "desktop_actions/front_window.rs"]
mod front_window;
#[path = "desktop_actions/input.rs"]
mod input;
#[cfg(target_os = "macos")]
#[path = "desktop_actions/mac_caret.rs"]
mod mac_caret;

#[path = "desktop_actions/preflight.rs"]
mod preflight;
#[path = "desktop_actions/state.rs"]
mod state;
pub use preflight::{Probe, Report, preflight};

#[derive(Deserialize)]
struct Snapshot {
    app: String,
    snapshot_id: String,
    complete: bool,
    window: WindowRef,
    tree: Node,
}

#[derive(Deserialize)]
struct WindowRef {
    id: String,
    title: String,
}

// Do not ingest values, descriptions, screenshots or other desktop content.
#[derive(Deserialize)]
struct Node {
    bounds: Option<window_ops::Frame>,
    role: String,
    subrole: Option<String>,
    name: Option<String>,
    native_id: Option<Identifier>,
    // Presence alone keeps a group with provider content from being treated
    // as an empty layout wrapper. Never decode or retain the contents.
    value: Option<serde::de::IgnoredAny>,
    description: Option<serde::de::IgnoredAny>,
    hint: Option<serde::de::IgnoredAny>,
    placeholder: Option<serde::de::IgnoredAny>,
    children_count: Option<usize>,
    #[serde(default)]
    subtree_truncated: bool,
    ref_id: Option<String>,
    #[serde(default)]
    states: Vec<String>,
    #[serde(default)]
    available_actions: Vec<String>,
    #[serde(default)]
    children: Vec<Node>,
}

#[derive(Deserialize, Serialize)]
struct Identifier {
    kind: String,
    value: String,
}

impl Identifier {
    fn selector(&self) -> Option<String> {
        if !matches!(
            self.kind.as_str(),
            "automation_id" | "ax_identifier" | "ax_dom_identifier"
        ) || Step::validate_target(&self.value).is_err()
        {
            return None;
        }
        let selector = format!("#{}", self.value);
        Step::validate_target(&selector).ok().map(|_| selector)
    }
}

impl Node {
    fn cut_short(&self) -> bool {
        self.subtree_truncated
            || self.children_count.is_some_and(|n| n > self.children.len())
            || self.children.iter().any(Node::cut_short)
    }

    fn sensitive(&self) -> bool {
        self.states.iter().any(|s| s == "secure")
            || self
                .subrole
                .as_ref()
                .is_some_and(|s| s.to_ascii_lowercase().contains("secure"))
    }

    fn hidden(&self) -> bool {
        self.states
            .iter()
            .any(|s| matches!(s.as_str(), "hidden" | "offscreen"))
    }

    // Match an explicit system control identifier without interpreting it
    // as a selector language. Never fall back to the first eligible field.
    fn keys(&self) -> impl Iterator<Item = String> {
        let name = self
            .name
            .clone()
            .filter(|n| !n.starts_with('#') && Step::validate_target(n).is_ok());
        let selector = self.native_id.as_ref().and_then(Identifier::selector);
        name.into_iter().chain(selector)
    }

    fn has_action(&self, action: &str) -> bool {
        self.available_actions.iter().any(|a| a == action)
    }

    fn eligible(&self, kind: Kind) -> bool {
        let state = |token: &str| self.states.iter().any(|s| s == token);
        match kind {
            kind if kind.is_desktop_state() => state::resolve(kind, self).is_some(),
            Kind::AppCheck => !matches!(self.role.as_str(), "application" | "window"),
            Kind::AppClick => self.has_action("Click") && !state("disabled"),
            Kind::AppFill => {
                matches!(self.role.as_str(), "textfield" | "combobox")
                    && (self.has_action("SetValue")
                        || (self.role == "textfield" && self.has_action("TypeText")))
                    && !state("readonly")
                    && !state("disabled")
            }
            _ => controls::eligible(self, kind),
        }
    }

    fn control(
        &self,
        kind: Kind,
        snapshot: &str,
        in_document: bool,
        in_cell: bool,
    ) -> Option<Control> {
        if self.role.is_empty()
            || self.role.len() > 40
            || !self
                .role
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        {
            return None;
        }
        let reference = if matches!(kind, Kind::AppCheck | Kind::AppWait) {
            // A label can be observed even when it has no actionable ref.
            String::new()
        } else {
            let id = self.ref_id.as_deref()?;
            let number = id.strip_prefix(&format!("@{snapshot}:e"))?;
            if !number.bytes().all(|b| b.is_ascii_digit()) || number.parse::<u32>().ok()? == 0 {
                return None;
            }
            id.into()
        };
        Some(Control {
            reference,
            role: self.role.clone(),
            state: state::resolve(kind, self),
            can_focus: self.has_action("SetFocus"),
            can_replace: self.has_action("SetValue"),
            // macOS may send paced key events to a focused cell editor.
            // Only use whole-text insertion outside tables' cell editors.
            can_insert: self.role == "textfield" && !in_cell && self.has_action("TypeText"),
            field_focused: self.states.iter().any(|state| state == "focused"),
            window_focused: false,
            web_field: self.role == "textfield"
                && !in_cell
                && self
                    .native_id
                    .as_ref()
                    .is_some_and(|id| id.kind == "ax_dom_identifier" && id.selector().is_some()),
            in_document,
        })
    }

    fn document(&self) -> bool {
        matches!(self.role.as_str(), "webarea" | "document")
    }

    fn collect(
        &self,
        kind: Kind,
        snapshot: &str,
        controls: &mut Controls,
        inside: bool,
        in_cell: bool,
    ) {
        if self.excluded(kind) {
            return;
        }
        if !inside && self.document() {
            controls.documents += 1;
        }
        let inside = inside || self.document();
        if self.eligible(kind) {
            for key in self.keys() {
                controls
                    .entries
                    .entry(key)
                    .and_modify(|slot| *slot = None)
                    .or_insert_with(|| self.control(kind, snapshot, inside, in_cell));
            }
        }
        for child in &self.children {
            child.collect(
                kind,
                snapshot,
                controls,
                inside,
                in_cell || self.role == "cell",
            );
        }
    }
}

#[derive(Deserialize)]
struct Property<T> {
    #[serde(rename = "ref")]
    reference: String,
    property: String,
    value: T,
}

fn read_property<T: DeserializeOwned>(
    driver: &impl Driver,
    control: &Control,
    name: &str,
) -> Result<T> {
    let back: Property<T> = driver.read(&["get", &control.reference, "--property", name])?;
    if back.reference != control.reference || back.property != name {
        return Err("控件回读目标与原请求不一致".into());
    }
    Ok(back.value)
}

struct Control {
    state: Option<state::Target>,
    reference: String,
    role: String,
    can_focus: bool,
    can_replace: bool,
    can_insert: bool,
    field_focused: bool,
    window_focused: bool,
    web_field: bool,
    in_document: bool,
}

#[derive(Default)]
struct Controls {
    documents: usize,
    // Duplicates and controls with invalid refs remain unselectable.
    entries: BTreeMap<String, Option<Control>>,
}

struct Capture {
    owner: Owner,
    snapshot: Snapshot,
}

fn capture(driver: &impl Driver, app: &str) -> std::result::Result<Capture, Problem> {
    match capture_once(driver, app)? {
        (view, discovery::WindowCheck::Stable) => Ok(view),
        (_, discovery::WindowCheck::GainedFocus) => Err(CHANGED.to_string().into()),
    }
}

fn capture_once(
    driver: &impl Driver,
    app: &str,
) -> std::result::Result<(Capture, discovery::WindowCheck), Problem> {
    let owner = discovery::resolve(driver, app)?;
    // Some renderers report complete:true at a logical depth boundary.
    // Discard those refs and take one deeper snapshot of the same window.
    for depth in ["32", "48"] {
        let snapshot: Snapshot = driver.read(&[
            "snapshot",
            "--app",
            app,
            "--window-id",
            &owner.window.id,
            "--max-depth",
            depth,
            "--timeout-ms",
            "6000",
        ])?;
        if !snapshot.complete {
            break;
        }
        if snapshot.app != owner.window.app_name
            || snapshot.window.id != owner.window.id
            || snapshot.window.title != owner.window.title
            || !(3..=64).contains(&snapshot.snapshot_id.len())
            || !snapshot
                .snapshot_id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        {
            return Err(CHANGED.to_string().into());
        }
        let check = discovery::verify(driver, app, &owner)?;
        if !snapshot.tree.cut_short() {
            return Ok((Capture { owner, snapshot }, check));
        }
        if check != discovery::WindowCheck::Stable {
            return Err(CHANGED.to_string().into());
        }
    }
    Err(Problem::from(
        "应用界面读取不完整，请缩小列表范围或改用更简单的窗口".to_string(),
    ))
}

impl Capture {
    fn controls(&self, kind: Kind) -> Controls {
        let mut controls = Controls::default();
        self.snapshot.tree.collect(
            kind,
            &self.snapshot.snapshot_id,
            &mut controls,
            false,
            false,
        );
        controls
    }

    fn target(
        &self,
        kind: Kind,
        target: &str,
    ) -> std::result::Result<Control, preflight::TargetIssue> {
        let mut controls = self.controls(kind);
        let mut entry = controls
            .entries
            .remove(target)
            .ok_or_else(|| preflight::missing(&self.snapshot.tree, kind, target))?
            .ok_or_else(|| "无法唯一定位控件，请核对同名控件或选择唯一标识".to_string())?;
        // Only a single visible outer document defines a safe boundary.
        entry.in_document &= controls.documents == 1;
        entry.window_focused = self.owner.window.is_focused == Some(true);
        Ok(entry)
    }
}

fn inspect(driver: &impl Driver, app: &str, kind: Kind) -> Result<Capture> {
    Step::validate_app(app)?;
    if !kind.is_desktop() {
        return Err(UNSUPPORTED.into());
    }
    ready(driver)?;
    capture(driver, app).map_err(|p| p.detail)
}

pub fn targets(app: &str, kind: Kind) -> Result<Vec<String>> {
    let controls = inspect(&Session::new()?, app, kind)?.controls(kind);
    let mut names: Vec<String> = controls
        .entries
        .into_iter()
        .filter_map(|(name, control)| control.map(|_| name))
        .collect();
    names.sort_by_key(|name| name.starts_with('#'));
    names.truncate(100);
    Ok(names)
}

fn locate(driver: &impl Driver, step: &Step) -> Result<(String, Control)> {
    step.validate()?;
    let capture = inspect(driver, &step.app, step.kind)?;
    locate_in(&capture, step)
}

fn locate_in(capture: &Capture, step: &Step) -> Result<(String, Control)> {
    let control = capture
        .target(step.kind, &step.target)
        .map_err(|issue| issue.detail)?;
    let stamp = approval::stamp(capture, step.kind, control.in_document)?;
    let description = format!(
        "「{}」中的「{}」 · {}{stamp}",
        capture.owner.app.name, step.target, control.role
    );
    Ok((description, control))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum FillMethod {
    Replace,
    Insert,
    FocusedValue,
}

pub(crate) struct Preview {
    pub detail: String,
    pub foreground_available: bool,
    pub fill: Option<FillMethod>,
    pub plan: Option<flow::Plan>,
    pub background_available: bool,
    continuation: Option<flow::Plan>,
}

impl Preview {
    pub(crate) fn continuation(&self) -> Option<&flow::Plan> {
        self.continuation.as_ref()
    }
}

#[cfg(test)]
fn prepare_preview(driver: &impl Driver, step: &Step, text: &str) -> Result<Preview> {
    prepare_scope(driver, step, text, 0, &[], None, false)
}

fn prepare_scope(
    driver: &impl Driver,
    step: &Step,
    text: &str,
    index: usize,
    remaining: &[Step],
    continuation: Option<flow::Plan>,
    background_only: bool,
) -> Result<Preview> {
    step.validate()?;
    if !step.kind.is_control() || step.kind == Kind::AppWait {
        if step.kind.needs_access() {
            ready(driver)?;
        }
        let detail = if step.kind.is_window() {
            window_ops::preview(driver, step)?
        } else {
            system::preview(driver, step)?
        };
        return Ok(Preview {
            detail,
            foreground_available: false,
            fill: None,
            plan: None,
            background_available: false,
            continuation: None,
        });
    }
    let view = inspect(driver, &step.app, step.kind)?;
    let (mut detail, control) = locate_in(&view, step)?;
    if let Some(plan) = &continuation {
        plan.verify(driver, &view, step)?;
    }
    controls::bind_value(driver, step, &control, &mut detail)?;
    let mut preview = Preview {
        detail,
        foreground_available: false,
        fill: None,
        plan: None,
        background_available: false,
        continuation,
    };
    if step.kind == Kind::AppDrag {
        let view = inspect(driver, &step.app, step.kind)?;
        let (same, source) = locate_in(&view, step)?;
        if same != preview.detail {
            return Err(CHANGED.into());
        }
        let dest = view.target(Kind::AppDrag, text).map_err(|e| e.detail)?;
        if source.reference == dest.reference {
            return Err("拖动起点和终点相同".into());
        }
    }
    if step.kind.is_desktop_state() {
        state::check(driver, &control)?;
    }
    if step.kind == Kind::AppFill {
        let choice = input::choice(driver, &control, Some(text), background_only)?;
        preview.fill = Some(choice.method);
        preview.foreground_available = step.confirm && choice.foreground;
    }
    preview.background_available = preview.fill == Some(FillMethod::FocusedValue)
        && flow::field_selector(&view, &control).is_some();
    if preview.continuation.is_none() {
        preview.plan = flow::offer(&view, index, remaining, text, preview.fill);
    }
    Ok(preview)
}

pub(crate) fn preview(
    step: &Step,
    text: &str,
    index: usize,
    remaining: &[Step],
    continuation: Option<flow::Plan>,
    background_only: bool,
) -> Result<Preview> {
    prepare_scope(
        &Session::new()?,
        step,
        text,
        index,
        remaining,
        continuation,
        background_only,
    )
}

#[derive(Deserialize)]
struct Receipt {
    action: String,
    disposition: Disposition,
}

#[derive(Deserialize)]
struct Disposition {
    delivery: String,
    retry: String,
}

impl Disposition {
    fn pair(&self) -> (&str, &str) {
        (&self.delivery, &self.retry)
    }
}

#[derive(Debug)]
pub(crate) enum DispatchError {
    Blocked(String),
    Uncertain(String),
}

impl DispatchError {
    fn message(self) -> String {
        match self {
            Self::Blocked(reason) | Self::Uncertain(reason) => reason,
        }
    }
}

#[cfg(test)]
fn dispatch(
    driver: &impl Driver,
    step: &Step,
    text: &str,
    preview: &str,
) -> std::result::Result<(), DispatchError> {
    dispatch_bound(driver, step, text, preview, None)
}

fn dispatch_bound(
    driver: &impl Driver,
    step: &Step,
    text: &str,
    preview: &str,
    continuation: Option<&flow::Plan>,
) -> native::Reply<()> {
    use DispatchError::{Blocked, Uncertain};
    step.validate().map_err(Blocked)?;
    let view = inspect(driver, &step.app, step.kind).map_err(Blocked)?;
    let (observed, control) = locate_in(&view, step).map_err(Blocked)?;
    if observed != preview {
        return Err(Blocked(approval::dispatch_reason(preview, &observed)));
    }
    // Only crossing the action boundary can make the result uncertain.
    let receipt: Receipt = match step.kind {
        Kind::AppCheck => return Ok(()),
        kind if kind.is_desktop_state() => return state::apply(driver, &control),
        Kind::AppClick => {
            preflight::actionable(driver, "click", &control.reference).map_err(Blocked)?;
            if let Some(plan) = continuation {
                plan.verify(driver, &view, step).map_err(Blocked)?;
            }
            driver.invoke(&["click", &control.reference], None)
        }
        Kind::AppFill => {
            if !control.can_replace {
                return Err(Blocked("目标已不支持后台替换，未发送正文".into()));
            }
            if text.trim().is_empty() || text.chars().count() > 2000 || text.contains('\0') {
                return Err(Blocked("请检查待填写的内容".into()));
            }
            driver.invoke(&["set-value", &control.reference, "--stdin"], Some(text))
        }
        _ => return Err(Blocked(UNSUPPORTED.into())),
    }?;
    if !matches!(
        (step.kind, receipt.action.as_str()),
        (Kind::AppFill, "set-value") | (Kind::AppClick, "click")
    ) {
        return Err(Uncertain(
            "操作回执与请求不符，请核对目标窗口，勿重复操作".into(),
        ));
    }
    match receipt.disposition.pair() {
        ("delivered_verified", "unsafe") => Ok(()),
        // A click only promises delivery of the event, never business success.
        ("delivered_unverified", "unsafe") if step.kind == Kind::AppClick => Ok(()),
        ("delivered_unverified", "unsafe") => Err(Uncertain(
            "填写指令已发出，但未能核实控件内容，请人工核对，勿重复操作".into(),
        )),
        _ => Err(Uncertain(
            "应用未能证实操作结果，请手动核对，切勿重复执行".into(),
        )),
    }
}

pub(crate) fn validate_parameters(step: &Step) -> Result<()> {
    if (step.kind == Kind::AppWait && step.target.trim_start_matches('#').starts_with('-'))
        || (step.kind.is_notification() && step.target.starts_with('-'))
        || step.target == "#"
    {
        return Err("请核对目标名称或标识".into());
    }
    match step.kind {
        kind if kind.is_window() => window_ops::validate(kind, &step.app, &step.text),
        Kind::AppScroll => controls::scroll(&step.text).map(|_| ()),
        Kind::AppSelect | Kind::AppMenuSelect | Kind::AppNotificationAction | Kind::AppDrag => {
            Step::validate_target(&step.text)?;
            if step.text.starts_with('-')
                || (step.kind == Kind::AppDrag && step.target == step.text)
            {
                return Err("请使用有效的选项或不同的拖动目标".into());
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

pub(crate) enum Outcome {
    Done(String),
    TargetActive(String),
    Stop(String),
}

pub(crate) fn background_fill(
    step: &Step,
    text: &str,
    preview: &Preview,
) -> native::Reply<Outcome> {
    let session = Session::new().map_err(DispatchError::Blocked)?;
    background::fill(&session, step, text, preview)
}

pub(crate) fn perform(
    step: &Step,
    text: &str,
    preview: Preview,
    foreground: bool,
    background_only: bool,
) -> native::Reply<Outcome> {
    if background_only && (!preview.background_available || foreground) {
        return Err(DispatchError::Blocked(
            "仅后台输入不可用，本次未执行".into(),
        ));
    }
    let session = Session::new().map_err(DispatchError::Blocked)?;
    execute(&session, step, text, &preview, foreground)
}

fn execute(
    driver: &impl Driver,
    step: &Step,
    text: &str,
    preview: &Preview,
    foreground: bool,
) -> native::Reply<Outcome> {
    use DispatchError::Blocked;
    step.validate().map_err(Blocked)?;
    if !step.confirm
        || (foreground && (!preview.foreground_available || step.kind != Kind::AppFill))
        || (!step.kind.accepts_template() && text != step.text)
    {
        return Err(Blocked("本次授权与操作参数不一致".into()));
    }
    if !step.kind.is_control() || step.kind == Kind::AppWait {
        if step.kind.needs_access() {
            ready(driver).map_err(Blocked)?;
        }
        return if step.kind.is_window() {
            window_ops::perform(driver, step, &preview.detail)
        } else {
            system::perform(driver, step, text, &preview.detail)
        }
        .map(Outcome::Done);
    }
    let message = match step.kind {
        Kind::AppCheck => "已找到指定控件",
        Kind::AppClick => "已发出点击，请核对应用内结果",
        Kind::AppFill => "已核对输入内容",
        Kind::AppCheckOn => "已核实控件处于勾选状态",
        Kind::AppCheckOff => "已核实控件未勾选",
        Kind::AppExpand => "已核实控件已展开",
        Kind::AppCollapse => "已核实控件已收起",
        Kind::AppToggle => "已核实勾选状态已反转",
        _ => return controls::perform(driver, step, text, &preview.detail),
    };
    if foreground {
        foreground::input(driver, step, text, &preview.detail)?;
    } else {
        match preview.fill {
            Some(FillMethod::FocusedValue) => {
                return focused_value::write(driver, step, text, &preview.detail);
            }
            Some(FillMethod::Insert) => input::insert(driver, step, text, &preview.detail),
            _ => dispatch_bound(
                driver,
                step,
                text,
                &preview.detail,
                preview.continuation.as_ref(),
            ),
        }?;
    }
    Ok(Outcome::Done(message.into()))
}

#[cfg(test)]
#[path = "desktop_actions/tests.rs"]
mod tests;
