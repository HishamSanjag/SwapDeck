//! What the user chose for the icon and its panel, in options.json. SwapDeck's Settings page and the
//! panel change the same file. An unknown value counts as the default, so a newer file does no harm.

use crate::view::{Account, Limit, Tool, View};
use serde_json::{Map, Value, json};
use std::path::Path;
use std::sync::Mutex;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum IconStyle {
    Logo,
    Gauge,
    Number,
    Rings,
    Bars,
}

/// The values as they are in the file. The panel gets them like this too.
#[derive(Clone, Debug, PartialEq)]
pub struct Options(Map<String, Value>);

fn defaults() -> Map<String, Value> {
    let Value::Object(map) = json!({
        "look": "cards", "size": "normal", "theme": "auto", "icon": "logo", "limit": "first",
        "hide": [], "warnAt": 90, "switched": true, "autostart": false
    }) else {
        unreachable!()
    };
    map
}

fn allowed(key: &str, value: &Value) -> bool {
    let one_of = |choices: &[&str]| value.as_str().is_some_and(|v| choices.contains(&v));
    match key {
        "look" => one_of(&["cards", "accounts", "rings", "small"]),
        "size" => one_of(&["small", "normal", "large"]),
        "theme" => one_of(&["auto", "dark", "light"]),
        "icon" => one_of(&["logo", "gauge", "number", "rings", "bars"]),
        "limit" => one_of(&["first", "5h", "7d"]),
        "hide" => value.as_array().is_some_and(|list| list.iter().all(Value::is_string)),
        "warnAt" => matches!(value.as_i64(), Some(0 | 80 | 90 | 95)),
        "switched" | "autostart" => value.is_boolean(),
        _ => false,
    }
}

impl Default for Options {
    fn default() -> Self {
        Options(defaults())
    }
}

impl Options {
    pub fn load(dir: &Path) -> Self {
        let saved: Map<String, Value> = std::fs::read(dir.join("options.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let mut map = defaults();
        map.extend(saved.into_iter().filter(|(key, value)| allowed(key, value)));
        Options(map)
    }

    /// Changes one option in the file and leaves the rest of it alone.
    pub fn save(dir: &Path, key: &str, value: Value) -> Result<(), String> {
        if !allowed(key, &value) {
            return Err(format!("{key} cannot be {value}."));
        }
        // Two quick changes would each write the file without the other.
        static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
        let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let file = dir.join("options.json");
        let mut map: Map<String, Value> = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        map.insert(key.into(), value);
        crate::link::write_file(&file, &Value::Object(map).to_string()).map_err(|e| format!("The option could not be saved: {e}"))
    }

    pub fn json(&self) -> &Map<String, Value> {
        &self.0
    }

    fn text(&self, key: &str) -> &str {
        self.0[key].as_str().unwrap_or("")
    }

    pub fn icon(&self) -> IconStyle {
        match self.text("icon") {
            "gauge" => IconStyle::Gauge,
            "number" => IconStyle::Number,
            "rings" => IconStyle::Rings,
            "bars" => IconStyle::Bars,
            _ => IconStyle::Logo,
        }
    }

    pub fn zoom(&self) -> f64 {
        match self.text("size") {
            "small" => 0.88,
            "large" => 1.18,
            _ => 1.0,
        }
    }

    pub fn warn_at(&self) -> i64 {
        self.0["warnAt"].as_i64().unwrap_or(0)
    }

    pub fn flag(&self, key: &str) -> bool {
        self.0[key] == true
    }

    /// The limit that the icon shows of an account. Limits are in the order of their length.
    pub fn limit_of<'a>(&self, account: &'a Account) -> Option<&'a Limit> {
        match self.text("limit") {
            "5h" => account.limits.first(),
            "7d" => account.limits.last(),
            _ => account.top.as_ref(),
        }
    }

    /// The tools that are not hidden, or all when every one is.
    pub fn tools<'a>(&'a self, view: &'a View) -> impl Iterator<Item = &'a Tool> {
        let hidden = |tool: &Tool| self.0["hide"].as_array().is_some_and(|list| list.iter().any(|id| *id == tool.id.as_str()));
        let all = view.tools.iter().all(hidden);
        view.tools.iter().filter(move |tool| all || !hidden(tool))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_good_values_and_ignores_the_rest() {
        let dir = std::env::temp_dir().join(format!("swapdeck-options-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(Options::load(&dir), Options::default());
        std::fs::write(dir.join("options.json"), r#"{"look":"rings","icon":"hologram","warnAt":80,"size":3,"offered":true}"#).unwrap();
        let options = Options::load(&dir);
        assert_eq!((options.text("look"), options.icon(), options.warn_at(), options.zoom()), ("rings", IconStyle::Logo, 80, 1.0));
        Options::save(&dir, "icon", json!("number")).unwrap();
        assert!(Options::save(&dir, "icon", json!("x")).is_err() && Options::save(&dir, "offered", json!(true)).is_err());
        assert_eq!(Options::load(&dir).icon(), IconStyle::Number);
        assert!(std::fs::read_to_string(dir.join("options.json")).unwrap().contains("offered"), "keeps what it does not know");
        std::thread::scope(|scope| {
            for (key, value) in [("size", json!("large")), ("limit", json!("5h")), ("theme", json!("dark")), ("warnAt", json!(95)), ("switched", json!(false))] {
                let dir = &dir;
                scope.spawn(move || Options::save(dir, key, value).unwrap());
            }
        });
        let all = Options::load(&dir);
        assert_eq!((all.text("size"), all.text("limit"), all.text("theme"), all.warn_at(), all.flag("switched")), ("large", "5h", "dark", 95, false), "quick changes do not undo each other");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn hides_tools_but_never_all() {
        let view = View { checked_at: None, tools: ["claude", "codex"].map(|id| Tool { id: id.into(), ..Default::default() }).to_vec() };
        let shown = |hide: Value| {
            let mut options = Options::default();
            options.0.insert("hide".into(), hide);
            options.tools(&view).map(|t| t.id.clone()).collect::<Vec<_>>()
        };
        assert_eq!(shown(json!(["codex"])), ["claude"]);
        assert_eq!(shown(json!(["codex", "claude"])), ["claude", "codex"]);
    }
}
