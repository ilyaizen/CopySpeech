<script lang="ts">
  import type { ReadingSnapshot } from "../reading-controller";

  let {
    snapshot,
    onPause,
    onResume,
    onStop
  }: {
    snapshot: ReadingSnapshot;
    onPause: () => void;
    onResume: () => void;
    onStop: () => void;
  } = $props();

  const statusLabel = $derived(
    snapshot.status === "preparing"
      ? "Preparing"
      : snapshot.status === "speaking"
        ? "Speaking"
        : snapshot.status === "paused"
          ? "Paused"
          : snapshot.status === "error"
            ? "Problem"
            : snapshot.status === "gated"
              ? "Not spoken"
              : "Idle"
  );
  const canPause = $derived(snapshot.status === "speaking" || snapshot.status === "preparing");
  const canResume = $derived(snapshot.status === "paused");
  const showTransport = $derived(canPause || canResume);
  const doneLabel = $derived(
    snapshot.status === "gated" || snapshot.status === "error" ? "Done" : "Stop"
  );
</script>

<div class="screen">
  <header class="app-header">
    <span class="app-brand"><span class="app-mark" aria-hidden="true"></span>CopySpeech</span>
    <span class="status-pill" role="status">{statusLabel}</span>
  </header>

  <div class="screen-body">
    <div class="reading-text" role="region" aria-label="Text being read">{snapshot.text}</div>

    {#if snapshot.message}
      <p class="message message-error" role="alert">{snapshot.message}</p>
    {/if}

    {#if showTransport}
      <p class="hint">Playback continues in the notification when you leave the app.</p>
    {/if}

    <div class="actions">
      {#if canPause}
        <button class="btn btn-outline" onclick={onPause}>Pause</button>
      {:else if canResume}
        <button class="btn btn-primary" onclick={onResume}>Resume</button>
      {/if}
      {#if doneLabel === "Stop"}
        <button class="btn btn-destructive" onclick={onStop}>Stop</button>
      {:else}
        <button class="btn btn-primary" onclick={onStop}>Done</button>
      {/if}
    </div>
  </div>
</div>
