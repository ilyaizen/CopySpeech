<script lang="ts" module>
  import { cn } from "#lib/utils.js";
  import type { HTMLButtonAttributes } from "svelte/elements";

  export type SwitchProps = Omit<HTMLButtonAttributes, "onchange"> & {
    class?: string;
    checked?: boolean;
    disabled?: boolean;
    id?: string;
    name?: string;
    "aria-label"?: string;
    onchange?: (checked: boolean) => void;
  };
</script>

<script lang="ts">
  let {
    class: className,
    checked = $bindable(false),
    disabled = false,
    id,
    name,
    "aria-label": ariaLabel,
    onchange,
    ...restProps
  }: SwitchProps = $props();

  function handleClick() {
    if (disabled) return;
    checked = !checked;
    onchange?.(checked);
  }

  function handleKeydown(e: KeyboardEvent) {
    if (disabled) return;
    if (e.key === " " || e.key === "Enter") {
      e.preventDefault();
      checked = !checked;
      onchange?.(checked);
    }
  }
</script>

<button
  type="button"
  role="switch"
  aria-checked={checked}
  aria-label={ariaLabel}
  {id}
  {name}
  {disabled}
  data-slot="switch"
  class={cn(
    "peer inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 transition-colors",
    "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] focus-visible:outline-none",
    "disabled:cursor-not-allowed disabled:opacity-50",
    checked
      ? "border-transparent [background-image:var(--primary-gradient)] [box-shadow:var(--key-top-highlight),var(--key-bottom-shadow)]"
      : "bg-well border-input [box-shadow:var(--well-inset-shadow)]",
    className
  )}
  onclick={handleClick}
  onkeydown={handleKeydown}
  {...restProps}
>
  <span
    class={cn(
      "pointer-events-none block h-4 w-4 rounded-full transition-transform",
      checked ? "bg-thumb translate-x-4 shadow-sm rtl:-translate-x-4" : "bg-thumb-off translate-x-0"
    )}
  ></span>
</button>
