//! One dispatcher for all windows. The SQLite claim precedes the side effect.
//! Never replay an ambiguous write, including an interrupted model request.
use crate::{
    Database,
    assistant::{self, Requests},
    assistant_contract::{Config, read_profiles},
    automation_plan::{Kind, Rule},
    browser, desktop_actions, feishu,
    integrations::{self, Connections, PipelineState},
    local_tool,
    plugins::Plugins,
    session,
    storage::{Result, automation::Work},
};

fn connections(rule: &Rule, binding: &str) -> Result<Option<Connections>> {
    if !rule.connected() {
        return Ok(None);
    }
    let client = integrations::load()?;
    if client.revision() != binding {
        return Err("连接已变更，请重新核对并保存操作".into());
    }
    if !rule.workitem_id.is_empty() {
        client.ready("workitem")?;
    }
    for step in &rule.steps {
        if let Some(kind) = step.kind.connection() {
            client.ready(kind)?;
        }
    }
    Ok(Some(client))
}

pub fn validate_binding(rule: &Rule, expected: Option<&str>) -> Result<String> {
    rule.validate()?;
    if !rule.enabled || !rule.connected() {
        return Ok(String::new());
    }
    let binding = expected.ok_or("请读取最新连接设置")?;
    connections(rule, binding)?;
    Ok(binding.into())
}

struct Prepared {
    detail: String,
    text: String,
    ai: Option<Config>,
    connection: Option<Connections>,
    desktop_preview: Option<desktop_actions::Preview>,
    session: Option<session::Request>,
    table: Option<feishu::Delivery>,
}

async fn prepare(db: &Database, work: &Work) -> Result<Preparation> {
    db.with(|store| Plugins::read(store)?.check(&work.rule.steps))?;
    let client = connections(&work.rule, &work.binding)?;
    let item = if work.rule.workitem_id.is_empty() {
        None
    } else {
        Some(
            client
                .as_ref()
                .ok_or("请先配置云效")?
                .get(&work.rule.workitem_id)
                .await?,
        )
    };
    // Revalidate the connection after an awaited lookup. Never dispatch with
    // a stale recipient if credentials changed while we waited for the result.
    if item.is_some() && integrations::load()?.revision() != work.binding {
        return Err("查询期间连接设置已变化，请核对后重新发起".into());
    }
    let mut detail = format!(
        "{} · 第 {}/{} 步\n",
        work.task.title,
        work.run.step_index + 1,
        work.rule.steps.len()
    );
    if let Some(item) = &item {
        detail.push_str(&format!(
            "云效 {} · {} · {}\n",
            item.number, item.title, item.status
        ));
        if !work.rule.require_status.is_empty() && work.rule.require_status != item.status {
            return Ok(Preparation::Skip(format!(
                "{detail}不满足条件「{}」",
                work.rule.require_status
            )));
        }
    }
    let step = work.step();
    let text = step.render(&work.task, item.as_ref(), &work.previous)?;
    let session = if step.kind == Kind::Session {
        detail.push_str(&session::locate_destination(work).await?);
        let request = session::request(db, work, &text)?;
        if let Some(executable) = &request.executable {
            detail.push_str(&format!(
                "本机 Codex CLI · 独立只读会话 · 本机会保留会话记录\n{}\n",
                executable.display()
            ));
        }
        if work.run.step_index > 0
            && work.rule.steps[work.run.step_index - 1].kind == Kind::AppRead
            && step.text.contains("{{上一步.结果}}")
        {
            detail.push_str("注意：将向模型发送上一步读取的应用原文，请核对下方内容\n");
        }
        Some(request)
    } else {
        None
    };
    let ai = if step.kind == Kind::Ai || (step.kind == Kind::Session && step.app == "provider") {
        let config = db.with(|store| read_profiles(store)?.active())?;
        if !config.enabled {
            return Err("请先在设置中启用 AI".into());
        }
        detail.push_str(&format!(
            "{} · {} · {} · 配置 v{}\n",
            config.profile_name,
            config.model,
            config.endpoint()?,
            config.revision
        ));
        Some(config)
    } else {
        None
    };
    let table = if step.kind == Kind::FeishuTable {
        let target = step.clone();
        let title = session::title(work)?;
        let rows = work.previous.clone();
        let allow_open = work.run.status == "queued";
        let desktop = db.with(|s| Plugins::read(s))?.desktop;
        let plan = tokio::task::spawn_blocking(move || {
            feishu::preview(&target, &title, &rows, allow_open, desktop)
        })
        .await
        .map_err(|_| "飞书预览中断，未填写")??;
        detail.push_str(plan.detail());
        detail.push('\n');
        Some(plan)
    } else {
        None
    };
    if matches!(step.kind, Kind::Wecom | Kind::Webhook) && !work.binding.is_empty() {
        detail.push_str(&format!("已授权连接 v{}\n", work.binding));
    }
    let desktop_preview = if step.kind.is_desktop() {
        let target = step.clone();
        // Bind the method to the displayed approval, then recompute it on
        // confirmation. Never infer the method by parsing user-supplied text.
        let payload = text.clone();
        let index = work.run.step_index;
        let remaining = if work.rule.connected() {
            vec![]
        } else {
            work.rule.steps[index..].to_vec()
        };
        let continuation = work.grant.as_ref().and_then(|g| g.continuation(index));
        let preview = tokio::task::spawn_blocking(move || {
            desktop_actions::preview(&target, &payload, index, &remaining, continuation)
        })
        .await
        .map_err(|_| "读取应用控件失败")??;
        detail.push_str(&preview.detail);
        detail.push('\n');
        Some(preview)
    } else {
        None
    };
    match desktop_preview.as_ref().and_then(|p| p.fill) {
        Some(desktop_actions::FillMethod::FocusedValue) => {
            detail.push_str(
                "后台定位填写，仅向原空文本框写入一次。若目标窗口自行前置，仍按原控件写入，不模拟按键，应用可能自动保存\n",
            );
            detail.push_str(&text);
        }
        Some(desktop_actions::FillMethod::Insert) => {
            detail.push_str("默认后台插入，仅向空文本框写入，应用可能自动保存\n");
            detail.push_str(&text);
        }
        _ => detail.push_str(
            &step.describe(
                session
                    .as_ref()
                    .map_or(text.as_str(), |s| s.prompt.as_str()),
            ),
        ),
    }
    Ok(Preparation::Ready(Box::new(Prepared {
        detail,
        text,
        ai,
        connection: client,
        desktop_preview,
        session,
        table,
    })))
}

