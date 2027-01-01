// Global hotkey: parse the configured shortcut, register it, and speak the
// clipboard when it fires.

use std::sync::Mutex;

use serde::Serialize;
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
    // The compositor binds the key to POST /speak instead, and Settings shows
    // the line to add (see `binding_target`). X11 sessions use the regular
    // plugin path.
    if is_wayland_session() {
        log::info!(
            "[Hotkey] Wayland session: the compositor must bind {} to POST /speak. \
             Settings > Global Hotkey shows the line to add.",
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

/// True on a Wayland session. `try_register` and the binding hint both ask
/// this one function, so they cannot disagree about which path runs.
pub(crate) fn is_wayland_session() -> bool {
    cfg!(target_os = "linux") && std::env::var("WAYLAND_DISPLAY").is_ok()
}

/// Which compositor config file a Wayland session binds the key in. Settings
/// turns this into the line to add. Serialized as the names the frontend uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum BindingTarget {
    /// Omarchy's Lua config, `~/.config/hypr/bindings.lua`.
    Omarchy,
    /// Hyprland's Lua config, `~/.config/hypr/hyprland.lua`.
    HyprlandLua,
    /// Hyprland's hyprlang config, `~/.config/hypr/hyprland.conf`.
    HyprlandConf,
    /// Any other Wayland desktop: a custom keyboard shortcut runs the command.
    Other,
}

/// What `binding_target` needs to know about the session.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SessionFacts {
    pub wayland: bool,
    pub hyprland: bool,
    pub lua_config: bool,
    pub omarchy: bool,
}

/// The binding target for a session, or `None` when CopySpeech registers the
/// shortcut itself (not Wayland, so X11, Windows and macOS).
pub fn binding_target(facts: SessionFacts) -> Option<BindingTarget> {
    if !facts.wayland {
        return None;
    }
    if !facts.hyprland {
        return Some(BindingTarget::Other);
    }
    Some(match (facts.lua_config, facts.omarchy) {
        (true, true) => BindingTarget::Omarchy,
        (true, false) => BindingTarget::HyprlandLua,
        (false, _) => BindingTarget::HyprlandConf,
    })
}

/// Reads the session from the environment and the config directory.
pub(crate) fn session_facts() -> SessionFacts {
    let hyprland = std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE").is_some()
        || std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|desktops| {
            desktops
                .split(':')
                .any(|desktop| desktop.eq_ignore_ascii_case("Hyprland"))
        });
    // Same lookup as Omarchy's own bootstrap: OMARCHY_PATH, then /usr/share/omarchy.
    let omarchy_root = std::env::var_os("OMARCHY_PATH")
        .filter(|path| !path.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("/usr/share/omarchy"));
    let hypr_dir = dirs::config_dir().map(|dir| dir.join("hypr"));
    SessionFacts {
        wayland: is_wayland_session(),
        hyprland,
        lua_config: hypr_dir
            .as_ref()
            .is_some_and(|dir| dir.join("hyprland.lua").is_file()),
        omarchy: omarchy_root.join("default/hypr/helpers.lua").is_file(),
    }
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
        // Arrow glyphs, as the hotkey capture stores them.
        "↑" => "Up",
        "↓" => "Down",
        "←" => "Left",
        "→" => "Right",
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
            // Names the capture stores for Shift+digit and punctuation by key position.
            "Ctrl+Shift+1",
            "Ctrl+,",
            "Win+Shift+,",
            "Ctrl+.",
            "Ctrl+/",
            "Ctrl+;",
            "Ctrl+'",
            "Ctrl+[",
            "Ctrl+]",
            "Ctrl+\\",
            "Ctrl+-",
            "Ctrl+=",
            "Ctrl+`",
        ] {
            assert!(parse_hotkey(shortcut).is_ok(), "{shortcut} should parse");
        }
        // The symbols Shift produced before the capture stored key positions.
        for shortcut in [
            "Ctrl+Shift+Foo",
            "Ctrl+A+B",
            "",
            "Ctrl+",
            "Ctrl+!",
            "Ctrl+<",
        ] {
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
    fn every_name_the_capture_stores_parses() {
        // The names hotkey-capture.svelte can store: its formatKey output, the key
        // names captureKeyName passes through, digits, letters and punctuation.
        let mut names: Vec<String> = [
            "↑", "↓", "←", "→", "Space", "Enter", "Tab", "Esc", "Del", "PageUp", "PageDown",
            "Home", "End", "Insert",
        ]
        .map(String::from)
        .into();
        names.extend((1..=24).map(|n| format!("F{n}")));
        names.extend(('0'..='9').chain('A'..='Z').map(String::from));
        names.extend(["`", ",", ".", "/", ";", "'", "[", "]", "\\", "-", "="].map(String::from));
        for name in &names {
            assert!(
                parse_hotkey(&format!("Ctrl+{name}")).is_ok(),
                "Ctrl+{name} should parse"
            );
            assert!(
                parse_hotkey(&format!("Ctrl+Shift+{name}")).is_ok(),
                "Ctrl+Shift+{name} should parse"
            );
        }
        assert!(parse_hotkey("Ctrl+↑").is_ok());
        assert_eq!(
            parse_hotkey("Ctrl+↑").unwrap(),
            parse_hotkey("Ctrl+ArrowUp").unwrap()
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

#[cfg(test)]
mod binding_target_tests {
    use super::{binding_target, BindingTarget, SessionFacts};

    fn facts(wayland: bool, hyprland: bool, lua_config: bool, omarchy: bool) -> SessionFacts {
        SessionFacts {
            wayland,
            hyprland,
            lua_config,
            omarchy,
        }
    }

    #[test]
    fn no_binding_hint_outside_wayland() {
        assert_eq!(binding_target(facts(false, true, true, true)), None);
        assert_eq!(binding_target(facts(false, false, false, false)), None);
    }

    #[test]
    fn omarchy_needs_its_install_and_the_lua_config() {
        assert_eq!(
            binding_target(facts(true, true, true, true)),
            Some(BindingTarget::Omarchy)
        );
        assert_eq!(
            binding_target(facts(true, true, true, false)),
            Some(BindingTarget::HyprlandLua)
        );
        assert_eq!(
            binding_target(facts(true, true, false, true)),
            Some(BindingTarget::HyprlandConf)
        );
    }

    #[test]
    fn hyprland_without_lua_uses_conf_and_other_desktops_use_other() {
        assert_eq!(
            binding_target(facts(true, true, false, false)),
            Some(BindingTarget::HyprlandConf)
        );
        assert_eq!(
            binding_target(facts(true, false, true, true)),
            Some(BindingTarget::Other)
        );
    }

    #[test]
    fn target_names_are_the_ones_the_frontend_switches_on() {
        let name = |target: BindingTarget| serde_json::to_string(&target).unwrap();
        assert_eq!(name(BindingTarget::Omarchy), "\"omarchy\"");
        assert_eq!(name(BindingTarget::HyprlandLua), "\"hyprland-lua\"");
        assert_eq!(name(BindingTarget::HyprlandConf), "\"hyprland-conf\"");
        assert_eq!(name(BindingTarget::Other), "\"other\"");
    }
}
