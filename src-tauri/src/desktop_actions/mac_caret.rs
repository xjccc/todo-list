//! A single zero-length selection in an empty web field. This bridge has no
//! text argument. The caller checks the desktop, document and ref again before
//! deciding whether the application actually moved its internal caret.
use super::discovery::Window;
use crate::storage::Result;
use core_foundation::{
    ConcreteCFType,
    array::{CFArray, CFArrayRef},
    base::{CFRange, CFType, CFTypeID, CFTypeRef, TCFType},
    boolean::CFBoolean,
    dictionary::CFDictionary,
    number::CFNumber,
    string::{CFString, CFStringRef},
};
use std::time::{Duration, Instant};

const WINDOW: &str = "无法核实原窗口，未发送正文（CARET_WINDOW_CHANGED）";
const FIELD: &str = "无法核实唯一的普通空文本框，未发送正文（CARET_FIELD_CHANGED）";
const UNAVAILABLE: &str = "无法完整读取网页控件，未发送正文（CARET_UNAVAILABLE）";
const RANGE: &str = "无法在后台设置空选区，未发送正文（CARET_RANGE_UNAVAILABLE）";
const LIMIT: &str = "网页控件过多或响应超时，未发送正文（CARET_LIMIT）";
const MAX_NODES: usize = 1500;
const ATTRIBUTE_UNSUPPORTED: i32 = -25205;
const NO_VALUE: i32 = -25212;
const CF_RANGE: u32 = 4;
const INCLUDE_WINDOW: u32 = 1 << 3;

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXUIElementGetTypeID() -> CFTypeID;
    fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
    fn AXUIElementGetPid(element: CFTypeRef, pid: *mut i32) -> i32;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
    fn AXUIElementCopyAttributeValue(
        element: CFTypeRef,
        key: CFStringRef,
        out: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementIsAttributeSettable(element: CFTypeRef, key: CFStringRef, out: *mut u8) -> i32;
    fn AXValueCreate(kind: u32, value: *const CFRange) -> CFTypeRef;
    fn AXUIElementSetAttributeValue(element: CFTypeRef, key: CFStringRef, value: CFTypeRef) -> i32;
}

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGWindowListCopyWindowInfo(options: u32, window_id: u32) -> CFArrayRef;
}

// Darwin sys/proc_info.h, PROC_PIDTBSDINFO. Only read the returned PID and
// start time, which form agent-desktop 1.4.1's process lifetime token.
#[repr(C)]
#[derive(Default)]
struct BsdInfo {
    status: [u32; 3],
    pid: u32,
    ids: [u32; 8],
    command: [u8; 16],
    name: [u8; 32],
    accounting: [u32; 6],
    seconds: u64,
    micros: u64,
}

#[link(name = "proc")]
unsafe extern "C" {
    fn proc_pidinfo(pid: i32, flavor: i32, arg: u64, out: *mut BsdInfo, size: i32) -> i32;
}

fn verify_process(window: &Window, pid: i32) -> Result<()> {
    let mut info = BsdInfo::default();
    let size = size_of::<BsdInfo>() as i32;
    // SAFETY: The buffer has exactly the advertised size. Reject partial reads.
    if unsafe { proc_pidinfo(pid, 3, 0, &mut info, size) } != size {
        return Err(WINDOW.into());
    }
    let token = format!("macos-proc-v1:{}:{}", info.seconds, info.micros);
    if !window.matches_instance(&window.id, info.pid, Some(&token)) {
        return Err(WINDOW.into());
    }
    Ok(())
}

