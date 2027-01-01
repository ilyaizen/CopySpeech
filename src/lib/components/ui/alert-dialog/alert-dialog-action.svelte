<script lang="ts">
  import { AlertDialog as AlertDialogPrimitive } from "bits-ui";
  import { buttonVariants, type ButtonVariant } from "#lib/components/ui/button/index.js";
  import { cn } from "#lib/utils.js";

  // Takes a variant like Button. Passing buttonVariants({ variant }) as class
  // would merge it on top of the default variant's primary gradient, so the
  // destructive colour never shows.
  let {
    ref = $bindable(null),
    class: className,
    variant = "default",
    ...restProps
  }: AlertDialogPrimitive.ActionProps & { variant?: ButtonVariant } = $props();
</script>

<AlertDialogPrimitive.Action
  bind:ref
  data-slot="alert-dialog-action"
  class={cn(buttonVariants({ variant }), className)}
  {...restProps}
/>
