<script lang="ts" module>
  // Each row gets a unique id so its visible label can name the controls inside it.
  let nextLabelId = 0;
</script>

<script lang="ts">
  import { Label } from "#lib/components/ui/label/index.js";
  import InfoTooltip from "#lib/components/ui/info-tooltip.svelte";
  import { labelControls } from "#lib/utils/label-controls.js";
  import type { Snippet } from "svelte";

  let {
    label,
    tooltip,
    onInfoClick,
    children
  }: {
    label: string;
    tooltip?: string;
    onInfoClick?: () => void;
    children: Snippet;
  } = $props();

  const labelId = `setting-label-${nextLabelId++}`;
</script>

<div
  class="settings-row flex min-h-9 min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2"
>
  <div class="flex min-w-0 items-center gap-1.5">
    <Label id={labelId}>{label}</Label>
    {#if tooltip}
      <InfoTooltip text={tooltip} {label} onTriggerClick={onInfoClick} />
    {/if}
  </div>
  <div
    class="flex max-w-full min-w-0 items-center justify-end [&>*]:max-w-full"
    {@attach (node: HTMLElement) => labelControls(node, labelId)}
  >
    {@render children()}
  </div>
</div>
