<script lang="ts">
  import {
    HIGHLIGHT_STYLES,
    TEXT_SCALES,
    THEME_PREFERENCES,
    type HighlightStyle,
    type ReadingSettings,
    type TextScale,
    type ThemePreference
  } from "../settings";

  let {
    settings,
    onBack,
    onThemeChange,
    onTextScaleChange,
    onCaptionsChange,
    highlight,
    onHighlightChange,
    showNotificationSettings = false,
    onOpenNotificationSettings
  }: {
    settings: ReadingSettings;
    onBack: () => void;
    onThemeChange: (theme: ThemePreference) => void;
    onTextScaleChange: (textScale: TextScale) => void;
    onCaptionsChange: (captions: boolean) => void;
    highlight: HighlightStyle;
    onHighlightChange: (highlight: HighlightStyle) => void;
    showNotificationSettings?: boolean;
    onOpenNotificationSettings?: () => void;
  } = $props();

  const themeLabels = {
    system: "System",
    light: "Light",
    dark: "Dark"
  } satisfies Record<ThemePreference, string>;
  const textScaleLabels = {
    small: "Small",
    medium: "Medium",
    large: "Large",
    xlarge: "Extra large"
  } satisfies Record<TextScale, string>;
  const highlightLabels = {
    pill: "Fill",
    underline: "Underline",
    color: "Color"
  } satisfies Record<HighlightStyle, string>;

  // Arrow keys move the selection within a segmented control, as in a native radio group.
  function handleSegmentKeys(event: KeyboardEvent, count: number, select: (index: number) => void) {
    // SAFETY: handleSegmentKeys is only bound to the segment buttons, so currentTarget is one of them.
    const button = event.currentTarget as HTMLButtonElement;
    const buttons = Array.from(
      button.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []
    );
    const current = buttons.indexOf(button);
    let next = -1;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (current + 1) % count;
    if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (current - 1 + count) % count;
    if (next < 0) return;
    event.preventDefault();
    select(next);
    buttons[next]?.focus();
  }
</script>

<div class="screen">
  <header class="app-header">
    <button class="btn btn-secondary" aria-label="Back" onclick={onBack}>Back</button>
    <h1 class="screen-title">Settings</h1>
  </header>

  <div class="screen-body">
    <section class="card" aria-labelledby="settings-appearance">
      <h2 class="section-title" id="settings-appearance">Appearance</h2>

      <div class="segmented" role="radiogroup" aria-labelledby="settings-theme-label">
        <span class="hint sr-only" id="settings-theme-label">Theme</span>
        {#each THEME_PREFERENCES as theme, index (theme)}
          <button
            class="segment"
            role="radio"
            aria-checked={settings.theme === theme}
            tabindex={settings.theme === theme ? 0 : -1}
            onclick={() => onThemeChange(theme)}
            onkeydown={(event) =>
              handleSegmentKeys(event, THEME_PREFERENCES.length, (next) =>
                onThemeChange(THEME_PREFERENCES[next])
              )}
            data-index={index}>{themeLabels[theme]}</button
          >
        {/each}
      </div>

      <div class="segmented" role="radiogroup" aria-labelledby="settings-text-label">
        <span class="hint sr-only" id="settings-text-label">Reading text size</span>
        {#each TEXT_SCALES as scale, index (scale)}
          <button
            class="segment"
            role="radio"
            aria-checked={settings.textScale === scale}
            tabindex={settings.textScale === scale ? 0 : -1}
            onclick={() => onTextScaleChange(scale)}
            onkeydown={(event) =>
              handleSegmentKeys(event, TEXT_SCALES.length, (next) =>
                onTextScaleChange(TEXT_SCALES[next])
              )}
            data-index={index}>{textScaleLabels[scale]}</button
          >
        {/each}
      </div>

      <p class="text-sample" aria-label="Sample reading text">
        The quick brown fox jumps over the lazy dog.
      </p>
    </section>

    <section class="card" aria-labelledby="settings-reading">
      <h2 class="section-title" id="settings-reading">Reading</h2>
      <button
        class="switch-row"
        role="switch"
        aria-checked={settings.captions}
        aria-label="Live captions"
        onclick={() => onCaptionsChange(!settings.captions)}
      >
        <span>Live captions</span>
        <span class="switch-state">{settings.captions ? "On" : "Off"}</span>
        <span class="switch-track" aria-hidden="true"></span>
      </button>
      <p class="hint">Highlights the word being spoken while reading.</p>

      <div class="segmented" role="radiogroup" aria-labelledby="settings-highlight-label">
        <span class="hint sr-only" id="settings-highlight-label">Caption style</span>
        {#each HIGHLIGHT_STYLES as style, index (style)}
          <button
            class="segment"
            role="radio"
            aria-checked={highlight === style}
            tabindex={highlight === style ? 0 : -1}
            onclick={() => onHighlightChange(style)}
            onkeydown={(event) =>
              handleSegmentKeys(event, HIGHLIGHT_STYLES.length, (next) =>
                onHighlightChange(HIGHLIGHT_STYLES[next])
              )}
            data-index={index}>{highlightLabels[style]}</button
          >
        {/each}
      </div>

      {#if showNotificationSettings}
        <button class="btn btn-secondary btn-block" onclick={onOpenNotificationSettings}
          >Notification settings</button
        >
      {/if}
    </section>

    <section class="card" aria-labelledby="settings-about">
      <h2 class="section-title" id="settings-about">About</h2>
      <p class="about-text"><strong>CopySpeech 1.0</strong></p>
      <p class="about-text">Kale TTS runs on your device. No internet access.</p>
      <p class="hint">Voice and speed are set on the launcher screen.</p>
    </section>
  </div>
</div>
