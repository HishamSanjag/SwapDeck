//! SwapDeck next to the clock: an icon with one bar for each tool, and a small panel.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod icon;
mod link;
mod options;
mod system;
mod view;

use link::{Answer, Saved, now_ms};
use options::Options;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::fs::{self, File};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use std::{env, thread};
use system::Message;
use tauri::image::Image;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use view::View;

const TRAY: &str = "swapdeck";
const PANEL: &str = "panel";
const MARGIN: f64 = 8.0;
/// ccswap decides itself which accounts are due for a check.
const LIST_EVERY: Duration = Duration::from_secs(60);
const BEAT_EVERY: Duration = Duration::from_secs(5);
/// VS Code closes and opens its windows again during a reload.
const VS_CODE_GONE: Duration = Duration::from_secs(5);
/// A closed panel stays ready for this long, then its memory is freed.
const PANEL_KEEP: Duration = Duration::from_secs(120);

#[derive(Default)]
struct State {
    view: View,
    /// The VS Code window that the view comes from.
    window: Option<String>,
    prefer: Option<(String, Instant)>,
    windows: Vec<link::Window>,
    gone_since: Option<Instant>,
    saved: Saved,
    listing: bool,
    listed: Option<Instant>,
    problem: Option<String>,
    seen: HashSet<String>,
    warned: HashSet<String>,
    options: Options,
    drawn: Option<icon::Look>,
    tooltip: String,
    sent: Option<Shown>,
    /// The middle of the icon, on the screen.
    icon_at: Option<PhysicalPosition<f64>>,
    show_when_ready: bool,
    hidden_at: Option<Instant>,
    /// Of the page, before the zoom that the user chose.
    size: (f64, f64),
    /// Shows the options when the panel opens.
    want_options: bool,
    /// The page of the panel has loaded.
    loaded: bool,
}

struct App {
    root: PathBuf,
    dir: PathBuf,
    state: Mutex<State>,
}

impl App {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// What the panel gets.
#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    #[serde(flatten)]
    view: View,
    vs_code: bool,
    checking: bool,
    problem: Option<String>,
    options: Value,
}

fn shown(state: &State) -> Shown {
    Shown { view: state.view.clone(), vs_code: state.window.is_some(), checking: state.listing, problem: state.problem.clone(), options: Value::Object(state.options.json().clone()) }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let root = args.iter().position(|a| a == "--root").and_then(|i| args.get(i + 1)).map(PathBuf::from);
    let usual = env::home_dir().map(|h| h.join(".claude-swap-backup"));
    let Some(root) = root.or_else(|| usual.clone()) else { return };
    if Some(&root) != usual.as_ref() {
        let sum = root.to_string_lossy().bytes().fold(5381u32, |sum, b| sum.wrapping_mul(33) ^ u32::from(b));
        system::set_suffix(format!(" {sum:x}"));
    }
    let dir = root.join("swapdeck").join("tray");
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    // Turned off, or SwapDeck was uninstalled, while the app was not running.
    if dir.join("off").exists() {
        system::unregister();
        return;
    }
    // Only one icon. The lock ends with the program, however it ends.
    let Ok(lock) = File::create(dir.join("app.lock")) else { return };
    if lock.try_lock().is_err() {
        return;
    }
    let _ = fs::remove_file(dir.join("quit"));
    let icon_file = dir.join("icon.png");
    let _ = fs::write(&icon_file, include_bytes!("../icons/icon.png"));
    system::register(&icon_file);

    let saved = link::load(&dir);
    let state = State { view: saved.view.clone(), saved, options: Options::load(&dir), size: (330.0, 330.0), ..Default::default() };
    let app = tauri::Builder::default()
        .manage(App { root, dir: dir.clone(), state: Mutex::new(state) })
        .invoke_handler(tauri::generate_handler![current, act, fit, hide, set_option])
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .setup(|app| {
            let handle = app.handle().clone();
            TrayIconBuilder::with_id(TRAY)
                .icon(Image::new_owned(icon::draw(&icon::Look { levels: Vec::new(), style: options::IconStyle::Logo, size: 32, light: false, old: true }), 32, 32))
                .show_menu_on_left_click(false)
                .show_menu_on_right_click(false)
                .on_tray_icon_event(|tray, event| on_tray(tray.app_handle(), event))
                .build(app)?;
            thread::spawn(move || watch(&handle));
            Ok(())
        })
        .build(tauri::generate_context!());
    let Ok(app) = app else { return };
    let info = json!({ "pid": std::process::id(), "version": env!("CARGO_PKG_VERSION") });
    let _ = link::write_file(&dir.join("app.json"), &info.to_string());
    app.run(move |_, event| match event {
        // Closing the panel does not close the app.
        RunEvent::ExitRequested { api, code: None, .. } => api.prevent_exit(),
        RunEvent::Exit => {
            let _ = fs::remove_file(dir.join("app.json"));
            let _ = &lock;
        }
        _ => {}
    });
}

