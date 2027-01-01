// @vitest-environment jsdom

import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { setLocale, waitForI18nReady } from "#lib/i18n";
import HotkeyCapture from "../hotkey-capture.svelte";

beforeAll(async () => {
  await waitForI18nReady();
  setLocale("en");
});

afterEach(() => {
  cleanup();
});

function recordKey(init: KeyboardEventInit): string[] {
  const onchange = vi.fn();
  const { getByRole } = render(HotkeyCapture, {
    props: { value: "", onchange, onclear: vi.fn() }
  });
  const button = getByRole("button", { name: "Set global hotkey" });
  void fireEvent.click(button);
  void fireEvent.keyDown(button, init);
  return onchange.mock.calls.map(([value]) => String(value));
}

describe("hotkey-capture stores the key by position", () => {
  it("stores Shift+1 as the digit, not the symbol it types", () => {
    expect(recordKey({ key: "!", code: "Digit1", ctrlKey: true, shiftKey: true })).toEqual([
      "Ctrl+Shift+1"
    ]);
  });

  it("stores Shift+comma as the comma key", () => {
    expect(recordKey({ key: "<", code: "Comma", ctrlKey: true, shiftKey: true })).toEqual([
      "Ctrl+Shift+,"
    ]);
  });

  it("stores the Latin letter of the key position on a Hebrew layout", () => {
    expect(recordKey({ key: "ש", code: "KeyA", ctrlKey: true, shiftKey: true })).toEqual([
      "Ctrl+Shift+A"
    ]);
  });

  it("still stores a typed Latin letter as typed", () => {
    expect(recordKey({ key: "a", code: "KeyA", ctrlKey: true, shiftKey: false })).toEqual([
      "Ctrl+A"
    ]);
  });

  it("ignores a key the browser cannot identify and stays in capture mode", () => {
    const onchange = vi.fn();
    const { getByRole } = render(HotkeyCapture, {
      props: { value: "", onchange, onclear: vi.fn() }
    });
    const button = getByRole("button", { name: "Set global hotkey" });
    void fireEvent.click(button);
    void fireEvent.keyDown(button, { key: "Unidentified", code: "Unidentified", metaKey: true });
    expect(onchange).not.toHaveBeenCalled();
    expect(button.textContent).toContain("...");
  });
});

describe("hotkey-capture shows the chips left to right", () => {
  it("forces the key group to ltr, so RTL pages do not reverse Ctrl and the key", () => {
    const { container } = render(HotkeyCapture, {
      props: { value: "Ctrl+↑", onchange: vi.fn(), onclear: vi.fn() }
    });
    const group = container.querySelector('[data-slot="kbd-group"]');
    expect(group?.getAttribute("dir")).toBe("ltr");
  });
});
