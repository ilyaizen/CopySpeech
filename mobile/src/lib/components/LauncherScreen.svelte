<script lang="ts">
  import type { HistoryEntry } from "../history";
  import type { VoiceInfo } from "../voices";
  import { gateText } from "../text-gate";
  import { SPEED_MAX, SPEED_MIN, SPEED_STEP } from "../settings";

  const RECENT_VISIBLE = 5;
  const PREVIEW_CHARS = 90;

  let {
    text = $bindable(""),
    voices = [],
    history = [],
    voiceId,
    speed,
    onPlay,
    onVoiceChange,
    onSpeedChange,
    onPaste,
    onUseHistory,
    onClearHistory,
    onOpenSettings
  }: {
    text?: string;
    voices?: VoiceInfo[];
    history?: HistoryEntry[];
    voiceId: string;
    speed: number;
    onPlay: () => void;
    onVoiceChange: (voiceId: string) => void;
    onSpeedChange: (speed: number) => void;
    onPaste: () => void;
    onUseHistory: (text: string) => void;
    onClearHistory: () => void;
    onOpenSettings: () => void;
  } = $props();

  const gate = $derived(gateText(text));
  const gateMessage = $derived(
    text.trim().length > 0 && !gate.ok && gate.reason === "non-latin" ? gate.message : null
  );
  const canPlay = $derived(gate.ok);
  const displaySpeed = $derived(`${speed.toFixed(2).replace(/0$/, "")}×`);
  const recent = $derived(history.slice(0, RECENT_VISIBLE));

  function handleVoice(event: Event) {
    // SAFETY: handleVoice is only bound to the voice <select>, so currentTarget is that element.
    onVoiceChange((event.currentTarget as HTMLSelectElement).value);
  }

  function handleSpeed(event: Event) {
    // SAFETY: handleSpeed is only bound to the speed <input>, so currentTarget is that element.
    onSpeedChange(Number((event.currentTarget as HTMLInputElement).value));
  }

  /** One line of the text, cut to a readable length for the Recent list. */
  function previewOf(entry: HistoryEntry): string {
    const flat = entry.text.replace(/\s+/g, " ").trim();
    return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS - 1)}…` : flat;
  }
</script>

<div class="screen">
  <header class="app-header">
    <span class="app-brand"><span class="app-mark" aria-hidden="true"></span>CopySpeech</span>
    <button class="btn btn-secondary" aria-label="Settings" onclick={onOpenSettings}
      >Settings</button
    >
  </header>

  <div class="screen-body">
    <div class="card card-text">
      <textarea
        class="field"
        bind:value={text}
        placeholder="Paste or type text to read aloud"
        aria-label="Text to read aloud"
        rows="6"></textarea>
      <div class="row">
        {#if text.length > 0}
          <button class="btn btn-outline btn-compact" onclick={() => (text = "")}>Clear</button>
        {/if}
        <button class="btn btn-outline btn-compact" onclick={onPaste}>Paste</button>
      </div>
      {#if gateMessage}
        <p class="message message-error" role="alert">{gateMessage}</p>
      {/if}
    </div>

    {#if recent.length > 0}
      <section class="card card-history" aria-labelledby="recent-title">
        <div class="row">
          <h2 class="section-title" id="recent-title">Recent</h2>
          <button class="link-button" onclick={onClearHistory}>Clear list</button>
        </div>
        <ul class="history-list">
          {#each recent as entry (entry.text)}
            <li>
              <button
                class="history-item"
                aria-label={entry.text}
                onclick={() => onUseHistory(entry.text)}>{previewOf(entry)}</button
              >
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <div class="card">
      <div class="row">
        <label class="label" for="voice-picker">Voice</label>
      </div>
      <select id="voice-picker" class="field" value={voiceId} onchange={handleVoice}>
        {#each voices as voice (voice.id)}
          <option value={voice.id}>{voice.label}</option>
        {/each}
      </select>

      <div class="row">
        <label class="label" for="speed-slider">Speed</label>
        <span class="value">{displaySpeed}</span>
      </div>
      <input
        id="speed-slider"
        type="range"
        min={SPEED_MIN}
        max={SPEED_MAX}
        step={SPEED_STEP}
        value={speed}
        oninput={handleSpeed}
        aria-label="Reading speed"
      />
    </div>

    <div class="spacer"></div>

    <button class="btn btn-primary btn-block" disabled={!canPlay} onclick={onPlay}>Play</button>
  </div>
</div>
