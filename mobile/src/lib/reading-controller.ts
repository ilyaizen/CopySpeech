import { encodePcm16Base64 } from "./pcm";
import type { PlaybackPort, PlaybackStateEvent, Synthesizer } from "./playback/port";
import { gateText } from "./text-gate";

export type ReadingStatus = "idle" | "gated" | "preparing" | "speaking" | "paused" | "error";

export interface ReadingSettingsSnapshot {
  voiceId: string;
  speed: number;
}

export interface ReadingSnapshot {
  status: ReadingStatus;
  text: string;
  message: string | null;
  voiceId: string;
  speed: number;
  /** Sentences handed to the player so far. */
  enqueued: number;
}

export interface ReadingControllerDeps {
  synthesizer: Synthesizer;
  playback: PlaybackPort;
  getSettings: () => ReadingSettingsSnapshot;
}

function describeError(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  return text.trim() || "Something went wrong while reading.";
}

/**
 * One reading at a time. Owns the synthesis loop and keeps the playback port in
 * step with it: each sent-for-synthesis sentence is queued as it arrives, a new
 * selection or Stop cancels the loop and stops the player, and the player's
 * state events move the reading between preparing, speaking, paused and idle.
 */
export class ReadingController {
  private status: ReadingStatus = "idle";
  private text = "";
  private message: string | null = null;
  private voiceId: string;
  private speed: number;
  private enqueued = 0;
  private runToken = 0;
  private readingId = 0;
  private synthesisFinished = false;
  private readonly listeners = new Set<(snapshot: ReadingSnapshot) => void>();
  private readonly unsubscribePlayback: () => void;

  constructor(private readonly deps: ReadingControllerDeps) {
    const settings = deps.getSettings();
    this.voiceId = settings.voiceId;
    this.speed = settings.speed;
    this.unsubscribePlayback = deps.playback.addStateListener((event) =>
      this.onPlaybackState(event)
    );
  }

  snapshot(): ReadingSnapshot {
    return {
      status: this.status,
      text: this.text,
      message: this.message,
      voiceId: this.voiceId,
      speed: this.speed,
      enqueued: this.enqueued
    };
  }

  subscribe(listener: (snapshot: ReadingSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.runToken++;
    this.unsubscribePlayback();
    this.listeners.clear();
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(snapshot);
  }

  private async safe<T>(action: () => Promise<T>): Promise<void> {
    try {
      await action();
    } catch {
      // Playback port errors surface through state events; never throw from start/stop.
    }
  }

  /** Start a reading of `rawText`; replaces any reading in progress. */
  async start(rawText: string): Promise<void> {
    const token = ++this.runToken;
    const readingId = ++this.readingId;
    this.enqueued = 0;
    this.synthesisFinished = false;
    this.message = null;
    this.text = rawText;
    const settings = this.deps.getSettings();
    this.voiceId = settings.voiceId;
    this.speed = settings.speed;

    const gate = gateText(rawText);
    if (!gate.ok) {
      this.status = "gated";
      this.message = gate.message;
      this.emit();
      await this.safe(() => this.deps.playback.stop());
      return;
    }

    this.status = "preparing";
    this.emit();
    void this.safe(() => this.deps.playback.requestNotificationPermission());
    try {
      // Replaces any reading in progress. A Pause pressed while preparing is held by the player.
      await this.deps.playback.begin(readingId);
    } catch (error) {
      if (token !== this.runToken) return;
      this.synthesisFinished = true;
      this.status = "error";
      this.message = describeError(error);
      this.emit();
      await this.safe(() => this.deps.playback.stop());
      return;
    }
    if (token !== this.runToken) return;
    await this.safe(() => this.deps.playback.setSpeed(this.speed));
    if (token !== this.runToken) return;

    const signal = { cancelled: () => token !== this.runToken };
    let seq = 0;
    try {
      for await (const chunk of this.deps.synthesizer.stream(
        rawText.trim(),
        this.voiceId,
        signal
      )) {
        if (token !== this.runToken) break;
        await this.safe(() =>
          this.deps.playback.enqueue({
            readingId,
            seq,
            pcm16Base64: encodePcm16Base64(chunk.audio),
            sampleRate: chunk.sampleRate,
            text: chunk.text ?? ""
          })
        );
        if (token !== this.runToken) break;
        seq++;
        this.enqueued = seq;
        this.emit();
      }
    } catch (error) {
      if (token !== this.runToken) return;
      this.synthesisFinished = true;
      this.status = "error";
      this.message = describeError(error);
      this.emit();
      await this.safe(() => this.deps.playback.stop());
      return;
    }
    if (token !== this.runToken) return;
    if (seq === 0) {
      this.synthesisFinished = true;
      this.status = "error";
      this.message = "Nothing to read.";
      this.emit();
      await this.safe(() => this.deps.playback.stop());
      return;
    }
    this.synthesisFinished = true;
    await this.safe(() => this.deps.playback.finishReading(readingId));
  }

  async pause(): Promise<void> {
    if (this.status !== "speaking" && this.status !== "preparing") return;
    this.status = "paused";
    this.emit();
    await this.safe(() => this.deps.playback.pause());
  }

  async resume(): Promise<void> {
    if (this.status !== "paused") return;
    this.status = "speaking";
    this.emit();
    await this.safe(() => this.deps.playback.resume());
  }

  /** Stop the reading (or dismiss a gated/error screen) and return to idle. */
  async stop(): Promise<void> {
    this.runToken++;
    this.readingId++;
    this.synthesisFinished = false;
    this.status = "idle";
    this.message = null;
    this.emit();
    await this.safe(() => this.deps.playback.stop());
  }

  private onPlaybackState(event: PlaybackStateEvent): void {
    if (event.readingId === null || event.readingId !== this.readingId) return;
    switch (event.state) {
      case "playing":
        if (this.status === "preparing" || this.status === "paused") {
          this.status = "speaking";
          this.emit();
        }
        return;
      case "paused":
        if (this.status === "speaking" || this.status === "preparing") {
          this.status = "paused";
          this.emit();
        }
        return;
      case "error":
        this.runToken++;
        this.synthesisFinished = true;
        this.status = "error";
        this.message = event.message ?? "Playback failed.";
        this.emit();
        return;
      case "idle":
        if (this.status === "speaking" || this.status === "paused" || this.status === "preparing") {
          this.runToken++;
          this.synthesisFinished = false;
          this.status = "idle";
          this.message = null;
          this.emit();
        }
        return;
    }
  }
}
