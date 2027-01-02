<script lang="ts">
  import { cn } from "#lib/utils.js";

  let { checked = false, disabled = false, onchange, class: className, ...props }: Props = $props();

  interface Props {
    checked?: boolean;
    disabled?: boolean;
    onchange?: (event: Event) => void;
    class?: string;
  }

  // svelte-ignore state_referenced_locally
  let internalChecked = $state(checked);

  function handleToggle() {
    if (disabled) return;
    internalChecked = !internalChecked;
    onchange?.(new Event("change"));
  }
</script>

<button
  type="button"
  role="checkbox"
  aria-checked={internalChecked}
  {disabled}
  class={cn(
    "peer border-input ring-offset-background focus-visible:border-ring focus-visible:ring-ring/50 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border transition-all focus-visible:ring-[3px] focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50",
    internalChecked
      ? "text-primary-foreground border-transparent [background-image:var(--primary-gradient)] [box-shadow:var(--key-top-highlight),var(--key-bottom-shadow)]"
      : "bg-well text-accent-foreground hover:bg-accent [box-shadow:var(--well-inset-shadow)]",
    className
  )}
  {...props}
  onclick={handleToggle}
>
  {#if internalChecked}
    <svg
      xmlns="http://www.w3.org/2000/svg"
      class="h-3 w-3"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="3"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <polyline points="20 6 9 17 4 12"></polyline>
    </svg>
  {/if}
</button>
