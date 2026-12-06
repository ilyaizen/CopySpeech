<script lang="ts">
  import { cn } from "#lib/utils.js";
  import type { InlineStatus } from "#lib/inline-status.svelte";

  let { status, class: className }: { status: InlineStatus; class?: string } = $props();
</script>

{#if status.current}
  <p
    role={status.current.kind === "error" ? "alert" : "status"}
    class={cn(
      "text-xs",
      status.current.kind === "error" ? "text-destructive" : "text-muted-foreground",
      className
    )}
  >
    {status.current.text}
  </p>
{/if}
