import { describe, expect, it } from "vite-plus/test";
import { friendlyHotkeyError } from "../hotkey-error";

describe("friendlyHotkeyError", () => {
  it("drops the Rust debug dump and keeps the shortcut and the reason", () => {
    expect(
      friendlyHotkeyError(
        "Failed to register shortcut 'Ctrl+Shift+G': HotKey already registered: HotKey { mods: Modifiers(CONTROL | SHIFT), key: KeyG, id: 34078745 }"
      )
    ).toBe("Failed to register shortcut 'Ctrl+Shift+G': HotKey already registered");
  });

  it("passes a message without the debug dump through unchanged", () => {
    const message = "Failed to register shortcut 'Win+Shift+A': taken by another app";
    expect(friendlyHotkeyError(message)).toBe(message);
  });

  it("leaves the word HotKey alone when no struct follows it", () => {
    const message = "Failed to register shortcut 'Ctrl+G': HotKey already registered";
    expect(friendlyHotkeyError(message)).toBe(message);
  });
});
