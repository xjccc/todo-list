use super::super::{DispatchError, native};
use super::*;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::cell::{Cell, RefCell};

struct Desktop {
    window: Value,
    tree: Value,
    focused: Cell<bool>,
    blocked_point: bool,
    scoped_focus: bool,
    lost_focus_after_activation: bool,
    response: Value,
    writes: RefCell<Vec<Vec<String>>>,
}

impl Desktop {
    fn new() -> Self {
        Self {
            window: json!({
                "id":"w-5", "app_name":"Test App","title":"private title","pid":2147483646,
                "process_instance":"live","accessible":true,"visible":true,"minimized":false,
                "bounds":{"x":-50,"y":40,"width":700,"height":500}
            }),
            tree: json!({"role":"window","children":[{"role":"button","name":"private label","states":["focused"]}]}),
            focused: Cell::new(false),
            blocked_point: false,
            scoped_focus: false,
            lost_focus_after_activation: false,
            response: Value::Null,
            writes: RefCell::new(vec![]),
        }
    }
    fn info(&self) -> Value {
        let mut window = self.window.clone();
        window["is_focused"] = json!(self.focused.get());
        window
    }

    fn effect(&self, args: &[&str]) -> Value {
        self.writes
            .borrow_mut()
            .push(args.iter().map(|s| s.to_string()).collect());
        if !self.response.is_null() {
            return self.response.clone();
        }
        let process = json!({"pid":2147483646,"instance":"live"});
        let verified = json!({"delivery":"delivered_verified","retry":"unsafe"});
        let posted = json!({"delivery":"delivered_unverified","retry":"unsafe"});
        let target = json!({"kind":"window","id":"w-5","process":process});
        match args[0] {
            "launch" => {
                json!({"disposition":verified, "app":"Test App","pid":2147483646,"process_instance":"live"})
            }
            "close-app" => json!({"disposition":verified,"action":"close-app","method":"graceful",
                "target":{"kind":"app","process":process},"details":{"evidence":"process_instance_exited"}}),
            "focus-window" => {
                self.focused.set(true);
                json!({"disposition":verified,"focused":self.info()})
            }
            "press" => json!({"disposition":posted,"action":"press_key"}),
            "mouse-click" => {
                json!({"disposition":posted,"action":"click","count":1,"target":target,
                "window_id":"w-5","window_x":12.0,"window_y":24.0})
            }
            "mouse-move" | "mouse-wheel" => json!({"disposition":posted,"action":args[0],
                "target":{"kind":"pointer","point":{"x":-38,"y":64}},"dy":if args[0]=="mouse-wheel" {Some(-3)} else {None}}),
            command => {
                let scope = match command {
                    "minimize" | "restore" => "window_minimized_state",
                    "maximize" => "window_maximized_state",
                    "resize-window" => "window_size",
                    "move-window" => "window_position",
                    _ => panic!("unexpected {args:?}"),
                };
                json!({"disposition":verified,"action":command,"target":target,"details":{"verification_scope":scope}})
            }
        }
    }
}

impl Driver for Desktop {
    fn invoke<T: DeserializeOwned>(&self, args: &[&str], input: Option<&str>) -> Reply<T> {
        assert!(input.is_none());
        assert!(!args.contains(&"--force"));
        let data = match args[0] {
            "list-apps" => {
                json!({"apps":[{"name":"Test App","pid":2147483646,"process_instance":self.window["process_instance"]}]})
            }
            "list-windows" => {
                let mut list = vec![self.info()];
                if self.scoped_focus && args.len() > 1 {
                    list[0]["is_focused"] = json!(true);
                }
                if self.lost_focus_after_activation && self.focused.get() && args.len() == 1 {
                    list[0]["is_focused"] = json!(false);
                    let mut other = self.info();
                    other["id"] = json!("w-6");
                    list.push(other);
                }
                if self.blocked_point && args.len() == 1 {
                    let mut cover = self.info();
                    cover["id"] = json!("w-6");
                    cover["is_focused"] = json!(false);
                    list.push(cover);
                }
                json!(list)
            }
            "snapshot" => {
                json!({"app":"Test App","snapshot_id":"s123","window":self.info(),"complete":true,"tree":self.tree})
            }
            _ => self.effect(args),
        };
        let envelope = json!({"version":"2.7","ok":true,"command":args[0],"data":data});
        native::decode(args[0], true, &serde_json::to_vec(&envelope).unwrap())
    }
}

