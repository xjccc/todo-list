//! Background-only rules may address a field in a different window. The
//! regular approval still pins the exact control. Check the foreground once
//! more at the native write boundary, after any slow snapshot or empty check.
use super::{
    DispatchError::{Blocked, Uncertain},
    Driver, FillMethod, Kind, Outcome, Preview, Step,
    discovery::{self, Window},
    execute,
    front_window::FrontWindow,
    input,
    native::Reply,
};
use serde::de::DeserializeOwned;

struct BackgroundField<'a, D> {
    driver: &'a D,
    window: &'a Window,
    front: FrontWindow,
    method: FillMethod,
}

impl<D: Driver> Driver for BackgroundField<'_, D> {
    // Never delegate place_caret. Some providers raise the window even on a
    // selection change. A field that needs a caret must stop before writing.
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], payload: Option<&str>) -> Reply<T> {
        match (args, payload) {
            (["set-value" | "type", reference, "--stdin"], Some(_)) => {
                // Insert and FocusedValue already prove emptiness at dispatch.
                // The shared Replace path also serves explicitly permitted overwrites.
                if self.method == FillMethod::Replace && !input::empty_ref(self.driver, reference) {
                    return Err(Blocked(input::NOT_EMPTY.into()));
                }
                self.front
                    .recheck(self.driver, self.window)
                    .map_err(Blocked)?;
            }
            (
                [
                    "status" | "list-apps" | "list-windows" | "snapshot" | "get" | "is" | "wait",
                    ..,
                ],
                None,
            ) if !args.contains(&"--headed") => {}
            _ => return Err(Blocked("仅后台填写不允许切窗、聚焦或模拟按键".into())),
        }
        self.driver.invoke(args, payload)
    }
}

pub(super) fn fill(
    driver: &impl Driver,
    step: &Step,
    text: &str,
    preview: &Preview,
) -> Reply<Outcome> {
    let (Kind::AppFill, Some(method)) = (step.kind, preview.fill) else {
        return Err(Blocked("无法核实后台填写方式，未发送正文".into()));
    };
    let target = discovery::resolve(driver, &step.app).map_err(|e| Blocked(e.detail))?;
    let window = &target.window;
    let front = FrontWindow::read(driver, window).map_err(Blocked)?;
    if front.is_target(window) {
        return Err(Blocked(
            "目标窗口正在前台使用，请切到其他窗口后再继续".into(),
        ));
    }
    let guarded = BackgroundField {
        driver,
        window,
        front,
        method,
    };
    let result = execute(&guarded, step, text, preview, false)?;
    if guarded.front.recheck(driver, window).is_err() {
        return Err(Uncertain(
            "填写后前台窗口已变化或无法核实，请核对结果，勿重复操作".into(),
        ));
    }
    Ok(result)
}
