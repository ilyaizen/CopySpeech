<script lang="ts">
  import { effectiveEffect } from "#lib/effects-gate";
  import { isHudEffective } from "#lib/experimental-gates.js";
  import { onMount, onDestroy, setContext } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { afterNavigate, goto } from "$app/navigation";
  import Lenis from "lenis";
  import "lenis/dist/lenis.css";
  import { page } from "$app/state";
  import { ModeWatcher, setMode, toggleMode } from "mode-watcher";
  import { Moon, Sun } from "@lucide/svelte";
  import { invoke } from "#lib/services/tauri";
  import { createLayoutStartup } from "./layout-startup";
  import AppHeader from "#lib/components/layout/app-header.svelte";
  import AppFooter from "#lib/components/layout/app-footer.svelte";
  import MotionWrapper from "#lib/components/layout/motion-wrapper.svelte";
  import { animationsStore } from "#lib/stores/animations-store.svelte";
  import type { AppConfig } from "#lib/types";
  import "./+layout.css";
  import "#lib/components/landing/landing.css";
  import { TooltipProvider } from "#lib/components/ui/tooltip/index.js";
  import GlobalPlayer from "#lib/components/global-player.svelte";
  import { playbackStore } from "#lib/stores/playback-store.svelte";
  import { waitForI18nReady } from "#lib/i18n";
  import { isRtl } from "#lib/i18n/store";
  import { saveBar } from "#lib/stores/save-bar.svelte";
  import { hasPendingAutoSave } from "#lib/stores/auto-save.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { _ } from "svelte-i18n";
  import { groundParallax } from "#lib/utils/ground-parallax";
  import { syncLenisToLayout } from "#lib/utils/lenis-layout-sync";
  import { applyInterfaceFont } from "#lib/utils/interface-font";
  import { COPYSPEECH_RYBBIT_SITE_ID, rybbitScriptSrc } from "#lib/utils/web-analytics";

  let { children } = $props();

  // Synchronously detect the Tauri window label.
  // In Tauri v2, this reads from window.__TAURI_INTERNALS__.metadata.currentWindow.label,
  // which is available synchronously when the page loads inside Tauri.
  function getTauriWindowLabel(): string | null {
    try {
      // SAFETY: Tauri injects __TAURI_INTERNALS__ at runtime; window typing cannot know it.
      const internals = (window as any).__TAURI_INTERNALS__;
      return internals?.metadata?.currentWindow?.label ?? null;
    } catch {
      return null;
    }
  }

  const tauriWindowLabel = "window" in globalThis ? getTauriWindowLabel() : null;
  // Detect HUD window via two independent signals:
  // 1. Window label from __TAURI_INTERNALS__ (most reliable in Tauri context)
  // 2. URL path (reliable since Tauri loads the HUD window at /hud)
  //    In Tauri v2 dev mode, window-specific url configs may be ignored and all
  //    windows load devUrl ("/"), so label detection is the primary signal.
  //    But if the URL is already /hud (e.g. production or url config works), use that.
  const isHudByLabel = tauriWindowLabel === "hud";
  const isHudByPath = "window" in globalThis && window.location.pathname === "/hud";
  const isHudWindow = isHudByLabel || isHudByPath;

  const isOnboarding = $derived(page.url.pathname === "/onboarding");
  // isHud is true when we're on the /hud route.
  // isHudByPath is a synchronous const checked before SvelteKit hydration — include it
  // so the HUD renders correctly even if page.url.pathname hasn't updated yet.
  const isHud = $derived(page.url.pathname === "/hud" || isHudByPath);
  const isWeb = import.meta.env.VITE_IS_WEB;
  let appGround = $state<HTMLDivElement>();
  let appMain = $state<HTMLElement>();
  let appScrollContent = $state<HTMLDivElement>();
  let lenis: Lenis | undefined;

  setContext("app-lenis", () => lenis);

  afterNavigate(() => {
    if (!lenis) return;
    lenis.stop();
    lenis.start();
    lenis.resize();
  });

  $effect(() => {
    if (!appMain || !appScrollContent) return;
    const wrapper = appMain;
    const content = appScrollContent;
    // One source of truth: the store folds the saved preference and the
    // OS/browser reduced-motion request into `effective`. A change either way
    // destroys Lenis and hands scrolling back to the browser, or recreates it.
    lenis?.destroy();
    if (!animationsStore.effective) {
      lenis = undefined;
      return;
    }
    const instance = new Lenis({ wrapper, content, autoRaf: true, allowNestedScroll: true });
    lenis = instance;
    const stopLayoutSync = syncLenisToLayout(instance, wrapper, content);
    return () => {
      stopLayoutSync();
      instance.destroy();
      lenis = undefined;
    };
  });

  $effect(() => {
    if (appMain && appGround) {
      return groundParallax(appMain, appGround);
    }
  });

  const startup = createLayoutStartup({
    isWeb,
    isHudWindow,
    isHud: () => isHud,
    pathname: () => page.url.pathname,
    hasUnsavedEdits: () => saveBar.visible,
    goto,
    syncConfig
  });

  // Warn before closing or reloading while settings hold unsaved edits. Saving happens in place
  // now, but the guard stays quiet while a save is in flight. In auto-save mode the bar stays
  // hidden, so an edit still inside the debounce is checked directly.
  onMount(() => {
    const warnIfUnsaved = (event: BeforeUnloadEvent) => {
      const barUnsaved = saveBar.visible && !saveBar.isSaving;
      if (!barUnsaved && !hasPendingAutoSave()) return;
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warnIfUnsaved);
    return () => window.removeEventListener("beforeunload", warnIfUnsaved);
  });

  // Settings save in place, so the shell re-syncs when the backend broadcasts a config change.
  onMount(() => {
    if (isWeb || isHudWindow || isHud) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen("config-changed", () => void syncConfig()).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  });

  onMount(async () => {
    if (isWeb) return;

    // Block native menus outside fields. Fields keep Cut, Copy, and Paste.
    window.addEventListener("contextmenu", (e) => {
      const onField =
        e.target instanceof Element &&
        e.target.closest("input, textarea, [contenteditable='true']") !== null;
      if (onField) return;
      e.preventDefault();
    });
    await startup.mount();
  });

  async function syncConfig() {
    // Wait for i18n to be ready before syncing locale
    await waitForI18nReady();

    // Sync appearance with config on app load
    try {
      const config = await invoke<AppConfig>("get_config");

      // Sync appearance
      const appearance = config.general.appearance;
      if (appearance === "system") {
        setMode("system");
      } else if (appearance === "light") {
        setMode("light");
      } else if (appearance === "dark") {
        setMode("dark");
      }

      // Apply the saved interface font and route fades during shell startup.
      applyInterfaceFont(config.general.mono_font_enabled);
      animationsStore.syncFromConfig(config);

      const { volume } = config.playback;
      const activeProfile = config.tts.profiles.find((p) => p.id === config.tts.active_profile_id);
      const activeEffect = effectiveEffect(config);
      const speed = activeProfile?.speed ?? 1.0;
      const pitchVal = activeProfile?.pitch ?? 1.0;
      playbackStore.syncPlaybackConfig(volume, speed, pitchVal, activeEffect);
      playbackStore.setHudEnabled(isHudEffective(config));
    } catch (e) {
      console.error("Failed to sync appearance/locale:", e);
    }
  }
  async function handleSaveBarSave() {
    if (!saveBar.onSave) return;
    saveBar.isSaving = true;
    try {
      await saveBar.onSave();
    } catch {
      // Error already handled by the save function
    } finally {
      saveBar.isSaving = false;
    }
  }

  onDestroy(startup.destroy);
