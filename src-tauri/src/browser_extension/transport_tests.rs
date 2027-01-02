// Exercise the real loopback listener without installing a browser extension.
// The client uses the same framing as WebCrypto in connection.js.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::{aead, hmac};
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

struct Sandbox(PathBuf);
impl Sandbox {
    fn create() -> Self {
        Self(std::env::temp_dir().join(format!("todo-bridge-{}", getrandom::u64().unwrap())))
    }

    fn pair(&self, browser: Browser) -> (Connections, Client) {
        let desktop = Connections::new(self.0.clone());
        let config = {
            let mut app = desktop.0.lock().unwrap();
            app.prepare(browser).unwrap();
            app.links[&browser].registration.clone()
        };
        (
            desktop,
            Client {
                config,
                profile: "a".repeat(32),
            },
        )
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Clone)]
struct Client {
    config: Registration,
    profile: String,
}

impl Client {
    fn key(&self, label: &[u8]) -> aead::LessSafeKey {
        let secret = STANDARD.decode(&self.config.secret).unwrap();
        let key = hmac::Key::new(hmac::HMAC_SHA256, &secret);
        let bits = hmac::sign(&key, label);
        aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, bits.as_ref()).unwrap())
    }

    fn packet(&self, message: Value) -> Value {
        json!({
            "version":package::version(), "profile":self.profile,
            "timestamp":SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis(),
            "message":message
        })
    }

    fn frame(&self, packet: Value) -> Vec<u8> {
        let mut nonce = [0; 12];
        getrandom::fill(&mut nonce).unwrap();
        let mut bytes = serde_json::to_vec(&packet).unwrap();
        self.key(b"todo-browser-request-v1")
            .seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::empty(),
                &mut bytes,
            )
            .unwrap();
        let mut frame = nonce.to_vec();
        frame.extend(bytes);
        frame
    }

    async fn post(&self, data: &[u8]) -> Option<Value> {
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", self.config.port))
            .await
            .unwrap();
        let request = format!(
            "POST /browser/v1 HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: chrome-extension://{}\r\nContent-Length: {}\r\n\r\n",
            self.config.port,
            self.config.id,
            data.len()
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        stream.write_all(data).await.unwrap();
        let mut reply = Vec::new();
        stream.read_to_end(&mut reply).await.unwrap();
        if reply.is_empty() {
            return None;
        }
        assert!(reply.starts_with(b"HTTP/1.1 200 OK"));
        let split = reply.windows(4).position(|s| s == b"\r\n\r\n").unwrap() + 4;
        let (iv, body) = reply[split..].split_at_mut(12);
        let plain = self
            .key(b"todo-browser-response-v1")
            .open_in_place(
                aead::Nonce::assume_unique_for_key(iv.try_into().unwrap()),
                aead::Aad::from(&data[..12]),
                body,
            )
            .unwrap();
        Some(serde_json::from_slice(plain).unwrap())
    }

    async fn exchange(&self, message: Value) -> Value {
        self.post(&self.frame(self.packet(message))).await.unwrap()
    }

    async fn poll(&self) -> Value {
        self.exchange(json!({"kind":"poll"})).await
    }
}

const RUN: &str = "1234567890abcdef1234567890abcdef";
fn job() -> BrowserJob {
    BrowserJob {
        run: RUN.into(),
        action: "fill".into(),
        url: "https://example.org/".into(),
        target: "备注".into(),
        text: "草稿".into(),
        last: true,
        continued: false,
    }
}

#[tokio::test]
async fn only_current_chrome_package_and_one_local_profile_can_poll() {
    let dir = Sandbox::create();
    let (desktop, client) = dir.pair(Browser::Chrome);
    let packet = client.packet(json!({"kind":"poll"}));
    let mut old = packet.clone();
    old["version"] = json!("0.0.1");
    assert!(client.post(&client.frame(old)).await.is_none());
    let mut stale = packet.clone();
    stale["timestamp"] = json!(0);
    assert!(client.post(&client.frame(stale)).await.is_none());
    let mut altered = client.frame(packet.clone());
    altered[15] ^= 1;
    assert!(client.post(&altered).await.is_none());
    assert!(matches!(
        desktop.dispatch(job()).await,
        Err(BrowserError::Blocked(_))
    ));
    let frame = client.frame(packet);
    assert_eq!(client.post(&frame).await.unwrap()["state"], "idle");
    assert!(client.post(&frame).await.is_none());
    let mut other = client.clone();
    other.profile = "b".repeat(32);
    let attempt = other.frame(other.packet(json!({"kind":"poll"})));
    assert!(other.post(&attempt).await.is_none());
    assert!(desktop.0.lock().unwrap().status().browsers[0].profile_mismatch);
    assert_eq!(client.poll().await["state"], "idle");

    let (_edge, other) = dir.pair(Browser::Edge);
    let frame = other.frame(other.packet(json!({"kind":"poll"})));
    assert!(other.post(&frame).await.is_none());
}

