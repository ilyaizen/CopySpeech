<script lang="ts" module>
  import type { TabsListProps } from "./tabs.svelte";
  export type { TabsListProps };
</script>

<script lang="ts">
  import { cn } from "#lib/utils.js";

  let { class: className, children, ...restProps }: TabsListProps = $props();
</script>

<div
  data-slot="tabs-list"
  class={cn(
    "bg-well inline-flex h-9 items-center justify-center rounded-md p-1 [box-shadow:var(--well-inset-shadow)]",
    className
  )}
  {...restProps}
>
  {@render children?.()}
</div>
