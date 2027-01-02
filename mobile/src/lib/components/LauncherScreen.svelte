<script lang="ts">
  import type { VoiceInfo } from "../voices";
  import { gateText } from "../text-gate";
  import { SPEED_MAX, SPEED_MIN, SPEED_STEP } from "../settings";

  let {
    text = $bindable(""),
    voices = [],
    voiceId,
    speed,
    onPlay,
    onVoiceChange,
    onSpeedChange,
    onOpenSettings
  }: {
    text?: string;
    voices?: VoiceInfo[];
    voiceId: string;
    speed: number;
    onPlay: () => void;
    onVoiceChange: (voiceId: string) => void;
    onSpeedChange: (speed: number) => void;
    onOpenSettings: () => void;
  } = $props();

  const gate = $derived(gateText(text));
  const gateMessage = $derived(
    text.trim().length > 0 && !gate.ok && gate.reason === "non-latin" ? gate.message : null
  );
  const canPlay = $derived(gate.ok);
  const displaySpeed = $derived(`${speed.toFixed(2).replace(/0$/, "")}×`);

  function handleVoice(event: Event) {
    // SAFETY: handleVoice is only bound to the voice <select>, so currentTarget is that element.
    onVoiceChange((event.currentTarget as HTMLSelectElement).value);
  }

  function handleSpeed(event: Event) {
    // SAFETY: handleSpeed is only bound to the speed <input>, so currentTarget is that element.
    onSpeedChange(Number((event.currentTarget as HTMLInputElement).value));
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
      {#if text.length > 0}
        <div class="row">
          <button class="btn btn-outline btn-compact" onclick={() => (text = "")}>Clear</button>
        </div>
      {/if}
      {#if gateMessage}
        <p class="message message-error" role="alert">{gateMessage}</p>
      {/if}
    </div>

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
