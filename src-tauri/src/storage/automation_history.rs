//! An execution spans steps and retries. Keep scheduling receipts separate
//! from displayable history so deleting the latter never rearms a trigger.
use super::{Connection, HashSet, Result, Store, Transaction, db, json, params, serialized_hash};
use serde::{Deserialize, Serialize};

pub(super) fn init(tx: &Transaction<'_>) -> Result<()> {
    // v6 receipts already identify an occurrence by (rule_id, occurrence).
    // Archived attempts predating grouping lost that key; never link them by
    // title or minute, which may collide across separate manual executions.
    if !db(tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('automation_runs') WHERE name='group_id')",
        [],
        |row| row.get::<_, bool>(0),
    ))? {
        db(tx.execute_batch(
            "ALTER TABLE automation_runs ADD COLUMN group_id INTEGER;
             ALTER TABLE automation_runs ADD COLUMN finished_at INTEGER;
             UPDATE automation_runs AS a SET group_id=(
                 SELECT min(id) FROM automation_runs WHERE rule_id=a.rule_id AND occurrence=a.occurrence
             );",
        ))?;
    }
    db(tx.execute_batch(include_str!("automation_history.sql")))
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Scope {
    Selected { ids: Vec<i64> },
    Older { days: u8 },
    All {},
}

#[derive(Serialize)]
pub struct Preview {
    pub count: usize,
    pub resumable: usize,
    pub unknown: usize,
    pub token: String,
}

#[derive(Serialize)]
struct Group {
    id: i64,
    last_id: i64,
    rows: usize,
    resumable: bool,
    unknown: bool,
}

const CHANGED: &str = "执行记录已变化或仍在处理中，请刷新后重新选择。";

fn candidates(c: &Connection, scope: &Scope) -> Result<(Preview, Vec<Group>)> {
    let (selected, days) = match scope {
        Scope::Selected { ids } => {
            if ids.is_empty()
                || ids.len() > 200
                || ids
                    .iter()
                    .any(|&id| !(1..=9_007_199_254_740_991).contains(&id))
                || ids.iter().collect::<HashSet<_>>().len() != ids.len()
            {
                return Err("请选择有效的执行记录。".into());
            }
            (Some(ids), None)
        }
        Scope::Older {
            days: days @ (7 | 30),
        } => (None, Some(*days)),
        Scope::Older { .. } => return Err("仅支持清理 7 天或 30 天前的记录。".into()),
        Scope::All {} => (None, None),
    };
    // Apply the retention window to the last receipt, not the first step.
    // Old installs only recorded local scheduled_at. If it is invalid, retain it.
    let filter = if selected.is_some() {
        "WHERE a.group_id IN (SELECT value FROM json_each(?1))"
    } else {
        ""
    };
    let mut query = db(c.prepare(&format!(
        "SELECT a.group_id, max(a.id), count(*), max(m.run_id IS NOT NULL), max(a.status='unknown')
         FROM automation_runs a LEFT JOIN automation_resume m ON m.run_id=a.id
         {filter}
         GROUP BY a.group_id
         HAVING min(a.status IN ('succeeded','failed','cancelled','skipped','unknown'))=1
            AND (?2 IS NULL OR max(coalesce(a.finished_at,unixepoch(a.scheduled_at,'utc'),9223372036854775807))
                 < unixepoch() - ?2 * 86400)
         ORDER BY a.group_id"
    )))?;
    let rows = db(query.query_map(
        params![json(serde_json::to_string(&selected))?, days],
        |row| {
            Ok(Group {
                id: row.get(0)?,
                last_id: row.get(1)?,
                rows: row.get::<_, u32>(2)? as usize,
                resumable: row.get(3)?,
                unknown: row.get(4)?,
            })
        },
    ))?;
    let groups = db(rows.collect::<rusqlite::Result<Vec<_>>>())?;
    if selected.is_some_and(|ids| ids.len() != groups.len()) {
        return Err(CHANGED.into());
    }
    // Terminal steps are immutable. A retry gets a new id, even if its
    // status and displayed text are identical. Bind the scope and warnings too.
    let preview = Preview {
        count: groups.len(),
        resumable: groups.iter().filter(|g| g.resumable).count(),
        unknown: groups.iter().filter(|g| g.unknown).count(),
        token: serialized_hash(&(scope, &groups))?,
    };
    Ok((preview, groups))
}

impl Store {
    pub fn history_preview(&self, scope: &Scope) -> Result<Preview> {
        candidates(&self.connection, scope).map(|(preview, _)| preview)
    }

    pub fn delete_history(&mut self, scope: &Scope, token: &str) -> Result<usize> {
        let tx = db(self.connection.transaction())?;
        let (preview, groups) = candidates(&tx, scope)?;
        if groups.is_empty() || token != preview.token {
            return Err(CHANGED.into());
        }
        let ids: Vec<i64> = groups.iter().map(|g| g.id).collect();
        let count = groups.iter().map(|g| g.rows).sum::<usize>();
        // One set for all auxiliary tables. The temporary table and all
        // receipts roll back together on any failure or mismatched row count.
        db(tx.execute_batch("CREATE TEMP TABLE clearing_runs(id INTEGER PRIMARY KEY);"))?;
        let matched = db(tx.execute(
            "INSERT INTO clearing_runs SELECT id FROM automation_runs
                WHERE group_id IN (SELECT value FROM json_each(?1))",
            [json(serde_json::to_string(&ids))?],
        ))?;
        if matched != count {
            return Err(CHANGED.into());
        }
        db(tx.execute_batch(include_str!("automation_clear.sql")))?;
        if db(tx.execute("DELETE FROM automation_runs WHERE id IN clearing_runs", []))? != count {
            return Err(CHANGED.into());
        }
        db(tx.execute_batch("DROP TABLE clearing_runs"))?;
        db(tx.commit())?;
        Ok(preview.count)
    }
}
