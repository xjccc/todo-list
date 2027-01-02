//! A narrow capability for the Chrome table writer. No public shortcut, key
//! choice, free-form app name or clipboard input is exposed to action plans.
use super::{
    super::{DispatchError, Session, ready},
    Driver, Owner, Result,
    command::frontmost,
    discovery, receipt,
};
use serde::Serialize;

const APP: &str = "com.google.Chrome";
const CHANGED: &str = "Chrome 进程、窗口或焦点发生变化，已停止分区粘贴";

#[derive(Serialize)]
pub(crate) struct GridWindow(Owner);

impl GridWindow {
    pub(crate) fn inspect(pid: u32) -> Result<Self> {
        Self::locate(&Session::new()?, pid)
    }

    fn locate(driver: &impl Driver, pid: u32) -> Result<Self> {
        ready(driver)?;
        let owner = discovery::resolve(driver, APP).map_err(|e| e.detail)?;
        if owner.app.identifier != APP || owner.window.pid != pid {
            return Err(CHANGED.into());
        }
        Ok(Self(owner))
    }

    fn check(&self, driver: &impl Driver, focused: bool) -> Result<()> {
        discovery::verify(driver, APP, &self.0)?;
        if focused && !frontmost(driver, &self.0.window)? {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    pub(crate) fn activate(&self) -> Result<()> {
        let driver = Session::new()?;
        self.check(&driver, false)?;
        if !frontmost(&driver, &self.0.window)? {
            receipt::focus(&driver, APP, &self.0.window).map_err(DispatchError::message)?;
        }
        self.check(&driver, true)
    }
}