/// Keeps the icon up to date.
fn watch(app: &AppHandle) {
    let mut beat = Instant::now();
    loop {
        let own = app.state::<App>();
        if beat.elapsed() > BEAT_EVERY {
            beat = Instant::now();
            // Tells SwapDeck that this app still runs.
            let file = File::options().write(true).open(own.dir.join("app.json"));
            let _ = file.and_then(|file| file.set_modified(std::time::SystemTime::now()));
        }
        if own.dir.join("off").exists() {
            system::unregister();
            return app.exit(0);
        }
        if fs::read_to_string(own.dir.join("quit")).is_ok_and(|pid| pid.trim() == std::process::id().to_string()) {
            return app.exit(0);
        }
        look(app);
        thread::sleep(Duration::from_millis(500));
    }
}

fn look(app: &AppHandle) {
    let own = app.state::<App>();
    let windows = link::windows(&own.dir);
    let options = Options::load(&own.dir);
    if options.flag("autostart") != system::autostart() {
        set_autostart(&own.root, options.flag("autostart"));
    }
    let mut messages = Vec::new();
    let mut list = false;
    let resized;
    {
        let mut state = own.state();
        resized = options.zoom() != state.options.zoom();
        state.options = options;
        let preferred = state.prefer.clone().filter(|(id, until)| *until > Instant::now() && windows.iter().any(|w| w.id == *id)).map(|(id, _)| id);
        let chosen = match &preferred {
            Some(id) => windows.iter().find(|w| w.id == *id),
            None => link::choose(&windows, state.window.as_deref()),
        };
        if let Some(window) = chosen {
            state.window = Some(window.id.clone());
            state.gone_since = None;
            state.listed = None;
            state.problem = None;
            state.view = window.view.clone();
            let saved = Saved { view: window.view.clone(), ccswap: window.ccswap.clone().or(state.saved.ccswap.clone()), program: window.program.clone() };
            // The time of the check changes all the time and is not worth a write.
            if saved.view.tools != state.saved.view.tools || saved.ccswap != state.saved.ccswap || saved.program != state.saved.program {
                link::save(&own.dir, &saved);
                state.saved = saved;
            }
        } else if windows.is_empty() {
            let gone = *state.gone_since.get_or_insert_with(Instant::now);
            if gone.elapsed() > VS_CODE_GONE {
                state.window = None;
                list = !state.listing && state.listed.is_none_or(|at| at.elapsed() > LIST_EVERY);
            }
        }
        for (tool, event) in windows.iter().flat_map(|w| &w.events).filter_map(|e| Some((state.view.tools.iter().find(|t| t.id == e.tool)?.label.clone(), e))) {
            if state.seen.contains(&event.id) {
                continue;
            }
            if now_ms() - event.at < 60_000 && state.options.flag("switched") {
                messages.push(Message {
                    title: format!("{tool} switched to {}", event.to),
                    text: event.why.clone().map_or_else(|| "Auto-Switch moved to the next account.".into(), |why| format!("{why}.")),
                    button: ("Show accounts".into(), "panel".into()),
                });
            }
        }
        let ids: Vec<String> = windows.iter().flat_map(|w| &w.events).map(|e| e.id.clone()).collect();
        state.seen.extend(ids);
        state.windows = windows;
        view::settle(&mut state.view, now_ms());
        messages.extend(almost_out(&mut state));
    }
    if resized {
        place_panel(app);
    }
    if list {
        thread::spawn({
            let app = app.clone();
            move || list_accounts(&app)
        });
    }
    for message in messages {
        let app = app.clone();
        system::notify(&message, move |action| on_message(&app, &action));
    }
    send(app);
    paint(app);
}

