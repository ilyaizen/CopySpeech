import { describe, expect, it } from "vite-plus/test";
import {
  buildBindingSnippet,
  copiedHoldMs,
  HOTKEY_COMMAND,
  hyprlandBinding,
  hyprlandKeyName
} from "../hotkey-binding";

describe("copiedHoldMs", () => {
  it("holds Copied for at least 2.5 s by default", () => {
    expect(copiedHoldMs(1500)).toBe(2500);
  });

  it("holds Copied longer than any configured double-copy window", () => {
    expect(copiedHoldMs(10000)).toBeGreaterThan(10000);
    expect(copiedHoldMs(100)).toBeGreaterThan(100);
  });
});

describe("hyprlandKeyName", () => {
  it("names letters, digits and function keys as Hyprland reads them", () => {
    expect(hyprlandKeyName("a")).toBe("A");
    expect(hyprlandKeyName("A")).toBe("A");
    expect(hyprlandKeyName("7")).toBe("7");
    expect(hyprlandKeyName("F1")).toBe("F1");
    expect(hyprlandKeyName("F12")).toBe("F12");
    expect(hyprlandKeyName("F24")).toBe("F24");
  });

  it("maps the names hotkey-capture writes to xkb keysym names", () => {
    expect(hyprlandKeyName("↑")).toBe("Up");
    expect(hyprlandKeyName("↓")).toBe("Down");
    expect(hyprlandKeyName("←")).toBe("Left");
    expect(hyprlandKeyName("→")).toBe("Right");
    expect(hyprlandKeyName("Space")).toBe("space");
    expect(hyprlandKeyName("Enter")).toBe("Return");
    expect(hyprlandKeyName("Tab")).toBe("Tab");
    expect(hyprlandKeyName("Esc")).toBe("Escape");
    expect(hyprlandKeyName("Del")).toBe("Delete");
    expect(hyprlandKeyName("PageUp")).toBe("Page_Up");
    expect(hyprlandKeyName("PageDown")).toBe("Page_Down");
    expect(hyprlandKeyName("Home")).toBe("Home");
    expect(hyprlandKeyName("End")).toBe("End");
    expect(hyprlandKeyName("Insert")).toBe("Insert");
  });

  it("maps the punctuation the capture stores to xkb keysym names", () => {
    expect(hyprlandKeyName(",")).toBe("comma");
    expect(hyprlandKeyName(".")).toBe("period");
    expect(hyprlandKeyName("/")).toBe("slash");
    expect(hyprlandKeyName(";")).toBe("semicolon");
    expect(hyprlandKeyName("'")).toBe("apostrophe");
    expect(hyprlandKeyName("[")).toBe("bracketleft");
    expect(hyprlandKeyName("]")).toBe("bracketright");
    expect(hyprlandKeyName("\\")).toBe("backslash");
    expect(hyprlandKeyName("-")).toBe("minus");
    expect(hyprlandKeyName("=")).toBe("equal");
    expect(hyprlandKeyName("`")).toBe("grave");
  });

  it("returns null for keys with no plain name", () => {
    expect(hyprlandKeyName("!")).toBeNull();
    expect(hyprlandKeyName("<")).toBeNull();
    expect(hyprlandKeyName("é")).toBeNull();
    expect(hyprlandKeyName("F25")).toBeNull();
    expect(hyprlandKeyName("F0")).toBeNull();
    expect(hyprlandKeyName("Shift")).toBeNull();
    expect(hyprlandKeyName("")).toBeNull();
    expect(hyprlandKeyName("constructor")).toBeNull();
  });
});

