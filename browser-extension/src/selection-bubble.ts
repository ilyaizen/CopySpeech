// A floating "Read aloud" pill over a non-collapsed page selection. It is a
// second way into the same capture path: a click sends read-bubble, and the
// worker captures the live selection in the clicked frame.

const EDITABLE = 'input,textarea,select,[contenteditable]:not([contenteditable="false"])';
const PILL_HEIGHT = 30;
const PILL_WIDTH = 124;
const GAP = 8;
const EDGE = 4;

/** Pointer-only by design: keyboard users keep Alt+Shift+T and the context menu. */
export function selectionBubble(read: () => void) {
  let enabled = false;
  // Hidden while a drag selects text, so the pill does not chase the pointer.
  let dragging = false;
  let host: HTMLElement | null = null;

  function hide() {
    host?.remove();
    host = null;
  }

  /** The selection's bounding box, or null when nothing readable is selected. */
  function selectionRect(): DOMRect | null {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount !== 1 || selection.isCollapsed) return null;
    if (selection.toString().trim() === "") return null;
    if (document.activeElement?.matches(EDITABLE)) return null;
    const rect = selection.getRangeAt(0).getBoundingClientRect();
    return rect.width === 0 && rect.height === 0 ? null : rect;
  }

  function create() {
    host = document.createElement("aside");
    const shadow = host.attachShadow({ mode: "open" });
    const css = document.createElement("style");
    css.textContent = [
      ":host{all:initial;position:fixed;z-index:2147483647;left:0;top:0}",
      `button{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;height:${PILL_HEIGHT}px;padding:0 12px 0 10px;border:none;border-radius:15px;background:#1672de;color:#fff;box-shadow:0 2px 8px #17223233;font:600 13px system-ui,sans-serif;cursor:pointer}`,
      "button:hover{background:#1264c4}",
      "button:focus-visible{outline:3px solid #1672de;outline-offset:2px}",
      "svg{width:12px;height:12px;fill:currentColor;pointer-events:none}"
    ].join("");
    const button = document.createElement("button");
    button.type = "button";
    button.title = "Read aloud with CopySpeech";
    button.setAttribute("aria-label", "Read aloud with CopySpeech");
    // Keep the page selection alive through the click: a mousedown that
    // reaches the default action collapses it before the read captures it.
    button.onpointerdown = (event) => event.preventDefault();
    button.onmousedown = (event) => event.preventDefault();
    button.onclick = () => {
      hide();
      read();
    };
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 16 16");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("focusable", "false");
    const play = document.createElementNS("http://www.w3.org/2000/svg", "path");
    play.setAttribute("d", "M4.5 2.8 13 8l-8.5 5.2Z");
    icon.append(play);
    const text = document.createElement("span");
    text.textContent = "Read aloud";
    button.append(icon, text);
    shadow.append(css, button);
    document.documentElement.append(host);
  }

  /** Place the pill above the selection, or below it when there is no room above. */
  function place(rect: DOMRect) {
    if (host === null) return;
    const left = Math.max(EDGE, Math.min(rect.left, innerWidth - PILL_WIDTH - EDGE));
    let top = rect.top - PILL_HEIGHT - GAP;
    if (top < EDGE) top = rect.bottom + GAP;
    top = Math.max(EDGE, Math.min(top, innerHeight - PILL_HEIGHT - EDGE));
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;
  }

  function refresh() {
    const rect = dragging ? null : selectionRect();
    if (!enabled || rect === null) {
      hide();
      return;
    }
    if (host === null) create();
    place(rect);
  }

  function onPointerDown(event: PointerEvent) {
    if (host !== null && event.composedPath().includes(host)) return;
    dragging = true;
    hide();
  }

  function onPointerUp(event: PointerEvent) {
    if (host !== null && event.composedPath().includes(host)) return;
    dragging = false;
    refresh();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") hide();
  }

  // Typed registrations keep each handler's event type exact: no EventListener
  // cast, and the capture flags stay next to their own event.
  return {
    setEnabled(value: boolean) {
      if (enabled === value) return;
      enabled = value;
      if (value) {
        document.addEventListener("selectionchange", refresh, false);
        document.addEventListener("pointerdown", onPointerDown, true);
        window.addEventListener("pointerup", onPointerUp, true);
        window.addEventListener("pointercancel", onPointerUp, true);
        document.addEventListener("keydown", onKeyDown, false);
        window.addEventListener("scroll", refresh, true);
        window.addEventListener("resize", refresh, false);
        window.addEventListener("pagehide", hide, false);
      } else {
        document.removeEventListener("selectionchange", refresh, false);
        document.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("pointerup", onPointerUp, true);
        window.removeEventListener("pointercancel", onPointerUp, true);
        document.removeEventListener("keydown", onKeyDown, false);
        window.removeEventListener("scroll", refresh, true);
        window.removeEventListener("resize", refresh, false);
        window.removeEventListener("pagehide", hide, false);
        dragging = false;
        hide();
      }
    }
  };
}
