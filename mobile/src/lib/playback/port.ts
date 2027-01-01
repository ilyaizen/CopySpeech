export type PlaybackStateName = "playing" | "paused" | "idle" | "error";

export interface PlaybackStateEvent {
  state: PlaybackStateName;
  readingId: number | null;
  message?: string;
}

export interface EnqueueChunk {
  readingId: number;
  seq: number;
  pcm16Base64: string;
  sampleRate: number;
  text: string;
}

export interface PlaybackPort {
  /** Starts a reading and replaces any reading in progress. Must be called before its first enqueue. */
  begin(readingId: number): Promise<void>;
  setSpeed(speed: number): Promise<void>;
  enqueue(chunk: EnqueueChunk): Promise<void>;
  finishReading(readingId: number): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
  requestNotificationPermission(): Promise<void>;
  addStateListener(listener: (event: PlaybackStateEvent) => void): () => void;
}

export type AudioChunk = {
  audio: Float32Array;
  sampleRate: number;
  text?: string;
};

export interface CancelSignal {
  cancelled(): boolean;
}

export interface Synthesizer {
  stream(text: string, voiceId: string, signal: CancelSignal): AsyncIterable<AudioChunk>;
}
