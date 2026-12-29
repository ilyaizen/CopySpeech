<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { cn } from "#lib/utils.js";
  import { listeningStore } from "#lib/stores/listening-store.svelte";
  import { playbackStore } from "#lib/stores/playback-store.svelte";
  import { VERSION } from "#lib/version";
  import type { AppConfig, VoiceProfile } from "#lib/types";
  import { isTauri } from "#lib/services/tauri.js";
  import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger
  } from "#lib/components/ui/dropdown-menu";
  import { Check } from "@lucide/svelte";
  import { Spinner } from "#lib/components/ui/spinner/index.js";
  import { InlineStatus } from "#lib/inline-status.svelte";
  import StatusLine from "#lib/components/status-line.svelte";
  import UpdateChecker from "../update-checker.svelte";
  import { _ } from "svelte-i18n";

  const statusLine = new InlineStatus();

  let isListening = $derived(listeningStore.isListening);
  let error = $derived(listeningStore.error);

  let currentConfig = $state<AppConfig | null>(null);
  let isHudRoute = $state(false);
  let unlisten: (() => void) | null = null;
  // HMR can destroy this instance while onMount still awaits; a listener that
  // resolves afterwards would outlive it and fire alongside the new instance's.
  let destroyed = false;
  let dropdownOpen = $state(false);

  type AvailabilityStatus = "unknown" | "checking" | "available" | "unavailable" | "error";
  let availability = $state<AvailabilityStatus>("unknown");

  const profiles = $derived(
    [...(currentConfig?.tts.profiles ?? [])].sort((a, b) => a.name.localeCompare(b.name))
  );
  const activeProfile = $derived(
    profiles.find((profile) => profile.id === currentConfig?.tts.active_profile_id) ?? null
  );

  const statusIndicator = $derived.by(() => {
    if (!activeProfile) {
      return {
        label: isListening ? $_("footer.listening") : $_("footer.paused"),
        dotClass: isListening ? "bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.6)]" : "bg-muted"
      };
    }
    if (availability === "error") {
      return { label: $_("footer.error"), dotClass: "bg-red-500" };
    }
    if (availability === "unavailable") {
      return { label: $_("footer.unavailable"), dotClass: "bg-red-500" };
    }
    if (!isListening) {
      return { label: $_("footer.paused"), dotClass: "bg-muted" };
    }
    switch (availability) {
      case "checking":
        return { label: $_("footer.checking"), dotClass: "animate-pulse bg-amber-500" };
      case "available":
        return {
          label: $_("footer.available"),
          dotClass: "bg-green-500 shadow-[0_0_8px_rgba(34,197,94,0.6)]"
        };
      default:
        return { label: $_("footer.notChecked"), dotClass: "bg-muted" };
    }
  });

  async function loadProfileInfo() {
    if (!isTauri || isHudRoute) return;

    try {
      const { invoke } = await import("@tauri-apps/api/core");
      currentConfig = await invoke<AppConfig>("get_config");
    } catch {
      // Footer fallback is enough here.
    }
  }

  // Health checks hit a live TTS API. `config-changed` is emitted globally by any
  // page that saves config, so throttle those; explicit profile switches force.
  const AVAILABILITY_TTL_MS = 30_000;
  let lastAvailabilityCheck = 0;

  async function checkActiveProfileAvailability(force = false) {
    if (availability === "checking") return;
    if (!force && Date.now() - lastAvailabilityCheck < AVAILABILITY_TTL_MS) return;

    lastAvailabilityCheck = Date.now();
    availability = "checking";
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const result = await invoke<{ success: boolean }>("test_tts_engine");
      availability = result.success ? "available" : "unavailable";
    } catch (e) {
      console.error("Availability check failed:", e);
      availability = "error";
    }
  }

  async function switchProfile(profile: VoiceProfile) {
    if (profile.id === currentConfig?.tts.active_profile_id) return;

    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_active_profile", { id: profile.id });
      await loadProfileInfo();
      await checkActiveProfileAvailability(true);
    } catch (e) {
      console.error("Failed to switch profile:", e);
      statusLine.show("error", $_("toast.error.switchProfile", { values: { error: String(e) } }));
    }
  }

  onMount(async () => {
    isHudRoute = window.location.pathname.startsWith("/hud");
    if (isHudRoute || !isTauri) return;

    await loadProfileInfo();
    await checkActiveProfileAvailability(true);

    try {
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen("config-changed", async () => {
        await loadProfileInfo();
        await checkActiveProfileAvailability();
      });
      if (destroyed) unlisten();
    } catch (e) {
      console.error("Failed to listen for config-changed:", e);
    }
  });

  onDestroy(() => {
    destroyed = true;
    if (unlisten) {
      unlisten();
    }
  });
</script>

{#if !isHudRoute}
  <footer
    class="app-surface border-border z-50 border-t px-4 py-1.5 shadow-[0_-2px_10px_rgba(0,0,0,0.08)]"
  >
    <div class="flex items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-2">
        <div
          role="status"
          aria-label={statusIndicator.label}
          title={statusIndicator.label}
          class={cn("h-2.5 w-2.5 shrink-0 rounded-full", statusIndicator.dotClass)}
        ></div>

        {#if activeProfile}
          <DropdownMenu bind:open={dropdownOpen}>
            <DropdownMenuTrigger
              class="hover:bg-muted/50 focus:ring-ring min-w-0 cursor-pointer truncate rounded px-1 py-0.5 text-xs transition-colors focus:ring-2 focus:ring-offset-1 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
              aria-label={`Switch profile: ${activeProfile.name}`}
            >
              <span class="text-card-foreground truncate">{activeProfile.name}</span>
            </DropdownMenuTrigger>

            <DropdownMenuContent align="start" class="min-w-56">
              {#each profiles as profile}
                {let isSelected = $derived(profile.id === currentConfig?.tts.active_profile_id)}
                <DropdownMenuItem
                  class="flex items-center justify-between gap-2"
                  onclick={() => switchProfile(profile)}
                >
                  <div class="flex min-w-0 items-center gap-2">
                    {#if isSelected && availability === "checking"}
                      <Spinner class="text-muted-foreground h-3 w-3" />
                    {:else if isSelected && availability === "available"}
                      <div class="h-2.5 w-2.5 shrink-0 rounded-full bg-green-500"></div>
                    {:else if isSelected && (availability === "unavailable" || availability === "error")}
                      <div class="h-2.5 w-2.5 shrink-0 rounded-full bg-red-500"></div>
                    {:else}
                      <div class="h-2.5 w-2.5 shrink-0 rounded-full bg-gray-400"></div>
                    {/if}

                    <span class="truncate">
                      {profile.name}
                    </span>
                  </div>

                  {#if isSelected}
                    <Check class="text-primary h-4 w-4 shrink-0" />
                  {/if}
                </DropdownMenuItem>
              {/each}
            </DropdownMenuContent>
          </DropdownMenu>
        {:else}
          <span class="text-card-foreground truncate text-xs">
            {statusIndicator.label}
          </span>
        {/if}
      </div>

      <div class="flex shrink-0 items-center gap-2">
        <UpdateChecker />
        <span class="bg-border mx-2 h-3 w-px"></span>
        <span class="text-muted-foreground shrink-0 text-xs">v{VERSION}</span>
      </div>
    </div>

    {#if error}
      <p role="alert" class="text-destructive mt-1 text-xs wrap-anywhere">
        {error}
      </p>
    {/if}
    <div data-play-messages></div>
    <StatusLine status={statusLine} class="mt-1" />
    <StatusLine status={playbackStore.footerStatus} class="mt-1" />
  </footer>
{/if}
