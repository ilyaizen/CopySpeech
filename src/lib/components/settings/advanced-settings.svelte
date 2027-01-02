<script lang="ts">
  import { SettingRow } from "#lib/components/ui/setting-row/index.js";
  import { Switch } from "#lib/components/ui/switch/index.js";
  import { Select } from "#lib/components/ui/select/index.js";
  import { Slider } from "#lib/components/ui/slider/index.js";
  import {
    Collapsible as CollapsibleRoot,
    CollapsibleTrigger,
    CollapsibleContent
  } from "#lib/components/ui/collapsible/index.js";
  import { ChevronRight } from "@lucide/svelte";
  import CompanionInstallerCard from "#lib/components/companion-installer-card.svelte";
  import HotkeySettings from "#lib/components/settings/hotkey-settings.svelte";
  import { experimentalReveal } from "#lib/stores/experimental-reveal.svelte";
  import type { AppConfig, HudPosition, MarkdownSanitizationConfig } from "#lib/types";
  import { _ } from "svelte-i18n";

  let {
    localConfig = $bindable(),
    errors
  }: { localConfig: AppConfig; errors: Record<string, string> } = $props();

  const HUD_OPTIONS = [
    { value: "disabled", label: "Disabled" },
    { value: "top-left", label: $_("settings.hud.topLeft") },
    { value: "top-center", label: $_("settings.hud.topCenter") },
    { value: "top-right", label: $_("settings.hud.topRight") },
    { value: "bottom-left", label: $_("settings.hud.bottomLeft") },
    { value: "bottom-center", label: $_("settings.hud.bottomCenter") },
    { value: "bottom-right", label: $_("settings.hud.bottomRight") }
  ];

  let hudValue = $derived(localConfig.hud.enabled ? localConfig.hud.position : "disabled");

  // The whole Experimental section stays hidden until seven clicks on the
  // Sanitization info button unlock it; the saved config never reveals it.
  const showExperimental = $derived(experimentalReveal.revealed);

  function handleHudChange(e: Event) {
    // SAFETY: this handler is only bound to the HUD <select>, whose target is that element.
    const target = e.target as HTMLSelectElement;
    const value = target.value;

    if (value === "disabled") {
      localConfig.hud.enabled = false;
    } else {
      localConfig.hud.enabled = true;
      // SAFETY: the only non-disabled option values are the HudPosition ids.
      localConfig.hud.position = value as HudPosition;
    }
  }

  // The seven per-syntax toggles stay collapsed by default so the section
  // remains scannable; the trigger expands them in place.
  let markdownOptionsOpen = $state(false);

  function updateSanitization(updates: Partial<AppConfig["sanitization"]>) {
    Object.assign(localConfig.sanitization, updates);
  }

  function updateMarkdown(field: keyof MarkdownSanitizationConfig, value: boolean) {
    localConfig.sanitization.markdown[field] = value;
  }

  const markdownToggles: {
    key: keyof MarkdownSanitizationConfig;
    labelKey: string;
    tooltipKey: string;
  }[] = [
    {
      key: "strip_code_blocks",
      labelKey: "stripCodeBlocks",
      tooltipKey: "stripCodeBlocksDescription"
    },
    {
      key: "strip_inline_code",
      labelKey: "stripInlineCode",
      tooltipKey: "stripInlineCodeDescription"
    },
    { key: "strip_headers", labelKey: "stripHeaders", tooltipKey: "stripHeadersDescription" },
    { key: "strip_links", labelKey: "stripLinks", tooltipKey: "stripLinksDescription" },
    {
      key: "strip_bold_italic",
      labelKey: "stripBoldItalic",
      tooltipKey: "stripBoldItalicDescription"
    },
    { key: "strip_lists", labelKey: "stripLists", tooltipKey: "stripListsDescription" },
    {
      key: "strip_blockquotes",
      labelKey: "stripBlockquotes",
      tooltipKey: "stripBlockquotesDescription"
    }
  ];
</script>

