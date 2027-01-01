<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { _ } from "svelte-i18n";
  import { Check, Copy } from "@lucide/svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import { SettingRow } from "#lib/components/ui/setting-row/index.js";
  import { Switch } from "#lib/components/ui/switch/index.js";
  import HotkeyCapture from "#lib/components/hotkey-capture.svelte";
  import { invoke, isTauri } from "#lib/services/tauri";
  import {
    BINDING_FILES,
    buildBindingSnippet,
    copiedHoldMs,
    type BindingTarget
  } from "#lib/utils/hotkey-binding";
  import type { AppConfig } from "#lib/types";

  let {
    localConfig = $bindable(),
    errors
  }: {
    localConfig: AppConfig;
    errors: Record<string, string>;
  } = $props();

  function handleShortcutChange(value: string) {
    localConfig.hotkey.shortcut = value;
  }

  function handleShortcutClear() {
    localConfig.hotkey.enabled = false;
  }

  // Set only on Wayland, where CopySpeech cannot register the shortcut itself.
  let bindingTarget = $state<BindingTarget | null>(null);
  // The line to add for the shortcut as it stands in this form, before Save.
  let snippet = $derived(
    bindingTarget ? buildBindingSnippet(bindingTarget, localConfig.hotkey.shortcut) : null
  );
  let copied = $state(false);
  let copyFailed = $state(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  onMount(() => {
    if (!isTauri) return;
    invoke<BindingTarget | null>("get_hotkey_binding_target")
      .then((target) => {
        bindingTarget = target ?? null;
      })
      .catch(() => {
        bindingTarget = null;
      });
  });

  onDestroy(() => clearTimeout(copiedTimer));

  // Keeps a file name readable inside a right-to-left sentence. Built from char
  // codes so the source holds no bidi control characters.
  const LTR_ISOLATE = String.fromCharCode(0x2066);
  const POP_ISOLATE = String.fromCharCode(0x2069);
  function ltr(text: string): string {
    return `${LTR_ISOLATE}${text}${POP_ISOLATE}`;
  }

  async function copySnippet() {
    // While Copied shows, a click does nothing: a second copy inside the double-copy window
    // would be read aloud by CopySpeech itself.
    if (!isTauri || !snippet || copied) return;
    copyFailed = false;
    try {
      await invoke<void>("copy_companion_text", { text: snippet });
      copied = true;
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        copied = false;
      }, copiedHoldMs(localConfig.trigger.double_copy_window_ms));
    } catch {
      copyFailed = true;
    }
  }
</script>

<div class="space-y-3">
  <SettingRow label={$_("settings.hotkey.enable")} tooltip={$_("settings.hotkey.enableTooltip")}>
    <Switch id="hotkey-enabled" bind:checked={localConfig.hotkey.enabled} />
  </SettingRow>

  {#if localConfig.hotkey.enabled}
    <SettingRow
      label={$_("settings.hotkey.globalHotkey")}
      tooltip={$_("settings.hotkey.globalHotkeyTooltip")}
    >
      <HotkeyCapture
        value={localConfig.hotkey.shortcut}
        disabled={!localConfig.hotkey.enabled}
        onchange={handleShortcutChange}
        onclear={handleShortcutClear}
      />
    </SettingRow>
    {#if errors.hotkey}
      <p class="text-destructive text-sm">
        {errors.hotkey}
      </p>
    {/if}
    {#if bindingTarget && !snippet}
      <p class="text-sm">{$_("settings.hotkey.waylandUnmappable")}</p>
    {:else if bindingTarget && snippet}
      <div class="space-y-2 text-sm">
        <p>
          {#if bindingTarget === "other"}
            {$_("settings.hotkey.waylandLeadOther")}
          {:else}
            {$_("settings.hotkey.waylandLead", {
              values: { file: ltr(BINDING_FILES[bindingTarget]) }
            })}
          {/if}
        </p>
        <div class="flex items-start gap-2">
          <pre
            dir="ltr"
            class="bg-muted/50 min-w-0 flex-1 rounded-md border p-2 text-left font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">{snippet}</pre>
          <Button variant="outline" size="sm" class="shrink-0" onclick={copySnippet}>
            {#if copied}
              <Check class="size-3.5" />
              {$_("settings.hotkey.waylandCopied")}
            {:else}
              <Copy class="size-3.5" />
              {$_("settings.hotkey.waylandCopy")}
            {/if}
          </Button>
        </div>
        {#if copyFailed}
          <p class="text-destructive">{$_("toast.error.copyToClipboard")}</p>
        {/if}
        {#if bindingTarget !== "other"}
          <p>{$_("settings.hotkey.waylandReplaces")}</p>
        {/if}
        <p class="text-muted-foreground text-xs">{$_("settings.hotkey.waylandTools")}</p>
      </div>
    {/if}
  {/if}
</div>
