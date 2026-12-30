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
    use std::sync::OnceLock;
    use tauri_winrt_notification::Toast;
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};

    static SUFFIX: OnceLock<String> = OnceLock::new();

    /// An app with accounts in another folder, such as a test, keeps away from the entries of the real one.
    pub fn set_suffix(suffix: String) {
        let _ = SUFFIX.set(suffix);
    }

    fn app_id() -> String {
        format!("HishamSanjag.SwapDeck{}", SUFFIX.get().map_or("", String::as_str))
    }

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    /// The entry under Run.
    fn entry() -> String {
        format!("SwapDeck{}", SUFFIX.get().map_or("", String::as_str))
    }

    const THEME: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

    fn user() -> RegKey {
        RegKey::predef(HKEY_CURRENT_USER)
    }

    pub fn hide_console(command: &mut Command) {
        command.creation_flags(0x0800_0000);
    }

    /// Gives notifications the name and icon of SwapDeck.
    pub fn register(icon: &Path) {
        if let Ok((key, _)) = user().create_subkey(format!(r"Software\Classes\AppUserModelId\{}", app_id())) {
            let _ = key.set_value("DisplayName", &"SwapDeck");
            let _ = key.set_value("IconUri", &icon.as_os_str());
        }
    }

    pub fn unregister() {
        let _ = user().delete_subkey_all(format!(r"Software\Classes\AppUserModelId\{}", app_id()));
        set_autostart(None);
    }

    pub fn autostart() -> bool {
        user().open_subkey(RUN).is_ok_and(|key| key.get_value::<String, _>(entry()).is_ok())
    }

    pub fn set_autostart(command: Option<&str>) {
        let Ok((key, _)) = user().create_subkey(RUN) else { return };
        let _ = match command {
            Some(command) => key.set_value(entry(), &command),
            None => key.delete_value(entry()),
        };
    }

    pub fn light_taskbar() -> bool {
        user().open_subkey(THEME).is_ok_and(|key| key.get_value::<u32, _>("SystemUsesLightTheme").is_ok_and(|v| v == 1))
    }

    pub fn notify(message: &Message, act: impl Fn(String) + Send + 'static) {
        let _ = Toast::new(&app_id())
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

    pub fn set_suffix(_: String) {}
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
        super::set_suffix(" test".into());
        super::set_autostart(Some("\"x.exe\" --root \"y\""));
        assert!(super::autostart());
        super::set_autostart(None);
        assert!(!super::autostart());
        super::set_autostart(None);
    }
}
