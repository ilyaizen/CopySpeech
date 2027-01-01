<script lang="ts">
  import type { AppConfig } from "#lib/types";

  // Stands in for the profile manager in the page test: two toggles that edit the bound config.
  let { localConfig = $bindable() }: { localConfig: AppConfig | null } = $props();
</script>

<button
  type="button"
  aria-pressed={localConfig?.playback.streaming_enabled}
  onclick={() => {
    if (localConfig)
      localConfig.playback.streaming_enabled = !localConfig.playback.streaming_enabled;
  }}>Toggle streaming</button
>
<button
  type="button"
  aria-pressed={localConfig?.general.mono_font_enabled}
  onclick={() => {
    if (localConfig) localConfig.general.mono_font_enabled = !localConfig.general.mono_font_enabled;
  }}>Toggle mono font</button
>