#[tokio::test]
async fn an_old_worker_can_signal_a_needed_update_but_never_pair_or_receive_work() {
    let dir = Sandbox::create();
    let (desktop, client) = dir.pair(Browser::Chrome);
    let mailbox = desktop.chrome_mailbox().unwrap();
    let mut old = client.packet(json!({"kind":"poll"}));
    old["version"] = json!("1.1.0");
    assert!(client.post(&client.frame(old.clone())).await.is_none());
    assert!(mailbox.binding().is_none() && mailbox.outdated_version().is_none());
    client.poll().await;
    let (result, ()) = tokio::join!(biased; desktop.dispatch(job()), async {
        assert!(mailbox.busy());
        assert!(desktop.0.lock().unwrap().prepare(Browser::Chrome).unwrap_err().contains("任务尚未结束"));
        let mut other = old.clone();
        other["profile"] = json!("b".repeat(32));
        assert!(client.post(&client.frame(other)).await.is_none());
        assert!(mailbox.outdated_version().is_none());
        assert!(client.post(&client.frame(old)).await.is_none());
        assert_eq!(mailbox.outdated_version().as_deref(), Some("1.1.0"));
        assert_eq!(desktop.0.lock().unwrap().status().browsers[0].connected_version.as_deref(),Some("1.1.0"));
        assert_eq!(client.poll().await["state"], "start");
        assert!(mailbox.outdated_version().is_none());
        assert!(desktop.cancel(RUN));
    });
    assert!(matches!(result, Err(BrowserError::Blocked(_))));
    assert!(!mailbox.busy());
}

#[tokio::test]
async fn an_approval_only_applies_to_the_original_pairing_and_profile() {
    let dir = Sandbox::create();
    let (desktop, mut client) = dir.pair(Browser::Chrome);
    assert!(desktop.binding().is_none());
    client.poll().await;
    let original = desktop.binding().unwrap();
    assert_eq!(original.len(), 32);
    assert_ne!(original, client.profile);
    let home = desktop.0.lock().unwrap().home(Browser::Chrome);
    let secret = STANDARD.decode(&client.config.secret).unwrap();
    let key = hmac::Key::new(hmac::HMAC_SHA256, &secret);
    let restored = transport::Mailbox::new(&home, &key, false).unwrap();
    assert_eq!(restored.binding().as_ref(), Some(&original));

    let other_home = dir.0.join("other-profile");
    fs::create_dir(&other_home).unwrap();
    fs::write(other_home.join("paired-profile"), "b".repeat(32)).unwrap();
    let other = transport::Mailbox::new(&other_home, &key, false).unwrap();
    assert_ne!(other.binding().unwrap(), original);

    // Re-pairing the same Chrome profile rotates its installation secret.
    desktop
        .0
        .lock()
        .unwrap()
        .disconnect(Browser::Chrome)
        .unwrap();
    assert!(desktop.binding().is_none());
    client.config = {
        let mut local = desktop.0.lock().unwrap();
        local.prepare(Browser::Chrome).unwrap();
        local.links[&Browser::Chrome].registration.clone()
    };
    assert!(desktop.binding().is_none());
    client.poll().await;
    assert_ne!(desktop.binding().unwrap(), original);
    for stale in [None, Some(""), Some(original.as_str())] {
        let result = tokio::time::timeout(
            std::time::Duration::from_secs(1),
            desktop.dispatch_bound(job(), stale),
        )
        .await
        .unwrap();
        assert!(
            matches!(result, Err(BrowserError::Blocked(reason)) if reason == transport::RECONFIRM)
        );
        assert_eq!(client.poll().await["state"], "idle");
    }
}

