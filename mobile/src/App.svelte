<script lang="ts">
  import { onMount } from "svelte";
  import LauncherScreen from "./lib/components/LauncherScreen.svelte";
  import ReadingScreen from "./lib/components/ReadingScreen.svelte";
  import SettingsScreen from "./lib/components/SettingsScreen.svelte";
  import { readClipboardText } from "./lib/clipboard";
  import { addHistory, loadHistory, saveHistory, type HistoryEntry } from "./lib/history";
  import { createKaleSynthesizer, loadKaleTts } from "./lib/kale-engine";
  import { createPlayback, isNativeAndroid } from "./lib/playback/index";
  import { NativePlayback } from "./lib/playback/native";
  import { ReadingController, type ReadingSnapshot } from "./lib/reading-controller";
  import {
    clampSpeed,
    loadSettings,
    saveSettings,
    type HighlightStyle,
    type ReadingSettings,
    type TextScale,
    type ThemePreference
  } from "./lib/settings";
  import { syncNativeTheme } from "./lib/native-theme";
  import { gateText } from "./lib/text-gate";
  import { applyTheme, systemPrefersDark } from "./lib/theme";
  import { isVoiceId, loadVoices, type VoiceInfo } from "./lib/voices";

  /** The idle screens: the launcher, or the settings opened from it. */
  type IdleView = "launcher" | "settings";

  const initialSettings = loadSettings();
  let settings = $state<ReadingSettings>(initialSettings);
  let voices = $state<VoiceInfo[]>([]);
  let history = $state<HistoryEntry[]>(loadHistory());
  let draft = $state("");
  let view = $state<IdleView>("launcher");
  let systemDark = $state(systemPrefersDark());
  let snapshot = $state<ReadingSnapshot>({
    status: "idle",
    text: "",
    message: null,
    voiceId: initialSettings.voiceId,
    speed: initialSettings.speed,
    enqueued: 0,
    caption: null
  });
  let controller: ReadingController | undefined;
  let nativePlayback: NativePlayback | undefined;

  // The theme, text size and caption style are set on the root element; the window strips and the
  // bar icons behind the system bars follow the resolved theme through the native ThemePlugin.
  $effect(() => {
    const resolved = applyTheme(document, settings.theme, systemDark);
    void syncNativeTheme(document, resolved === "dark");
  });
  $effect(() => {
    document.documentElement.dataset.textScale = settings.textScale;
  });
  $effect(() => {
    document.documentElement.dataset.highlight = settings.highlight;
  });

  /** Keeps every reading that is actually spoken in the Recent list on the launcher. */
  function recordReading(text: string): void {
    if (!gateText(text).ok) return;
    history = addHistory(history, text);
    saveHistory(history);
  }

  async function handleReadingIntent(
    playback: NativePlayback,
    ctrl: ReadingController
  ): Promise<void> {
    const text = await playback.consumePendingText();
    if (!text || text.trim().length === 0) return;
    // A reading always starts from the launcher, so Stop or Done returns there.
    view = "launcher";
    draft = text;
    recordReading(text);
    await ctrl.start(text);
  }

  onMount(() => {
    // Hardware Back asks this first: true means the settings screen was open and is now closed.
    // SAFETY: the window object is extended only with the optional Back hook that MainActivity calls.
    const host = window as Window & { __copyspeechHandleBack?: () => boolean };
    host.__copyspeechHandleBack = () => {
      if (view !== "settings") return false;
      view = "launcher";
      return true;
    };

    const playback = createPlayback();
    const ctrl = new ReadingController({
      synthesizer: createKaleSynthesizer(),
      playback,
      getSettings: () => ({
        voiceId: settings.voiceId,
        speed: settings.speed,
        captions: settings.captions
      })
    });
    controller = ctrl;
    const unsubscribe = ctrl.subscribe((next) => {
      snapshot = next;
    });

    void loadVoices().then((list) => {
      voices = list;
    });
    // Warm the model and wasm runtime so the first Play starts sooner.
    void loadKaleTts().catch(() => {});

    let stopIntents: (() => void) | undefined;
    if (playback instanceof NativePlayback) {
      nativePlayback = playback;
      stopIntents = playback.onReadingIntent(() => {
        void handleReadingIntent(playback, ctrl);
      });
      // A cold start from the selection action arrives before JS is listening.
      void handleReadingIntent(playback, ctrl);
    }

    const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onSchemeChange = () => {
      systemDark = scheme?.matches ?? false;
    };
    scheme?.addEventListener?.("change", onSchemeChange);

    return () => {
      delete host.__copyspeechHandleBack;
      scheme?.removeEventListener?.("change", onSchemeChange);
      stopIntents?.();
      unsubscribe();
      ctrl.dispose();
      playback.stop().catch(() => {});
    };
  });

  function updateVoice(voiceId: string): void {
    const next = isVoiceId(voiceId) ? voiceId : settings.voiceId;
    settings = { ...settings, voiceId: next };
    saveSettings(settings);
  }

  function updateSpeed(speed: number): void {
    settings = { ...settings, speed: clampSpeed(speed) };
    saveSettings(settings);
  }

  function updateTheme(theme: ThemePreference): void {
    settings = { ...settings, theme };
    saveSettings(settings);
  }

  function updateTextScale(textScale: TextScale): void {
    settings = { ...settings, textScale };
    saveSettings(settings);
  }

  function updateCaptions(captions: boolean): void {
    settings = { ...settings, captions };
    saveSettings(settings);
  }

  function updateHighlight(highlight: HighlightStyle): void {
    settings = { ...settings, highlight };
    saveSettings(settings);
  }

  function clearHistory(): void {
    history = [];
    saveHistory(history);
  }

  function useHistoryItem(text: string): void {
    draft = text;
  }

  async function pasteFromClipboard(): Promise<void> {
    const text = await readClipboardText();
    if (!text) return;
    const current = draft.replace(/\s+$/, "");
    draft = current.length > 0 ? `${current}\n${text}` : text;
  }

  function openNotificationSettings(): void {
    void nativePlayback?.openNotificationSettings().catch(() => {});
  }

  function play(): void {
    view = "launcher";
    if (!controller) return;
    recordReading(draft);
    void controller.start(draft);
  }

  function pause(): void {
    void controller?.pause();
  }

  function resume(): void {
    void controller?.resume();
  }

  function stop(): void {
    void controller?.stop();
  }
</script>

{#if snapshot.status !== "idle"}
  <ReadingScreen {snapshot} onPause={pause} onResume={resume} onStop={stop} />
{:else if view === "settings"}
  <SettingsScreen
    {settings}
    onBack={() => (view = "launcher")}
    onThemeChange={updateTheme}
    onTextScaleChange={updateTextScale}
    onCaptionsChange={updateCaptions}
    highlight={settings.highlight}
    onHighlightChange={updateHighlight}
    showNotificationSettings={isNativeAndroid()}
    onOpenNotificationSettings={openNotificationSettings}
  />
{:else}
  <LauncherScreen
    bind:text={draft}
    {voices}
    {history}
    voiceId={settings.voiceId}
    speed={settings.speed}
    onPlay={play}
    onVoiceChange={updateVoice}
    onSpeedChange={updateSpeed}
    onPaste={() => void pasteFromClipboard()}
    onUseHistory={useHistoryItem}
    onClearHistory={clearHistory}
    onOpenSettings={() => (view = "settings")}
  />
{/if}
