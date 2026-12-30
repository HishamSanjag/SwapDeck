//! The connection to SwapDeck in VS Code, through small files, and to ccswap when VS Code is closed.

use crate::view::View;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::{env, fs, thread};

/// A window writes its file every 5 seconds, and removes it when it closes.
const SILENT_MS: i64 = 20_000;
const TAKE_WAIT: Duration = Duration::from_secs(8);
const DONE_WAIT: Duration = Duration::from_secs(90);

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Event {
    pub id: String,
    pub at: i64,
    pub tool: String,
    pub to: String,
    pub why: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Done {
    pub id: String,
    pub error: Option<String>,
}

/// One VS Code window.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Window {
    #[serde(skip)]
    pub id: String,
    pub beat: i64,
    pub focused: bool,
    pub program: String,
    pub args: Vec<String>,
    pub ccswap: Option<String>,
    pub view: View,
    pub events: Vec<Event>,
    pub done: Vec<Done>,
}

pub fn windows(dir: &Path) -> Vec<Window> {
    let Ok(files) = fs::read_dir(dir.join("windows")) else { return Vec::new() };
    let now = now_ms();
    files
        .flatten()
        .filter_map(|file| {
            let path = file.path();
            let id = path.file_name()?.to_str()?.strip_suffix(".json")?.to_string();
            let mut window: Window = serde_json::from_slice(&fs::read(&path).ok()?).ok()?;
            if now - window.beat > 86_400_000 {
                let _ = fs::remove_file(&path);
            }
            window.id = id;
            (now - window.beat < SILENT_MS).then_some(window)
        })
        .collect()
}

/// Stays with one window, so small differences between windows do not make the icon flicker.
pub fn choose<'a>(windows: &'a [Window], current: Option<&str>) -> Option<&'a Window> {
    let time = |w: &Window| w.view.checked_at.as_deref().and_then(crate::view::parse_time);
    let newest = windows.iter().filter(|w| !w.view.tools.is_empty()).max_by_key(|w| time(w))?;
    let same = windows.iter().find(|w| Some(w.id.as_str()) == current && !w.view.tools.is_empty());
    Some(same.filter(|w| time(newest).unwrap_or(0) - time(w).unwrap_or(0) < 20_000).unwrap_or(newest))
}

pub fn write_file(path: &Path, content: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let temp = path.with_extension("part");
    fs::write(&temp, content)?;
    fs::rename(temp, path)
}

pub enum Answer {
    Done(Result<(), String>),
    /// The window went away before it took the request.
    Nobody,
}

/// Has a VS Code window do something, and waits until it is done.
pub fn ask(dir: &Path, window: &str, mut request: Value) -> Answer {
    let id = format!("{}-{}", std::process::id(), now_ms());
    request["id"] = json!(id);
    request["until"] = json!(now_ms() + TAKE_WAIT.as_millis() as i64);
    let file = dir.join("requests").join(format!("{window}.{id}.json"));
    if write_file(&file, &request.to_string()).is_err() {
        return Answer::Nobody;
    }
    let asked = Instant::now();
    loop {
        thread::sleep(Duration::from_millis(100));
        if let Some(done) = windows(dir).iter().find(|w| w.id == window).and_then(|w| w.done.iter().find(|d| d.id == id)) {
            return Answer::Done(done.error.clone().map_or(Ok(()), Err));
        }
        // Only one side can remove the file, so a request is never carried out twice.
        if asked.elapsed() > TAKE_WAIT && fs::remove_file(&file).is_ok() {
            return Answer::Nobody;
        }
        if asked.elapsed() > DONE_WAIT {
            return Answer::Done(Err("VS Code did not answer.".into()));
        }
    }
}

/// What the app remembers for the time when VS Code is closed.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct Saved {
    pub view: View,
    pub ccswap: Option<String>,
    pub program: String,
}

