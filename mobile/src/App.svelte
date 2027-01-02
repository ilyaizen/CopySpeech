<script lang="ts">
  import { onMount } from "svelte";
  import { SystemBars, SystemBarsStyle } from "@capacitor/core";
  import LauncherScreen from "./lib/components/LauncherScreen.svelte";
  import ReadingScreen from "./lib/components/ReadingScreen.svelte";
  import { createKaleSynthesizer, loadKaleTts } from "./lib/kale-engine";
  import { createPlayback, isNativeAndroid } from "./lib/playback/index";
  import { NativePlayback } from "./lib/playback/native";
  import { ReadingController, type ReadingSnapshot } from "./lib/reading-controller";
  import { clampSpeed, loadSettings, saveSettings, type ReadingSettings } from "./lib/settings";
  import { isVoiceId, loadVoices, type VoiceInfo } from "./lib/voices";

  const initialSettings = loadSettings();
  let settings = $state<ReadingSettings>(initialSettings);
  let voices = $state<VoiceInfo[]>([]);
  let draft = $state("");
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

  function applySystemBars(): void {
    if (!isNativeAndroid()) return;
    const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
    void SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(
      () => {}
    );
  }

  async function handleReadingIntent(
    playback: NativePlayback,
    ctrl: ReadingController
  ): Promise<void> {
    const text = await playback.consumePendingText();
    if (!text || text.trim().length === 0) return;
    draft = text;
    await ctrl.start(text);
  }

  onMount(() => {
    const playback = createPlayback();
    const ctrl = new ReadingController({
      synthesizer: createKaleSynthesizer(),
      playback,
      getSettings: () => ({ voiceId: settings.voiceId, speed: settings.speed })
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
      stopIntents = playback.onReadingIntent(() => {
        void handleReadingIntent(playback, ctrl);
      });
      // A cold start from the selection action arrives before JS is listening.
      void handleReadingIntent(playback, ctrl);
    }

    applySystemBars();
    const scheme = window.matchMedia?.("(prefers-color-scheme: dark)");
    scheme?.addEventListener?.("change", applySystemBars);

    return () => {
      scheme?.removeEventListener?.("change", applySystemBars);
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

  function play(): void {
    if (!controller) return;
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

{#if snapshot.status === "idle"}
  <LauncherScreen
    bind:text={draft}
    {voices}
    voiceId={settings.voiceId}
    speed={settings.speed}
    onPlay={play}
    onVoiceChange={updateVoice}
    onSpeedChange={updateSpeed}
  />
{:else}
  <ReadingScreen {snapshot} onPause={pause} onResume={resume} onStop={stop} />
{/if}
