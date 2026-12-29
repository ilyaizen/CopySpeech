// Global hotkey: parse the configured shortcut, register it, and speak the
// clipboard when it fires.

use std::sync::Mutex;

use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::{commands, config};

/// The last hotkey registration failure, if the shortcut did not register
/// (taken by another app). Settings reads it through `get_hotkey_error`.
#[derive(Default)]
pub struct HotkeyError(Mutex<Option<String>>);

impl HotkeyError {
    pub fn last(&self) -> Option<String> {
        self.0.lock().unwrap().clone()
    }

    fn record(&self, error: Option<String>) {
        *self.0.lock().unwrap() = error;
    }
}

/// The global-shortcut plugin. A press speaks the clipboard while the hotkey is enabled.
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if event.state() == ShortcutState::Pressed {
                let state = app.state::<Mutex<config::AppConfig>>();
                if !state.lock().unwrap().effective_hotkey().enabled {
                    return;
                }
                log::info!("Global hotkey triggered: speak from clipboard");
                commands::speak_clipboard(app);
            }
        })
        .build()
}

/// Register the configured shortcut, record the outcome for Settings, and log it.
pub(crate) fn register(
    app: &AppHandle,
    hotkey_config: &config::HotkeyConfig,
) -> Result<(), String> {
    let result = try_register(app, hotkey_config);
    app.state::<HotkeyError>()
        .record(result.as_ref().err().cloned());
    result
}

fn try_register(app: &AppHandle, hotkey_config: &config::HotkeyConfig) -> Result<(), String> {
    log::info!(
        "[Hotkey] Attempting to register - enabled: {}, shortcut: {}",
        hotkey_config.enabled,
        hotkey_config.shortcut
    );

    app.global_shortcut()
        .unregister_all()
        .map_err(|e| format!("Failed to unregister shortcuts: {}", e))?;

    if !hotkey_config.enabled {
        log::info!("[Hotkey] Disabled, skipping registration");
        return Ok(());
    }

    let shortcut = parse_hotkey(&hotkey_config.shortcut)?;

    // Wayland has no global-hotkey protocol: `register` cannot succeed there.
    // Bind the compositor key instead — the control server's POST /speak is
    // the same entry point the hotkey handler drives. X11 sessions use the
    // regular plugin path.
    #[cfg(target_os = "linux")]
    if std::env::var("WAYLAND_DISPLAY").is_ok() {
        log::info!(
            "[Hotkey] Wayland session: compositor binds the key instead. \
             Hyprland example: bind = {}, exec, wl-paste -n | jq -Rs '{{text: .}}' | \
             curl -s -X POST -H 'Content-Type: application/json' --data-binary @- \
             http://127.0.0.1:43117/speak",
            hotkey_config.shortcut
        );
        return Ok(());
    }

    app.global_shortcut().register(shortcut).map_err(|e| {
        format!(
            "Failed to register shortcut '{}': {}",
            hotkey_config.shortcut, e
        )
    })?;

    log::info!(
        "[Hotkey] Successfully registered: {}",
        hotkey_config.shortcut
    );
    Ok(())
}

/// Parse a configured shortcut such as "Win+Shift+A" with the plugin's own
/// parser. Spellings the plugin rejects are mapped first (see `plugin_token`).
pub(crate) fn parse_hotkey(hotkey: &str) -> Result<Shortcut, String> {
    let normalized = hotkey
        .split('+')
        .map(|token| plugin_token(token.trim()))
        .collect::<Vec<_>>()
        .join("+");
    normalized
        .parse::<Shortcut>()
        .map_err(|error| format!("Unsupported hotkey '{hotkey}': {error}"))
}

/// Config spellings the plugin's parser rejects, mapped to ones it accepts.
/// The plugin already ignores case and accepts Ctrl, Alt, Shift, Super, and Cmd.
fn plugin_token(token: &str) -> &str {
    match token.to_ascii_lowercase().as_str() {
        "win" | "meta" => "Super",
        "del" => "Delete",
        "return" => "Enter",
        _ => token,
    }
}

#[cfg(test)]
mod tests {
    use super::parse_hotkey;
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};

    #[test]
    fn configured_shortcuts_parse_or_fail_as_listed() {
        for shortcut in [
            "Win+Shift+A",
            "Meta+A",
            "Win+A",
            "Ctrl+Shift+A",
            "Control+Alt+F12",
            "Ctrl+Del",
            "Ctrl+Return",
            "Alt+Esc",
            "Ctrl+ArrowUp",
        ] {
            assert!(parse_hotkey(shortcut).is_ok(), "{shortcut} should parse");
        }
        for shortcut in ["Ctrl+Shift+Foo", "Ctrl+A+B", "", "Ctrl+"] {
            assert!(parse_hotkey(shortcut).is_err(), "{shortcut} should fail");
        }
    }

    #[test]
    fn win_and_meta_map_to_super() {
        assert_eq!(
            parse_hotkey("Win+Shift+A").unwrap(),
            Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyA)
        );
        assert_eq!(
            parse_hotkey("Meta+A").unwrap(),
            Shortcut::new(Some(Modifiers::SUPER), Code::KeyA)
        );
    }

    #[test]
    fn every_key_the_old_grammar_accepted_still_parses() {
        let named = [
            "space",
            "enter",
            "return",
            "tab",
            "escape",
            "esc",
            "backspace",
            "delete",
            "del",
            "up",
            "arrowup",
            "down",
            "arrowdown",
            "left",
            "arrowleft",
            "right",
            "arrowright",
        ];
        let function_keys = (1..=12).map(|n| format!("F{n}"));
        let letters_and_digits = ('A'..='Z').chain('0'..='9').map(|c| c.to_string());
        for key in named
            .iter()
            .map(|key| key.to_string())
            .chain(function_keys)
            .chain(letters_and_digits)
        {
            let shortcut = format!("Ctrl+{key}");
            assert!(parse_hotkey(&shortcut).is_ok(), "{shortcut} should parse");
        }
    }
}
