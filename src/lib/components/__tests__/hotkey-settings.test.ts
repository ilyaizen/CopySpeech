// @vitest-environment jsdom

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { setLocale, waitForI18nReady } from "#lib/i18n";
import { testConfig } from "#lib/test-fixtures/app-config";
import type { AppConfig } from "#lib/types";
import HotkeySettings from "../settings/hotkey-settings.svelte";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("#lib/services/tauri", () => ({ isTauri: true, invoke: invokeMock }));

beforeAll(async () => {
  await waitForI18nReady();
  setLocale("en");
});

let target: string | null;

beforeEach(() => {
  target = "hyprland-lua";
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === "get_hotkey_binding_target") return target;
    if (cmd === "copy_companion_text") return undefined;
    throw new Error(`unexpected command ${cmd}`);
  });
});

afterEach(() => {
  cleanup();
});

function config(enabled: boolean, shortcut: string): AppConfig {
  const next = testConfig();
  next.hotkey = { enabled, shortcut };
  return next;
}

describe("hotkey-settings binding line", () => {
  it("shows the Hyprland Lua line, in the file it belongs to, for the saved shortcut", async () => {
    const { container } = render(HotkeySettings, {
      props: { localConfig: config(true, "Win+Shift+A"), errors: {} }
    });

    await waitFor(() => expect(container.textContent).toContain("hl.bind"));
    expect(container.textContent).toContain('hl.bind("SUPER + SHIFT + A", hl.dsp.exec_cmd([[');
    expect(container.textContent).toContain("~/.config/hypr/hyprland.lua");
    expect(container.textContent).toContain("wl-paste -n | jq -Rs");
    expect(container.textContent).toContain("wl-clipboard, jq and curl");
  });

  it("follows the shortcut in the form before Save", async () => {
    const { container, rerender } = render(HotkeySettings, {
      props: { localConfig: config(true, "Win+Shift+A"), errors: {} }
    });
    await waitFor(() => expect(container.textContent).toContain("SUPER + SHIFT + A"));

    await rerender({ localConfig: config(true, "Ctrl+F12"), errors: {} });
    await waitFor(() => expect(container.textContent).toContain('"CTRL + F12"'));
    expect(container.textContent).not.toContain("SUPER + SHIFT + A");
  });

  it("writes the hyprlang line for hyprland.conf and the sh -c command for other desktops", async () => {
    target = "hyprland-conf";
    const conf = render(HotkeySettings, {
      props: { localConfig: config(true, "Ctrl+Alt+ArrowUp"), errors: {} }
    });
    await waitFor(() => expect(conf.container.textContent).toContain("bind = CTRL ALT, Up, exec,"));
    expect(conf.container.textContent).toContain("~/.config/hypr/hyprland.conf");
    conf.unmount();

    target = "other";
    const other = render(HotkeySettings, {
      props: { localConfig: config(true, "Ctrl+Alt+ArrowUp"), errors: {} }
    });
    await waitFor(() => expect(other.container.textContent).toContain('sh -c "wl-paste -n'));
    expect(other.container.textContent).toContain("desktop settings");
    expect(other.container.textContent).not.toContain("~/.config/hypr");
  });

  it("shows nothing outside Wayland, when the hotkey is off, or for a key Hyprland cannot bind", async () => {
    target = null;
    const notWayland = render(HotkeySettings, {
      props: { localConfig: config(true, "Win+Shift+A"), errors: {} }
    });
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("get_hotkey_binding_target"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(notWayland.container.textContent).not.toContain("wl-paste");
    notWayland.unmount();

    target = "omarchy";
    const disabled = render(HotkeySettings, {
      props: { localConfig: config(false, "Win+Shift+A"), errors: {} }
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(disabled.container.textContent).not.toContain("wl-paste");
    disabled.unmount();

    target = "hyprland-lua";
    const unmappable = render(HotkeySettings, {
      props: { localConfig: config(true, "Ctrl+Shift+!"), errors: {} }
    });
    await waitFor(() => expect(unmappable.container.textContent).toContain("Pick a letter"));
    expect(unmappable.container.textContent).not.toContain("wl-paste");
    expect(unmappable.container.textContent).not.toContain("hl.bind");
  });

  it("says the line replaces whatever the key does now, for file targets only", async () => {
    target = "omarchy";
    const file = render(HotkeySettings, {
      props: { localConfig: config(true, "Win+Shift+A"), errors: {} }
    });
    await waitFor(() => expect(file.container.textContent).toContain("o.rebind"));
    expect(file.container.textContent).toContain("This replaces whatever that key does now.");
    file.unmount();

    target = "other";
    const desktop = render(HotkeySettings, {
      props: { localConfig: config(true, "Ctrl+Shift+!"), errors: {} }
    });
    await waitFor(() => expect(desktop.container.textContent).toContain('sh -c "wl-paste -n'));
    expect(desktop.container.textContent).not.toContain(
      "This replaces whatever that key does now."
    );
  });

  it("shows the desktop command for a key Hyprland cannot name, because the key is set there", async () => {
    target = "other";
    const { container } = render(HotkeySettings, {
      props: { localConfig: config(true, "Ctrl+Shift+!"), errors: {} }
    });
    await waitFor(() => expect(container.textContent).toContain('sh -c "wl-paste -n'));
    expect(container.textContent).not.toContain("Pick a letter");
  });

  it("shows hl.unbind for the key before hl.bind for hyprland-lua", async () => {
    target = "hyprland-lua";
    const { container } = render(HotkeySettings, {
      props: { localConfig: config(true, "Win+Shift+A"), errors: {} }
    });
    await waitFor(() => expect(container.textContent).toContain('hl.unbind("SUPER + SHIFT + A")'));
  });

  it("copies the line and confirms with Copied", async () => {
    const { container, getByRole } = render(HotkeySettings, {
      props: { localConfig: config(true, "Win+Shift+A"), errors: {} }
    });
    await waitFor(() => expect(container.textContent).toContain("hl.bind"));

    await fireEvent.click(getByRole("button", { name: /Copy/ }));

    await waitFor(() => expect(container.textContent).toContain("Copied"));
    const copyCall = invokeMock.mock.calls.find(([cmd]) => cmd === "copy_companion_text");
    expect(copyCall?.[1]).toEqual({
      text: expect.stringContaining('hl.bind("SUPER + SHIFT + A", hl.dsp.exec_cmd([[wl-paste -n')
    });
  });

  it("ignores a second click while Copied shows, so two clicks do not make a double copy", async () => {
    const { container } = render(HotkeySettings, {
      props: { localConfig: config(true, "Win+Shift+A"), errors: {} }
    });
    await waitFor(() => expect(container.textContent).toContain("hl.bind"));
    const copyButton = () => container.querySelector("pre")?.parentElement?.querySelector("button");

    await fireEvent.click(copyButton()!);
    await waitFor(() => expect(copyButton()?.textContent).toContain("Copied"));
    await fireEvent.click(copyButton()!);
    await new Promise((resolve) => setTimeout(resolve, 50));

    const copies = invokeMock.mock.calls.filter(([cmd]) => cmd === "copy_companion_text");
    expect(copies).toHaveLength(1);
  });

  it("wraps the snippet at spaces instead of breaking every word", async () => {
    const { container } = render(HotkeySettings, {
      props: { localConfig: config(true, "Win+Shift+A"), errors: {} }
    });
    await waitFor(() => expect(container.textContent).toContain("hl.bind"));
    const pre = container.querySelector("pre");
    expect(pre?.className).toContain("break-words");
    expect(pre?.className).not.toContain("break-all");
  });
});
