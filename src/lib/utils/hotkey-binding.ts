// On Wayland CopySpeech cannot register the global shortcut itself, so the compositor has to
// bind a key to the command that POSTs the clipboard to the control server. This turns the
// shortcut shown in Settings into the line that does that, for each compositor config format.

export type BindingTarget = "omarchy" | "hyprland-lua" | "hyprland-conf" | "other";

/** Reads the clipboard and posts it to `POST /speak`, the same entry point as the hotkey. */
export const HOTKEY_COMMAND =
  "wl-paste -n | jq -Rs '{text: .}' | curl -s -X POST -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:43117/speak";

/**
 * How long the Copied state stays on the button, in ms. It lasts longer than the double-copy
 * window, so a second click cannot land inside that window and make CopySpeech read the copy aloud.
 */
export function copiedHoldMs(doubleCopyWindowMs: number): number {
  return Math.max(2500, doubleCopyWindowMs + 1000);
}

/** Omarchy shows this as the binding's description in its keybinding list. */
export const OMARCHY_BINDING_DESCRIPTION = "CopySpeech: read clipboard";

/** The file a snippet belongs in, for the targets that have one. */
export const BINDING_FILES = {
  omarchy: "~/.config/hypr/bindings.lua",
  "hyprland-lua": "~/.config/hypr/hyprland.lua",
  "hyprland-conf": "~/.config/hypr/hyprland.conf"
} satisfies Record<Exclude<BindingTarget, "other">, string>;

// Modifier names as the capture writes them (Ctrl, Alt, Shift, Win), plus the spellings the
// shortcut parser accepts in a saved config. Keys are lower case.
const MODIFIERS = new Map<string, string>([
  ["ctrl", "CTRL"],
  ["control", "CTRL"],
  ["alt", "ALT"],
  ["shift", "SHIFT"],
  ["win", "SUPER"],
  ["meta", "SUPER"],
  ["super", "SUPER"],
  ["cmd", "SUPER"]
]);

// Non-character keys as the capture writes them (hotkey-capture.svelte formatKey, plus
// PageUp and PageDown, which it leaves as-is) and as a saved config may spell them.
// Values are xkb keysym names, which Hyprland reads.
const NAMED_KEYS = new Map<string, string>([
  ["↑", "Up"],
  ["↓", "Down"],
  ["←", "Left"],
  ["→", "Right"],
  ["ArrowUp", "Up"],
  ["ArrowDown", "Down"],
  ["ArrowLeft", "Left"],
  ["ArrowRight", "Right"],
  ["Up", "Up"],
  ["Down", "Down"],
  ["Left", "Left"],
  ["Right", "Right"],
  ["Space", "space"],
  ["Enter", "Return"],
  ["Return", "Return"],
  ["Tab", "Tab"],
  ["Escape", "Escape"],
  ["Esc", "Escape"],
  ["Backspace", "BackSpace"],
  ["Delete", "Delete"],
  ["Del", "Delete"],
  ["Home", "Home"],
  ["End", "End"],
  ["PageUp", "Page_Up"],
  ["PageDown", "Page_Down"],
  ["Insert", "Insert"]
]);

// Punctuation as the capture stores it (the unshifted US character, from the key's position),
// with the xkb keysym name Hyprland reads for the same key.
const PUNCTUATION_KEYSYMS = new Map<string, string>([
  [",", "comma"],
  [".", "period"],
  ["/", "slash"],
  [";", "semicolon"],
  ["'", "apostrophe"],
  ["[", "bracketleft"],
  ["]", "bracketright"],
  ["\\", "backslash"],
  ["-", "minus"],
  ["=", "equal"],
  ["`", "grave"]
]);

const FUNCTION_KEY = /^F([1-9]|1\d|2[0-4])$/;

/**
 * The xkb keysym name for a captured key, or null when Hyprland has no plain name for it
 * (a symbol such as "!" or "<", which the capture no longer stores).
 */
export function hyprlandKeyName(key: string): string | null {
  if (/^[A-Za-z]$/.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key)) return key;
  if (FUNCTION_KEY.test(key)) return key;
  return PUNCTUATION_KEYSYMS.get(key) ?? NAMED_KEYS.get(key) ?? null;
}

export interface HyprlandBinding {
  /** Modifier names in Hyprland's spelling (CTRL, ALT, SHIFT, SUPER), in shortcut order. */
  modifiers: string[];
  /** The keysym name, for example "A", "F12", "Delete" or "Up". */
  key: string;
}

/** Splits a shortcut such as "Win+Shift+A" into Hyprland terms. Null when it cannot be bound. */
export function hyprlandBinding(shortcut: string): HyprlandBinding | null {
  const tokens = shortcut.split("+").map((token) => token.trim());
  const keyToken = tokens.pop() ?? "";
  const key = hyprlandKeyName(keyToken);
  if (key === null) return null;

  const modifiers: string[] = [];
  for (const token of tokens) {
    const name = MODIFIERS.get(token.toLowerCase());
    if (name === undefined) return null;
    if (!modifiers.includes(name)) modifiers.push(name);
  }
  return { modifiers, key };
}

// The command sits inside sh -c "...", so escape what a double-quoted shell string reads.
function escapeForDoubleQuotes(text: string): string {
  return text.replace(/[\\"$`]/g, (char) => `\\${char}`);
}

/**
 * The lines to add for `target`, built from the shortcut as it stands in the form. Each file
 * target unbinds the key first, so the new bind replaces whatever the key does now (Omarchy
 * binds Win+Shift+A to ChatGPT by default). Null when a file target's shortcut has no key
 * Hyprland can name. The desktop target does not depend on the key, so it always has a command.
 */
export function buildBindingSnippet(target: BindingTarget, shortcut: string): string | null {
  if (target === "other") {
    return `sh -c "${escapeForDoubleQuotes(HOTKEY_COMMAND)}"`;
  }

  const binding = hyprlandBinding(shortcut);
  if (binding === null) return null;

  const keys = [...binding.modifiers, binding.key].join(" + ");
  switch (target) {
    case "omarchy":
      return `o.rebind("${keys}", "${OMARCHY_BINDING_DESCRIPTION}", [[${HOTKEY_COMMAND}]])`;
    case "hyprland-lua":
      return [
        `hl.unbind("${keys}")`,
        `hl.bind("${keys}", hl.dsp.exec_cmd([[${HOTKEY_COMMAND}]]))`
      ].join("\n");
    case "hyprland-conf": {
      const modifiers = binding.modifiers.join(" ");
      return [
        `unbind = ${modifiers}, ${binding.key}`,
        `bind = ${modifiers}, ${binding.key}, exec, ${HOTKEY_COMMAND}`
      ].join("\n");
    }
  }
}
