//! The quick-entry window can hold edits and uncertain write receipts that are
//! not yet durable. Its native lifecycle and the updater must never overlap.
use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
enum Phase {
    Hidden = 0,
    Visible,
    HiddenPending,
    Transition,
    Installing,
}

#[derive(Default)]
pub struct QuickEntryGate(AtomicU8);

impl QuickEntryGate {
    pub fn blocks_installation(&self) -> bool {
        self.0.load(Ordering::Acquire) != Phase::Hidden as u8
    }

    fn claim(&self, sources: &[Phase], target: Phase) -> Option<Lease<'_>> {
        let mut previous = self.0.load(Ordering::Acquire);
        loop {
            if !sources.iter().any(|source| *source as u8 == previous) {
                return None;
            }
            match self.0.compare_exchange_weak(
                previous,
                target as u8,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => {
                    return Some(Lease {
                        gate: self,
                        previous,
                        finished: false,
                    });
                }
                Err(actual) => previous = actual,
            }
        }
    }

    // Reserve before show or focus and keep the reservation until the native
    // operation settles; do not hold a mutex across UI-thread dispatch.
    pub fn begin_show(&self) -> Option<WindowLease<'_>> {
        self.claim(
            &[Phase::Hidden, Phase::Visible, Phase::HiddenPending],
            Phase::Transition,
        )
        .map(WindowLease)
    }

    pub fn begin_hide(&self) -> Option<WindowLease<'_>> {
        self.claim(&[Phase::Visible], Phase::Transition)
            .map(WindowLease)
    }

    /// Serialize the native receipt/write with hiding, including direct IPC.
    /// On either outcome return to Visible, until the renderer acknowledges
    /// that the hidden window has no unresolved write.
    pub fn begin_submit(&self) -> Option<SubmissionLease<'_>> {
        self.claim(&[Phase::Visible], Phase::Transition)
            .map(|lease| SubmissionLease { _lease: lease })
    }

    pub fn begin_install(&self) -> Option<InstallLease<'_>> {
        self.claim(&[Phase::Hidden], Phase::Installing)
            .map(InstallLease)
    }
}

struct Lease<'a> {
    gate: &'a QuickEntryGate,
    previous: u8,
    finished: bool,
}

impl Lease<'_> {
    fn finish(mut self, phase: Phase) {
        self.gate.0.store(phase as u8, Ordering::Release);
        self.finished = true;
    }
}

impl Drop for Lease<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.gate.0.store(self.previous, Ordering::Release);
        }
    }
}

pub struct WindowLease<'a>(Lease<'a>);

impl WindowLease<'_> {
    pub fn shown(self) {
        self.0.finish(Phase::Visible);
    }

    pub fn hidden(self, pending_receipt: bool) {
        self.0.finish(if pending_receipt {
            Phase::HiddenPending
        } else {
            Phase::Hidden
        });
    }
}

pub struct SubmissionLease<'a> {
    _lease: Lease<'a>,
}

pub struct InstallLease<'a>(Lease<'a>);

impl InstallLease<'_> {
    /// A successful installer owns the process until restart/termination.
    pub fn keep_until_restart(self) {
        self.0.finish(Phase::Installing);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier};

    #[test]
    fn visible_draft_and_composing_input_block_before_the_first_keystroke() {
        let gate = QuickEntryGate::default();
        assert!(!gate.blocks_installation());
        let showing = gate.begin_show().unwrap();
        assert!(gate.begin_install().is_none());
        assert!(gate.begin_hide().is_none());
        showing.shown();
        assert!(gate.blocks_installation());
        assert!(gate.begin_install().is_none());
        // A deliberate clean close discards the draft; failed hide does not.
        drop(gate.begin_hide().unwrap());
        assert!(gate.begin_install().is_none());
        let hiding = gate.begin_hide().unwrap();
        assert!(gate.begin_show().is_none());
        assert!(gate.begin_install().is_none());
        hiding.hidden(false);
        assert!(!gate.blocks_installation());
        assert!(gate.begin_install().is_some());
    }

    #[test]
    fn hidden_uncertain_receipt_retains_lease_until_exact_retry_resolves() {
        let gate = QuickEntryGate::default();
        gate.begin_show().unwrap().shown();
        let submitting = gate.begin_submit().unwrap();
        assert!(gate.begin_hide().is_none());
        assert!(gate.begin_install().is_none());
        drop(submitting);
        gate.begin_hide().unwrap().hidden(true);
        assert!(gate.blocks_installation());
        assert!(gate.begin_install().is_none());
        assert!(gate.begin_submit().is_none());
        // Failed show restores HiddenPending, not clean Hidden.
        drop(gate.begin_show().unwrap());
        assert!(gate.begin_install().is_none());
        gate.begin_show().unwrap().shown();
        drop(gate.begin_submit().unwrap());
        gate.begin_hide().unwrap().hidden(false);
        assert!(!gate.blocks_installation());
    }

    #[test]
    fn failed_install_releases_but_success_fences_until_restart() {
        let gate = QuickEntryGate::default();
        let install = gate.begin_install().unwrap();
        assert!(gate.begin_show().is_none());
        assert!(gate.begin_submit().is_none());
        assert!(gate.begin_install().is_none());
        drop(install);
        drop(gate.begin_show().unwrap());
        assert!(!gate.blocks_installation());
        gate.begin_install().unwrap().keep_until_restart();
        assert!(gate.begin_show().is_none());
        assert!(gate.begin_install().is_none());
    }

    #[test]
    fn concurrent_hotkey_and_installer_have_only_one_winner() {
        for _ in 0..64 {
            let gate = Arc::new(QuickEntryGate::default());
            let barrier = Arc::new(Barrier::new(2));
            let (show, install) = std::thread::scope(|scope| {
                let show = scope.spawn(|| {
                    barrier.wait();
                    let lease = gate.begin_show();
                    let won = lease.is_some();
                    barrier.wait();
                    if let Some(lease) = lease {
                        lease.shown();
                    }
                    won
                });
                let install = scope.spawn(|| {
                    barrier.wait();
                    let lease = gate.begin_install();
                    let won = lease.is_some();
                    barrier.wait();
                    if let Some(lease) = lease {
                        lease.keep_until_restart();
                    }
                    won
                });
                (show.join().unwrap(), install.join().unwrap())
            });
            assert_ne!(show, install);
        }
    }
}
