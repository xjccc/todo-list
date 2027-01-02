//! Session-local grants. The untrusted webview receives display lines and
//! an opaque nonce, never the document binding or executable steps.
use super::{Run, Work};
use crate::{
    desktop_actions::{Preview, flow::Plan},
    storage::{Result, db, json, serialized_hash},
};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;

#[derive(Serialize)]
pub struct Offer {
    token: String,
    steps: Vec<String>,
}

pub(crate) struct Grant {
    token: String,
    fingerprint: String,
    first: usize,
    plan: Option<Plan>,
    strict: bool,
}

pub(super) fn init(c: &Connection) -> Result<()> {
    db(c.execute_batch("CREATE TEMP TABLE flow_grants(
       id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, detail TEXT NOT NULL, fingerprint TEXT NOT NULL,
       first_step INTEGER NOT NULL, plan TEXT, can_strict INTEGER NOT NULL, strict INTEGER NOT NULL DEFAULT 0,
       expires INTEGER);
       CREATE TEMP TRIGGER discard_grant AFTER UPDATE OF stopped,status ON main.automation_runs
       WHEN NEW.stopped OR NEW.status IN ('failed','skipped','cancelled','unknown')
       BEGIN DELETE FROM flow_grants WHERE id=NEW.id; END;"))
}

fn fingerprint(work: &Work) -> Result<String> {
    serialized_hash(&(&work.rule, &work.task, &work.binding))
}

pub(super) fn issue(
    tx: &Transaction<'_>,
    work: &Work,
    detail: &str,
    preview: &Preview,
) -> Result<()> {
    let plan = preview
        .plan
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| "流程摘要不可用")?;
    if plan.is_some() || preview.background_available {
        db(tx.execute(
            "INSERT INTO flow_grants(id,token,detail,fingerprint,first_step,plan,can_strict)
            VALUES(?1,lower(hex(randomblob(16))),?2,?3,?4,?5,?6)",
            params![
                work.run.id,
                detail,
                fingerprint(work)?,
                work.run.step_index as i64,
                plan,
                preview.background_available
            ],
        ))?;
    }
    Ok(())
}

pub(super) fn describe(c: &Connection, run: &mut Run) -> Result<()> {
    let row = db(c.query_row("SELECT token,plan,can_strict FROM flow_grants WHERE id=?1 AND detail=?2 AND expires IS NULL",
        params![run.id,run.detail], |r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get(2)?))).optional())?;
    if let Some((token, plan, available)) = row {
        run.background_only_available = available;
        if let Some(data) = plan {
            let plan: Plan = json(serde_json::from_str(&data))?;
            run.flow_offer = Some(Offer {
                token,
                steps: plan.steps,
            });
        }
    }
    Ok(())
}

pub(super) fn select(
    tx: &Transaction<'_>,
    id: i64,
    detail: &str,
    token: Option<&str>,
    strict: bool,
) -> Result<()> {
    if token.is_none() && !strict {
        db(tx.execute("DELETE FROM flow_grants WHERE id=?1", [id]))?;
        return Ok(());
    }
    if db(tx.execute(
        "UPDATE flow_grants SET expires=unixepoch()+120,strict=?4,
        plan=CASE WHEN ?3 IS NOT NULL THEN plan END
        WHERE id=?1 AND detail=?2 AND expires IS NULL AND (NOT ?4 OR can_strict)
        AND (?3 IS NULL OR (token=?3 AND plan IS NOT NULL))",
        params![id, detail, token, strict],
    ))? != 1
    {
        return Err("本次授权已失效，请重新核对".into());
    }
    Ok(())
}

pub(super) fn active(c: &Connection, id: i64) -> Result<Option<Grant>> {
    let row = db(c
        .query_row(
            "SELECT token,fingerprint,first_step,plan,strict FROM flow_grants
        WHERE id=?1 AND expires IS NOT NULL",
            [id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get::<_, u8>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get(4)?,
                ))
            },
        )
        .optional())?;
    row.map(|(token, fingerprint, first, data, strict)| {
        Ok(Grant {
            token,
            fingerprint,
            first: first as usize,
            strict,
            plan: data.map(|s| json(serde_json::from_str(&s))).transpose()?,
        })
    })
    .transpose()
}

impl Grant {
    fn covers(&self, index: usize) -> bool {
        index > self.first
            && self
                .plan
                .as_ref()
                .is_some_and(|plan| index - self.first < plan.steps.len())
    }
    pub(crate) fn continuation(&self, index: usize) -> Option<Plan> {
        if self.covers(index) {
            self.plan.as_ref().map(|plan| plan.before(index))
        } else {
            None
        }
    }
    pub(crate) fn strict_at(&self, index: usize) -> bool {
        self.first == index && self.strict
    }
    pub(super) fn valid(
        &self,
        c: &Connection,
        work: &Work,
        preview: Option<&Preview>,
    ) -> Result<bool> {
        let Some(view) = preview else {
            return Ok(false);
        };
        let index = work.run.step_index;
        let matches_step = if index == self.first {
            work.run.status == "approved"
                && (!self.strict || view.background_available)
                && (self.plan.is_none() || self.plan == view.plan)
        } else {
            work.run.status == "queued"
                && self.covers(index)
                && self.continuation(index).as_ref() == view.continuation()
        };
        if work.foreground || !matches_step || self.fingerprint != fingerprint(work)? {
            return Ok(false);
        }
        db(c.query_row(
            "SELECT EXISTS(SELECT 1 FROM flow_grants WHERE id=?1 AND token=?2
            AND expires-unixepoch() BETWEEN 1 AND 120)",
            params![work.run.id, self.token],
            |r| r.get(0),
        ))
    }
    pub(super) fn summary(&self, detail: &str) -> String {
        let mode = if self.strict {
            " · 仅后台输入"
        } else {
            ""
        };
        if let Some(plan) = &self.plan {
            format!("{detail}\n本次流程已授权 {} 步{mode}", plan.steps.len())
        } else {
            format!("{detail}\n仅后台输入")
        }
    }
}

pub(super) fn covers_next(work: &Work) -> bool {
    work.grant
        .as_ref()
        .is_some_and(|g| g.covers(work.run.step_index + 1))
}

// Advance only across the row inserted by this successful execution. Never
// look up a child by rule name or reuse the grant for a later occurrence.
pub(super) fn advance(tx: &Transaction<'_>, work: &Work, child: Option<i64>) -> Result<()> {
    let id = work.run.id;
    if let Some(next) = child.filter(|_| covers_next(work)) {
        db(tx.execute(
            "UPDATE flow_grants SET id=?2 WHERE id=?1",
            params![id, next],
        ))?;
    } else {
        db(tx.execute("DELETE FROM flow_grants WHERE id=?1", [id]))?;
    }
    Ok(())
}