// Read-only verification of a card that may have outlived the window state.
// pending_desktop rejects connected rules and non-desktop steps before prepare.
// Do not replace the original approval, claim work, or hold SQLite during I/O.
// A successful check returns whether the optional foreground mode is still
// available. Losing focus capability alone does not change background input.
pub(crate) async fn recheck_pending(db: &Database, id: i64, expected: &str) -> Result<bool> {
    let pending = || db.with(|s| s.pending_desktop(id, expected));
    let original = pending()?;
    let Preparation::Ready(fresh) = prepare(db, &original).await? else {
        return Err("待确认条件已变化，请重新核对".into());
    };
    let latest = pending()?;
    if original.task != latest.task
        || original.rule != latest.rule
        || original.previous != latest.previous
        || original.run.step_index != latest.run.step_index
    {
        return Err("待办或操作已变化，请刷新后核对".into());
    }
    if expected != fresh.detail {
        return Err(desktop_actions::recheck_reason(expected, &fresh.detail));
    }
    Ok(latest.run.foreground_available
        && fresh
            .desktop_preview
            .is_some_and(|p| p.foreground_available))
}

enum Preparation {
    Skip(String),
    Ready(Box<Prepared>),
}
enum Response {
    Blocked(String),
    Stop(String),
    Done(String),
    Conversation(String, String),
    TargetActive(String),
    Watching(u64),
    Finish,
}

async fn perform(db: &Database, requests: &Requests, work: &Work, p: Prepared) -> Result<Response> {
    let step = work.step();
    let client = || p.connection.as_ref().ok_or("缺少连接配置");
    let text = p.text;
    let output = match step.kind {
        Kind::Finish => return Ok(Response::Finish),
        Kind::Draft => text,
        kind if kind.is_desktop() => {
            let preview = p.desktop_preview.ok_or("缺少已确认的应用目标")?;
            let target = step.clone();
            let foreground = work.foreground;
            let strict = work
                .grant
                .as_ref()
                .is_some_and(|g| g.strict_at(work.run.step_index));
            let delivery = tokio::task::spawn_blocking(move || {
                desktop_actions::perform(&target, &text, preview, foreground, strict)
            })
            .await
            .map_err(|_| "桌面操作中断，请核对应用内结果")?;
            match delivery {
                Ok(desktop_actions::Outcome::Done(result)) => result,
                Ok(desktop_actions::Outcome::TargetActive(result)) => {
                    return Ok(Response::TargetActive(result));
                }
                Ok(desktop_actions::Outcome::Stop(reason)) => return Ok(Response::Stop(reason)),
                Err(desktop_actions::DispatchError::Blocked(reason)) => {
                    return Ok(Response::Blocked(reason));
                }
                Err(desktop_actions::DispatchError::Uncertain(reason)) => return Err(reason),
            }
        }
        Kind::OpenUrl => {
            browser::open(&step.url)?;
            "已请求 Chrome 打开网页".into()
        }
        Kind::Fill => browser::prefill(&step.url, &step.field, &text)?,
        Kind::Wecom => {
            client()?.wecom(&text).await?;
            "企微机器人已接受消息".into()
        }
        Kind::Webhook => {
            client()?.webhook(&text).await?;
            "Webhook 已返回 HTTP 成功状态".into()
        }
        Kind::Ai => {
            assistant::automation_text(db, requests, p.ai.as_ref().ok_or("缺少 AI 配置")?, &text)
                .await?
        }
        Kind::Session => {
            let request = p.session.ok_or("缺少已确认的会话资料")?;
            if let Some(program) = request.executable {
                let stream = tokio::task::spawn_blocking(move || {
                    local_tool::codex(&program, &request.prompt)
                })
                .await
                .map_err(|_| "Codex 响应中断，请核对本机记录")??;
                let (thread, answer) = session::codex_reply(&stream)?;
                let result = session::result(&answer, request.table)?;
                return Ok(Response::Conversation(thread, result));
            }
            let answer = assistant::automation_text(
                db,
                requests,
                p.ai.as_ref().ok_or("缺少 AI 设置")?,
                &request.prompt,
            )
            .await?;
            session::result(&answer, request.table)?
        }
        Kind::FeishuTable => {
            let plan = p.table.ok_or("缺少已确认的写入预览")?;
            let id = work.run.id;
            let db = db.clone();
            tokio::task::spawn_blocking(move || {
                feishu::apply(plan, || db.with(|s| s.check_grid(id)))
            })
            .await
            .map_err(|_| "飞书填写中断，请核对实际表格")??
        }
        Kind::CreateWorkitem => {
            client()?
                .create(&step.project_id, &step.type_id, &step.assignee, &text)
                .await?
        }
        Kind::Pipeline => {
            return Ok(Response::Watching(
                client()?
                    .launch(&step.pipeline_id, &step.repo, &step.tag)
                    .await?,
            ));
        }
        _ => return Ok(Response::Blocked("不支持此步骤".into())),
    };
    Ok(Response::Done(output))
}

