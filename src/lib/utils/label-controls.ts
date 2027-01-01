// Names form controls inside a settings row after the row's visible label.
// Controls that already carry aria-label or aria-labelledby keep their name.
// A MutationObserver covers controls rendered later behind {#if} blocks.
const CONTROL_SELECTOR =
  "select, input:not([type='hidden']), textarea, button[role='switch'], [role='slider']";

// Use as {@attach (node) => labelControls(node, labelId)}; the returned function is the cleanup.
export function labelControls(node: HTMLElement, labelId: string): () => void {
  function apply() {
    for (const control of node.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)) {
      if (control.hasAttribute("aria-label") || control.hasAttribute("aria-labelledby")) continue;
      control.setAttribute("aria-labelledby", labelId);
    }
  }

  apply();
  const observer = new MutationObserver(apply);
  observer.observe(node, { childList: true, subtree: true });

  return () => observer.disconnect();
}
