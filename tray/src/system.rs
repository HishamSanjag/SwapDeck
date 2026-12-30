//! What Windows does differently: the registry, notifications and the color of the taskbar.

use std::path::Path;
use std::process::Command;

pub struct Message {
    pub title: String,
    pub text: String,
    /// Text of the button, and what it does.
    pub button: (String, String),
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::os::windows::process::CommandExt;
    use tauri_winrt_notification::Toast;
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};

    const APP_ID: &str = "HishamSanjag.SwapDeck";
    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    /// The entry under Run. Tests must not touch the real one.
    const ENTRY: &str = if cfg!(test) { "SwapDeck test" } else { "SwapDeck" };
    const THEME: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

    fn user() -> RegKey {
        RegKey::predef(HKEY_CURRENT_USER)
    }

    pub fn hide_console(command: &mut Command) {
        command.creation_flags(0x0800_0000);
    }

    /// Gives notifications the name and icon of SwapDeck.
    pub fn register(icon: &Path) {
        if let Ok((key, _)) = user().create_subkey(format!(r"Software\Classes\AppUserModelId\{APP_ID}")) {
            let _ = key.set_value("DisplayName", &"SwapDeck");
            let _ = key.set_value("IconUri", &icon.as_os_str());
        }
    }

    pub fn unregister() {
        let _ = user().delete_subkey_all(format!(r"Software\Classes\AppUserModelId\{APP_ID}"));
        set_autostart(None);
    }

    pub fn autostart() -> bool {
        user().open_subkey(RUN).is_ok_and(|key| key.get_value::<String, _>(ENTRY).is_ok())
    }

    pub fn set_autostart(command: Option<&str>) {
        let Ok((key, _)) = user().create_subkey(RUN) else { return };
        let _ = match command {
            Some(command) => key.set_value(ENTRY, &command),
            None => key.delete_value(ENTRY),
        };
    }

    pub fn light_taskbar() -> bool {
        user().open_subkey(THEME).is_ok_and(|key| key.get_value::<u32, _>("SystemUsesLightTheme").is_ok_and(|v| v == 1))
    }

    pub fn notify(message: &Message, act: impl Fn(String) + Send + 'static) {
        let _ = Toast::new(APP_ID)
            .title(&message.title)
            .text1(&message.text)
            .launch("panel")
            .add_button(&message.button.0, &message.button.1)
            .on_activated(move |action| {
                act(action.unwrap_or_else(|| "panel".into()));
                Ok(())
            })
            .show();
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub fn hide_console(_: &mut Command) {}
    pub fn register(_: &Path) {}
    pub fn unregister() {}
    pub fn autostart() -> bool {
        false
    }
    pub fn set_autostart(_: Option<&str>) {}
    pub fn light_taskbar() -> bool {
        false
    }
    pub fn notify(_: &Message, _: impl Fn(String) + Send + 'static) {}
}

pub use imp::*;

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn starts_with_windows_only_when_asked() {
        super::set_autostart(Some("\"x.exe\" --root \"y\""));
        assert!(super::autostart());
        super::set_autostart(None);
        assert!(!super::autostart());
        super::set_autostart(None);
    }
}
