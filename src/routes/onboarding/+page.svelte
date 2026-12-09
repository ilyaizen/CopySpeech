<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { invoke } from "@tauri-apps/api/core";
  import { InlineStatus } from "#lib/inline-status.svelte";
  import StatusLine from "#lib/components/status-line.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { _ } from "svelte-i18n";
  import {
    Sparkles,
    Volume2,
    Zap,
    KeyRound,
    Download,
    Loader2,
    Check,
    AlertCircle,
    RotateCw
  } from "@lucide/svelte";
  import { installStore, type InstallOutput } from "#lib/stores/install-store.svelte";
  import { RECOMMENDED_ENGINE_ID, visibleEngineChoices } from "#lib/onboarding/engine-choices.js";
  import CompanionInstallerCard from "#lib/components/companion-installer-card.svelte";
  import {
    shouldShowCompanionOnboardingStep,
    type CompanionSetupState
  } from "#lib/onboarding/companion-setup.js";

  const statusLine = new InlineStatus();

  // Issue #43 structural fix: onboarding never calls the full `get_config`
  // (its invoke() promise hangs on fresh installs). Everything here runs
  // through tiny dedicated commands: get_onboarding_status / complete_onboarding.
  //
  // The fresh-install default is tiny-voca on every OS (see RECOMMENDED_ENGINE_ID).
  // Local engines install right here through the same installStore pipeline
  // the Engines page uses (installStore is the single owner of the
  // `install-progress` listener), so "install from onboarding" and "install
  // from Settings" can never fight over progress state. On Windows the
  // installer's output shows in its console window, not here.
  // Card data and copy keys live in #lib/onboarding/engine-choices.ts.

  type OnboardingStatus = {
    has_config: boolean;
    engine: string;
    engine_name: string;
    voice: string;
    keyless: boolean;
    platform: string;
  };

  let step = $state<"engine" | "companion">("engine");
  let companionState = $state<CompanionSetupState | null>(null);
  let companionVerified = $state(false);
  let selectedEngine = $state("");
  let platform = $state("");
  let status = $state<OnboardingStatus | null>(null);
  let isLoading = $state(true);
  let isSaving = $state(false);
  // Install state per installer engine id. A missing key means not probed yet.
  let installed = $state<Record<string, boolean>>({});
  // Guards so a settled install run is handled (auto-complete / failure)
  // exactly once, even if the effect re-runs.
  let settledHandled = $state(false);

  const choices = $derived(visibleEngineChoices(platform));
  const recommendedId = RECOMMENDED_ENGINE_ID;
  const selectedChoice = $derived(choices.find((choice) => choice.id === selectedEngine));
  const installer = $derived(selectedChoice?.installer ?? null);
  const installerName = $derived(selectedChoice?.name ?? "");
  const installRun = $derived(installer ? installStore.run(installer) : undefined);
  const isInstalling = $derived(installRun?.running ?? false);
  // undefined while the probe runs; false when the local download is still missing.
  const isInstalled = $derived(installer ? installed[installer] : undefined);
  const needsInstall = $derived(installer !== null && isInstalled === false);

  async function probeInstalled(engine: string) {
    try {
      const s = await invoke<{ installed: boolean }>("engine_status", { engine });
      installed[engine] = s.installed;
    } catch {
      installed[engine] = false;
    }
  }

  onMount(async () => {
    const companionPromise = invoke<CompanionSetupState>("get_companion_setup_state").catch(
      () => null
    );
    try {
      status = await invoke<OnboardingStatus>("get_onboarding_status");
      platform = status.platform;
      selectedEngine = status.has_config ? status.engine : RECOMMENDED_ENGINE_ID;
    } catch (e) {
      // Without status the page still works: platform stays unknown, so only
      // the cross-platform cards show and tiny-voca is recommended.
      console.error("Failed to load onboarding status:", e);
      status = {
        has_config: false,
        engine: "tiny-voca",
        engine_name: "tiny-voca",
        voice: "M2",
        keyless: true,
        platform: ""
      };
      platform = "";
      selectedEngine = RECOMMENDED_ENGINE_ID;
    } finally {
      isLoading = false;
    }
    companionState = await companionPromise;
    for (const choice of visibleEngineChoices(platform)) {
      if (choice.installer) void probeInstalled(choice.installer);
    }
  });

  // A settled local install run either completes onboarding (exit 0) or
  // surfaces the failure and stays here for a retry / different choice.
  $effect(() => {
    const run = installRun;
    if (!run || run.running || settledHandled) return;
    settledHandled = true;
    if (run.exitCode === 0) {
      void finish(selectedEngine);
    }
  });

  async function finish(engineId: string) {
    isSaving = true;
    try {
      await invoke("complete_onboarding", { engine: engineId });
      if (!companionState) {
        companionState = await invoke<CompanionSetupState>("get_companion_setup_state").catch(
          () => null
        );
      }
      if (shouldShowCompanionOnboardingStep(companionState)) {
        step = "companion";
      } else {
        await goto("/");
      }
    } catch (e) {
      console.error("Failed to complete onboarding:", e);
      statusLine.show("error", $_("toast.error.saveFailed", { values: { error: String(e) } }));
    } finally {
      isSaving = false;
    }
  }

  async function startEngineInstall() {
    const engine = installer;
    if (!selectedChoice || !engine) return;
    settledHandled = false;
    if (!(await installStore.start(engine, selectedChoice.installVoices))) return;
    try {
      const output = await invoke<InstallOutput>("install_engine", {
        engine,
        voice: selectedChoice.installVoices,
        cuda: false
      });
      installStore.setOutput(engine, output);
    } catch (e) {
      installStore.fail(engine, `[ERROR] install did not start: ${String(e)}`);
      statusLine.show(
        "error",
        $_("toast.error.engineInstallStart", {
          values: { engine: selectedChoice.name, error: String(e) }
        })
      );
    }
  }

  function primaryAction() {
    if (needsInstall) {
      void startEngineInstall();
    } else {
      void finish(selectedEngine);
    }
  }

  let lastLogLine = $derived(installRun?.lines[(installRun?.lines.length ?? 0) - 1] ?? "");