async fn poll(db: &Database, work: &Work) -> Result<()> {
    let run = &work.run;
    let state = async {
        let number = run
            .output
            .parse::<u64>()
            .map_err(|_| "缺少流水线运行编号")?;
        let client = connections(&work.rule, &work.binding)?.ok_or("缺少云效配置")?;
        Ok::<_, String>((client.poll(&work.step().pipeline_id, number).await?, number))
    }
    .await;
    db.with(|store| match state {
        Ok((PipelineState::Running, number)) => store.watch_pipeline(run.id, number),
        Ok((PipelineState::Success, number)) => {
            store.succeed(work, &format!("流水线运行 #{number} 成功"))
        }
        Ok((PipelineState::Failed, _)) => {
            store.end_action(run.id, "failed", "流水线运行失败", &run.output)
        }
        Err(error) => store.end_action(
            run.id,
            "unknown",
            &format!("未能核实发布结果：{error}"),
            &run.output,
        ),
    })
}

#[cfg(test)]
pub async fn process(db: &Database, requests: &Requests, work: Work) -> Result<()> {
    process_with_focus(db, requests, work, || true).await
}

pub async fn process_with_focus(
    db: &Database,
    requests: &Requests,
    work: Work,
    still_focused: impl Fn() -> bool,
) -> Result<()> {
    let id = work.run.id;
    if work.run.status == "watching" {
        return poll(db, &work).await;
    }
    // Preparation never edits data. A Chrome preview can open the requested page. If focus left during these reads,
    // discard the snapshot before creating any approvable card.
    let needs_return = work.run.waiting_for_focus;
    if needs_return && !still_focused() {
        return Ok(());
    }
    let result = prepare(db, &work).await;
    if needs_return && !still_focused() {
        return Ok(());
    }
    let prepared = match result {
        Ok(Preparation::Ready(value)) => value,
        Ok(Preparation::Skip(reason)) => {
            return db.with(|s| s.end_action(id, "skipped", &reason, ""));
        }
        Err(reason) => return db.with(|s| s.end_action(id, "failed", &reason, "")),
    };
    // The task or rule may have been changed while reading the external status.
    let can_type = prepared
        .desktop_preview
        .as_ref()
        .is_some_and(|p| p.foreground_available);
    if !db.with(|s| {
        if prepared
            .table
            .as_ref()
            .is_some_and(feishu::Delivery::needs_desktop)
        {
            return s.authorize_grid(&work, &prepared.detail, &s.local_minute()?);
        }
        s.authorize_preview(
            &work,
            &prepared.detail,
            &s.local_minute()?,
            can_type,
            prepared.desktop_preview.as_ref(),
        )
    })? {
        return Ok(());
    }
    let outcome = perform(db, requests, &work, *prepared).await;
    db.with(|store| match outcome {
        Ok(Response::Stop(reason)) => store.end_action(id, "skipped", &reason, ""),
        Ok(Response::Blocked(reason)) => store.end_action(id, "failed", &reason, ""),
        Ok(Response::Finish) => store.complete_linked(&work),
        Ok(Response::Done(output)) => store.succeed(&work, &output),
        Ok(Response::Conversation(thread, output)) => {
            store.succeed_session(&work, &output, &thread)
        }
        Ok(Response::TargetActive(output)) => store.succeed_with_target_active(&work, &output),
        Ok(Response::Watching(number)) => store.watch_pipeline(id, number),
        Err(error) => {
            let status = if work.step().kind.connection().is_some()
                || (work.step().kind.is_desktop() && !work.step().kind.only_observes())
                || matches!(
                    work.step().kind,
                    Kind::Ai | Kind::Session | Kind::FeishuTable
                ) {
                "unknown"
            } else {
                "failed"
            };
            store.end_action(id, status, &error, "")
        }
    })
}