fn step(kind: Kind, text: &str) -> Step {
    serde_json::from_value(json!({"kind":kind,"app":"Test App","text":text,"confirm":true}))
        .unwrap()
}

#[test]
fn explicit_window_operations_bind_identity_and_never_write_in_preview() {
    use Kind::*;
    for (kind, text, argv) in [
        (AppLaunch, "", "launch --app Test_App --timeout 8000"),
        (AppClose, "", "close-app --app Test_App --window-id w-5"),
        (
            AppFocusWindow,
            "",
            "focus-window --app Test_App --window-id w-5 --headed",
        ),
        (
            AppResizeWindow,
            "1024×768",
            "resize-window --app Test_App --window-id w-5 --width 1024 --height 768",
        ),
        (
            AppMoveWindow,
            "-100,20",
            "move-window --app Test_App --window-id w-5 --x=-100 --y=20",
        ),
        (AppMinimize, "", "minimize --app Test_App --window-id w-5"),
        (AppMaximize, "", "maximize --app Test_App --window-id w-5"),
        (AppRestore, "", "restore --app Test_App --window-id w-5"),
        (
            AppPress,
            "Enter",
            "press return --app Test_App --window-id w-5",
        ),
        (
            AppForegroundPress,
            "Ctrl + F",
            "press ctrl+f --app Test_App --window-id w-5 --headed",
        ),
        (
            AppMouseClick,
            "12,24",
            "mouse-click --window-id w-5 --window-xy 12,24",
        ),
    ] {
        let driver = Desktop::new();
        driver
            .focused
            .set(matches!(kind, AppPress | AppForegroundPress));
        let s = step(kind, text);
        validate(kind, &s.app, text).unwrap();
        probe(&driver, kind, &s.app).unwrap();
        let approved = preview(&driver, &s).unwrap();
        assert!(driver.writes.borrow().is_empty() && !approved.contains("private"));
        perform(&driver, &s, &approved).unwrap();
        let expected = argv
            .split(' ')
            .map(|item| item.replace('_', " "))
            .collect::<Vec<_>>();
        assert_eq!(driver.writes.into_inner(), [expected]);
    }
}

#[test]
fn minimized_window_only_allows_confirmed_foreground_restore() {
    let mut driver = Desktop::new();
    driver.window["minimized"] = json!(true);
    driver.window["visible"] = json!(false);
    assert!(preview(&driver, &step(Kind::AppFocusWindow, "")).is_err());
    assert!(probe(&driver, Kind::AppMaximize, "Test App").is_err());
    let s = step(Kind::AppRestore, "");
    let approved = preview(&driver, &s).unwrap();
    assert!(approved.contains("前台"));
    perform(&driver, &s, &approved).unwrap();
    assert_eq!(
        driver.writes.into_inner(),
        [[
            "restore",
            "--app",
            "Test App",
            "--window-id",
            "w-5",
            "--headed"
        ]]
    );
}

