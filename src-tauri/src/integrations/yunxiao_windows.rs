//! Only native code holds Chrome bindings. The UI selects a row for one
//! preview of the original defect and never supplies native IDs.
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
    #[serde(default)]
    partial: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Candidate {
    #[serde(skip_serializing)]
    anchor: String,
    #[serde(skip_deserializing)]
    instance: usize,
    position: u32,
    tabs: u32,
    #[serde(
        default,
        deserialize_with = "tab_index",
        skip_serializing_if = "Option::is_none"
    )]
    tab_index: Option<u32>,
    active: bool,
    project: bool,
}

// Only a missing index denotes a window. A null index must not turn a
// request to reuse an existing tab into permission to create a new one.
fn tab_index<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> std::result::Result<Option<u32>, D::Error> {
    u32::deserialize(deserializer).map(Some)
}

#[derive(Clone)]
#[cfg_attr(test, derive(Debug, PartialEq, Eq))]
pub enum Anchor {
    Window(String),
    Tab(String),
    PartialTab(String),
}

impl Candidates {
    pub fn parse(text: &str) -> Result<Self> {
        if text.len() > 16384 {
            return Err(INVALID.into());
        }
        let mut result: Self = serde_json::from_str(text).map_err(|_| INVALID)?;
        let minimum = if result.partial { 1 } else { 2 };
        if !(minimum..=64).contains(&result.windows.len()) {
            return Err(INVALID.into());
        }
        let mut instances = HashMap::new();
        // A partial scan cannot establish a safe destination for a new tab.
        let selecting_tab = result.partial || result.windows[0].tab_index.is_some();
        let mut windows = HashMap::new();
        let mut positions = HashMap::new();
        let mut anchors = HashSet::new();
        let mut slots = HashSet::new();
        let mut active_tabs = HashSet::new();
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
                || win.tab_index.is_some() != selecting_tab
                || win.tab_index.is_some_and(|i| i == 0 || i > win.tabs)
            {
                return Err(INVALID.into());
            }
            // A window may occur repeatedly only for distinct exact tabs.
            // Positions are scoped to a process, tab numbers to a window.
            let (pid, window_id) = (ids[0], ids[1]);
            let window = (pid, window_id);
            let details = (win.position, win.tabs);
            if *windows.entry(window).or_insert(details) != details
                || *positions.entry((pid, win.position)).or_insert(window_id) != window_id
            {
                return Err(INVALID.into());
            }
            if !anchors.insert(&win.anchor)
                || !slots.insert((window, win.tab_index))
                || (win.active && !active_tabs.insert(window))
            {
                return Err(INVALID.into());
            }
            let next = instances.len() + 1;
            win.instance = *instances.entry(pid).or_insert(next);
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
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    partial: bool,
}

struct Pending {
    url: String,
    created: Instant,
    anchors: Vec<Anchor>,
}

// A late reply for a previous input must not replace the current list.
#[derive(Default)]
pub struct Picker {
    revision: u32,
    pending: Option<Pending>,
}

impl Picker {
    pub fn begin(&mut self, url: &str, choice: Option<Choice>) -> Result<(u32, Option<Anchor>)> {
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
                .map(|win| {
                    let id = std::mem::take(&mut win.anchor);
                    match win.tab_index {
                        Some(_) if candidates.partial => Anchor::PartialTab(id),
                        Some(_) => Anchor::Tab(id),
                        None => Anchor::Window(id),
                    }
                })
                .collect(),
        });
        Ok(Prompt {
            request_id: revision,
            windows: candidates.windows,
            partial: candidates.partial,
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

    fn tabs() -> serde_json::Value {
        json!({"windows":[
            {"anchor":"71/22/33","position":1,"tabs":10,"tabIndex":1,"active":true,"project":true},
            {"anchor":"71/22/44","position":1,"tabs":10,"tabIndex":10,"active":false,"project":true}
        ]})
    }

    #[test]
    fn partial_scans_allow_only_one_to_sixty_four_existing_tabs() {
        let matches = |count: usize| {
            (1..=count)
                .map(|n| {
                    json!({
                        "anchor":format!("71/22/{n}"), "position":1, "tabs":65,
                        "tabIndex":n, "active":false, "project":true
                    })
                })
                .collect::<Vec<_>>()
        };
        for count in [0, 1, 2, 64, 65] {
            for partial in [true, false] {
                let response = json!({"windows":matches(count), "partial":partial});
                let expected = (2..=64).contains(&count) || (partial && count == 1);
                assert_eq!(Candidates::parse(&response.to_string()).is_ok(), expected);
            }
        }
        assert!(Candidates::parse(&json!({"windows":matches(1)}).to_string()).is_err());
        for flag in [json!(1), json!("true"), json!(null)] {
            let response = json!({"windows":matches(2), "partial":flag});
            assert!(Candidates::parse(&response.to_string()).is_err());
        }
        let mut destinations: serde_json::Value = serde_json::from_str(&windows()).unwrap();
        destinations["partial"] = json!(true);
        assert!(Candidates::parse(&destinations.to_string()).is_err());
        destinations["windows"][0]["tabIndex"] = json!(1);
        assert!(Candidates::parse(&destinations.to_string()).is_err());
        assert!(
            serde_json::from_value::<Choice>(json!({
                "requestId":1, "index":0, "partial":false
            }))
            .is_err()
        );
    }

    #[test]
    fn same_window_tabs_keep_their_display_positions_and_hide_private_ids() -> Result<()> {
        let mut picker = Picker::default();
        let (id, _) = picker.begin("now", None)?;
        let prompt = picker.present(id, "now", Candidates::parse(&tabs().to_string())?)?;
        let visible = json!(prompt);
        assert!(visible.get("partial").is_none());
        assert_eq!(visible["windows"][1]["instance"], 1);
        assert_eq!(visible["windows"][1]["tabIndex"], 10);
        assert!(!visible.to_string().contains("anchor"));
        assert!(!visible.to_string().contains("71/22"));
        let choose = || {
            Some(Choice {
                request_id: id,
                index: 1,
            })
        };
        assert_eq!(
            picker.begin("now", choose())?.1,
            Some(Anchor::Tab("71/22/44".into()))
        );
        assert!(picker.begin("now", choose()).is_err());
        Ok(())
    }

    #[test]
    fn mixed_lists_and_ambiguous_or_inconsistent_tabs_are_rejected() {
        for (field, value) in [
            ("tabIndex", json!(null)),
            ("tabIndex", json!(0)),
            ("tabIndex", json!(11)),
            ("tabIndex", json!(1)),
            ("tabIndex", json!("2")),
            ("anchor", json!("71/22/33")),
            ("anchor", json!("71/23/44")),
            ("position", json!(2)),
            ("tabs", json!(11)),
            ("active", json!(true)),
        ] {
            let mut invalid = tabs();
            invalid["windows"][1][field] = value;
            assert!(
                Candidates::parse(&invalid.to_string()).is_err(),
                "{invalid}"
            );
        }
        let mut mixed = tabs();
        mixed["windows"][1]
            .as_object_mut()
            .unwrap()
            .remove("tabIndex");
        mixed["windows"][1]["anchor"] = json!("72/22/33");
        assert!(Candidates::parse(&mixed.to_string()).is_err());
    }

    #[test]
    fn identical_window_and_tab_ids_in_separate_processes_stay_distinct() -> Result<()> {
        let mut rows = tabs();
        rows["windows"][1] = rows["windows"][0].clone();
        rows["windows"][1]["anchor"] = json!("72/22/33");
        let parsed = Candidates::parse(&rows.to_string())?;
        assert_eq!(parsed.windows[0].instance, 1);
        assert_eq!(parsed.windows[1].instance, 2);
        Ok(())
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
        assert!(visible["windows"][1].get("tabIndex").is_none());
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
            picker.begin("now", choose())?.1,
            Some(Anchor::Window("72/22/43".into()))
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