</script>

{#if step === "companion"}
  <div class="flex min-h-dvh items-center justify-center p-4 sm:p-6">
    <div class="w-full max-w-xl space-y-4">
      <div class="space-y-1.5">
        <span
          class="bg-primary/10 text-primary inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium"
        >
          {$_("onboarding.companion.stepLabel")}
        </span>
        <h1 class="text-2xl font-bold tracking-tight sm:text-3xl">
          {$_("onboarding.companion.title")}
        </h1>
        <p class="text-muted-foreground text-sm">
          {$_("onboarding.companion.subtitle")}
        </p>
      </div>

      <CompanionInstallerCard
        initialState={companionState}
        onVerified={() => (companionVerified = true)}
      />

      <div class="flex items-center justify-between gap-3 pt-1">
        <Button variant="ghost" onclick={() => goto("/")}>
          {$_("onboarding.companion.skipForNow")}
        </Button>
        {#if companionVerified}
          <Button variant="default" onclick={() => goto("/")}>
            {$_("onboarding.companion.finish")}
          </Button>
        {/if}
      </div>
    </div>
  </div>
{:else}
  <div class="flex min-h-dvh items-center justify-center p-4 sm:p-8">
    <div class="w-full max-w-2xl">
      <div class="space-y-6">
        <!-- Header -->
        <div class="space-y-2">
          <h1 class="text-3xl font-bold tracking-tight sm:text-4xl">
            {$_("onboarding.welcome.title")}
          </h1>
          <p class="text-muted-foreground text-sm sm:text-base">
            {$_("onboarding.welcome.subtitle")}
          </p>
        </div>

        {#if isLoading}
          <div class="flex min-h-50 items-center justify-center">
            <div class="text-muted-foreground">{$_("onboarding.loading")}</div>
          </div>
        {:else}
          <!-- Engine choice -->
          <div class="border-border space-y-3 border-y py-6">
            <div class="flex items-start gap-3">
              <div class="bg-primary/10 text-primary rounded-sm p-2">
                <Volume2 class="h-5 w-5" />
              </div>
              <div class="space-y-1">
                <h2 class="text-lg font-semibold">{$_("onboarding.chooseEngine")}</h2>
                <p class="text-muted-foreground text-sm leading-relaxed">
                  {$_("onboarding.switchAnytime")}
                </p>
              </div>
            </div>

            <div class="mt-4 grid gap-3">
              {#each choices as choice (choice.id)}
                <button
                  type="button"
                  onclick={() => (selectedEngine = choice.id)}
                  class={selectedEngine === choice.id
                    ? "border-primary ring-primary bg-primary/5 rounded-lg border p-4 text-start transition-all focus-visible:ring-2 focus-visible:outline-none"
                    : "border-border hover:border-primary/60 rounded-lg border p-4 text-start transition-all focus-visible:ring-2 focus-visible:outline-none"}
                >
                  <div class="flex items-center justify-between gap-3">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="font-medium">{choice.name}</span>
                      {#if choice.id === recommendedId}
                        <span
                          class="bg-primary/10 text-primary inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
                        >
                          <Sparkles class="h-3 w-3" />
                          {$_("onboarding.recommended")}
                        </span>
                      {/if}
                      {#if choice.installer && installed[choice.installer]}
                        <span
                          class="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400"
                        >
                          <Check class="h-3 w-3" />
                          {$_("onboarding.installed")}
                        </span>
                      {/if}
                    </div>
                    {#if choice.keyless}
                      <span class="text-muted-foreground inline-flex items-center gap-1 text-xs">
                        <Zap class="h-3 w-3" />
                        {$_("onboarding.noKeyNeeded")}
                      </span>
                    {:else}
                      <span class="text-muted-foreground inline-flex items-center gap-1 text-xs">
                        <KeyRound class="h-3 w-3" />
                        {$_("onboarding.apiKeyInSettings")}
                      </span>
                    {/if}
                  </div>
                  <p class="text-muted-foreground mt-1.5 text-sm leading-relaxed">
                    {$_(choice.detailKey)}
                  </p>
                </button>
              {/each}
            </div>

            {#if installer}
              <!-- Local engine install status: stream here, or show the green verdict. -->
              <div class="border-border bg-muted/30 rounded-lg border p-3">
                {#if isInstalling}
                  <div class="flex items-start gap-2">
                    <Loader2 size={16} class="text-muted-foreground mt-0.5 animate-spin" />
                    <div class="min-w-0 flex-1">
                      <p class="text-sm font-medium">
                        {$_("onboarding.installingEngine", { values: { engine: installerName } })}
                      </p>
                      {#if installRun?.output === "console"}
                        <p class="text-muted-foreground mt-1 text-xs">
                          {$_("engines.installConsoleHint")}
                        </p>
                      {:else if lastLogLine}
                        <p
                          class="text-muted-foreground mt-1 truncate font-mono text-[11px]"
                          title={lastLogLine}
                        >
                          {lastLogLine}
                        </p>
                      {/if}
                    </div>
                  </div>
                {:else if installRun && !installRun.running && installRun.exitCode !== 0}
                  <div class="flex items-start justify-between gap-2">
                    <div class="flex items-start gap-2">
                      <AlertCircle size={16} class="text-destructive mt-0.5" />
                      <p class="text-destructive text-sm">{$_("onboarding.installFailed")}</p>
                    </div>
                    <Button variant="outline" size="sm" onclick={startEngineInstall}>
                      <RotateCw size={12} class="me-1" />
                      {$_("common.tryAgain")}
                    </Button>
                  </div>
                {:else if isInstalled}
                  <p
                    class="inline-flex items-center gap-1 text-sm text-emerald-600 dark:text-emerald-400"
                  >
                    <Check size={14} />
                    {$_("onboarding.engineReady", { values: { engine: installerName } })}
                  </p>
                {:else}
                  <p class="text-muted-foreground text-sm">
                    {$_("onboarding.engineInstallHint")}
                  </p>
                {/if}
              </div>
            {:else}
              <p class="text-muted-foreground mt-2 text-xs">
                {$_("onboarding.otherLocalEngines")}
              </p>
            {/if}
          </div>

          <StatusLine status={statusLine} class="mb-2" />

          <!-- Action Button -->
          <div class="flex flex-col gap-3 pt-2">
            <Button
              size="lg"
              onclick={primaryAction}
              disabled={isSaving ||
                isInstalling ||
                (installer !== null && isInstalled === undefined)}
              class="w-full"
            >
              {#if isSaving}
                {$_("common.saving")}
              {:else if isInstalling}
                <Loader2 size={14} class="me-2 animate-spin" />
                {$_("onboarding.installing")}
              {:else if needsInstall}
                <Download size={14} class="me-2" />
                {$_("onboarding.installEngineCta", { values: { engine: installerName } })}
              {:else}
                {$_("onboarding.complete")}
              {/if}
            </Button>
          </div>
        {/if}
      </div>
    </div>
  </div>
{/if}