// Public AX has no direct window-number lookup. Require both the approved
// on-screen CG record and exactly one AX window from the same process.
fn verify_record(window: &Window, ax_title: &CFString) -> Result<()> {
    let number = window
        .id
        .strip_prefix("w-")
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|id| *id != 0)
        .ok_or(WINDOW)?;
    // SAFETY: Copy returns an owned array of CF dictionaries with string keys.
    // Take a retained dictionary reference before releasing the array.
    let record: CFDictionary<CFString, CFType> = unsafe {
        let raw = CGWindowListCopyWindowInfo(INCLUDE_WINDOW, number);
        if raw.is_null() {
            return Err(WINDOW.into());
        }
        let rows = CFArray::<CFType>::wrap_under_create_rule(raw);
        if rows.len() != 1 {
            return Err(WINDOW.into());
        }
        let row = rows.get(0).ok_or(WINDOW)?;
        if !row.instance_of::<CFDictionary>() {
            return Err(WINDOW.into());
        }
        CFDictionary::wrap_under_get_rule(row.as_CFTypeRef().cast())
    };
    let integer = |key| {
        record
            .find(CFString::new(key))?
            .downcast::<CFNumber>()?
            .to_i64()
    };
    let visible = record
        .find(CFString::new("kCGWindowIsOnscreen"))
        .and_then(|v| v.downcast::<CFBoolean>())
        .map(bool::from);
    if integer("kCGWindowNumber") != Some(i64::from(number))
        || integer("kCGWindowOwnerPID") != Some(i64::from(window.pid))
        || visible != Some(true)
        || ax_title.char_len() == 0
    {
        return Err(WINDOW.into());
    }
    // CG may withhold titles. The CLI substitutes the owner name in that case.
    // The real AX title still has to match across both reads.
    let title = record
        .find(CFString::new("kCGWindowName"))
        .map(|v| v.downcast::<CFString>().ok_or(WINDOW))
        .transpose()?;
    match title.filter(|s| s.char_len() > 0) {
        Some(name) if name == *ax_title && name == CFString::new(&window.title) => Ok(()),
        None if window.title == window.app_name => Ok(()),
        _ => Err(WINDOW.into()),
    }
}

#[derive(PartialEq)]
struct Element(CFType);

impl Element {
    fn checked(value: CFType) -> Result<Self> {
        // SAFETY: The AX API only receives a live, type-checked element.
        unsafe {
            if value.type_of() != AXUIElementGetTypeID()
                || AXUIElementSetMessagingTimeout(value.as_CFTypeRef(), 0.25) != 0
            {
                return Err(UNAVAILABLE.into());
            }
        }
        Ok(Self(value))
    }

    fn read<T: ConcreteCFType>(&self, attribute: &str) -> Result<Option<T>> {
        let key = CFString::new(attribute);
        let mut raw = std::ptr::null();
        // SAFETY: The arguments outlive the call. Copy gives us one owned value.
        let (status, value) = unsafe {
            let status = AXUIElementCopyAttributeValue(
                self.0.as_CFTypeRef(),
                key.as_concrete_TypeRef(),
                &mut raw,
            );
            (
                status,
                (!raw.is_null()).then(|| CFType::wrap_under_create_rule(raw)),
            )
        };
        match status {
            0 => Ok(Some(
                value.and_then(CFType::downcast_into).ok_or(UNAVAILABLE)?,
            )),
            ATTRIBUTE_UNSUPPORTED | NO_VALUE => Ok(None),
            _ => Err(UNAVAILABLE.into()),
        }
    }

    fn elements(&self, key: &str, limit: usize) -> Result<Vec<Element>> {
        let Some(items) = self.read::<CFArray>(key)? else {
            return Ok(vec![]);
        };
        if items.len() as usize > limit {
            return Err(LIMIT.into());
        }
        items
            .iter()
            .map(|item| {
                if item.is_null() {
                    return Err(UNAVAILABLE.into());
                }
                // SAFETY: AXWindows and AXChildren contain borrowed CF objects.
                Self::checked(unsafe { CFType::wrap_under_get_rule(*item) })
            })
            .collect()
    }

    fn writable(&self, key: &CFString) -> bool {
        let mut yes = 0;
        // SAFETY: The element, attribute and Boolean output all live through this call.
        unsafe {
            AXUIElementIsAttributeSettable(
                self.0.as_CFTypeRef(),
                key.as_concrete_TypeRef(),
                &mut yes,
            ) == 0
                && yes == 1
        }
    }

    fn require_empty(&self, id: &CFString) -> Result<()> {
        if self.read::<CFString>("AXRole")? != Some(CFString::new("AXTextField"))
            || self
                .read::<CFString>("AXSubrole")?
                .is_some_and(|s| s.char_len() > 0)
            || self.read::<CFString>("AXDOMIdentifier")?.as_ref() != Some(id)
            || self.read::<CFBoolean>("AXEnabled")? != Some(CFBoolean::true_value())
            || self.read::<CFBoolean>("AXHidden")? == Some(CFBoolean::true_value())
            || !self.writable(&CFString::new("AXValue"))
        {
            return Err(FIELD.into());
        }
        // Like the CLI, accept an omitted value only with a positive zero count.
        let value = self.read::<CFString>("AXValue")?;
        let count = self.read::<CFNumber>("AXNumberOfCharacters")?;
        if value.is_none() && count.is_none()
            || value.is_some_and(|v| v.char_len() != 0)
            || count.is_some_and(|n| n.to_f64() != Some(0.0))
        {
            return Err(FIELD.into());
        }
        Ok(())
    }

