import { base64ToBytes, pcm16Base64ToWavBlobUrl } from "../pcm";
import type { EnqueueChunk, PlaybackPort, PlaybackProgressEvent, PlaybackStateEvent } from "./port";

/** How often progress is reported while a sentence plays (the native player samples at a similar rate). */
const PROGRESS_INTERVAL_MS = 120;

interface QueuedChunk {
  url: string;
  text: string;
  seq: number;
  durationMs: number;
}

/**
 * Browser-only playback path used by `vite dev` and browser verification.
 * Android uses NativePlayback (Media3); this one plays the same PCM16 chunks
 * through <audio> elements with pitch-preserving playbackRate. It is not
 * shipped as the app's player.
 */
export class WebPlayback implements PlaybackPort {
  private readonly listeners = new Set<(event: PlaybackStateEvent) => void>();
  private readonly progressListeners = new Set<(event: PlaybackProgressEvent) => void>();
  private queue: QueuedChunk[] = [];
  private activeReadingId: number | null = null;
  private current: HTMLAudioElement | null = null;
  private currentUrl: string | null = null;
  private currentSeq = -1;
  private currentDurationMs = -1;
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private speed = 1;
  private paused = false;
  private finishRequested = false;

  private emit(event: PlaybackStateEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  /** Reports the playing sentence's position, as the native player does. seq -1 when nothing is loaded. */
  private emitProgress(): void {
    const readingId = this.activeReadingId;
    if (readingId === null) return;
    const audio = this.current;
    const event: PlaybackProgressEvent =
      audio && this.currentSeq >= 0
        ? {
            readingId,
            seq: this.currentSeq,
            positionMs: Number.isFinite(audio.currentTime)
              ? Math.round(audio.currentTime * 1000)
              : 0,
            durationMs: this.currentDurationMs,
            playing: !this.paused && !audio.paused
          }
        : { readingId, seq: -1, positionMs: 0, durationMs: -1, playing: false };
    for (const listener of this.progressListeners) listener(event);
  }

  /** Samples while a sentence plays. It stops itself when playback pauses; pause holds the last report. */
  private startTicker(): void {
    this.stopTicker();
    this.progressTimer = setInterval(() => {
      this.emitProgress();
      if (!this.current || this.current.paused) this.stopTicker();
    }, PROGRESS_INTERVAL_MS);
  }

  private stopTicker(): void {
    if (this.progressTimer !== null) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }

  private releaseCurrent(): void {
    this.stopTicker();
    if (this.current) {
      this.current.onended = null;
      this.current.onerror = null;
      this.current.pause();
      this.current = null;
    }
    if (this.currentUrl) {
      URL.revokeObjectURL(this.currentUrl);
      this.currentUrl = null;
    }
    this.currentSeq = -1;
    this.currentDurationMs = -1;
  }

  private releaseQueue(): void {
    for (const chunk of this.queue) URL.revokeObjectURL(chunk.url);
    this.queue = [];
  }

  private reset(): void {
    this.releaseCurrent();
    this.releaseQueue();
    this.paused = false;
    this.finishRequested = false;
  }

  async begin(readingId: number): Promise<void> {
    this.reset();
    this.activeReadingId = readingId;
  }

  async setSpeed(speed: number): Promise<void> {
    this.speed = speed;
    if (this.current) this.current.playbackRate = speed;
  }

  async enqueue(chunk: EnqueueChunk): Promise<void> {
    // Chunks for a reading that was replaced or stopped are dropped. Enqueue never changes the paused state.
    if (chunk.readingId !== this.activeReadingId) return;
    const bytes = base64ToBytes(chunk.pcm16Base64);
    const durationMs = (bytes.byteLength / 2 / chunk.sampleRate) * 1000;
    this.queue.push({
      url: pcm16Base64ToWavBlobUrl(chunk.pcm16Base64, chunk.sampleRate),
      text: chunk.text,
      seq: chunk.seq,
      durationMs
    });
    if (!this.current && !this.paused) this.playNext();
  }

  async finishReading(readingId: number): Promise<void> {
    if (readingId !== this.activeReadingId) return;
    this.finishRequested = true;
    if (!this.current && this.queue.length === 0) this.complete();
  }

  async pause(): Promise<void> {
    this.paused = true;
    if (this.current) this.current.pause();
    this.stopTicker();
    this.emit({ state: "paused", readingId: this.activeReadingId });
    this.emitProgress();
  }

  async resume(): Promise<void> {
    if (!this.paused) return;
    this.paused = false;
    if (this.current) {
      try {
        await this.current.play();
        this.emit({ state: "playing", readingId: this.activeReadingId });
        this.startTicker();
        this.emitProgress();
      } catch (error) {
        this.emit({ state: "error", readingId: this.activeReadingId, message: String(error) });
      }
    } else {
      this.playNext();
    }
  }

  async stop(): Promise<void> {
    const readingId = this.activeReadingId;
    this.reset();
    this.activeReadingId = null;
    this.emit({ state: "idle", readingId });
  }

  async requestNotificationPermission(): Promise<void> {}

  addStateListener(listener: (event: PlaybackStateEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  addProgressListener(listener: (event: PlaybackProgressEvent) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  private complete(): void {
    const readingId = this.activeReadingId;
    this.reset();
    this.activeReadingId = null;
    this.emit({ state: "idle", readingId });
  }

  private playNext(): void {
    if (this.current || this.paused) return;
    const next = this.queue.shift();
    if (!next) {
      if (this.finishRequested && this.activeReadingId !== null) this.complete();
      return;
    }
    const readingId = this.activeReadingId;
    const audio = new Audio(next.url);
    audio.preservesPitch = true;
    audio.playbackRate = this.speed;
    this.current = audio;
    this.currentUrl = next.url;
    this.currentSeq = next.seq;
    this.currentDurationMs = next.durationMs;
    this.startTicker();
    audio.onended = () => {
      this.releaseCurrent();
      this.emitProgress();
      this.playNext();
    };
    audio.onerror = () => {
      this.releaseCurrent();
      this.releaseQueue();
      this.emit({ state: "error", readingId, message: "Playback failed." });
    };
    audio
      .play()
      .then(() => {
        if (!this.paused) {
          this.emit({ state: "playing", readingId });
          this.emitProgress();
        }
      })
      .catch((cause: unknown) => {
        this.releaseCurrent();
        this.emit({
          state: "error",
          readingId,
          message: cause instanceof Error ? cause.message : String(cause)
        });
      });
  }
}