fn set_autostart(root: &std::path::Path, on: bool) {
    let program = env::current_exe().unwrap_or_default();
    let command = format!("\"{}\" --root \"{}\"", program.display(), root.display());
    system::set_autostart(on.then_some(command.as_str()));
}

/// Without Auto-Switch the user has to switch, so the icon says when it is time. Once for each limit.
fn almost_out(state: &mut State) -> Vec<Message> {
    let warn_at = state.options.warn_at();
    if warn_at == 0 {
        return Vec::new();
    }
    let mut messages = Vec::new();
    for tool in state.options.tools(&state.view).filter(|t| t.auto != Some(true)) {
        let (Some(active), Some(next)) = (tool.active(), tool.next()) else { continue };
        let Some(top) = active.top.as_ref().filter(|t| t.pct >= warn_at && !active.sign_in) else { continue };
        // Reset times can differ by a second from one check to the next.
        let resets = top.resets_at.as_deref().and_then(view::parse_time).map_or(0, |at| (at + 150_000) / 300_000);
        if !state.warned.insert(format!("{} {} {} {resets}", tool.id, active.number, top.label)) {
            continue;
        }
        let left = next.top.as_ref().map(|t| format!(" {} has {}% left.", next.name, 100 - t.pct)).unwrap_or_default();
        messages.push(Message {
            title: format!("{} is almost out", active.name),
            text: format!("{} has used {}% of its {} limit.{left}", tool.label, top.pct, top.label),
            button: (format!("Switch to {}", next.name), format!("use {} {}", tool.id, next.number)),
        });
    }
    messages
}

/// Reads the accounts with ccswap while VS Code is closed.
fn list_accounts(app: &AppHandle) {
    let own = app.state::<App>();
    let saved = {
        let mut state = own.state();
        if state.listing {
            return;
        }
        state.listing = true;
        state.saved.clone()
    };
    send(app);
    let result = link::list(&saved.ccswap);
    let mut state = own.state();
    state.listing = false;
    state.listed = Some(Instant::now());
    // VS Code may have opened meanwhile, and knows more.
    if state.window.is_none() {
        let known = if state.view.tools.is_empty() { saved.view } else { state.view.clone() };
        match result.map(|json| view::from_list(&json, &known, now_ms(), iso_now())) {
            Ok(Some(view)) => {
                state.view = view;
                state.problem = None;
            }
            Ok(None) => state.problem = Some("ccswap gave an answer that this version cannot read.".into()),
            Err(problem) => state.problem = Some(problem),
        }
    }
    drop(state);
    send(app);
    paint(app);
}

fn iso_now() -> String {
    // The day of a time since 1970, the reverse of view::parse_time.
    let seconds = now_ms() / 1000;
    let (days, rest) = (seconds.div_euclid(86_400) + 719_468, seconds.rem_euclid(86_400));
    let era = days.div_euclid(146_097);
    let doe = days - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (month, year) = if mp < 10 { (mp + 3, yoe + era * 400) } else { (mp - 9, yoe + era * 400 + 1) };
    format!("{year:04}-{month:02}-{:02}T{:02}:{:02}:{:02}Z", doy - (153 * mp + 2) / 5 + 1, rest / 3600, rest / 60 % 60, rest % 60)
}

/// Gives the panel what changed since the last time.
fn send(app: &AppHandle) {
    if app.get_webview_window(PANEL).is_none() {
        return;
    }
    let now = {
        let own = app.state::<App>();
        let mut state = own.state();
        let now = shown(&state);
        if state.sent.as_ref() == Some(&now) {
            return;
        }
        state.sent = Some(now.clone());
        now
    };
    let _ = app.emit_to(PANEL, "view", now);
}

/// Draws the icon again if something about it changed.
fn paint(app: &AppHandle) {
    let own = app.state::<App>();
    let Some(tray) = app.tray_by_id(TRAY) else { return };
    let scale = app.primary_monitor().ok().flatten().map_or(1.0, |m| m.scale_factor());
    let size = ((16.0 * scale).round() as usize).clamp(16, 64);
    let mut state = own.state();
    let old = state.problem.is_some() || state.view.checked_at.as_deref().and_then(view::parse_time).is_none_or(|at| now_ms() - at > 20 * 60_000);
    let look = icon::Look { levels: icon::levels(&state.view, &state.options), style: state.options.icon(), size, light: system::light_taskbar(), old };
    let picture = (state.drawn.as_ref() != Some(&look)).then(|| Image::new_owned(icon::draw(&look), size as u32, size as u32));
    let tooltip = view::tooltip(state.options.tools(&state.view), now_ms());
    let text = (tooltip != state.tooltip).then(|| tooltip.clone());
    state.drawn = Some(look);
    state.tooltip = tooltip;
    drop(state);
    // Outside the lock: these wait for the main thread, which may want the lock itself.
    if let Some(picture) = picture {
        let _ = tray.set_icon(Some(picture));
    }
    if let Some(text) = text {
        let _ = tray.set_tooltip(Some(text));
    }
}

