// @vitest-environment jsdom

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { waitForI18nReady } from "#lib/i18n";
import { testConfig } from "#lib/test-fixtures/app-config";
import { ALL_SETUP_ENTRIES, CLOUD_ENGINES, LOCAL_ENGINES } from "../engine-meta";
import { engineModels } from "../engine-models";
import EngineSetup from "../engine-setup.svelte";
import InstallDialog from "../install-dialog.svelte";
import UvNotice from "../uv-notice.svelte";
import { installStore } from "#lib/stores/install-store.svelte";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

beforeAll(async () => {
  await waitForI18nReady();
});

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (command: string) => {
    if (command === "engine_runtime_status") return { installed: false, provider: null };
    if (command === "engine_status") return { installed: true, voices: [] };
    if (command === "test_tts_engine_config") return { success: true, message: "ok" };
    if (command === "install_engine") return undefined;
    throw new Error(`Unexpected command: ${command}`);
  });
});

afterEach(() => {
  cleanup();
  for (const run of Object.values(installStore.runs)) run.running = false;
  Reflect.deleteProperty(installStore.runs, "uv");
  Reflect.deleteProperty(installStore.runs, "kokoro");
});

describe("engine configuration dashboard", () => {
  it("filters rows, masks keys, uses unique field ids, and shows environment sentinels", async () => {
    const config = testConfig();
    config.tts.openai.api_key = "test-key";
    const view = render(EngineSetup, {
      localConfig: config,
      isDirty: false,
      onSave: vi.fn(),
      envKeySources: { fish: "FISH_API_KEY" }
    });

    expect(view.getAllByRole("listitem")).toHaveLength(ALL_SETUP_ENTRIES.length);
    const input = view.getByLabelText("OpenAI API Key");
    if (!(input instanceof HTMLInputElement)) throw new Error("Expected an API key input");
    expect(input.type).toBe("password");
    await fireEvent.click(view.getByRole("button", { name: "OpenAI: Show API key" }));
    expect(input.type).toBe("text");
    const fields = [...view.container.querySelectorAll("input")];
    expect(new Set(fields.map((field) => field.id)).size).toBe(fields.length);
    expect(view.getByText("FISH_API_KEY", { exact: false })).toBeTruthy();
    expect(view.getByText(/Download: ~29 MB/)).toBeTruthy();
    expect(view.queryByRole("button", { name: /Fish.*Show API key/ })).toBeNull();
    expect(view.getByRole("button", { name: /Test Fish/ }).hasAttribute("disabled")).toBe(false);
    expect(
      view.getByRole("button", { name: "Test Microsoft Foundry" }).hasAttribute("disabled")
    ).toBe(true);

    await fireEvent.click(view.getByRole("button", { name: "Local" }));
    expect(view.getAllByRole("listitem")).toHaveLength(LOCAL_ENGINES.length);
    await fireEvent.click(view.getByRole("button", { name: "Cloud" }));
    expect(view.getAllByRole("listitem")).toHaveLength(CLOUD_ENGINES.length);
    expect(
      invokeMock.mock.calls.every(
        ([cmd, args]) =>
          cmd === "engine_runtime_status" || (cmd === "engine_status" && args?.engine === "uv")
      )
    ).toBe(true);
  });

  it("waits for saving before testing and blocks other tests during that wait", async () => {
    const config = testConfig();
    config.tts.openai.api_key = "test-key";
    let finishSave!: () => void;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishSave = resolve;
        })
    );
    const view = render(EngineSetup, { localConfig: config, isDirty: true, onSave });
    await fireEvent.click(view.getByRole("button", { name: "Test OpenAI" }));
    expect(onSave).toHaveBeenCalledOnce();
    expect(invokeMock).not.toHaveBeenCalledWith("test_tts_engine_config", expect.anything());
    expect(view.getByRole("button", { name: "Test OpenAI" }).hasAttribute("disabled")).toBe(true);
    finishSave();
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("test_tts_engine_config", { engine: "openai" })
    );
    await waitFor(() =>
      expect(view.getByRole("status", { name: "Engine Test Passed" })).toBeTruthy()
    );
    await fireEvent.input(view.getByLabelText("OpenAI API Key"), {
      target: { value: "replacement" }
    });
    expect(view.queryByRole("status", { name: "Engine Test Passed" })).toBeNull();
  });

  it("does not test when saving fails or awaits an environment warning", async () => {
    const config = testConfig();
    config.tts.openai.api_key = "test-key";
    const onSave = vi.fn().mockRejectedValue(new Error("Save deferred"));
    const view = render(EngineSetup, { localConfig: config, isDirty: true, onSave });
    await fireEvent.click(view.getByRole("button", { name: "Test OpenAI" }));
    await waitFor(() =>
      expect(view.getByRole("button", { name: "Test OpenAI" }).hasAttribute("disabled")).toBe(false)
    );
    expect(invokeMock).not.toHaveBeenCalledWith("test_tts_engine_config", expect.anything());
  });

  it("reports failed runtime probes without claiming an engine is uninstalled", async () => {
    invokeMock.mockRejectedValue(new Error("Probe unavailable"));
    const view = render(EngineSetup, {
      localConfig: testConfig(),
      isDirty: false,
      onSave: vi.fn()
    });
    await waitFor(() =>
      expect(view.getAllByRole("status", { name: "Status unavailable" })).toHaveLength(
        LOCAL_ENGINES.length
      )
    );
    expect(view.queryByRole("status", { name: "Not installed" })).toBeNull();
    expect(view.getByRole("button", { name: "Test Kokoro TTS" }).hasAttribute("disabled")).toBe(
      true
    );
  });

  it("keeps the test lock when an installer starts and settles during a request", async () => {
    const config = testConfig();
    config.tts.openai.api_key = "test-key";
    let finishTest!: (result: { success: boolean; message: string }) => void;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "engine_runtime_status") return { installed: true, provider: "cpu" };
      if (command === "test_tts_engine_config") {
        return new Promise<{ success: boolean; message: string }>((resolve) => {
          finishTest = resolve;
        });
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const view = render(EngineSetup, { localConfig: config, isDirty: false, onSave: vi.fn() });
    await fireEvent.click(view.getByRole("button", { name: "Test OpenAI" }));
    await installStore.start("kokoro", []);
    await waitFor(() =>
      expect(view.getByRole("status", { name: "Install in progress" })).toBeTruthy()
    );
    const run = installStore.run("kokoro");
    if (!run) throw new Error("Expected an installer run");
    run.running = false;
    await waitFor(() =>
      expect(view.queryByRole("status", { name: "Install in progress" })).toBeNull()
    );
    expect(view.getByRole("button", { name: "Test Edge TTS" }).hasAttribute("disabled")).toBe(true);
    finishTest({ success: true, message: "ok" });
    await waitFor(() =>
      expect(view.getByRole("button", { name: "Test OpenAI" }).hasAttribute("disabled")).toBe(false)
    );
  });

  it("clears completed results and discards pending ones when config replacement runs", async () => {
    const config = testConfig();
    config.tts.openai.api_key = "test-key";
    const view = render(EngineSetup, { localConfig: config, isDirty: false, onSave: vi.fn() });
    await fireEvent.click(view.getByRole("button", { name: "Test OpenAI" }));
    await waitFor(() =>
      expect(view.getByRole("status", { name: "Engine Test Passed" })).toBeTruthy()
    );
    await view.rerender({ localConfig: testConfig() });
    expect(view.queryByRole("status", { name: "Engine Test Passed" })).toBeNull();

    let finishTest!: (result: { success: boolean; message: string }) => void;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "engine_runtime_status") return { installed: false, provider: null };
      if (command === "test_tts_engine_config") {
        return new Promise<{ success: boolean; message: string }>((resolve) => {
          finishTest = resolve;
        });
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const config2 = testConfig();
    config2.tts.openai.api_key = "test-key";
    await view.rerender({ localConfig: config2 });
    await fireEvent.click(view.getByRole("button", { name: "Test OpenAI" }));
    await view.rerender({ localConfig: testConfig() });
    expect(view.getByRole("button", { name: "Test Edge TTS" }).hasAttribute("disabled")).toBe(true);
    finishTest({ success: false, message: "Stale provider error" });
    await waitFor(() =>
      expect(view.getByRole("button", { name: "Test Edge TTS" }).hasAttribute("disabled")).toBe(
        false
      )
    );
    expect(view.queryByText("Stale provider error")).toBeNull();
    expect(view.queryByRole("status", { name: "Engine Test Failed" })).toBeNull();
  });

  it("uses one-shot synthesis for installed local engines without saving cloud keys", async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "engine_runtime_status") return { installed: true, provider: "cpu" };
      if (command === "test_local_engine") return { success: false, message: "Missing model" };
      throw new Error(`Unexpected command: ${command}`);
    });
    const onSave = vi.fn();
    const view = render(EngineSetup, { localConfig: testConfig(), isDirty: true, onSave });
    const button = view.getByRole("button", { name: "Test Kokoro TTS" });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    await fireEvent.click(button);
    await waitFor(() => expect(view.getByText("Missing model")).toBeTruthy());
    expect(onSave).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith("test_local_engine", { engine: "kokoro" });
  });
});