describe("hyprlandBinding", () => {
  it("turns saved shortcut text into modifiers and a key", () => {
    expect(hyprlandBinding("Win+Shift+A")).toEqual({ modifiers: ["SUPER", "SHIFT"], key: "A" });
    expect(hyprlandBinding("Ctrl+Alt+F12")).toEqual({ modifiers: ["CTRL", "ALT"], key: "F12" });
    expect(hyprlandBinding("Ctrl+ArrowUp")).toEqual({ modifiers: ["CTRL"], key: "Up" });
    expect(hyprlandBinding("Ctrl+Del")).toEqual({ modifiers: ["CTRL"], key: "Delete" });
    expect(hyprlandBinding("Meta+A")).toEqual({ modifiers: ["SUPER"], key: "A" });
    expect(hyprlandBinding("F5")).toEqual({ modifiers: [], key: "F5" });
  });

  it("returns null when there is no key or a modifier Hyprland does not know", () => {
    expect(hyprlandBinding("")).toBeNull();
    expect(hyprlandBinding("Ctrl+")).toBeNull();
    expect(hyprlandBinding("Ctrl+Shift")).toBeNull();
    expect(hyprlandBinding("Ctrl+Shift+Foo")).toBeNull();
    expect(hyprlandBinding("Ctrl+A+B")).toBeNull();
  });

  it("keeps Shift with a digit, because Hyprland matches the unshifted key", () => {
    expect(hyprlandBinding("Ctrl+Shift+1")).toEqual({ modifiers: ["CTRL", "SHIFT"], key: "1" });
    expect(hyprlandBinding("Ctrl+1")).toEqual({ modifiers: ["CTRL"], key: "1" });
  });
});

describe("buildBindingSnippet", () => {
  const shortcut = "Win+Shift+A";

  it("writes an Omarchy o.rebind line, which unbinds the key before it binds it", () => {
    expect(buildBindingSnippet("omarchy", shortcut)).toBe(
      `o.rebind("SUPER + SHIFT + A", "CopySpeech: read clipboard", [[${HOTKEY_COMMAND}]])`
    );
  });

  it("writes hl.unbind then hl.bind for Hyprland Lua", () => {
    expect(buildBindingSnippet("hyprland-lua", shortcut)).toBe(
      [
        `hl.unbind("SUPER + SHIFT + A")`,
        `hl.bind("SUPER + SHIFT + A", hl.dsp.exec_cmd([[${HOTKEY_COMMAND}]]))`
      ].join("\n")
    );
  });

  it("writes unbind then bind in hyprlang, with space-separated modifiers", () => {
    expect(buildBindingSnippet("hyprland-conf", shortcut)).toBe(
      [`unbind = SUPER SHIFT, A`, `bind = SUPER SHIFT, A, exec, ${HOTKEY_COMMAND}`].join("\n")
    );
    expect(buildBindingSnippet("hyprland-conf", "F5")).toBe(
      [`unbind = , F5`, `bind = , F5, exec, ${HOTKEY_COMMAND}`].join("\n")
    );
  });

  it("binds a punctuation key by its keysym name", () => {
    expect(buildBindingSnippet("hyprland-lua", "Ctrl+Shift+,")).toBe(
      [
        `hl.unbind("CTRL + SHIFT + comma")`,
        `hl.bind("CTRL + SHIFT + comma", hl.dsp.exec_cmd([[${HOTKEY_COMMAND}]]))`
      ].join("\n")
    );
  });

  it("wraps the command in sh -c for other desktops, whatever the key", () => {
    expect(buildBindingSnippet("other", shortcut)).toBe(`sh -c "${HOTKEY_COMMAND}"`);
    expect(buildBindingSnippet("other", "Ctrl+Shift+!")).toBe(`sh -c "${HOTKEY_COMMAND}"`);
    expect(buildBindingSnippet("other", "")).toBe(`sh -c "${HOTKEY_COMMAND}"`);
  });

  it("shows no snippet for a file target whose key Hyprland cannot name", () => {
    for (const target of ["omarchy", "hyprland-lua", "hyprland-conf"] as const) {
      expect(buildBindingSnippet(target, "Ctrl+Shift+!")).toBeNull();
      expect(buildBindingSnippet(target, "Ctrl+")).toBeNull();
    }
  });

  it("sends the clipboard to the control server on the default port", () => {
    expect(HOTKEY_COMMAND).toContain("wl-paste -n | jq -Rs '{text: .}'");
    expect(HOTKEY_COMMAND).toContain("curl -s -X POST");
    expect(HOTKEY_COMMAND).toContain("http://127.0.0.1:43117/speak");
  });
});