fn on_tray(app: &AppHandle, event: TrayIconEvent) {
    let own = app.state::<App>();
    let at = |rect: &tauri::Rect| {
        let (position, size) = (rect.position.to_physical::<f64>(1.0), rect.size.to_physical::<f64>(1.0));
        PhysicalPosition::new(position.x + size.width / 2.0, position.y + size.height / 2.0)
    };
    match event {
        TrayIconEvent::Enter { rect, .. } => {
            own.state().icon_at = Some(at(&rect));
            // Has the panel ready by the time of the click.
            build_panel(app);
        }
        TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } => {
            own.state().icon_at = Some(at(&rect));
            // The press took the focus away from an open panel, which closed it: that was the point of it.
            let closed_by_this = own.state().hidden_at.is_some_and(|t| t.elapsed() < Duration::from_millis(400));
            if !closed_by_this {
                open_panel(app);
            }
        }
        TrayIconEvent::Click { button: MouseButton::Right, button_state: MouseButtonState::Up, .. } => {
            let menu = build_menu(app);
            if let (Some(tray), Ok(menu)) = (app.tray_by_id(TRAY), menu) {
                let _ = tray.set_menu(Some(menu));
                let _ = tray.show_menu();
            }
        }
        _ => {}
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let own = app.state::<App>();
    let state = own.state();
    let vs_code = state.window.is_some();
    let now = now_ms();
    let mut menu = MenuBuilder::new(app);
    for tool in state.options.tools(&state.view) {
        let usage = match tool.active() {
            Some(a) if a.sign_in => "sign-in required".into(),
            Some(a) => a.top.as_ref().map_or_else(String::new, |t| tool.pct_text(t.pct)),
            None => String::new(),
        };
        // An & would be read as a shortcut key.
        let plain = |text: &str| text.replace('&', "&&");
        let mut sub = SubmenuBuilder::new(app, format!("{}\t{usage}", tool.label));
        for account in &tool.accounts {
            let side = match &account.top {
                _ if account.sign_in => "sign-in required".into(),
                Some(top) if top.pct >= 100 => view::until(&top.resets_at, now).map_or("used up".into(), |t| format!("back in {t}")),
                Some(top) => tool.pct_text(top.pct),
                None => String::new(),
            };
            let item = CheckMenuItemBuilder::with_id(format!("use {} {}", tool.id, account.number), format!("{}\t{side}", plain(&account.name)))
                .checked(account.active)
                .enabled(!account.sign_in && (vs_code || tool.id != "agy"));
            sub = sub.item(&item.build(app)?);
        }
        if let Some(on) = tool.auto {
            let item = CheckMenuItemBuilder::with_id(format!("auto {} {}", tool.id, !on), if vs_code { "Auto switch" } else { "Auto switch (open VS Code)" });
            sub = sub.separator().item(&item.checked(on).enabled(vs_code).build(app)?);
        }
        menu = menu.item(&sub.build()?);
    }
    if !state.view.tools.is_empty() {
        menu = menu.separator();
    }
    let item = |id: &str, text: &str| MenuItemBuilder::with_id(id, text).build(app);
    menu.item(&item("panel", "Open the panel")?)
        .item(&item("check", "Check usage now")?)
        .item(&item("open", "Open VS Code")?)
        .separator()
        .item(&item("options", "Options")?)
        .item(&item("quit", "Quit")?)
        .build()
}