#[tokio::test]
async fn deliver_once_with_progress_and_an_exact_receipt() {
    let dir = Sandbox::create();
    let (desktop, client) = dir.pair(Browser::Chrome);
    client.poll().await;
    let (response, ()) = tokio::join!(biased; desktop.dispatch(job()), async {
        assert!(matches!(desktop.dispatch(job()).await, Err(BrowserError::Blocked(_))));
        let reply = client.poll().await;
        assert_eq!(reply["state"],"start");
        assert_eq!(reply["job"]["run"],RUN);
        assert_eq!(reply["job"]["text"],"草稿");
        let id=&reply["id"];
        assert_eq!(client.poll().await["state"],"idle");
        let wrong=json!({"kind":"finish","id":"stale","status":"ok","output":"旧回执"});
        assert_eq!(client.exchange(wrong).await["state"],"stop");
        let step=json!({"kind":"progress","id":id,"message":"等待授权","phase":"permission"});
        assert_eq!(client.exchange(step).await["state"],"continue");
        assert_eq!(desktop.progress(RUN).as_deref(),Some("等待授权"));
        assert_eq!(desktop.waiting_job().as_deref(),id.as_str());
        let dispatch = json!({"kind":"progress","id":id,"phase":"dispatching","message":"准备投递"});
        assert_eq!(client.exchange(dispatch).await["state"], "continue");
        assert!(desktop.waiting_job().is_none());
        let receipt=json!({"kind":"finish","id":id,"status":"ok","output":"已核对"});
        assert_eq!(client.exchange(receipt.clone()).await["state"],"received");
        assert_eq!(client.exchange(receipt).await["state"],"stop");
    });
    assert_eq!(response.unwrap(), "已核对");
    assert!(desktop.progress(RUN).is_none());
}

#[tokio::test]
async fn cancellation_and_disconnect_revoke_work_without_resending_uncertain_writes() {
    let dir = Sandbox::create();
    let (desktop, client) = dir.pair(Browser::Chrome);
    client.poll().await;
    let (unclaimed, ()) = tokio::join!(biased; desktop.dispatch(job()), async{
        assert!(!desktop.cancel("different run"));
        assert!(desktop.cancel(RUN));
    });
    assert!(matches!(unclaimed, Err(BrowserError::Blocked(_))));
    let (claimed, ()) = tokio::join!(biased; desktop.dispatch(job()), async{
        let id = client.poll().await["id"].clone();
        assert!(desktop.cancel(RUN));
        let progress=json!({"kind":"progress","id":id,"message":"继续","phase":"dispatching"});
        assert_eq!(client.exchange(progress).await["state"],"stop");
        assert_eq!(client.poll().await["state"],"idle");
    });
    assert!(matches!(claimed, Err(BrowserError::Blocked(_))));
    for phase in ["permission", "paused", "dispatching"] {
        let (outcome, ()) = tokio::join!(biased; desktop.dispatch(job()), async{
            let id = client.poll().await["id"].clone();
            let progress = json!({"kind":"progress","id":id,"phase":phase,"message":"核对"});
            assert_eq!(client.exchange(progress).await["state"], "continue");
            assert!(desktop.cancel(RUN));
        });
        if phase == "dispatching" {
            assert!(matches!(outcome, Err(BrowserError::Unknown(_))));
        } else {
            assert!(matches!(outcome, Err(BrowserError::Blocked(_))));
        }
    }
    let (disconnected, ()) = tokio::join!(biased; desktop.dispatch(job()), async{
        let id = client.poll().await["id"].clone();
        let dispatch = json!({"kind":"progress","id":id,"phase":"dispatching","message":"正在投递"});
        assert_eq!(client.exchange(dispatch).await["state"],"continue");
        desktop.0.lock().unwrap().disconnect(Browser::Chrome).unwrap();
    });
    assert!(matches!(disconnected, Err(BrowserError::Unknown(_))));
    assert!(matches!(
        desktop.dispatch(job()).await,
        Err(BrowserError::Blocked(_))
    ));
}

