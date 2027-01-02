import type { ThemePreference } from "./settings";

export type ResolvedTheme = "light" | "dark";

/** The theme to paint: an explicit light or dark choice wins; "system" follows the device. */
export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === "light") return "light";
  if (preference === "dark") return "dark";
  return prefersDark ? "dark" : "light";
}

/** The part of the document that theme changes touch. */
export type ThemeTarget = Pick<Document, "documentElement">;

export function systemPrefersDark(): boolean {
  return globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

/**
 * Sets the resolved theme on the root element: `data-theme` selects the CSS tokens,
 * and `color-scheme` tells the browser which native controls and scrollbars to draw.
 */
export function applyTheme(
  doc: ThemeTarget,
  preference: ThemePreference,
  prefersDark: boolean = systemPrefersDark()
): ResolvedTheme {
  const resolved = resolveTheme(preference, prefersDark);
  const root = doc.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
  return resolved;
}
