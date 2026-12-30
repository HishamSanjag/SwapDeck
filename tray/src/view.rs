//! What the icon and its panel show. SwapDeck in VS Code sends it ready-made (src/core/trayLink.ts).
//! With VS Code closed it is read from `ccswap list --json`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// From here on an account counts as almost out.
pub const FULL_PCT: i64 = 90;

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Limit {
    pub label: String,
    pub pct: i64,
    pub resets_at: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Account {
    pub number: i64,
    pub name: String,
    pub active: bool,
    pub next: bool,
    pub sign_in: bool,
    pub off: bool,
    pub limits: Vec<Limit>,
    pub top: Option<Limit>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Tool {
    pub id: String,
    pub label: String,
    pub auto: Option<bool>,
    /// The user wants to read what is left instead of what is used.
    pub left: bool,
    pub accounts: Vec<Account>,
}

impl Tool {
    pub fn active(&self) -> Option<&Account> {
        self.accounts.iter().find(|a| a.active)
    }
    pub fn next(&self) -> Option<&Account> {
        self.accounts.iter().find(|a| a.next)
    }
    pub fn pct_text(&self, pct: i64) -> String {
        if self.left { format!("{}% left", 100 - pct) } else { format!("{pct}%") }
    }
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct View {
    pub checked_at: Option<String>,
    pub tools: Vec<Tool>,
}

/// Milliseconds since 1970 of a time such as `2026-12-30T18:40:00+00:00`.
pub fn parse_time(text: &str) -> Option<i64> {
    let num = |from: usize, to: usize| text.get(from..to)?.parse::<i64>().ok();
    let (y, m, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    let (hour, min, sec) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    let rest = text.get(19..)?.trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
    let offset = match rest.as_bytes().first() {
        None | Some(b'Z') => 0,
        Some(sign) => {
            let minutes = rest.get(1..3)?.parse::<i64>().ok()? * 60 + rest.get(rest.len() - 2..)?.parse::<i64>().ok()?;
            if *sign == b'-' { -minutes } else { minutes }
        }
    };
    // Days since 1970, counted in years that begin in March.
    let (y, m) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = y.div_euclid(400);
    let day = era * 146_097 + (y - era * 400) * 365 + (y - era * 400) / 4 - (y - era * 400) / 100 + (153 * m + 2) / 5 + d - 1 - 719_468;
    Some((((day * 24 + hour) * 60 + min - offset) * 60 + sec) * 1000)
}

pub fn until(resets_at: &Option<String>, now: i64) -> Option<String> {
    let minutes = (parse_time(resets_at.as_deref()?)? - now) / 60_000;
    Some(match minutes {
        ..0 => return None,
        0 => "a moment".into(),
        1..60 => format!("{minutes}m"),
        60..1440 => format!("{}h {}m", minutes / 60, minutes % 60),
        _ => format!("{}d {}h", minutes / 1440, minutes % 1440 / 60),
    })
}

/// A limit whose reset time has passed is empty again.
pub fn settle(view: &mut View, now: i64) {
    let settle = |limit: &mut Limit| {
        if limit.resets_at.as_deref().and_then(parse_time).is_some_and(|at| at <= now) {
            *limit = Limit { label: std::mem::take(&mut limit.label), pct: 0, resets_at: None };
        }
    };
    for account in view.tools.iter_mut().flat_map(|t| &mut t.accounts) {
        account.limits.iter_mut().for_each(settle);
        account.top.iter_mut().for_each(settle);
    }
}

/// The text shown when the pointer is on the icon. Windows shows up to 127 characters.
pub fn tooltip<'a>(tools: impl Iterator<Item = &'a Tool>, now: i64) -> String {
    let tools: Vec<&Tool> = tools.collect();
    let lines = |short: bool| -> String {
        let line = |tool: &&Tool| {
            let Some(account) = tool.active() else { return format!("{}: no account in use", tool.label) };
            if account.sign_in {
                return format!("{}: sign-in required", tool.label);
            }
            let Some(top) = &account.top else { return format!("{}: no usage yet", tool.label) };
            let back = until(&top.resets_at, now).map(|t| format!(" · {}{t}", if short { "" } else { "resets in " }));
            format!("{}: {}{}", tool.label, tool.pct_text(top.pct), back.unwrap_or_default())
        };
        tools.iter().map(line).collect::<Vec<_>>().join("\n")
    };
    let full = lines(false);
    let text = if full.encode_utf16().count() > 127 { lines(true) } else { full };
    if text.is_empty() { "SwapDeck".into() } else { text.chars().take(120).collect() }
}

fn limit_label(window: &Value, resets_at: &Option<String>, now: i64) -> String {
    let Some(seconds) = window["durationS"].as_f64() else { return window["label"].as_str().unwrap_or("").into() };
    let hours = (seconds / 3600.0).round() as i64;
    // Free Codex accounts have a daily limit that ccswap lists as 5 hours.
    let hours = if hours == 5 && resets_at.as_deref().and_then(parse_time).is_some_and(|at| at - now > 310 * 60_000) { 24 } else { hours };
    if hours > 24 { format!("{}d", (hours + 12) / 24) } else { format!("{hours}h") }
}

/// Reads the listing of ccswap. `known` is what SwapDeck showed last: the tools the user chose, and
/// the Antigravity account in use, which ccswap itself cannot tell on Windows.
pub fn from_list(json: &Value, known: &View, now: i64, checked_at: String) -> Option<View> {
    let mut providers: Vec<(String, &Value)> = Vec::new();
    if let Some(list) = json["providers"].as_array() {
        providers.extend(list.iter().filter_map(|p| Some((p["id"].as_str()?.to_string(), p))));
    } else if json["accounts"].is_array() {
        providers.push(("claude".into(), json));
    } else {
        providers.extend(json.as_object()?.iter().filter(|(_, p)| p["accounts"].is_array()).map(|(id, p)| (id.clone(), p)));
    }
    let known_tool = |id: &str| known.tools.iter().find(|t| t.id == id);
    let place = |id: &str| known.tools.iter().position(|t| t.id == id).unwrap_or(usize::MAX);
    providers.retain(|(id, _)| known.tools.is_empty() || known_tool(id).is_some());
    providers.sort_by_key(|(id, _)| place(id));

    let tools = providers.into_iter().filter_map(|(id, provider)| {
        let list = provider["accounts"].as_array()?;
        let known_active = known_tool(&id).and_then(Tool::active).map(|a| a.number);
        let listed_active = list.iter().any(|a| a["active"] == true);
        let mut accounts: Vec<Account> = list
            .iter()
            .filter_map(|a| {
                let number = a["number"].as_i64()?;
                let text = |key: &str| a[key].as_str().filter(|s| !s.is_empty());
                let name = known_tool(&id).and_then(|t| t.accounts.iter().find(|k| k.number == number)).map(|k| k.name.clone());
                let empty = Vec::new();
                let windows = a["windows"].as_array().unwrap_or(&empty);
                let shared: Vec<&Value> = windows.iter().filter(|w| !w["scope"]["model"].is_string()).collect();
                let windows = if shared.is_empty() { windows.iter().collect() } else { shared };
                let mut limits: Vec<(i64, Limit)> = windows
                    .iter()
                    .filter_map(|w| {
                        let resets_at = w["resetsAt"].as_str().map(String::from);
                        let label = limit_label(w, &resets_at, now);
                        Some((w["durationS"].as_i64().unwrap_or(0), Limit { label, pct: (w["pct"].as_f64()?.round() as i64).clamp(0, 100), resets_at }))
                    })
                    .collect();
                let top = limits.iter().map(|(_, l)| l).fold(None::<&Limit>, |most, l| if most.is_some_and(|m| m.pct >= l.pct) { most } else { Some(l) }).cloned();
                limits.truncate(2);
                limits.sort_by_key(|(seconds, _)| *seconds);
                Some(Account {
                    number,
                    name: text("alias").map(String::from).or(name).or_else(|| text("email").map(String::from)).unwrap_or_else(|| format!("#{number}")),
                    active: if listed_active { a["active"] == true } else { id == "agy" && known_active == Some(number) },
                    next: false,
                    sign_in: matches!(a["usageStatus"].as_str(), Some("relogin_required" | "no_credentials")),
                    off: a["disabled"] == true,
                    limits: limits.into_iter().map(|(_, l)| l).collect(),
                    top,
                })
            })
            .collect();
        let pct = |a: &Account| a.top.as_ref().map_or(0, |t| t.pct);
        let next = accounts.iter().enumerate().filter(|(_, a)| !a.active && !a.sign_in && !a.off && pct(a) < FULL_PCT).min_by_key(|(_, a)| pct(a)).map(|(i, _)| i);
        if let Some(i) = next {
            accounts[i].next = true;
        }
        let label = match id.as_str() {
            "claude" => "Claude Code",
            "codex" => "Codex",
            "agy" => "Antigravity",
            "opencode-ultra" => "OpenCode Ultra",
            other => provider["label"].as_str().unwrap_or(other),
        };
        // Auto-Switch runs in VS Code, so it is off for now.
        let auto = known_tool(&id).and_then(|t| t.auto).map(|_| false);
        let left = known_tool(&id).is_some_and(|t| t.left);
        (!accounts.is_empty()).then(|| Tool { id: id.clone(), label: label.into(), auto, left, accounts })
    });
    Some(View { checked_at: Some(checked_at), tools: tools.collect() })
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_798_646_400_000; // 2026-12-30T16:00:00Z

    #[test]
    fn reads_times() {
        assert_eq!(parse_time("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_time("2026-12-30T16:00:00Z"), Some(NOW));
        assert_eq!(parse_time("2026-12-30T19:00:00.123+03:00"), Some(NOW));
        assert_eq!(parse_time("2026-12-30T11:30:00-04:30"), Some(NOW));
        assert_eq!(parse_time("2028-02-29T00:00:00Z").map(|t| t / 86_400_000), Some(21_243));
        assert_eq!(parse_time("soon"), None);
        let left = |at: &str| until(&Some(at.into()), NOW);
        assert_eq!(left("2026-12-30T17:35:00Z").as_deref(), Some("1h 35m"));
        assert_eq!(left("2027-01-02T20:00:00Z").as_deref(), Some("3d 4h"));
        assert_eq!(left("2026-12-30T16:12:30Z").as_deref(), Some("12m"));
        assert_eq!(left("2026-12-30T15:00:00Z"), None);
    }

    fn listing() -> Value {
        serde_json::json!({
            "claude": { "accounts": [
                { "number": 1, "email": "a@example.com", "alias": "Work", "active": true, "usageStatus": "ok", "windows": [
                    { "id": "7d", "pct": 46.4, "resetsAt": "2027-01-02T20:00:00Z", "durationS": 604800, "scope": null },
                    { "id": "5h", "pct": 64, "resetsAt": "2026-12-30T17:35:00Z", "durationS": 18000, "scope": null },
                    { "id": "model:X", "pct": 99, "durationS": 604800, "scope": { "model": "X" } } ] },
                { "number": 2, "email": "b@example.com", "usageStatus": "ok", "windows": [{ "id": "5h", "pct": 95, "durationS": 18000 }] },
                { "number": 3, "email": "c@example.com", "usageStatus": "relogin_required", "windows": [] },
                { "number": 4, "email": "d@example.com", "usageStatus": "ok", "windows": [{ "id": "5h", "pct": 30, "durationS": 18000 }] },
                { "number": 5, "email": "e@example.com", "usageStatus": "ok", "disabled": true, "windows": [{ "id": "5h", "pct": 0, "durationS": 18000 }] } ] },
            "codex": { "accounts": [{ "number": 1, "email": "a@example.com", "active": true, "windows": [{ "id": "5h", "pct": 10, "resetsAt": "2026-12-31T12:00:00Z", "durationS": 18000 }] }] },
            "agy": { "accounts": [{ "number": 1, "email": "a@example.com", "windows": [] }, { "number": 2, "email": "b@example.com", "windows": [] }] },
            "note": "x"
        })
    }

    #[test]
    fn reads_the_listing_of_ccswap() {
        let view = from_list(&listing(), &View::default(), NOW, "now".into()).unwrap();
        let claude = view.tools.iter().find(|t| t.id == "claude").unwrap();
        let work = claude.active().unwrap();
        assert_eq!((work.name.as_str(), work.top.as_ref().unwrap().pct), ("Work", 64), "a limit for one model does not count");
        assert_eq!(work.limits.iter().map(|l| l.label.as_str()).collect::<Vec<_>>(), ["5h", "7d"]);
        assert_eq!(claude.next().unwrap().number, 4, "not full, signed out or held out");
        assert!(claude.accounts[2].sign_in);
        let codex = view.tools.iter().find(|t| t.id == "codex").unwrap();
        assert_eq!(codex.active().unwrap().limits[0].label, "24h");
        assert!(codex.next().is_none());
    }

    #[test]
    fn keeps_what_vs_code_said_last() {
        let account = |number, active, name: &str| Account { number, active, name: name.into(), ..Default::default() };
        let known = View {
            checked_at: None,
            tools: vec![
                Tool { id: "agy".into(), accounts: vec![account(1, false, "Home"), account(2, true, "Studio")], ..Default::default() },
                Tool { id: "claude".into(), auto: Some(true), left: true, accounts: vec![account(4, false, "d@example.com (Acme)")], ..Default::default() },
            ],
        };
        let view = from_list(&listing(), &known, NOW, "now".into()).unwrap();
        assert_eq!(view.tools.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["agy", "claude"], "Codex is hidden in SwapDeck");
        assert_eq!(view.tools[0].active().unwrap().name, "Studio");
        assert_eq!((view.tools[1].auto, view.tools[1].left), (Some(false), true), "Auto-Switch needs VS Code");
        assert_eq!(view.tools[1].accounts[3].name, "d@example.com (Acme)");
    }

    #[test]
    fn a_limit_past_its_reset_is_empty() {
        let mut view = from_list(&listing(), &View::default(), NOW, "now".into()).unwrap();
        settle(&mut view, NOW + 2 * 3_600_000);
        let work = view.tools.iter().find(|t| t.id == "claude").unwrap().active().unwrap();
        assert_eq!((work.limits[0].pct, work.limits[1].pct), (0, 46));
    }

    #[test]
    fn the_tooltip_fits_windows() {
        let mut view = from_list(&listing(), &View::default(), NOW, "now".into()).unwrap();
        view.tools.sort_by_key(|t| t.id == "agy");
        assert_eq!(tooltip(view.tools.iter(), NOW), "Claude Code: 64% · resets in 1h 35m\nCodex: 10% · resets in 20h 0m\nAntigravity: no account in use");
        view.tools.extend(view.tools.clone());
        assert!(tooltip(view.tools.iter(), NOW).encode_utf16().count() <= 127);
        assert_eq!(tooltip([].into_iter(), NOW), "SwapDeck");
    }
}
