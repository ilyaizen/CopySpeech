/**
 * AnalyserNode management for playback store
 * Handles audio analysis, amplitude monitoring, and HUD waveform data emission
 */

import { buildBarValues } from "./audio-utils.js";

// Emitted payload types trace back to @tauri-apps/api/event's own emit
// contract, so arbitrary event JSON stays owned by the event API.
export type EmitPayload = Parameters<(typeof import("@tauri-apps/api/event"))["emit"]>[1];

export interface AnalyserConfig {
  fftSize?: number;
  smoothingTimeConstant?: number;
  emitTo?: ((target: string, name: string, payload: EmitPayload) => Promise<void>) | null;
  /**
   * The HUD gate (Experimental + `hud.enabled`). Amplitude frames go only to the HUD
   * window, and the frame loop runs only while the gate is open.
   */
  hudEnabled?: () => boolean;
}

export class AudioAnalyser {
  private _analyser: AnalyserNode | null = null;
  private _sourceNode: MediaElementAudioSourceNode | null = null;
  private _amplitudeLoopId: number | null = null;
  /** Set by `start()`, cleared by `stop()`: the current reading wants amplitude frames. */
  private _wanted = false;
  private _lastEmitTime = 0;
  private _emitTo: AnalyserConfig["emitTo"] = null;
  private _hudEnabled: () => boolean = () => false;

  /**
   * Wire up the AnalyserNode to the audio element
   * Should be called once per audio element (guard prevents double-wiring)
   */
  setup(audioEl: HTMLAudioElement, audioCtx: AudioContext, config: AnalyserConfig = {}): void {
    if (this._sourceNode) return; // Already wired

    this._sourceNode = audioCtx.createMediaElementSource(audioEl);
    this._analyser = audioCtx.createAnalyser();
    this._analyser.fftSize = config.fftSize ?? 256; // 128 frequency bins
    this._analyser.smoothingTimeConstant = config.smoothingTimeConstant ?? 0.1; // Reduced for faster response
    this._sourceNode.connect(this._analyser);
    this._analyser.connect(audioCtx.destination); // CRITICAL: or audio is silent
    this._emitTo = config.emitTo ?? null;
    this._hudEnabled = config.hudEnabled ?? (() => false);
    this._syncLoop();
  }

  /**
   * Start the amplitude monitoring loop for the current reading.
   * Frames run only while the HUD gate is open, so a HUD-off session schedules no
   * animation frames. Call `refreshHudGate()` when the gate changes mid-reading.
   */
  start(): void {
    this._wanted = true;
    this._syncLoop();
  }

  /**
   * Stop the amplitude monitoring loop. `refreshHudGate()` does not restart it.
   */
  stop(): void {
    this._wanted = false;
    this._cancelLoop();
  }

  /**
   * Re-read the HUD gate. Starts the loop when the gate opens during a reading,
   * and cancels it when the gate closes.
   */
  refreshHudGate(): void {
    this._syncLoop();
  }

  /** Run the loop only while a reading wants frames, the analyser exists, and the gate is open. */
  private _syncLoop(): void {
    if (this._wanted && this._analyser !== null && this._hudEnabled()) {
      this._amplitudeLoopId ??= requestAnimationFrame(this._frame);
    } else {
      this._cancelLoop();
    }
  }

  private _cancelLoop(): void {
    if (this._amplitudeLoopId === null) return;
    cancelAnimationFrame(this._amplitudeLoopId);
    this._amplitudeLoopId = null;
  }

  /** One frame. Ends without rescheduling once the gate closes or the analyser is gone. */
  private readonly _frame = (timestamp: number): void => {
    if (!this._analyser || !this._hudEnabled()) {
      this._amplitudeLoopId = null;
      return;
    }
    if (timestamp - this._lastEmitTime >= 16) {
      // ~60fps for faster response
      const dataArray = new Uint8Array(this._analyser.frequencyBinCount);
      this._analyser.getByteFrequencyData(dataArray);
      const bars = buildBarValues(dataArray, 16);
      void this._emitTo?.("hud", "hud:amplitude", { bars });
      this._lastEmitTime = timestamp;
    }
    this._amplitudeLoopId = requestAnimationFrame(this._frame);
  };

  /**
   * Get the AnalyserNode instance (for direct access if needed)
   */
  getAnalyser(): AnalyserNode | null {
    return this._analyser;
  }

  /**
   * Check if the amplitude loop is currently running
   */
  isRunning(): boolean {
    return this._amplitudeLoopId !== null;
  }

  /**
   * Clean up resources
   */
  destroy(): void {
    this.stop();
    this._analyser = null;
    this._sourceNode = null;
    this._emitTo = null;
    this._hudEnabled = () => false;
  }
}