fn on_menu(app: &AppHandle, id: &str) {
    let words: Vec<&str> = id.split(' ').collect();
    let request = match words[..] {
        ["panel"] => return open_panel(app),
        ["quit"] => return app.exit(0),
        ["options"] => {
            app.state::<App>().state().want_options = true;
            return open_panel(app);
        }
        ["use", tool, number] => json!({ "do": "use", "tool": tool, "number": number.parse::<i64>().unwrap_or(-1) }),
        ["auto", tool, on] => json!({ "do": "auto", "tool": tool, "on": on == "true" }),
        [what] => json!({ "do": what }),
        _ => return,
    };
    let app = app.clone();
    thread::spawn(move || {
        if let Err(problem) = carry_out(&app, request) {
            let message = Message { title: "That did not work".into(), text: problem, button: ("Show accounts".into(), "panel".into()) };
            let again = app.clone();
            system::notify(&message, move |action| on_message(&again, &action));
        }
    });
}

/// A button on a notification. Windows calls this on a thread of its own.
fn on_message(app: &AppHandle, action: &str) {
    let (inner, action) = (app.clone(), action.to_string());
    let _ = app.run_on_main_thread(move || on_menu(&inner, &action));
}

/// Does it in VS Code if a window is open, or else with ccswap.
fn carry_out(app: &AppHandle, request: Value) -> Result<(), String> {
    let own = app.state::<App>();
    let what = request["do"].as_str().unwrap_or("");
    let (windows, shown, saved) = {
        let state = own.state();
        (link::windows(&own.dir), state.window.clone(), state.saved.clone())
    };
    let window = windows.iter().find(|w| w.focused).or_else(|| windows.iter().find(|w| Some(&w.id) == shown.as_ref())).or(windows.first());
    if what == "open" {
        if let Some(window) = window {
            link::open_vs_code(&window.program, &window.args)?;
            let _ = link::ask(&own.dir, &window.id, request);
            return Ok(());
        }
        return link::open_vs_code(&saved.program, &[]);
    }
    if let Some(window) = window
        && let Answer::Done(result) = link::ask(&own.dir, &window.id, request.clone())
    {
        own.state().prefer = Some((window.id.clone(), Instant::now() + Duration::from_secs(10)));
        look(app);
        return result;
    }
    match what {
        "use" => link::switch(&saved.ccswap, request["tool"].as_str().unwrap_or(""), request["number"].as_i64().unwrap_or(-1))?,
        "auto" => return Err("Auto-Switch needs an open VS Code window.".into()),
        _ => {}
    }
    list_accounts(app);
    own.state().problem.clone().map_or(Ok(()), Err)
}

fn build_panel(app: &AppHandle) {
    if app.get_webview_window(PANEL).is_some() {
        return;
    }
    let own = app.state::<App>();
    let (width, height) = own.state().size;
    let data = env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join("webview"))).unwrap_or_else(|| own.dir.join("webview"));
    let built = WebviewWindowBuilder::new(app, PANEL, WebviewUrl::App("index.html".into()))
        .title("SwapDeck")
        .inner_size(width, height)
        .data_directory(data)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .focused(false)
        .build();
    let Ok(window) = built else {
        let message = Message {
            title: "The panel cannot open".into(),
            text: "It needs Microsoft Edge WebView2, which is part of Windows 11. The icon's right-click menu works without it.".into(),
            button: ("Close".into(), "nothing".into()),
        };
        return system::notify(&message, |_| ());
    };
    {
        let mut state = own.state();
        state.hidden_at = None;
        state.loaded = false;
    }
    let handle = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Focused(false) = event {
            hide_panel(&handle);
        }
    });
    free_later(app);
}

fn free_later(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(PANEL_KEEP);
        let own = app.state::<App>();
        let used = own.state().hidden_at.is_some_and(|t| t.elapsed() < PANEL_KEEP);
        if let Some(window) = app.get_webview_window(PANEL)
            && !used
            && !window.is_visible().unwrap_or(false)
        {
            let _ = window.destroy();
        }
    });
}

fn open_panel(app: &AppHandle) {
    let own = app.state::<App>();
    let ready = app.get_webview_window(PANEL).is_some() && own.state().loaded;
    if ready {
        return show_panel(app);
    }
    own.state().show_when_ready = true;
    build_panel(app);
}

fn hide_panel(app: &AppHandle) {
    let Some(window) = app.get_webview_window(PANEL) else { return };
    if window.is_visible().unwrap_or(false) {
        let _ = window.hide();
        app.state::<App>().state().hidden_at = Some(Instant::now());
        free_later(app);
    }
}

