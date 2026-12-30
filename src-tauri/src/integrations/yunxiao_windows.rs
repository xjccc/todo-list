//! Only native code holds Chrome bindings. The UI selects a row for one
//! preview of the original defect, never a process, tab or executable action.
use crate::storage::Result;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

const STALE: &str = "窗口选择已失效，请重新读取云效缺陷";
const INVALID: &str = "无法核对云效窗口，请在目标窗口打开原链接后重试";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Candidates {
    windows: Vec<Candidate>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Candidate {
    #[serde(skip_serializing)]
    anchor: String,
    #[serde(skip_deserializing)]
    instance: usize,
    position: u32,
    tabs: u32,
    active: bool,
    project: bool,
}

impl Candidates {
    pub fn parse(text: &str) -> Result<Self> {
        if text.len() > 16384 {
            return Err(INVALID.into());
        }
        let mut result: Self = serde_json::from_str(text).map_err(|_| INVALID)?;
        if !(2..=64).contains(&result.windows.len()) {
            return Err(INVALID.into());
        }
        let mut instances = HashMap::new();
        let mut windows = HashSet::new();
        let mut positions = HashSet::new();
        for win in &mut result.windows {
            let ids = win.anchor.split('/').collect::<Vec<_>>();
            if ids.len() != 3
                || ids.iter().any(|s| {
                    s.starts_with('0')
                        || !s.bytes().all(|b| b.is_ascii_digit())
                        || s.parse::<u64>().is_err()
                })
                || win.tabs == 0
                || win.position == 0
                || !windows.insert((ids[0], ids[1]))
                || !positions.insert((ids[0], win.position))
            {
                return Err(INVALID.into());
            }
            let next = instances.len() + 1;
            win.instance = *instances.entry(ids[0]).or_insert(next);
        }
        Ok(result)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Choice {
    request_id: u32,
    index: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prompt {
    request_id: u32,
    windows: Vec<Candidate>,
}

struct Pending {
    url: String,
    created: Instant,
    anchors: Vec<String>,
}

// A late reply for a previous input must not replace the current list.
#[derive(Default)]
pub struct Picker {
    revision: u32,
    pending: Option<Pending>,
}

impl Picker {
    pub fn begin(&mut self, url: &str, choice: Option<Choice>) -> Result<(u32, Option<String>)> {
        let anchor = if let Some(choice) = choice {
            let list = self.pending.as_ref().ok_or(STALE)?;
            if choice.request_id != self.revision
                || url != list.url
                || list.created.elapsed() >= Duration::from_secs(120)
            {
                return Err(STALE.into());
            }
            Some(list.anchors.get(choice.index).ok_or(STALE)?.clone())
        } else {
            None
        };
        self.pending = None;
        self.revision = self.revision.wrapping_add(1).max(1);
        Ok((self.revision, anchor))
    }

    pub fn present(
        &mut self,
        revision: u32,
        url: &str,
        mut candidates: Candidates,
    ) -> Result<Prompt> {
        if revision != self.revision || self.pending.is_some() {
            return Err(STALE.into());
        }
        self.pending = Some(Pending {
            url: url.into(),
            created: Instant::now(),
            anchors: candidates
                .windows
                .iter_mut()
                .map(|win| std::mem::take(&mut win.anchor))
                .collect(),
        });
        Ok(Prompt {
            request_id: revision,
            windows: candidates.windows,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn windows() -> String {
        json!({"windows":[
            {"anchor":"71/22/33","position":1,"tabs":3,"active":true,"project":true},
            {"anchor":"72/22/43","position":1,"tabs":2,"active":false,"project":false}
        ]})
        .to_string()
    }

    #[test]
    fn only_an_unexpired_selection_for_the_same_request_can_be_used_once() -> Result<()> {
        let mut picker = Picker::default();
        let (old, _) = picker.begin("old", None)?;
        let (current, _) = picker.begin("now", None)?;
        assert!(
            picker
                .present(old, "old", Candidates::parse(&windows())?)
                .is_err()
        );
        let prompt = picker.present(current, "now", Candidates::parse(&windows())?)?;
        let visible = json!(prompt);
        assert_eq!(visible["requestId"], current);
        assert_eq!(visible["windows"][1]["instance"], 2);
        assert!(!visible.to_string().contains("anchor"));
        assert!(!visible.to_string().contains("72/22/43"));
        let choose = || {
            Some(Choice {
                request_id: current,
                index: 1,
            })
        };
        assert!(picker.begin("other", choose()).is_err());
        assert!(
            picker
                .begin(
                    "now",
                    Some(Choice {
                        request_id: current,
                        index: 2
                    })
                )
                .is_err()
        );
        assert_eq!(
            picker.begin("now", choose())?.1.as_deref(),
            Some("72/22/43")
        );
        assert!(picker.begin("now", choose()).is_err());
        let (id, _) = picker.begin("now", None)?;
        picker.present(id, "now", Candidates::parse(&windows())?)?;
        picker.pending.as_mut().unwrap().created -= Duration::from_secs(121);
        assert!(
            picker
                .begin(
                    "now",
                    Some(Choice {
                        request_id: id,
                        index: 0
                    })
                )
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn malformed_bindings_and_duplicate_windows_fail_closed() {
        for invalid in [
            "", "0/22/43", "71/22/99", "3/2", "1/2/3/4", "72/1/004", "72/2/+5",
        ] {
            assert!(Candidates::parse(&windows().replace("72/22/43", invalid)).is_err());
        }
        assert!(Candidates::parse(r#"{"windows":[]}"#).is_err());
        assert!(
            serde_json::from_value::<Choice>(json!({"requestId":1,"index":0,"anchor":"1/2/3"}))
                .is_err()
        );
    }
}