#[tokio::test]
async fn sqlite_worker_binds_approval_and_records_each_chrome_write_once() -> Result<()> {
    use crate::{
        Database, assistant::Requests, automation_worker, browser_tasks::Tasks,
        storage::automation::Work,
    };
    use tokio::time::{Duration, sleep, timeout};

    async fn approve(
        db: &Database,
        tasks: &Tasks,
        requests: &Requests,
        client: &Client,
    ) -> Result<Work> {
        let queued = db.with(|s| {
            s.queue_manual("fill")?;
            Ok(s.next_dispatch(false, tasks.busy())?.unwrap())
        })?;
        automation_worker::process_next(db, requests, queued, || false, Some(tasks)).await?;
        assert_eq!(client.poll().await["state"], "idle");
        db.with(|s| {
            let card = s.automations()?.runs.remove(0);
            assert_eq!(card.status, "pending");
            assert!(card.detail.contains(&tasks.binding().unwrap()));
            s.decide_checked(card.id, true, &card.detail)?;
            assert!(s.decide_checked(card.id, true, &card.detail).is_err());
            Ok(s.next_dispatch(false, tasks.busy())?.unwrap())
        })
    }

    let dir = Sandbox::create();
    let (desktop, mut client) = dir.pair(Browser::Chrome);
    let tasks = Tasks::new(desktop.clone());
    let requests = Requests::default();
    let db = Database::new(":memory:".into());
    db.with(|s| {
        let create = serde_json::from_value(json!({
            "type":"createBatch","items":[{"id":"local","title":"草稿"}]
        }))
        .unwrap();
        s.apply("add", "2026-12-27", &create)?;
        let rule = serde_json::from_value(json!({
            "id":"fill","taskId":"local","name":"填写备注","enabled":true,"backgroundOnly":true,
            "trigger":"manual","offsetMinutes":0,"workitemId":"","requireStatus":"",
            "steps":[{"kind":"browser","field":"fill","url":"https://example.org/",
                      "target":"备注","text":"{{待办.标题}}","confirm":true}]
        }))
        .unwrap();
        s.change_rule(None, Some(&rule), "")
    })?;

    // Replace the connection after approval but before the worker claims it.
    client.poll().await;
    let stale = approve(&db, &tasks, &requests, &client).await?;
    client.config = {
        let mut local = desktop.0.lock().unwrap();
        local.disconnect(Browser::Chrome)?;
        local.prepare(Browser::Chrome)?;
        local.links[&Browser::Chrome].registration.clone()
    };
    client.profile = "b".repeat(32);
    client.poll().await;
    automation_worker::process_next(&db, &requests, stale, || false, Some(&tasks)).await?;
    assert!(!tasks.busy());
    assert_eq!(client.poll().await["state"], "idle");
    assert_eq!(
        db.with(|s| Ok(s.automations()?.runs.remove(0).status))?,
        "failed"
    );

    for send_receipt in [true, false] {
        let approved = approve(&db, &tasks, &requests, &client).await?;
        let id = approved.run.id;
        automation_worker::process_next(&db, &requests, approved, || false, Some(&tasks)).await?;
        let start = timeout(Duration::from_secs(5), async {
            loop {
                let reply = client.poll().await;
                if reply["state"] == "start" {
                    break reply;
                }
                sleep(Duration::from_millis(100)).await;
            }
        })
        .await
        .unwrap();
        assert_eq!(start["job"]["action"], "fill");
        assert_eq!(start["job"]["text"], "草稿");
        assert_eq!(client.poll().await["state"], "idle");
        let dispatch =
            json!({"kind":"progress","id":start["id"],"phase":"dispatching","message":"正在投递"});
        assert_eq!(client.exchange(dispatch).await["state"], "continue");
        if send_receipt {
            let finish =
                json!({"kind":"finish","id":start["id"],"status":"ok","output":"已填入草稿"});
            assert_eq!(client.exchange(finish).await["state"], "received");
        } else {
            desktop.0.lock().unwrap().disconnect(Browser::Chrome)?;
        }
        timeout(Duration::from_secs(5), async {
            while tasks.busy() {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        db.with(|s| {
            s.recover_actions()?;
            let run = s.automations()?.runs.remove(0);
            assert_eq!(run.id, id);
            if send_receipt {
                assert_eq!(run.status, "succeeded");
                assert_eq!(run.output, "已填入草稿");
            } else {
                assert_eq!(run.status, "unknown");
                assert!(!run.can_resume);
            }
            assert!(s.next_dispatch(false, false)?.is_none());
            Ok(())
        })?;
    }
    Ok(())
}

#[tokio::test]
async fn webcrypto_worker_and_native_app_exchange_verified_data_over_loopback() {
    let dir = Sandbox::create();
    let (desktop, client) = dir.pair(Browser::Chrome);
    client.poll().await;
    let folder = desktop
        .0
        .lock()
        .unwrap()
        .home(Browser::Chrome)
        .join("install/TodoList");
    let fixture =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../chrome-extension/tests/loopback.mjs");
    let run_worker = async {
        let status = tokio::task::spawn_blocking(move || {
            std::process::Command::new("node")
                .arg(fixture)
                .arg(folder)
                .status()
        })
        .await
        .unwrap()
        .unwrap();
        assert!(status.success());
    };
    let (result, ()) = tokio::join!(biased;
        tokio::time::timeout(std::time::Duration::from_secs(15), desktop.dispatch(job())),
        run_worker
    );
    assert_eq!(result.unwrap().unwrap(), "模拟回读 · 草稿");
}

#[tokio::test]
async fn a_reference_is_consumed_once_only_after_profile_pairing_and_cannot_claim_work() {
    let dir = Sandbox::create();
    let (desktop, client) = dir.pair(Browser::Chrome);
    let mailbox = desktop.chrome_mailbox().unwrap();
    let data = json!({"kind":"reference","origin":"https://example.org","text":"仅供引用的资料"});
    assert!(
        client
            .post(&client.frame(client.packet(data.clone())))
            .await
            .is_none()
    );
    assert!(mailbox.take_reference().is_none());
    client.poll().await;
    let mut other = client.clone();
    other.profile = "b".repeat(32);
    assert!(
        other
            .post(&other.frame(other.packet(data.clone())))
            .await
            .is_none()
    );
    let (outcome, ()) = tokio::join!(biased; desktop.dispatch(job()), async {
        let mut bad = data.clone();
        bad["text"] = json!("验证码");
        assert_eq!(client.exchange(bad).await["state"], "stop");
        assert!(mailbox.take_reference().is_none());
        assert_eq!(client.exchange(data.clone()).await["state"], "received");
        let excerpt=serde_json::to_value(mailbox.take_reference().unwrap()).unwrap();
        assert_eq!(excerpt["text"], data["text"]);
        assert_eq!(excerpt["origin"], data["origin"]);
        assert!(mailbox.take_reference().is_none());
        assert_eq!(client.poll().await["state"], "start");
        assert!(desktop.cancel(RUN));
    });
    assert!(matches!(outcome, Err(BrowserError::Blocked(_))));
}

#[tokio::test]
async fn only_verified_dispatch_can_complete_a_write_and_a_later_pause_cannot_undo_it() {
    let dir = Sandbox::create();
    let (desktop, client) = dir.pair(Browser::Chrome);
    client.poll().await;
    let (response, ()) = tokio::join!(biased; desktop.dispatch(job()), async {
        let id = client.poll().await["id"].clone();
        let finish=json!({"kind":"finish","id":id,"status":"ok","output":"声称完成"});
        assert_eq!(client.exchange(finish).await["state"],"received");
    });
    assert!(matches!(response, Err(BrowserError::Unknown(_))));
    for action in ["search", "click", "fill"] {
        for dispatched in [true, false] {
            let mut command = job();
            command.action = action.into();
            let (result, ()) = tokio::join!(biased; desktop.dispatch(command), async {
                let id = client.poll().await["id"].clone();
                if dispatched {
                    let verify=json!({"kind":"progress","phase":"dispatching","id":id,"message":"核对投递"});
                    assert_eq!(client.exchange(verify).await["state"],"continue");
                }
                let wait=json!({"kind":"progress","phase":"paused","id":id,"message":"等待人工处理"});
                assert_eq!(client.exchange(wait).await["state"],"continue");
                assert!(desktop.cancel(RUN));
            });
            if dispatched {
                assert!(matches!(result, Err(BrowserError::Unknown(_))));
            } else {
                assert!(matches!(result, Err(BrowserError::Blocked(_))));
            }
        }
    }
}

#[tokio::test]
async fn reads_and_fixed_page_batches_can_finish_without_write_authorization() {
    let dir = Sandbox::create();
    let (desktop, client) = dir.pair(Browser::Chrome);
    client.poll().await;
    for action in ["read", "readBatch"] {
        let mut command = job();
        command.action = action.into();
        command.target.clear();
        command.text = match action {
            "readBatch" => "https://example.org/page-2".into(),
            _ => String::new(),
        };
        let (result, ()) = tokio::join!(biased; desktop.dispatch(command), async {
            let start = client.poll().await;
            assert_eq!(start["job"]["action"], action);
            let receipt=json!({"kind":"finish","id":start["id"],"status":"ok","output":"只读资料"});
            assert_eq!(client.exchange(receipt).await["state"],"received");
        });
        assert_eq!(result.unwrap(), "只读资料");
    }
}
