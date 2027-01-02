<script lang="ts">
  import { SettingRow } from "#lib/components/ui/setting-row/index.js";
  import { Switch } from "#lib/components/ui/switch/index.js";
  import { _ } from "svelte-i18n";
  import { experimentalReveal } from "#lib/stores/experimental-reveal.svelte";
  import type { AppConfig } from "#lib/types";

  let {
    localConfig = $bindable()
  }: {
    localConfig: AppConfig;
  } = $props();
</script>

<div class="space-y-3">
  <SettingRow
    label={$_("settings.sanitization.enabled")}
    tooltip={$_("settings.sanitization.enabledDescription")}
    onInfoClick={() => experimentalReveal.click()}
  >
    <Switch id="sanitization-enabled" bind:checked={localConfig.sanitization.enabled} />
  </SettingRow>
</div>