#[test]
fn physical_pointer_requires_reverified_front_frame_and_a_clear_point() {
    for (kind, text, argv) in [
        (
            Kind::AppMouseMove,
            "12,24",
            vec!["mouse-move", "--headed", "--xy=-38,64"],
        ),
        (
            Kind::AppMouseWheel,
            "12,24,-3",
            vec!["mouse-wheel", "--headed", "--x=-38", "--y=64", "--dy=-3"],
        ),
    ] {
        let mut driver = Desktop::new();
        let s = step(kind, text);
        let approved = preview(&driver, &s).unwrap();
        assert!(approved.contains("前台") || approved.contains("激活"));
        perform(&driver, &s, &approved).unwrap();
        let events = driver.writes.take();
        assert_eq!(events.len(), 2);
        assert_eq!(
            events[0],
            [
                "focus-window",
                "--app",
                "Test App",
                "--window-id",
                "w-5",
                "--headed"
            ]
        );
        assert_eq!(events[1], argv);
        driver.blocked_point = true;
        assert!(perform(&driver, &s, &approved).is_err());
        assert!(driver.writes.borrow().is_empty());
    }
}

#[test]
fn stale_or_sensitive_inputs_cannot_dispatch() {
    for change in [
        "instance",
        "focus",
        "geometry",
        "layout",
        "secure",
        "parameter",
        "unconfirmed",
    ] {
        let mut driver = Desktop::new();
        let mut s = if change == "focus" {
            step(Kind::AppPress, "tab")
        } else {
            step(Kind::AppMouseClick, "12,24")
        };
        let approved = preview(&driver, &s).unwrap();
        match change {
            "instance" => driver.window["process_instance"] = json!("other"),
            "focus" => driver.tree["children"][0]["states"] = json!([]),
            "layout" => {
                driver.tree["children"][0]["bounds"] =
                    json!({"x":34,"y":64,"width":500,"height":28})
            }
            "geometry" => driver.window["bounds"]["width"] = json!(500),
            "secure" => driver.tree["children"][0]["states"] = json!(["secure", "focused"]),
            "parameter" => s.text = "13,24".into(),
            _ => s.confirm = false,
        }
        assert!(
            matches!(
                perform(&driver, &s, &approved),
                Err(DispatchError::Blocked(_))
            ),
            "{change}"
        );
        assert!(driver.writes.borrow().is_empty());
    }
}

#[test]
fn reject_paths_extra_flags_unsafe_keys_and_unbounded_pointer_arguments() {
    for name in [
        "../App",
        "file:///x",
        "App --arg x",
        "--activate",
        "abc.exe /x",
        "C:\\App",
        "待办清单",
    ] {
        assert!(validate(Kind::AppLaunch, name, "").is_err());
    }
    for (kind, text) in [
        (Kind::AppClose, "--force"),
        (Kind::AppPress, "cmd+q"),
        (Kind::AppPress, "ctrl+v"),
        (Kind::AppForegroundPress, "alt+F4"),
        (Kind::AppPress, "+tab"),
        (Kind::AppMouseMove, "-1,2"),
        (Kind::AppMouseWheel, "2,3,0"),
        (Kind::AppMouseWheel, "2,3,-2147483648"),
        (Kind::AppResizeWindow, "0,1"),
        (Kind::AppResizeWindow, "1 2 3"),
        (Kind::AppMoveWindow, "3,NaN"),
        (Kind::AppMouseClick, "{{上一步.结果}}"),
    ] {
        assert!(validate(kind, "Test App", text).is_err(), "{text}");
    }
    assert!(preview(&Desktop::new(), &step(Kind::AppMouseClick, "700,499")).is_err());
}

#[test]
fn uncertain_maximize_and_wrong_process_do_not_continue_or_retry() {
    for (instance, delivery) in [
        ("live", "delivered_unverified"),
        ("replaced", "delivered_verified"),
    ] {
        let mut driver = Desktop::new();
        let s = step(Kind::AppMaximize, "");
        driver.response = json!({"action":"maximize","disposition":{"delivery":delivery,"retry":"unsafe"},
            "details":{"verification_scope":"window_maximized_state"},
            "target":{"kind":"window","id":"w-5","process":{"pid":2147483646,"instance":instance}}});
        let approved = preview(&driver, &s).unwrap();
        assert!(matches!(
            perform(&driver, &s, &approved),
            Err(DispatchError::Uncertain(_))
        ));
        assert_eq!(driver.writes.borrow().len(), 1);
    }
}