describe("neutts engine", () => {
  it("registers one installable local engine sharing one model across two voices", () => {
    const matches = ALL_SETUP_ENTRIES.filter((entry) => entry.id === "neutts");
    expect(matches).toHaveLength(1);
    expect(LOCAL_ENGINES).toContain(matches[0]);
    expect(matches[0]).toMatchObject({
      kind: "local",
      installerId: "neutts",
      voiceMode: "shared",
      credential: "none",
      docsUrl: "https://huggingface.co/neuphonic/neutts-mini-1"
    });
    expect(matches[0].downloadSize).toContain("79 MB");
    expect(engineModels("neutts")).toEqual([
      {
        id: "neuphonic/neutts-mini-1",
        sourceUrl: "https://huggingface.co/neuphonic/neutts-mini-1"
      }
    ]);
  });
});

describe("tontaube-flash engine", () => {
  it("registers one installable local engine with a single shared voice", () => {
    const matches = ALL_SETUP_ENTRIES.filter((entry) => entry.id === "tontaube-flash");
    expect(matches).toHaveLength(1);
    expect(LOCAL_ENGINES).toContain(matches[0]);
    expect(matches[0]).toMatchObject({
      kind: "local",
      installerId: "tontaube-flash",
      voiceMode: "shared",
      credential: "none",
      docsUrl: "https://huggingface.co/TontaubeAI/TontaubeV1.1-Flash"
    });
    expect(matches[0].downloadSize).toContain("671 MB");
    expect(engineModels("tontaube-flash")).toEqual([
      {
        id: "TontaubeAI/TontaubeV1.1-Flash",
        sourceUrl: "https://huggingface.co/TontaubeAI/TontaubeV1.1-Flash"
      }
    ]);
  });

  it("offers the optional NVIDIA GPU runtime in the install dialog and passes it to the installer", async () => {
    const entry = ALL_SETUP_ENTRIES.find((e) => e.id === "tontaube-flash");
    if (!entry) throw new Error("Expected the tontaube-flash entry");
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "list_tts_engines")
        return [
          {
            engine: "tontaube-flash",
            voices: [{ id: "Marcus", label: "Marcus", gender: "male" }],
            options: [{ key: "cuda", kind: "boolean" }]
          }
        ];
      if (command === "engine_status") return { installed: false, voices: [] };
      if (command === "install_engine") return undefined;
      throw new Error(`Unexpected command: ${command}`);
    });
    const view = render(InstallDialog, { entry, onclose: vi.fn() });
    const checkbox = await view.findByLabelText(/Install NVIDIA GPU runtime/);
    await fireEvent.click(checkbox);
    await fireEvent.click(await view.findByRole("button", { name: /Install/ }));
    await waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith("install_engine", {
        engine: "tontaube-flash",
        voice: ["Marcus"],
        cuda: true
      })
    );
    Reflect.deleteProperty(installStore.runs, "tontaube-flash");
  });

  it("lists the engine on the Engines page with a test button", async () => {
    const view = render(EngineSetup, {
      localConfig: testConfig(),
      isDirty: false,
      onSave: vi.fn()
    });
    expect(view.getByText("Tontaube Flash")).toBeTruthy();
    expect(view.getByRole("button", { name: "Test Tontaube Flash" })).toBeTruthy();
  });
});

