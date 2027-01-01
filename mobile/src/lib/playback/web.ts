import { pcm16Base64ToWavBlobUrl } from "../pcm";
import type { EnqueueChunk, PlaybackPort, PlaybackStateEvent } from "./port";

interface QueuedChunk {
  url: string;
  text: string;
}

/**
 * Browser-only playback path used by `vite dev` and browser verification.
 * Android uses NativePlayback (Media3); this one plays the same PCM16 chunks
 * through <audio> elements with pitch-preserving playbackRate. It is not
 * shipped as the app's player.
 */
export class WebPlayback implements PlaybackPort {
  private readonly listeners = new Set<(event: PlaybackStateEvent) => void>();
  private queue: QueuedChunk[] = [];
  private activeReadingId: number | null = null;
  private current: HTMLAudioElement | null = null;
  private currentUrl: string | null = null;
  private speed = 1;
  private paused = false;
  private finishRequested = false;

  private emit(event: PlaybackStateEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private releaseCurrent(): void {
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
    this.queue.push({
      url: pcm16Base64ToWavBlobUrl(chunk.pcm16Base64, chunk.sampleRate),
      text: chunk.text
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
    this.emit({ state: "paused", readingId: this.activeReadingId });
  }

  async resume(): Promise<void> {
    if (!this.paused) return;
    this.paused = false;
    if (this.current) {
      try {
        await this.current.play();
        this.emit({ state: "playing", readingId: this.activeReadingId });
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
    audio.onended = () => {
      this.releaseCurrent();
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
        if (!this.paused) this.emit({ state: "playing", readingId });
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