#[test]
fn mac_pointer_receipt_binds_coordinates_and_does_not_use_foreground_fallback() {
    for (x, matched) in [(12, true), (13, false)] {
        let mut driver = Desktop::new();
        driver.response = json!({
            "action":"mouse-click","window_id":"w-5","window_x":x,"window_y":24,"count":1,
            "target":{"kind":"window","id":"w-5","process":{"pid":2147483646,"instance":"live"}},
            "disposition":{"delivery":"delivered_verified","retry":"unsafe"}
        });
        let s = step(Kind::AppMouseClick, "12,24");
        let approved = preview(&driver, &s).unwrap();
        assert_eq!(perform(&driver, &s, &approved).is_ok(), matched);
        assert_eq!(
            driver.writes.into_inner(),
            [["mouse-click", "--window-id", "w-5", "--window-xy", "12,24"]]
        );
    }
}

#[test]
fn foreground_key_requires_global_focus_after_activation() {
    let mut driver = Desktop::new();
    driver.lost_focus_after_activation = true;
    let s = step(Kind::AppForegroundPress, "Enter");
    let approved = preview(&driver, &s).unwrap();
    assert!(matches!(
        perform(&driver, &s, &approved),
        Err(DispatchError::Blocked(_))
    ));
    let events = driver.writes.into_inner();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0][0], "focus-window");
}

#[test]
fn invisible_keyboard_target_cannot_inherit_approval() {
    for kind in [Kind::AppPress, Kind::AppForegroundPress] {
        let mut driver = Desktop::new();
        driver.focused.set(kind == Kind::AppPress);
        let s = step(kind, "Enter");
        let approved = preview(&driver, &s).unwrap();
        driver.tree["children"][0] = json!({"role":"group","states":["offscreen"],"children":[
            {"role":"button","name":"确认","states":["focused"]}
        ]});
        assert!(preview(&driver, &s).is_err());
        assert!(matches!(
            perform(&driver, &s, &approved),
            Err(DispatchError::Blocked(_))
        ));
        assert!(driver.writes.borrow().is_empty());
    }
}

#[test]
fn offscreen_secure_inputs_block_keys_even_under_an_offscreen_parent() {
    for kind in [Kind::AppPress, Kind::AppForegroundPress] {
        for field in [
            json!({"role":"textfield","states":["offscreen","focused","secure"]}),
            json!({"role":"group","states":["offscreen"],"children":[
                {"role":"textfield","subrole":"AXSecureTextField","states":["focused"]}
            ]}),
        ] {
            let mut driver = Desktop::new();
            driver.focused.set(kind == Kind::AppPress);
            let s = step(kind, "Enter");
            let approved = preview(&driver, &s).unwrap();
            driver.tree["children"].as_array_mut().unwrap().push(field);
            assert!(preview(&driver, &s).is_err());
            assert!(
                matches!(perform(&driver, &s, &approved), Err(DispatchError::Blocked(reason)) if reason.contains("安全输入框"))
            );
            assert!(driver.writes.borrow().is_empty());
        }
    }
}

#[test]
fn scoped_focus_does_not_grant_global_focus_or_trigger_an_implicit_raise() {
    let mut driver = Desktop::new();
    driver.scoped_focus = true;
    let s = step(Kind::AppPress, "tab");
    let approved = preview(&driver, &s).unwrap();
    assert!(matches!(
        perform(&driver, &s, &approved),
        Err(DispatchError::Blocked(reason)) if reason.contains("KEY_FOCUS")
    ));
    assert!(driver.writes.borrow().is_empty());
    let s = step(Kind::AppForegroundPress, "tab");
    let approved = preview(&driver, &s).unwrap();
    perform(&driver, &s, &approved).unwrap();
    let events = driver.writes.into_inner();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0][0], "focus-window");
    assert_eq!(events[1][0], "press");
}