pub fn load(dir: &Path) -> Saved {
    fs::read(dir.join("last.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

pub fn save(dir: &Path, saved: &Saved) {
    if let Ok(text) = serde_json::to_string(saved) {
        let _ = write_file(&dir.join("last.json"), &text);
    }
}

fn find_ccswap(saved: &Option<String>) -> Option<PathBuf> {
    if let Some(path) = saved.as_ref().map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(path);
    }
    let name = if cfg!(windows) { "ccswap.exe" } else { "ccswap" };
    let home = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(|h| PathBuf::from(h).join(".local/bin"));
    env::split_paths(&env::var_os("PATH").unwrap_or_default()).chain(home).map(|dir| dir.join(name)).find(|p| p.is_file())
}

/// Never stopped early: it may be renewing a sign-in, and that must not be cut off.
fn run_ccswap(saved: &Option<String>, args: &[&str]) -> Result<Value, String> {
    let program = find_ccswap(saved).ok_or("ccswap was not found. Open VS Code to set it up.")?;
    let mut command = Command::new(program);
    command.args(args);
    crate::system::hide_console(&mut command);
    let output = command.output().map_err(|e| format!("ccswap did not start: {e}"))?;
    let json: Value = serde_json::from_slice(&output.stdout).unwrap_or(Value::Null);
    if let Some(message) = json["error"]["message"].as_str() {
        return Err(message.into());
    }
    if json.is_null() {
        return Err(format!("ccswap gave no answer ({}).", output.status));
    }
    Ok(json)
}

pub fn list(saved: &Option<String>) -> Result<Value, String> {
    run_ccswap(saved, &["list", "--json"])
}

pub fn switch(saved: &Option<String>, tool: &str, number: i64) -> Result<(), String> {
    if tool == "agy" && !cfg!(target_os = "macos") {
        return Err("Open VS Code to switch Antigravity.".into());
    }
    let number = number.to_string();
    let args: &[&str] = if tool == "claude" { &["switch", &number, "--json"] } else { &[tool, "switch", &number, "--json"] };
    let result = run_ccswap(saved, args)?;
    if result["switched"] == true || result["reason"] == "already-active" {
        return Ok(());
    }
    Err(result["message"].as_str().or(result["reason"].as_str()).unwrap_or("ccswap did not switch.").into())
}

/// Brings a VS Code window to the front, or starts VS Code.
pub fn open_vs_code(program: &str, args: &[String]) -> Result<(), String> {
    if program.is_empty() {
        return Err("Open VS Code yourself this once. The icon then remembers where it is.".into());
    }
    let mut command = Command::new(program);
    command.args(args);
    // Started from VS Code, this app has settings of that window which would confuse a new one.
    for (key, _) in env::vars_os() {
        if key.to_str().is_some_and(|k| k.starts_with("VSCODE_") || k.starts_with("ELECTRON_")) {
            command.env_remove(key);
        }
    }
    command.spawn().map(|_| ()).map_err(|e| format!("VS Code did not start: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::view::Tool;

    fn window(id: &str, checked: &str) -> Window {
        Window { id: id.into(), view: View { checked_at: Some(checked.into()), tools: vec![Tool::default()] }, ..Default::default() }
    }

    #[test]
    fn stays_with_a_window_until_another_knows_more() {
        let (a, b) = (window("a", "2026-12-30T16:00:00Z"), window("b", "2026-12-30T16:00:10Z"));
        let id = |list: &[Window], current| choose(list, current).map(|w| w.id.clone());
        assert_eq!(id(&[a.clone(), b.clone()], None).as_deref(), Some("b"));
        assert_eq!(id(&[a.clone(), b.clone()], Some("a")).as_deref(), Some("a"));
        assert_eq!(id(&[a.clone(), window("c", "2026-12-30T16:01:00Z")], Some("a")).as_deref(), Some("c"));
        assert_eq!(id(&[b], Some("a")).as_deref(), Some("b"));
        assert_eq!(id(&[Window::default()], None), None, "a window that has not read the accounts yet");
    }

    #[test]
    fn a_request_nobody_takes_is_taken_back() {
        let dir = env::temp_dir().join(format!("swapdeck-tray-{}", std::process::id()));
        let started = Instant::now();
        assert!(matches!(ask(&dir, "gone", json!({ "do": "check" })), Answer::Nobody));
        assert!(started.elapsed() >= TAKE_WAIT);
        assert_eq!(fs::read_dir(dir.join("requests")).unwrap().count(), 0);
        fs::remove_dir_all(dir).unwrap();
    }
}
