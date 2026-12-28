//! Preserve a conservative reservation across crashes, timeouts and missing usage.
//! Every call goes through the same Requests guard and Database::with lock.
use crate::storage::{Result, Store};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Limits {
    pub max_calls: u32,
    // 1 milli-yuan per 1000 tokens = 1 micro-yuan per token.
    pub rate_milli: u32,
    pub budget_fen: u32,
}

impl Limits {
    pub fn validate(&self) -> Result<()> {
        if self.max_calls > 10000 || self.rate_milli > 1_000_000 || self.budget_fen > 1_000_000 {
            return Err("每日上限或估算单价超出范围".into());
        }
        if self.budget_fen > 0 && self.rate_milli == 0 {
            return Err("使用费用预算前请填写每千 Token 估算单价".into());
        }
        Ok(())
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Usage {
    pub calls: u32,
    pub tokens: u64,
    pub estimated_calls: u32,
    pub cost_micro: u64,
    pub unpriced_calls: u32,
}

fn ledger(day: &str) -> String {
    format!("ai-usage-v1/{day}")
}

pub fn today(store: &Store) -> Result<(String, Usage)> {
    let minute = store.local_minute()?;
    let day = minute[..10].to_owned();
    let usage = store.setting(&ledger(&day))?;
    Ok((day, usage))
}

pub struct Reservation {
    key: String,
    reserved: u64,
    rate: u64,
}

pub fn reserve(store: &Store, limits: &Limits, payload: &Value) -> Result<Reservation> {
    limits.validate()?;
    let (day, mut usage) = today(store)?;
    if limits.max_calls > 0 && usage.calls >= limits.max_calls {
        return Err("今日 AI 次数已用完，请调整上限或明天再试".into());
    }
    // Use serialized UTF-8 bytes plus the requested output limit. This is
    // deliberately more conservative than dividing input by a token ratio.
    let limit = match (
        payload.get("max_tokens"),
        payload.get("max_completion_tokens"),
    ) {
        (Some(value), None) | (None, Some(value)) => value.as_u64(),
        _ => None,
    }
    .filter(|value| *value > 0)
    .ok_or("请求缺少有效的输出上限")?;
    let reserved = (payload.to_string().len() as u64)
        .checked_add(limit)
        .ok_or("请求输出上限过大")?;
    let rate = u64::from(limits.rate_milli);
    let cost = usage
        .cost_micro
        .saturating_add(reserved.saturating_mul(rate));
    if limits.budget_fen > 0 && cost > u64::from(limits.budget_fen) * 10_000 {
        return Err("当前请求的预留费用超出今日 AI 预算".into());
    }
    usage.calls = usage.calls.saturating_add(1);
    usage.estimated_calls = usage.estimated_calls.saturating_add(1);
    if rate == 0 {
        usage.unpriced_calls = usage.unpriced_calls.saturating_add(1);
    }
    usage.tokens = usage.tokens.saturating_add(reserved);
    usage.cost_micro = cost;
    let key = ledger(&day);
    store.save_setting(&key, &usage)?;
    Ok(Reservation {
        key,
        reserved,
        rate,
    })
}

impl Reservation {
    pub fn reconcile(self, store: &Store, response: &Value) -> Result<()> {
        let usage = &response["usage"];
        let reported = usage["total_tokens"].as_u64().or_else(|| {
            usage["prompt_tokens"]
                .as_u64()?
                .checked_add(usage["completion_tokens"].as_u64()?)
        });
        let Some(count) = reported.filter(|v| (1..=10_000_000).contains(v)) else {
            return Ok(());
        };
        // Use the day and price at send time, even across midnight/settings edits.
        let mut meter: Usage = store.setting(&self.key)?;
        meter.estimated_calls = meter.estimated_calls.saturating_sub(1);
        meter.tokens = meter
            .tokens
            .saturating_sub(self.reserved)
            .saturating_add(count);
        meter.cost_micro = meter
            .cost_micro
            .saturating_sub(self.reserved * self.rate)
            .saturating_add(count * self.rate);
        store.save_setting(&self.key, &meter)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::Path;

    #[test]
    fn completion_limits_share_the_same_budget_and_usage_receipt() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        let mut limits = Limits {
            max_calls: 1,
            rate_milli: 100,
            budget_fen: 10,
        };
        let payload = json!({"max_completion_tokens":2048});
        assert!(reserve(&db, &limits, &payload).is_err());
        limits.budget_fen = 30;
        for invalid in [
            json!({}),
            json!({"max_completion_tokens":0}),
            json!({"max_completion_tokens":1,"max_tokens":1}),
            json!({"max_completion_tokens":"2048"}),
        ] {
            assert!(reserve(&db, &limits, &invalid).is_err());
        }
        assert_eq!(today(&db).unwrap().1.calls, 0);
        let reservation = reserve(&db, &limits, &payload).unwrap();
        assert_eq!(
            today(&db).unwrap().1.tokens,
            payload.to_string().len() as u64 + 2048
        );
        reservation
            .reconcile(&db, &json!({"usage":{"total_tokens":123}}))
            .unwrap();
        let meter = today(&db).unwrap().1;
        assert_eq!(
            (
                meter.calls,
                meter.tokens,
                meter.estimated_calls,
                meter.cost_micro
            ),
            (1, 123, 0, 12300)
        );
        assert!(reserve(&db, &limits, &json!({"max_tokens":128})).is_err());
    }

    #[test]
    fn all_requests_charge_a_shared_ledger_and_reserve_unknown_costs() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        let payload = json!({"max_tokens":2048});
        let limits = Limits {
            max_calls: 2,
            rate_milli: 100,
            budget_fen: 100,
        };
        reserve(&db, &limits, &payload)
            .unwrap()
            .reconcile(&db, &json!({"usage":{"total_tokens": 500}}))
            .unwrap();
        let meter = today(&db).unwrap().1;
        assert_eq!(
            (
                meter.calls,
                meter.tokens,
                meter.estimated_calls,
                meter.cost_micro
            ),
            (1, 500, 0, 50000)
        );
        reserve(&db, &limits, &payload)
            .unwrap()
            .reconcile(&db, &json!({}))
            .unwrap();
        assert!(reserve(&db, &limits, &payload).is_err());
        let meter = today(&db).unwrap().1;
        assert_eq!((meter.calls, meter.estimated_calls), (2, 1));
        assert!(meter.cost_micro > 250000);
    }

    #[test]
    fn an_interrupted_call_still_counts_after_reopening_the_same_database() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "todo-smart-ledger-{}-{nonce}.sqlite3",
            std::process::id()
        ));
        let limits = Limits {
            max_calls: 1,
            ..Limits::default()
        };
        let payload = json!({"max_tokens":2048});
        let db = Store::open(&path).unwrap();
        reserve(&db, &limits, &payload).unwrap();
        let (day, before) = today(&db).unwrap();
        drop(db);
        let reopened = Store::open(&path).unwrap();
        let durable: Usage = reopened.setting(&ledger(&day)).unwrap();
        assert_eq!(durable.calls, 1);
        assert_eq!(durable.tokens, before.tokens);
        assert_eq!((durable.estimated_calls, durable.unpriced_calls), (1, 1));
        if today(&reopened).unwrap().0 == day {
            assert!(reserve(&reopened, &limits, &payload).is_err());
        }
        drop(reopened);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn over_budget_is_blocked_before_charging_and_confirmed_usage_releases_reserve() {
        let db = Store::open(Path::new(":memory:")).unwrap();
        let payload = json!({"max_tokens":1800});
        let mut limits = Limits {
            max_calls: 0,
            rate_milli: 100,
            budget_fen: 10,
        };
        assert!(reserve(&db, &limits, &payload).is_err());
        assert_eq!(today(&db).unwrap().1.calls, 0);
        limits.budget_fen = 20;
        let request = reserve(&db, &limits, &payload).unwrap();
        assert!(reserve(&db, &limits, &payload).is_err());
        request
            .reconcile(
                &db,
                &json!({"usage":{"prompt_tokens":20,"completion_tokens":40}}),
            )
            .unwrap();
        assert_eq!(today(&db).unwrap().1.tokens, 60);
        assert!(reserve(&db, &limits, &payload).is_ok());
        limits.rate_milli = 0;
        assert!(limits.validate().is_err());
    }
}