describe("uv notice", () => {
  const TITLE = "uv is needed for local engines";
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  function mockProbe(installed: boolean) {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === "engine_status") return { installed, voices: [] };
      if (command === "install_engine") return undefined;
      throw new Error("Unexpected command: " + command);
    });
  }

  it("shows Install when uv is missing and disables it while another engine installs", async () => {
    mockProbe(false);
    const view = render(UvNotice, {});
    expect(await view.findByText(TITLE)).toBeTruthy();
    const button = view.getByRole("button", { name: "Install uv" });
    expect(button.hasAttribute("disabled")).toBe(false);

    await installStore.start("kokoro", []);
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
  });

  it("renders nothing when uv is found or the probe fails", async () => {
    mockProbe(true);
    const foundView = render(UvNotice, {});
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("engine_status", { engine: "uv" }));
    await settle();
    expect(foundView.queryByRole("status")).toBeNull();
    foundView.unmount();

    invokeMock.mockRejectedValue(new Error("probe unavailable"));
    const failedView = render(UvNotice, {});
    await settle();
    expect(failedView.queryByRole("status")).toBeNull();
  });

  it("hides Install during an active uv run, re-checks on failure, and offers Retry", async () => {
    mockProbe(false);
    await installStore.start("uv", []);
    const view = render(UvNotice, {});
    expect(await view.findByText("Installing uv…")).toBeTruthy();
    expect(view.queryByRole("button")).toBeNull();

    installStore.fail("uv", "[ERROR] install did not start: boom");
    await waitFor(() =>
      expect(invokeMock.mock.calls.filter(([cmd]) => cmd === "engine_status")).toHaveLength(2)
    );
    expect(await view.findByText("Install failed.")).toBeTruthy();
    expect(view.getByText("The uv installer did not start. Check the install log.")).toBeTruthy();
    expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
  });
});
