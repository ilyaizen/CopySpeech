<script lang="ts">
  import { splitTextSegments, type TextSegment } from "../captions";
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

  // The text is split into words once per text, not once per progress update.
  let segmentSource: string | null = null;
  let segmentList: TextSegment[] = [];
  function segmentsOf(text: string): TextSegment[] {
    if (text !== segmentSource) {
      segmentSource = text;
      segmentList = splitTextSegments(text);
    }
    return segmentList;
  }
  const segments = $derived(segmentsOf(snapshot.text));
  const activeStart = $derived(snapshot.caption ? snapshot.caption.start : -1);

  let textEl = $state<HTMLDivElement>();
  let scrolledFor: number | null = null;

  // Scroll only when the active word has moved outside the visible part of the text box,
  // and only once per word, so a pause or a manual scroll is not undone.
  $effect(() => {
    const caption = snapshot.caption;
    if (!caption) {
      scrolledFor = null;
      return;
    }
    if (!textEl || caption.start === scrolledFor) return;
    scrolledFor = caption.start;
    const word = textEl.querySelector<HTMLElement>(".word.active");
    if (!word) return;
    const box = textEl.getBoundingClientRect();
    const rect = word.getBoundingClientRect();
    if (rect.top < box.top || rect.bottom > box.bottom) {
      word.scrollIntoView({ block: "nearest" });
    }
  });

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
    <div class="reading-text" role="region" aria-label="Text being read" bind:this={textEl}>
      {#each segments as segment}{#if segment.word}<span
            class={{ word: true, active: segment.start === activeStart }}>{segment.text}</span
          >{:else}{segment.text}{/if}{/each}
    </div>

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
