// The shortcut plugin appends a Rust debug dump of the shortcut to its error, such as
// "HotKey { mods: Modifiers(CONTROL | SHIFT), key: KeyG, id: 34078745 }". Settings shows the
// shortcut and the reason, so the dump is removed. Any other message is returned unchanged.
const HOTKEY_DEBUG_DUMP = /:?\s*HotKey \{[^{}]*\}/g;

export function friendlyHotkeyError(message: string): string {
  return message.replace(HOTKEY_DEBUG_DUMP, "");
}
