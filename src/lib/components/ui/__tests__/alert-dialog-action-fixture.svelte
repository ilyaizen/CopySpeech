<script lang="ts">
  import type { Component } from "svelte";
  import type { AlertDialog as AlertDialogPrimitive } from "bits-ui";
  import AlertDialog from "../alert-dialog/alert-dialog.svelte";
  import type { ButtonVariant } from "#lib/components/ui/button/index.js";

  // The action component is passed in so the same test can run against a copy of an older version.
  let {
    Action,
    variant
  }: {
    Action: Component<AlertDialogPrimitive.ActionProps & { variant?: ButtonVariant }>;
    variant?: ButtonVariant;
  } = $props();
</script>

<AlertDialog open>
  <Action {variant}>Confirm</Action>
</AlertDialog>
