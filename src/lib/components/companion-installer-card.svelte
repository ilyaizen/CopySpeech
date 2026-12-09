<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { listen, type UnlistenFn } from "@tauri-apps/api/event";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { _ } from "svelte-i18n";
  import { Check, Copy, ExternalLink, FolderOpen, Globe, Loader2 } from "@lucide/svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { invoke, isTauri } from "#lib/services/tauri";
  import {
    isCompanionVerified,
    mergeCompanionLiveStatus,
    resolveSelectedBrowser,
    type CompanionLiveStatus,
    type CompanionSetupState
  } from "#lib/onboarding/companion-setup.js";

  interface Props {
    initialState?: CompanionSetupState | null;
    compact?: boolean;
    onVerified?: () => void;
  }

  let { initialState = null, compact = false, onVerified }: Props = $props();

  let setupState = $state<CompanionSetupState | null>(null);
  let isLoading = $state(true);
  let selectedBrowserId = $state("");
  let awaitingDrop = $state(false);
  let showManualSetup = $state(false);
  let isStarting = $state(false);
  let errorMessage = $state<string | null>(null);
  let copiedKind = $state<"url" | "path" | null>(null);
  let copiedUrlBanner = $state<string | null>(null);

  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let verifiedNotified = false;

  $effect(() => {
    if (initialState && setupState === null) {
      setupState = initialState;
      isLoading = false;
      if (!selectedBrowserId && initialState.browsers.length > 0) {
        selectedBrowserId = initialState.browsers[0].id;
      }
    }
  });

  const verified = $derived(setupState ? isCompanionVerified(setupState) : false);
  const selectedBrowser = $derived(
    setupState ? resolveSelectedBrowser(setupState.browsers, selectedBrowserId) : null
  );

  $effect(() => {
    if (verified && !verifiedNotified) {
      verifiedNotified = true;
      awaitingDrop = false;
      onVerified?.();
    }
  });

  function flashCopied(kind: "url" | "path", banner?: string) {
    copiedKind = kind;
    if (banner !== undefined) {
      copiedUrlBanner = banner;
    }
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedKind = null;
      copiedUrlBanner = null;
    }, 2500);
  }

  async function handleStartSetup() {
    if (!selectedBrowser || !isTauri) return;
    isStarting = true;
    errorMessage = null;
    try {
      const extensionsUrl = await invoke<string>("start_companion_setup", {
        browserId: selectedBrowser.id
      });
      awaitingDrop = true;
      flashCopied("url", extensionsUrl);
    } catch (e) {
      errorMessage = String(e);
    } finally {
      isStarting = false;
    }
  }

  async function handleCopyText(text: string, kind: "url" | "path") {
    if (!isTauri || !text) return;
    errorMessage = null;
    try {
      await invoke<void>("copy_companion_text", { text });
      flashCopied(kind, kind === "url" ? text : undefined);
    } catch (e) {
      errorMessage = String(e);
    }
  }

  async function handleRevealFolder() {
    if (!isTauri) return;
    errorMessage = null;
    try {
      await invoke<string>("reveal_companion_folder");
    } catch (e) {
      errorMessage = String(e);
    }
  }

  async function handleOpenStore() {
    if (!setupState?.store_url) return;
    errorMessage = null;
    try {
      await openUrl(setupState.store_url);
    } catch (e) {
      errorMessage = String(e);
    }
  }

  let destroyed = false;
  let unlistenStatus: UnlistenFn | null = null;

  onMount(async () => {
    if (initialState) {
      setupState = initialState;
      if (!selectedBrowserId && initialState.browsers.length > 0) {
        selectedBrowserId = initialState.browsers[0].id;
      }
      isLoading = false;
    } else if (isTauri) {
      try {
        const loaded = await invoke<CompanionSetupState>("get_companion_setup_state");
        if (!destroyed) {
          setupState = loaded;
          if (!selectedBrowserId && loaded.browsers.length > 0) {
            selectedBrowserId = loaded.browsers[0].id;
          }
        }
      } catch (e) {
        if (!destroyed) {
          errorMessage = String(e);
        }
      } finally {
        if (!destroyed) {
          isLoading = false;
        }
      }
    } else {
      isLoading = false;
    }

    if (!isTauri || destroyed) return;
    try {
      const unlisten = await listen<CompanionLiveStatus>("browser-companion-status", (event) => {
        if (destroyed) return;
        if (setupState) {
          setupState = mergeCompanionLiveStatus(setupState, event.payload);
        } else {
          setupState = {
            browsers: [],
            staged_path: "",
            store_url: null,
            connected: event.payload.connected,
            seen: event.payload.seen || event.payload.connected,
            automatic: event.payload.automatic
          };
        }
      });
      if (destroyed) {
        unlisten();
      } else {
        unlistenStatus = unlisten;
      }
    } catch {
      // Listener registration is best-effort outside full Tauri windows.
    }
  });

  onDestroy(() => {
    destroyed = true;
    clearTimeout(copiedTimer);
    unlistenStatus?.();
    unlistenStatus = null;
  });
</script>