<div>
  {#if showExperimental}
    <div>
      <SettingRow
        label={`${$_("settings.general.experimental")} (Alpha)`}
        tooltip={$_("settings.general.experimentalDescription")}
      >
        <Switch
          id="experimental-enabled"
          aria-label={`${$_("settings.general.experimental")} (Alpha)`}
          bind:checked={localConfig.general.experimental_enabled}
        />
      </SettingRow>
      {#if localConfig.general.experimental_enabled === true}
        <div class="border-border mt-3 space-y-3 border-s ps-4">
          <HotkeySettings bind:localConfig {errors} />
          <SettingRow label={$_("common.effects")} tooltip={$_("settings.general.profileEffects")}>
            <Switch
              id="effects-enabled"
              aria-label={$_("common.effects")}
              bind:checked={localConfig.general.effects_enabled}
            />
          </SettingRow>
          <SettingRow
            label={$_("settings.general.autoSave")}
            tooltip={$_("settings.general.autoSaveDescription")}
          >
            <Switch
              id="auto-save-profiles"
              aria-label={$_("settings.general.autoSave")}
              bind:checked={localConfig.general.auto_save_profiles}
            />
          </SettingRow>
          <SettingRow
            label={$_("settings.history.enabled")}
            tooltip={$_("settings.history.enabledDescription")}
          >
            <Switch
              id="history-enabled"
              aria-label={$_("settings.history.enabled")}
              bind:checked={localConfig.history.enabled}
            />
          </SettingRow>
          <SettingRow
            label={$_("settings.postProcess.enabled")}
            tooltip={$_("settings.postProcess.enabledDescription")}
          >
            <Switch
              id="post-process-enabled"
              aria-label={$_("settings.postProcess.enabled")}
              bind:checked={localConfig.post_process.enabled}
            />
          </SettingRow>
          <SettingRow
            label={$_("settings.hud.overlay")}
            tooltip={$_("settings.hud.enabledDescription")}
          >
            <Switch
              id="hud-enabled"
              aria-label={$_("settings.hud.overlay")}
              bind:checked={localConfig.hud.enabled}
            />
          </SettingRow>
          {#if localConfig.hud.enabled}
            <SettingRow
              label={$_("settings.hud.position")}
              tooltip={$_("settings.hud.positionDescription")}
            >
              <Select
                id="hud-position"
                options={HUD_OPTIONS}
                value={hudValue}
                onchange={handleHudChange}
                class="w-40"
              />
            </SettingRow>
          {/if}

          <div class="settings-separator border-border my-5 border-t"></div>

          <SettingRow
            label={$_("settings.playback.captionAnimation")}
            tooltip={$_("settings.playback.captionAnimationDescription")}
          >
            <Switch
              id="caption-animation"
              aria-label={$_("settings.playback.captionAnimation")}
              bind:checked={localConfig.playback.caption_animation}
            />
          </SettingRow>
          <SettingRow
            label={$_("settings.appearance.monoFont")}
            tooltip={$_("settings.appearance.monoFontTooltip")}
          >
            <Switch
              id="mono-font"
              aria-label={$_("settings.appearance.monoFont")}
              bind:checked={localConfig.general.mono_font_enabled}
            />
          </SettingRow>

          <div class="settings-separator border-border my-5 border-t"></div>

          <SettingRow
            label={$_("settings.playback.streaming")}
            tooltip={$_("settings.playback.streamingDescription")}
          >
            <Switch
              id="playback-streaming"
              aria-label={$_("settings.playback.streaming")}
              bind:checked={localConfig.playback.streaming_enabled}
            />
          </SettingRow>
          <SettingRow
            label={$_("settings.playback.duckLevel")}
            tooltip={$_("settings.playback.duckLevelDescription")}
          >
            <div class="flex items-center gap-3">
              <span class="text-muted-foreground w-10 text-end text-sm tabular-nums"
                >{localConfig.playback.duck.level_percent}%</span
              >
              <Slider
                id="duck-level"
                aria-label={$_("settings.playback.duckLevel")}
                min={0}
                max={100}
                step={5}
                bind:value={localConfig.playback.duck.level_percent}
                class="w-32"
              />
            </div>
          </SettingRow>

          <div class="settings-separator border-border my-5 border-t"></div>

          <SettingRow
            label={$_("settings.sanitization.markdown")}
            tooltip={$_("settings.sanitization.markdownDescription")}
          >
            <Switch
              id="markdown-enabled"
              checked={localConfig.sanitization.markdown.enabled}
              onchange={(v) =>
                updateSanitization({
                  markdown: { ...localConfig.sanitization.markdown, enabled: v }
                })}
            />
          </SettingRow>

          {#if localConfig.sanitization.markdown.enabled}
            <CollapsibleRoot bind:open={markdownOptionsOpen}>
              <CollapsibleTrigger
                class="text-muted-foreground hover:text-foreground -ms-1 inline-flex items-center gap-1 rounded-sm text-sm font-medium transition-colors"
              >
                <ChevronRight
                  class="h-4 w-4 transition-transform {markdownOptionsOpen ? 'rotate-90' : ''}"
                />
                {$_("settings.sanitization.syntaxOptions")}
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div class="border-border ms-2 mt-3 space-y-3 border-s-2 ps-4">
                  {#each markdownToggles as toggle}
                    <SettingRow
                      label={$_(`settings.sanitization.${toggle.labelKey}`)}
                      tooltip={$_(`settings.sanitization.${toggle.tooltipKey}`)}
                    >
                      <Switch
                        id={`markdown-${toggle.key}`}
                        checked={localConfig.sanitization.markdown[toggle.key]}
                        onchange={(v) => updateMarkdown(toggle.key, v)}
                      />
                    </SettingRow>
                  {/each}
                </div>
              </CollapsibleContent>
            </CollapsibleRoot>
          {/if}

          <SettingRow
            label={$_("settings.sanitization.ttsNormalization")}
            tooltip={$_("settings.sanitization.ttsNormalizationDescription")}
          >
            <Switch
              id="tts-normalization-enabled"
              checked={localConfig.sanitization.tts_normalization.enabled}
              onchange={(v) =>
                updateSanitization({
                  tts_normalization: {
                    ...localConfig.sanitization.tts_normalization,
                    enabled: v
                  }
                })}
            />
          </SettingRow>

          <div class="settings-separator border-border my-5 border-t"></div>

          <div>
            <h3 class="settings-category mb-3">{$_("settings.sections.browserCompanion")}</h3>
            <CompanionInstallerCard compact />
          </div>
        </div>
      {/if}
    </div>
  {/if}
</div>