fn show_panel(app: &AppHandle) {
    let Some(window) = app.get_webview_window(PANEL) else { return };
    place_panel(app);
    let _ = window.show();
    let _ = window.set_focus();
    let page = if std::mem::take(&mut app.state::<App>().state().want_options) { "options" } else { "" };
    let _ = app.emit_to(PANEL, "open", page);
}

/// Next to the icon, inside the free part of the screen. Works for a taskbar on any side.
fn place_panel(app: &AppHandle) {
    let Some(window) = app.get_webview_window(PANEL) else { return };
    let own = app.state::<App>();
    let (at, (width, height), zoom) = {
        let state = own.state();
        (state.icon_at, state.size, state.options.zoom())
    };
    let (width, height) = ((width * zoom).ceil(), (height * zoom).ceil());
    let monitor = at.and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten()).or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else { return };
    let (area, scale) = (monitor.work_area(), monitor.scale_factor());
    let (left, top) = (f64::from(area.position.x), f64::from(area.position.y));
    let (right, bottom) = (left + f64::from(area.size.width), top + f64::from(area.size.height));
    let margin = MARGIN * scale;
    let height = height.min((bottom - top - 2.0 * margin) / scale);
    let (w, h) = (width * scale, height * scale);
    let at = at.unwrap_or(PhysicalPosition::new(right, bottom));
    let x = (at.x - w / 2.0).min(right - margin - w).max(left + margin);
    let y = (at.y - h / 2.0).min(bottom - margin - h).max(top + margin);
    let _ = window.set_zoom(zoom);
    let _ = window.set_position(PhysicalPosition::new(x.round(), y.round()));
    let _ = window.set_size(LogicalSize::new(width, height));
}

#[tauri::command]
fn current(app: AppHandle) -> Shown {
    let own = app.state::<App>();
    let mut state = own.state();
    let now = shown(&state);
    state.sent = Some(now.clone());
    now
}

/// The page tells how tall it is, first when it has loaded.
#[tauri::command]
fn fit(app: AppHandle, width: f64, height: f64) {
    let own = app.state::<App>();
    let show = {
        let mut state = own.state();
        state.size = (width.clamp(200.0, 600.0), height.clamp(60.0, 2000.0));
        state.loaded = true;
        std::mem::take(&mut state.show_when_ready)
    };
    if show {
        show_panel(&app);
    } else if app.get_webview_window(PANEL).is_some_and(|w| w.is_visible().unwrap_or(false)) {
        place_panel(&app);
    }
}

#[tauri::command(async)]
fn set_option(app: AppHandle, key: String, value: Value) -> Result<(), String> {
    Options::save(&app.state::<App>().dir, &key, value)?;
    look(&app);
    Ok(())
}

#[tauri::command]
fn hide(app: AppHandle) {
    hide_panel(&app);
}

/// Waits for the answer, so it runs beside the main thread.
#[tauri::command(async)]
fn act(app: AppHandle, request: Value) -> Result<(), String> {
    carry_out(&app, request)
}

#[cfg(test)]
mod tests {
    use super::*;
    use view::{Account, Limit, Tool};

    #[test]
    fn writes_times_that_it_can_read() {
        let now = now_ms() / 1000 * 1000;
        assert!((view::parse_time(&iso_now()).unwrap() - now).abs() <= 1000);
    }

    #[test]
    fn says_once_that_an_account_is_almost_out() {
        let account = |number, active, pct| Account {
            number,
            active,
            next: !active,
            name: format!("A{number}"),
            top: Some(Limit { label: "5h".into(), pct, resets_at: Some("2026-12-30T18:40:00Z".into()) }),
            ..Default::default()
        };
        let tool = |auto, pct| Tool { id: "agy".into(), label: "Antigravity".into(), auto, accounts: vec![account(1, true, pct), account(2, false, 14)], ..Default::default() };
        let mut state = State::default();
        let mut say = |tool: Tool| {
            state.view.tools = vec![tool];
            almost_out(&mut state)
        };
        assert!(say(tool(None, 89)).is_empty());
        assert!(say(tool(Some(true), 95)).is_empty(), "Auto-Switch takes care of it");
        let said = say(tool(None, 95));
        assert_eq!(said[0].title, "A1 is almost out");
        assert_eq!(said[0].text, "Antigravity has used 95% of its 5h limit. A2 has 86% left.");
        assert_eq!(said[0].button, ("Switch to A2".to_string(), "use agy 2".to_string()));
        assert!(say(tool(None, 97)).is_empty());
    }
}