    fn place_caret(&self, deadline: Instant) -> Result<()> {
        let key = CFString::new("AXSelectedTextRange");
        if !self.writable(&key) {
            return Err(RANGE.into());
        }
        if Instant::now() >= deadline {
            return Err(LIMIT.into());
        }
        let range = CFRange::init(0, 0);
        // SAFETY: CF_RANGE matches the stack value. AXValueCreate copies it
        // and the owned result stays alive through the single mutation.
        unsafe {
            let raw = AXValueCreate(CF_RANGE, &range);
            if raw.is_null() {
                return Err(RANGE.into());
            }
            let value = CFType::wrap_under_create_rule(raw);
            if AXUIElementSetAttributeValue(
                self.0.as_CFTypeRef(),
                key.as_concrete_TypeRef(),
                value.as_CFTypeRef(),
            ) != 0
            {
                return Err(RANGE.into());
            }
        }
        Ok(())
    }
}

fn sole_window(app: &Element, approved: &Window, pid: i32) -> Result<(Element, CFString)> {
    let mut windows = app.elements("AXWindows", 2)?;
    if windows.len() != 1 {
        return Err(WINDOW.into());
    }
    let window = windows.pop().ok_or(WINDOW)?;
    let mut owner = 0;
    // SAFETY: Window is a retained AX element and owner is a writable pid_t.
    if unsafe { AXUIElementGetPid(window.0.as_CFTypeRef(), &mut owner) } != 0
        || owner != pid
        || window.read::<CFString>("AXRole")? != Some(CFString::new("AXWindow"))
        || window.read::<CFBoolean>("AXMinimized")? != Some(CFBoolean::false_value())
    {
        return Err(WINDOW.into());
    }
    let title = window.read::<CFString>("AXTitle")?.ok_or(WINDOW)?;
    verify_record(approved, &title)?;
    Ok((window, title))
}

fn find_field(window: &Element, id: &CFString, deadline: Instant) -> Result<Element> {
    let mut stack = vec![(Element(window.0.clone()), 0, false)];
    let mut budget = MAX_NODES - 1;
    let mut field = None;
    let mut found_document = false;
    let web = CFString::new("AXWebArea");
    while let Some((node, depth, inside)) = stack.pop() {
        if depth > 48 || Instant::now() >= deadline {
            return Err(LIMIT.into());
        }
        let role = node.read::<CFString>("AXRole")?.ok_or(UNAVAILABLE)?;
        let document = role == web;
        if document {
            if found_document {
                return Err(FIELD.into());
            }
            found_document = true;
        }
        if inside && node.read::<CFString>("AXDOMIdentifier")?.as_ref() == Some(id) {
            if field.is_some() {
                return Err(FIELD.into());
            }
            field = Some(Element(node.0.clone()));
        }
        let children = node.elements("AXChildren", budget)?;
        budget -= children.len();
        stack.extend(
            children
                .into_iter()
                .map(|child| (child, depth + 1, inside || document)),
        );
    }
    field.ok_or_else(|| FIELD.into())
}

pub(super) fn place(window: &Window, selector: &str) -> Result<()> {
    let id = selector
        .strip_prefix('#')
        .filter(|s| !s.is_empty() && s.chars().count() < 160 && !s.chars().any(char::is_control))
        .ok_or(FIELD)?;
    let id = CFString::new(id);
    let pid = i32::try_from(window.pid).map_err(|_| WINDOW)?;
    if pid <= 0 || window.pid == std::process::id() {
        return Err(WINDOW.into());
    }
    let deadline = Instant::now() + Duration::from_secs(4);
    verify_process(window, pid)?;
    // SAFETY: A positive, process-verified pid is supplied. Create transfers ownership.
    let app = unsafe {
        let raw = AXUIElementCreateApplication(pid);
        if raw.is_null() {
            return Err(UNAVAILABLE.into());
        }
        Element::checked(CFType::wrap_under_create_rule(raw))?
    };
    let original = sole_window(&app, window, pid)?;
    let field = find_field(&original.0, &id, deadline)?;
    if sole_window(&app, window, pid)? != original {
        return Err(WINDOW.into());
    }
    verify_process(window, pid)?;
    field.require_empty(&id)?;
    field.place_caret(deadline)
}