</script>

<svelte:head>
  {#if isWeb}
    <title>CopySpeech: Clipboard AI text-to-speech</title>
    <meta
      name="description"
      content="AI text-to-speech for your clipboard. Copy the same text twice and hear it read aloud."
    />
    <script src={rybbitScriptSrc(COPYSPEECH_RYBBIT_SITE_ID)} defer></script>
  {/if}
</svelte:head>

{#if isWeb}
  <ModeWatcher defaultMode="dark" />
  <div class="landing h-screen overflow-x-auto overflow-y-auto" dir="ltr">
    <div class="landing-bg" aria-hidden="true"></div>
    <div class="wrap">
      <header class="top">
        <a class="brand" href="/">
          <img src="/landing/app-logo.svg" alt="" width="24" height="24" />
          <span>CopySpeech</span>
        </a>
        <div class="top-end">
          <nav class="nav" aria-label={$_("header.navAria")}>
            <a href="/" aria-current="page">{$_("nav.home")}</a>
          </nav>
          <button
            class="theme"
            type="button"
            onclick={() => toggleMode()}
            aria-label={$_("common.toggleTheme")}
          >
            <Sun class="icon sun" />
            <Moon class="icon moon" />
          </button>
        </div>
      </header>
      <main>
        <MotionWrapper disableMotion class="flex h-full min-h-0 flex-1 flex-col">
          {@render children()}
        </MotionWrapper>
      </main>
    </div>
  </div>
{:else if isHud}
  {@render children()}
{:else if isHudWindow}
  <!-- HUD window is navigating to /hud — render nothing during transition -->
{:else}
  <ModeWatcher />
  <GlobalPlayer />

  <TooltipProvider delayDuration={300}>
    <div
      class="app-shell bg-background grid h-dvh min-w-0 cursor-default grid-cols-[minmax(0,1fr)] overflow-hidden select-none {isOnboarding
        ? 'grid-rows-[minmax(0,1fr)]'
        : 'grid-rows-[auto_minmax(0,1fr)_auto]'}"
      dir={$isRtl ? "rtl" : "ltr"}
    >
      {#if !isOnboarding}
        <AppHeader />
      {/if}

      <div bind:this={appGround} class="app-surface app-content min-h-0 min-w-0">
        <main
          bind:this={appMain}
          class={isOnboarding
            ? "h-full min-w-0 overflow-auto"
            : "xs:px-4 xs:py-4 h-full min-w-0 overflow-auto px-3 py-3 sm:px-6"}
        >
          <div bind:this={appScrollContent} class="h-full min-w-0">
            <MotionWrapper
              class={isOnboarding
                ? "flex min-h-full min-w-0 flex-col"
                : "mx-auto flex h-full w-full max-w-6xl min-w-0 flex-col"}
              disableMotion={!animationsStore.effective}
            >
              {@render children()}
            </MotionWrapper>
          </div>
        </main>
      </div>

      {#if !isOnboarding}
        <AppFooter />
      {/if}
    </div>

    {#if saveBar.visible}
      <div
        class="border-border bg-card fixed end-4 bottom-12 z-[60] flex items-center gap-3 rounded-md border px-4 py-2.5 shadow-lg"
      >
        <span role="status" class="sr-only">{$_("common.unsavedChanges")}</span>
        <Button
          size="sm"
          variant="ghost"
          onclick={() => saveBar.onCancel?.()}
          disabled={saveBar.isSaving}
          class="h-8 px-3"
        >
          {saveBar.cancelLabel}
        </Button>
        <Button size="sm" onclick={handleSaveBarSave} disabled={saveBar.isSaving} class="h-8 px-4">
          {saveBar.isSaving ? $_("common.loading") : saveBar.saveLabel}
        </Button>
      </div>
    {/if}
  </TooltipProvider>
{/if}
