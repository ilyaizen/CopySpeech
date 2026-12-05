// Hotkey configuration: single global shortcut to trigger speech from clipboard.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HotkeyConfig {
    pub enabled: bool,
    pub shortcut: String,
}

impl Default for HotkeyConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            shortcut: "Win+Shift+A".to_string(),
        }
    }
}

impl HotkeyConfig {
    pub fn validate(&self) -> Result<(), String> {
        if !self.enabled {
            return Ok(());
        }

        if self.shortcut.trim().is_empty() {
            return Err("Hotkey shortcut cannot be empty when enabled".to_string());
        }

        let shortcut = crate::hotkey::parse_hotkey(&self.shortcut)?;
        if shortcut.mods.is_empty() {
            return Err(
                "Hotkey must include at least one modifier (Ctrl, Alt, Shift, or Win)".to_string(),
            );
        }

        Ok(())
    }
}
