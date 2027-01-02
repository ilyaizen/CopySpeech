<script lang="ts">
  import { _ } from "svelte-i18n";
  import { Info } from "@lucide/svelte";
  import * as Tooltip from "#lib/components/ui/tooltip/index.js";

  let {
    text,
    detail,
    label,
    onTriggerClick
  }: {
    text: string;
    detail?: string;
    label?: string;
    onTriggerClick?: () => void;
  } = $props();

  // Name the trigger after the setting it describes, so "More info" is not 52 identical buttons.
  const triggerName = $derived(
    label ? `${label}, ${$_("common.moreInfo")}` : $_("common.moreInfo")
  );
</script>

<!-- Provider delay 100 ms: Handy-style snappy tooltips; only the delay is
     set here, so each instance does not need its own provider wrapper. -->
<Tooltip.Provider delayDuration={100}>
  <Tooltip.Root>
    <Tooltip.Trigger
      class="text-muted-foreground hover:text-foreground focus-visible:border-ring focus-visible:ring-ring/50 inline-flex h-6 w-6 items-center justify-center rounded-sm transition-colors focus-visible:ring-[3px] focus-visible:outline-none"
      aria-label={triggerName}
      onclick={onTriggerClick}
    >
      <Info class="h-3.5 w-3.5" />
    </Tooltip.Trigger>
    <Tooltip.Content>
      <p class="max-w-md text-sm whitespace-normal">{text}</p>
      {#if detail}
        <p class="mt-1 max-w-md text-sm whitespace-normal">{detail}</p>
      {/if}
    </Tooltip.Content>
  </Tooltip.Root>
</Tooltip.Provider>
