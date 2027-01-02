<script lang="ts">
  import { Progress as ProgressPrimitive } from "bits-ui";
  import { cn, type WithoutChildrenOrChild } from "#lib/utils.js";

  let {
    ref = $bindable(null),
    class: className,
    max = 100,
    value,
    ...restProps
  }: WithoutChildrenOrChild<ProgressPrimitive.RootProps> = $props();
</script>

<ProgressPrimitive.Root
  bind:ref
  data-slot="progress"
  class={cn(
    "bg-well relative flex h-1 w-full items-center overflow-x-hidden rounded-full [box-shadow:var(--well-inset-shadow)]",
    className
  )}
  {value}
  {max}
  {...restProps}
>
  <div
    data-slot="progress-indicator"
    class="size-full flex-1 rounded-full [background-image:var(--primary-gradient)] transition-all"
    style="transform: translateX(-{100 - (value ?? 0)}%)"
  ></div>
</ProgressPrimitive.Root>
