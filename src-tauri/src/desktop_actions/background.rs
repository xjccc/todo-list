//! Background-only rules may address a field in a different window. The
//! regular approval still pins the exact control. Check the foreground once
//! more at the native write boundary, after any slow snapshot or empty check.
use super::{
    DispatchError::{Blocked, Uncertain},
    Driver, Kind, Outcome, Preview, Step,
    discovery::{self, Window},
    execute,
    front_window::FrontWindow,
    native::Reply,
};
use serde::de::DeserializeOwned;

struct BackgroundField<'a, D> {
    driver: &'a D,
    window: &'a Window,
    front: FrontWindow,
}

impl<D: Driver> Driver for BackgroundField<'_, D> {
    // Never delegate place_caret. Some providers raise the window even on a
    // selection change. A field that needs a caret must stop before writing.
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> Reply<T> {
        match (args, input) {
            (["set-value" | "type", _, "--stdin"], Some(_)) => {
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
        self.driver.invoke(args, input)
    }
}

pub(super) fn fill(
    driver: &impl Driver,
    step: &Step,
    text: &str,
    preview: &Preview,
) -> Reply<Outcome> {
    if step.kind != Kind::AppFill || preview.fill.is_none() {
        return Err(Blocked("无法核实后台填写方式，未发送正文".into()));
    }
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
    };
    let result = execute(&guarded, step, text, preview, false)?;
    if guarded.front.recheck(driver, window).is_err() {
        return Err(Uncertain(
            "填写后前台窗口已变化或无法核实，请核对结果，勿重复操作".into(),
        ));
    }
    Ok(result)
}