{#if isLoading}
  <div class="border-border bg-muted/30 text-muted-foreground rounded-lg border p-3 text-sm">
    {$_("common.loading")}
  </div>
{:else if setupState}
  <div class={compact ? "space-y-3" : "space-y-3.5"}>
    {#if verified && !showManualSetup}
      <div
        class="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-emerald-700 dark:text-emerald-300"
      >
        <div class="flex items-start justify-between gap-3">
          <div class="flex items-start gap-2.5">
            <span
              class="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20"
            >
              <Check class="h-3.5 w-3.5" />
            </span>
            <div class="space-y-1">
              <p class="text-sm font-semibold">{$_("companion.connectedTitle")}</p>
              <p class="text-xs opacity-90">{$_("companion.connectedHint")}</p>
            </div>
          </div>
        </div>

        <div class="mt-3 flex flex-wrap items-center gap-2">
          {#if setupState.browsers.length > 1}
            <Button
              variant="outline"
              size="sm"
              onclick={() => (showManualSetup = true)}
              class="h-7 text-xs"
            >
              <Globe class="me-1.5 h-3.5 w-3.5" />
              {$_("companion.setupAnotherBrowser")}
            </Button>
          {/if}
          {#if setupState.staged_path}
            <Button variant="ghost" size="sm" onclick={handleRevealFolder} class="h-7 text-xs">
              <FolderOpen class="me-1.5 h-3.5 w-3.5" />
              {$_("companion.revealFolder")}
            </Button>
          {/if}
        </div>
      </div>
    {:else if setupState.store_url}
      <div class="border-border bg-muted/20 space-y-3 rounded-lg border p-4">
        <p class="text-muted-foreground text-sm">{$_("companion.storeDescription")}</p>
        <Button onclick={handleOpenStore} class="w-full sm:w-auto">
          <ExternalLink class="me-2 h-4 w-4" />
          {$_("companion.installFromStore")}
        </Button>
      </div>
    {:else}
      <div class="border-border bg-muted/20 space-y-3 rounded-lg border p-3.5">
        {#if setupState.browsers.length === 0}
          <p class="text-muted-foreground text-sm">{$_("companion.noBrowserDetected")}</p>
        {:else}
          {#if setupState.browsers.length > 1}
            <div
              class="flex flex-wrap items-center gap-1.5"
              role="radiogroup"
              aria-label={$_("companion.chooseBrowser")}
            >
              {#each setupState.browsers as browser (browser.id)}
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedBrowser?.id === browser.id}
                  onclick={() => (selectedBrowserId = browser.id)}
                  class={selectedBrowser?.id === browser.id
                    ? "bg-primary text-primary-foreground rounded-full px-2.5 py-1 text-xs font-medium transition-colors"
                    : "border-border bg-background text-muted-foreground hover:text-foreground rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"}
                >
                  {browser.name}
                </button>
              {/each}
            </div>
          {/if}

          {#if selectedBrowser}
            <div class="flex flex-wrap items-center gap-2">
              <Button
                size={compact ? "sm" : "default"}
                onclick={handleStartSetup}
                disabled={isStarting}
              >
                {#if isStarting}
                  <Loader2 class="me-1.5 h-3.5 w-3.5 animate-spin" />
                {:else}
                  <Globe class="me-1.5 h-3.5 w-3.5" />
                {/if}
                {$_("companion.setupInBrowser", { values: { browser: selectedBrowser.name } })}
              </Button>

              {#if copiedUrlBanner}
                <span
                  class="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400"
                >
                  <Check class="h-3.5 w-3.5" />
                  {$_("companion.copiedUrl", { values: { url: copiedUrlBanner } })}
                </span>
              {/if}
            </div>

            <ol class="text-muted-foreground space-y-1.5 text-xs leading-relaxed">
              <li class="flex flex-wrap items-center gap-1.5">
                <span
                  class="bg-primary/10 text-primary inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold"
                >
                  1
                </span>
                <span>
                  {$_("companion.step1Prefix")}
                </span>
                <button
                  type="button"
                  onclick={() => handleCopyText(selectedBrowser.extensions_url, "url")}
                  class="border-border bg-background hover:border-primary/60 text-foreground inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px] transition-colors"
                  title={$_("companion.copyUrl")}
                >
                  {selectedBrowser.extensions_url}
                  {#if copiedKind === "url"}
                    <Check class="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                  {:else}
                    <Copy class="text-muted-foreground h-3 w-3" />
                  {/if}
                </button>
                <span>{$_("companion.step1Suffix")}</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span
                  class="bg-primary/10 text-primary mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold"
                >
                  2
                </span>
                <span>{$_("companion.step2")}</span>
              </li>
              <li class="flex items-start gap-1.5">
                <span
                  class="bg-primary/10 text-primary mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold"
                >
                  3
                </span>
                <span>{$_("companion.step3")}</span>
              </li>
            </ol>
          {/if}
        {/if}

        <div class="border-border flex flex-wrap items-center gap-2 border-t pt-2.5">
          <Button
            variant="outline"
            size="sm"
            onclick={handleRevealFolder}
            disabled={!setupState.staged_path}
            class="h-7 text-xs"
          >
            <FolderOpen class="me-1.5 h-3.5 w-3.5" />
            {$_("companion.revealFolder")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onclick={() => handleCopyText(setupState?.staged_path ?? "", "path")}
            disabled={!setupState.staged_path}
            class="h-7 text-xs"
          >
            {#if copiedKind === "path"}
              <Check class="me-1.5 h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              {$_("companion.copied")}
            {:else}
              <Copy class="me-1.5 h-3.5 w-3.5" />
              {$_("companion.copyFolderPath")}
            {/if}
          </Button>
          {#if verified && showManualSetup}
            <Button
              variant="ghost"
              size="sm"
              onclick={() => (showManualSetup = false)}
              class="ms-auto h-7 text-xs"
            >
              {$_("common.done")}
            </Button>
          {/if}
        </div>

        {#if awaitingDrop && !verified}
          <div class="text-muted-foreground flex items-center gap-2 text-xs">
            <Loader2 class="text-primary h-3.5 w-3.5 animate-spin" />
            <span>{$_("companion.waitingForDrop")}</span>
          </div>
        {/if}
      </div>
    {/if}

    {#if errorMessage}
      <p class="text-destructive text-xs">{errorMessage}</p>
    {/if}
  </div>
{/if}
