// Bridge to the Kotlin CopySpeechPlayback plugin (Media3 MediaSessionService).
// In the Android WebView `registerPlugin` resolves to the native implementation.
import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { EnqueueChunk, PlaybackPort, PlaybackProgressEvent, PlaybackStateEvent } from "./port";

interface NativeStateEvent {
  state: "playing" | "paused" | "idle" | "error";
  readingId?: number | null;
  message?: string;
}

interface NativeProgressEvent {
  readingId?: number | null;
  seq: number;
  positionMs: number;
  durationMs: number;
  playing: boolean;
}

interface NativePlaybackPlugin {
  begin(options: { readingId: number }): Promise<void>;
  enqueue(options: EnqueueChunk): Promise<void>;
  finishReading(options: { readingId: number }): Promise<void>;
  setSpeed(options: { speed: number }): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  openNotificationSettings(): Promise<void>;
  consumePendingText(): Promise<{ text: string | null }>;
  addListener(
    eventName: "stateChanged",
    listener: (event: NativeStateEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "progressChanged",
    listener: (event: NativeProgressEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: "readingIntent",
    listener: (event: { seq?: number }) => void
  ): Promise<PluginListenerHandle>;
}

export class NativePlayback implements PlaybackPort {
  private readonly plugin = registerPlugin<NativePlaybackPlugin>("CopySpeechPlayback");
  private readonly listeners = new Set<(event: PlaybackStateEvent) => void>();
  private readonly progressListeners = new Set<(event: PlaybackProgressEvent) => void>();
  private readonly intentHandlers = new Set<() => void>();

  constructor() {
    void this.plugin.addListener("stateChanged", (event) => {
      const mapped: PlaybackStateEvent = {
        state: event.state,
        readingId: event.readingId ?? null,
        message: event.message
      };
      for (const listener of this.listeners) listener(mapped);
    });
    void this.plugin.addListener("progressChanged", (event) => {
      const mapped: PlaybackProgressEvent = {
        readingId: event.readingId ?? null,
        seq: event.seq,
        positionMs: event.positionMs,
        durationMs: event.durationMs,
        playing: event.playing
      };
      for (const listener of this.progressListeners) listener(mapped);
    });
    void this.plugin.addListener("readingIntent", () => {
      for (const handler of this.intentHandlers) handler();
    });
  }

  async begin(readingId: number): Promise<void> {
    await this.plugin.begin({ readingId });
  }

  async setSpeed(speed: number): Promise<void> {
    await this.plugin.setSpeed({ speed });
  }

  async enqueue(chunk: EnqueueChunk): Promise<void> {
    await this.plugin.enqueue(chunk);
  }

  async finishReading(readingId: number): Promise<void> {
    await this.plugin.finishReading({ readingId });
  }

  async pause(): Promise<void> {
    await this.plugin.pause();
  }

  async resume(): Promise<void> {
    await this.plugin.resume();
  }

  async stop(): Promise<void> {
    await this.plugin.stop();
  }

  async requestNotificationPermission(): Promise<void> {
    await this.plugin.requestNotificationPermission();
  }

  /** Opens Android's notification settings for this app. */
  async openNotificationSettings(): Promise<void> {
    await this.plugin.openNotificationSettings();
  }

  addStateListener(listener: (event: PlaybackStateEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  addProgressListener(listener: (event: PlaybackProgressEvent) => void): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  /** Text delivered by the Android selection toolbar (ACTION_PROCESS_TEXT). */
  async consumePendingText(): Promise<string | null> {
    try {
      const result = await this.plugin.consumePendingText();
      return result.text ?? null;
    } catch {
      return null;
    }
  }

  onReadingIntent(handler: () => void): () => void {
    this.intentHandlers.add(handler);
    return () => {
      this.intentHandlers.delete(handler);
    };
  }
}
