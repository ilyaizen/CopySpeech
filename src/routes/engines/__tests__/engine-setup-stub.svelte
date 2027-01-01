<script lang="ts">
  import type { AppConfig } from "#lib/types";

  // Stands in for the engine form in the page test: one toggle that edits the bound config.
  let { localConfig = $bindable() }: { localConfig: AppConfig | null } = $props();
</script>

<button
  type="button"
  onclick={() => {
    if (localConfig)
      localConfig.playback.streaming_enabled = !localConfig.playback.streaming_enabled;
  }}>Toggle streaming</button
>
<button
  type="button"
  onclick={() => {
    if (localConfig) localConfig.general.mono_font_enabled = !localConfig.general.mono_font_enabled;
  }}>Toggle mono font</button
>
