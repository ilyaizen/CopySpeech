<script lang="ts" module>
  import type { TabsTriggerProps, TabsContext } from "./tabs.svelte";
  export type { TabsTriggerProps };
</script>

<script lang="ts">
  import { cn } from "#lib/utils.js";
  import { getContext, onMount, tick } from "svelte";

  let {
    class: className,
    value,
    disabled = false,
    children,
    ...restProps
  }: TabsTriggerProps = $props();

  const ctx = getContext<TabsContext>("tabs-context");

  // Track the current tab value from context
  let currentValue = $state(ctx.getValue());

  // Subscribe to tab changes using onMount
  onMount(() => {
    const unsubscribe = ctx.subscribe(async (v) => {
      currentValue = v;
      await tick();
    });
    return unsubscribe;
  });

  const isActive = $derived(currentValue === value);

  function handleClick() {
    if (!disabled) {
      ctx.setValue(value);
    }
  }
</script>

<button
  type="button"
  role="tab"
  aria-selected={isActive}
  {disabled}
  data-slot="tabs-trigger"
  data-state={isActive ? "active" : "inactive"}
  class={cn(
    "inline-flex items-center justify-center rounded-sm px-3 py-1 text-sm font-medium whitespace-nowrap transition-all",
    "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] focus-visible:outline-none",
    "disabled:pointer-events-none disabled:opacity-50",
    isActive
      ? "text-primary-foreground [background-image:var(--primary-gradient)] [box-shadow:var(--key-top-highlight),var(--key-bottom-shadow)]"
      : "text-muted-foreground hover:text-foreground",
    className
  )}
  onclick={handleClick}
  {...restProps}
>
  {@render children?.()}
</button>
