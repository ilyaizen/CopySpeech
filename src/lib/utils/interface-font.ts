export const INTERFACE_MONO_CLASS = "interface-mono";

/** Applies the saved interface font. Runs on load and Save, never on draft edits. */
export function applyInterfaceFont(enabled: boolean): void {
  document.documentElement.classList.toggle(INTERFACE_MONO_CLASS, enabled);
}
