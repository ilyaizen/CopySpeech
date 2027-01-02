import { describe, expect, it } from "vite-plus/test";
import {
  ReadingController,
  type ReadingSettingsSnapshot,
  type ReadingStatus
} from "../reading-controller";
import type {
  AudioChunk,
  CancelSignal,
  EnqueueChunk,
  PlaybackPort,
  PlaybackProgressEvent,
  PlaybackStateEvent,
  Synthesizer
} from "../playback/port";
import { ENGLISH_ONLY_MESSAGE, EMPTY_MESSAGE } from "../text-gate";
import { base64ToBytes } from "../pcm";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function chunk(value: number, length = 4, text = "sentence"): AudioChunk {
  return { audio: new Float32Array(length).fill(value), sampleRate: 24000, text };
}

type Script = (signal: CancelSignal) => AsyncIterable<AudioChunk>;

class ScriptedSynth implements Synthesizer {
  calls: Array<{ text: string; voiceId: string }> = [];
  private scripts: Script[] = [];
  enqueue(script: Script): this {
    this.scripts.push(script);
    return this;
  }
  stream(text: string, voiceId: string, signal: CancelSignal): AsyncIterable<AudioChunk> {
    this.calls.push({ text, voiceId });
    const script = this.scripts.shift();
    if (!script) throw new Error(`unexpected synthesis call for ${text}`);
    return script(signal);
  }
}

class FakePlayback implements PlaybackPort {
  calls: string[] = [];
  begun: number[] = [];
  enqueued: EnqueueChunk[] = [];
  speeds: number[] = [];
  finished: number[] = [];
  stopCount = 0;
  pauseCount = 0;
  resumeCount = 0;
  notificationRequests = 0;
  private listeners = new Set<(event: PlaybackStateEvent) => void>();
  private progressListeners = new Set<(event: PlaybackProgressEvent) => void>();

  async begin(readingId: number): Promise<void> {
    this.begun.push(readingId);
    this.calls.push(`begin:${readingId}`);
  }
  async setSpeed(speed: number): Promise<void> {
    this.speeds.push(speed);
    this.calls.push(`setSpeed:${speed}`);
  }
  async enqueue(chunk: EnqueueChunk): Promise<void> {
    this.enqueued.push(chunk);
    this.calls.push(`enqueue:${chunk.readingId}:${chunk.seq}`);
  }
  async finishReading(readingId: number): Promise<void> {
    this.finished.push(readingId);
    this.calls.push(`finish:${readingId}`);
  }
  async pause(): Promise<void> {
    this.pauseCount++;
    this.calls.push("pause");
  }
  async resume(): Promise<void> {
    this.resumeCount++;
    this.calls.push("resume");
  }
  async stop(): Promise<void> {
    this.stopCount++;
    this.calls.push("stop");
  }
  async requestNotificationPermission(): Promise<void> {
    this.notificationRequests++;
    this.calls.push("notify");
  }
  addStateListener(listener: (event: PlaybackStateEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  addProgressListener(listener: (event: PlaybackProgressEvent) => void): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }
  emit(event: PlaybackStateEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
  emitProgress(event: PlaybackProgressEvent): void {
    for (const listener of this.progressListeners) listener(event);
  }
}

function progress(
  readingId: number | null,
  seq: number,
  positionMs: number,
  playing = true
): PlaybackProgressEvent {
  return { readingId, seq, positionMs, durationMs: 1000, playing };
}

/**
 * Models the native contract: begin starts a reading, enqueue never clears a
 * pause, and chunks for a reading that was not begun are dropped.
 */
class HeldPausePlayback extends FakePlayback {
  private activeId: number | null = null;
  private held = false;
  playingEvents = 0;

  override async begin(readingId: number): Promise<void> {
    await super.begin(readingId);
    this.activeId = readingId;
    this.held = false;
  }
  override async enqueue(chunk: EnqueueChunk): Promise<void> {
    if (chunk.readingId !== this.activeId) return;
    await super.enqueue(chunk);
    if (!this.held) {
      this.playingEvents++;
      this.emit({ state: "playing", readingId: chunk.readingId });
    }
  }
  override async pause(): Promise<void> {
    this.held = true;
    await super.pause();
  }
  override async resume(): Promise<void> {
    this.held = false;
    await super.resume();
  }
}

function setup(settings: ReadingSettingsSnapshot = { voiceId: "s057b", speed: 1 }) {
  const synth = new ScriptedSynth();
  const playback = new FakePlayback();
  const controller = new ReadingController({
    synthesizer: synth,
    playback,
    getSettings: () => settings
  });
  const statuses: ReadingStatus[] = [];
  const messages: Array<string | null> = [];
  controller.subscribe((snapshot) => {
    statuses.push(snapshot.status);
    messages.push(snapshot.message);
  });
  return { synth, playback, controller, statuses, messages };
}

describe("ReadingController", () => {
  it("streams sentence chunks to the player and finishes the reading", async () => {
    const { synth, playback, controller, statuses } = setup({ voiceId: "s057b", speed: 1.25 });
    synth.enqueue(async function* () {
      yield chunk(0.5, 2, "First sentence.");
      yield chunk(-0.5, 4, "Second sentence.");
    });

    await controller.start("  Hello world. Second sentence.  ");

    expect(synth.calls).toEqual([{ text: "Hello world. Second sentence.", voiceId: "s057b" }]);
    expect(playback.speeds).toEqual([1.25]);
    expect(playback.notificationRequests).toBe(1);
    expect(playback.enqueued.map((item) => item.seq)).toEqual([0, 1]);
    expect(playback.enqueued.map((item) => item.text)).toEqual([
      "First sentence.",
      "Second sentence."
    ]);
    expect(playback.enqueued.map((item) => item.sampleRate)).toEqual([24000, 24000]);
    expect(new Set(playback.enqueued.map((item) => item.readingId)).size).toBe(1);
    expect(base64ToBytes(playback.enqueued[0].pcm16Base64).byteLength).toBe(4);
    expect(playback.finished).toEqual([playback.enqueued[0].readingId]);
    expect(statuses).toEqual(["preparing", "preparing", "preparing"]);
    expect(controller.snapshot()).toMatchObject({
      status: "preparing",
      enqueued: 2,
      message: null,
      text: "  Hello world. Second sentence.  "
    });

    const readingId = playback.enqueued[0].readingId;
    playback.emit({ state: "playing", readingId });
    expect(controller.snapshot().status).toBe("speaking");
    playback.emit({ state: "idle", readingId });
    expect(controller.snapshot().status).toBe("idle");
    expect(controller.snapshot().message).toBeNull();
  });

  it("shows the English-only message for non-Latin text and never calls the synthesizer", async () => {
    const { synth, playback, controller } = setup();
    await controller.start("שלום עולם");
    expect(synth.calls).toHaveLength(0);
    expect(playback.enqueued).toHaveLength(0);
    expect(playback.stopCount).toBe(1);
    expect(controller.snapshot()).toMatchObject({
      status: "gated",
      message: ENGLISH_ONLY_MESSAGE,
      text: "שלום עולם",
      enqueued: 0
    });
  });

  it("treats empty text as gated with the empty message", async () => {
    const { synth, controller } = setup();
    await controller.start("   ");
    expect(synth.calls).toHaveLength(0);
    expect(controller.snapshot()).toMatchObject({ status: "gated", message: EMPTY_MESSAGE });
  });

  it("a new selection replaces the current reading and drops stale chunks", async () => {
    const { synth, playback, controller } = setup();
    const firstGate = deferred<void>();
    synth.enqueue(async function* () {
      yield chunk(0.5, 2, "old one");
      await firstGate.promise;
      yield chunk(0.4, 2, "old two");
    });
    synth.enqueue(async function* () {
      yield chunk(0.25, 2, "new one");
    });

    const firstRun = controller.start("Old reading sentence.");
    await flush();
    expect(playback.enqueued.map((item) => item.text)).toEqual(["old one"]);

    const secondRun = controller.start("New reading sentence.");
    await secondRun;
    firstGate.resolve();
    await firstRun;

    expect(playback.enqueued.map((item) => item.text)).toEqual(["old one", "new one"]);
    const [oldChunk, newChunk] = playback.enqueued;
    expect(newChunk.readingId).toBeGreaterThan(oldChunk.readingId);
    expect(playback.finished).toEqual([newChunk.readingId]);
    expect(playback.begun).toEqual([oldChunk.readingId, newChunk.readingId]);
    expect(playback.stopCount).toBe(0);
    expect(controller.snapshot().status).toBe("preparing");

    // Late events from the replaced reading are ignored.
    playback.emit({ state: "playing", readingId: oldChunk.readingId });
    expect(controller.snapshot().status).toBe("preparing");
    playback.emit({ state: "playing", readingId: newChunk.readingId });
    expect(controller.snapshot().status).toBe("speaking");
  });

  it("pause and resume delegate to the player and follow its state events", async () => {
    const { synth, playback, controller } = setup();
    synth.enqueue(async function* () {
      yield chunk(0.5, 2, "Speech.");
    });
    await controller.start("Speech.");
    const readingId = playback.enqueued[0].readingId;

    playback.emit({ state: "playing", readingId });
    expect(controller.snapshot().status).toBe("speaking");

    await controller.pause();
    expect(playback.pauseCount).toBe(1);
    expect(controller.snapshot().status).toBe("paused");
    playback.emit({ state: "paused", readingId });
    expect(controller.snapshot().status).toBe("paused");

    await controller.resume();
    expect(playback.resumeCount).toBe(1);
    expect(controller.snapshot().status).toBe("speaking");
    playback.emit({ state: "playing", readingId });
    expect(controller.snapshot().status).toBe("speaking");

    // Pause/resume are no-ops outside their states.
    playback.emit({ state: "idle", readingId });
    await controller.pause();
    await controller.resume();
    expect(playback.pauseCount).toBe(1);
    expect(playback.resumeCount).toBe(1);
  });

  it("stop cancels synthesis, stops playback and ignores trailing events", async () => {
    const { synth, playback, controller } = setup();
    const gate = deferred<void>();
    synth.enqueue(async function* () {
      yield chunk(0.5, 2, "one");
      await gate.promise;
      yield chunk(0.5, 2, "two");
    });
    const run = controller.start("Some text to stop.");
    await flush();
    const readingId = playback.enqueued[0].readingId;

    await controller.stop();
    gate.resolve();
    await run;

    expect(controller.snapshot()).toMatchObject({ status: "idle", message: null });
    expect(playback.enqueued).toHaveLength(1);
    expect(playback.finished).toHaveLength(0);
    expect(playback.stopCount).toBe(1); // once, on stop
    playback.emit({ state: "playing", readingId });
    expect(controller.snapshot().status).toBe("idle");
  });

  it("reports synthesis errors and stops the player", async () => {
    const { synth, playback, controller } = setup();
    synth.enqueue(async function* () {
      yield chunk(0.5, 2, "one");
      throw new Error("model failed");
    });
    await controller.start("Some text.");
    expect(controller.snapshot()).toMatchObject({ status: "error", message: "model failed" });
    expect(playback.stopCount).toBe(1);
  });

  it("reports a failed begin as an error instead of swallowing it", async () => {
    const { synth, playback, controller } = setup();
    playback.begin = async () => {
      throw new Error("Could not start playback.");
    };
    await controller.start("Some text.");
    expect(synth.calls).toHaveLength(0);
    expect(controller.snapshot()).toMatchObject({
      status: "error",
      message: "Could not start playback."
    });
  });

  it("a Pause pressed while preparing holds when the first sentence arrives", async () => {
    const synth = new ScriptedSynth();
    const playback = new HeldPausePlayback();
    const controller = new ReadingController({
      synthesizer: synth,
      playback,
      getSettings: () => ({ voiceId: "s057b", speed: 1 })
    });
    const gate = deferred<void>();
    synth.enqueue(async function* () {
      await gate.promise;
      yield chunk(0.5, 2, "First sentence.");
    });

    const run = controller.start("First sentence.");
    await flush();
    await controller.pause();
    expect(controller.snapshot().status).toBe("paused");

    gate.resolve();
    await run;
    const readingId = playback.enqueued[0].readingId;
    expect(playback.begun).toEqual([readingId]);
    expect(playback.enqueued).toHaveLength(1);
    expect(playback.playingEvents).toBe(0);
    expect(controller.snapshot().status).toBe("paused");

    await controller.resume();
    expect(controller.snapshot().status).toBe("speaking");
  });

  it("reports playback errors for the current reading only", async () => {
    const { synth, playback, controller } = setup();
    synth.enqueue(async function* () {
      yield chunk(0.5, 2, "Speech.");
    });
    await controller.start("Speech.");
    const readingId = playback.enqueued[0].readingId;

    playback.emit({ state: "error", readingId: readingId + 99, message: "stale" });
    expect(controller.snapshot().status).toBe("preparing");
    playback.emit({ state: "error", readingId, message: "audio device lost" });
    expect(controller.snapshot()).toMatchObject({ status: "error", message: "audio device lost" });
  });

  it("errors when synthesis yields nothing", async () => {
    const { synth, playback, controller } = setup();
    synth.enqueue(async function* () {
      // no chunks
    });
    await controller.start("No phonemes.");
    expect(controller.snapshot()).toMatchObject({ status: "error", message: "Nothing to read." });
    expect(playback.finished).toHaveLength(0);
  });

  describe("live word captions", () => {
    const text = "Hello there. How are you?";

    /** Two sentences of one second each: "Hello there." then "How are you?". */
    async function startTwoSentences(
      settings: ReadingSettingsSnapshot = { voiceId: "s057b", speed: 1 }
    ) {
      const setupResult = setup(settings);
      const { synth, controller } = setupResult;
      synth.enqueue(async function* () {
        yield chunk(0.5, 24000, "Hello there.");
        yield chunk(0.5, 24000, "How are you?");
      });
      await controller.start(text);
      const readingId = setupResult.playback.enqueued[0].readingId;
      return { ...setupResult, readingId };
    }

    const wordOf = (snapshot: { text: string; caption: { start: number; end: number } | null }) =>
      snapshot.caption ? snapshot.text.slice(snapshot.caption.start, snapshot.caption.end) : null;

    it("records each sentence's duration and highlights the word at the reported position", async () => {
      const { playback, controller, readingId } = await startTwoSentences();
      expect(controller.snapshot().caption).toBeNull();

      playback.emitProgress(progress(readingId, 0, 0));
      expect(wordOf(controller.snapshot())).toBe("Hello");
      playback.emitProgress(progress(readingId, 0, 600));
      expect(wordOf(controller.snapshot())).toBe("there");
      playback.emitProgress(progress(readingId, 0, 1000));
      expect(controller.snapshot().caption).toBeNull();
    });

    it("moves to the next sentence when the reported seq changes", async () => {
      const { playback, controller, readingId } = await startTwoSentences();
      playback.emitProgress(progress(readingId, 0, 900));
      expect(wordOf(controller.snapshot())).toBe("there");
      playback.emitProgress(progress(readingId, 1, 0));
      expect(wordOf(controller.snapshot())).toBe("How");
      playback.emitProgress(progress(readingId, 1, 450));
      expect(wordOf(controller.snapshot())).toBe("are");
    });

    it("holds the highlight while paused and continues after resume", async () => {
      const { playback, controller, readingId, statuses } = await startTwoSentences();
      playback.emit({ state: "playing", readingId });
      playback.emitProgress(progress(readingId, 0, 100));
      expect(wordOf(controller.snapshot())).toBe("Hello");

      await controller.pause();
      // The player holds its position at the pause: the same content time, not playing.
      playback.emitProgress(progress(readingId, 0, 100, false));
      playback.emit({ state: "paused", readingId });
      expect(controller.snapshot().status).toBe("paused");
      expect(wordOf(controller.snapshot())).toBe("Hello");
      expect(statuses.at(-1)).toBe("paused");

      await controller.resume();
      playback.emitProgress(progress(readingId, 0, 700));
      expect(wordOf(controller.snapshot())).toBe("there");
    });

    it("follows the content position, whatever the playback speed", async () => {
      const slow = await startTwoSentences({ voiceId: "s057b", speed: 0.5 });
      slow.playback.emitProgress(progress(slow.readingId, 0, 600));
      const fast = await startTwoSentences({ voiceId: "s057b", speed: 2 });
      fast.playback.emitProgress(progress(fast.readingId, 0, 600));
      expect(wordOf(slow.controller.snapshot())).toBe("there");
      expect(wordOf(fast.controller.snapshot())).toBe("there");
    });

    it("ignores progress for another reading and for a player with no sentence", async () => {
      const { playback, controller, readingId } = await startTwoSentences();
      playback.emitProgress(progress(readingId + 5, 0, 100));
      expect(controller.snapshot().caption).toBeNull();
      playback.emitProgress(progress(readingId, 0, 100));
      expect(wordOf(controller.snapshot())).toBe("Hello");
      playback.emitProgress(progress(readingId, -1, 100));
      expect(controller.snapshot().caption).toBeNull();
    });

    it("a new reading replaces the highlight and its sentences", async () => {
      const { playback, controller, readingId, synth } = await startTwoSentences();
      playback.emitProgress(progress(readingId, 0, 100));
      expect(wordOf(controller.snapshot())).toBe("Hello");

      synth.enqueue(async function* () {
        yield chunk(0.5, 24000, "Fresh words.");
      });
      await controller.start("Fresh words.");
      expect(controller.snapshot().caption).toBeNull();
      const newId = playback.enqueued.at(-1)!.readingId;
      playback.emitProgress(progress(readingId, 0, 100)); // stale reading: ignored
      expect(controller.snapshot().caption).toBeNull();
      playback.emitProgress(progress(newId, 0, 100));
      expect(controller.snapshot().text).toBe("Fresh words.");
      expect(wordOf(controller.snapshot())).toBe("Fresh");
    });

    it("stop clears the highlight and later progress is ignored", async () => {
      const { playback, controller, readingId } = await startTwoSentences();
      playback.emitProgress(progress(readingId, 0, 100));
      await controller.stop();
      expect(controller.snapshot().caption).toBeNull();
      playback.emitProgress(progress(readingId, 0, 700));
      expect(controller.snapshot().caption).toBeNull();
    });

    it("idle and error clear the highlight", async () => {
      const { playback, controller, readingId } = await startTwoSentences();
      playback.emitProgress(progress(readingId, 0, 100));
      playback.emit({ state: "idle", readingId });
      expect(controller.snapshot().caption).toBeNull();

      const again = await startTwoSentences();
      again.playback.emitProgress(progress(again.readingId, 0, 100));
      again.playback.emit({ state: "error", readingId: again.readingId, message: "boom" });
      expect(again.controller.snapshot()).toMatchObject({ status: "error", caption: null });
    });

    it("gated text has no highlight", async () => {
      const { controller } = setup();
      await controller.start("שלום עולם");
      expect(controller.snapshot()).toMatchObject({ status: "gated", caption: null });
    });

    it("with captions off, a reading speaks but never highlights a word", async () => {
      const { playback, controller, readingId, synth } = await startTwoSentences({
        voiceId: "s057b",
        speed: 1,
        captions: false
      });
      expect(synth.calls).toHaveLength(1);
      expect(playback.enqueued.map((item) => item.text)).toEqual(["Hello there.", "How are you?"]);
      playback.emit({ state: "playing", readingId });
      expect(controller.snapshot().status).toBe("speaking");

      playback.emitProgress(progress(readingId, 0, 100));
      playback.emitProgress(progress(readingId, 0, 600));
      playback.emitProgress(progress(readingId, 1, 450));
      expect(controller.snapshot().caption).toBeNull();
    });

    it("captions on is the default when the setting is absent", async () => {
      const { playback, controller, readingId } = await startTwoSentences({
        voiceId: "s057b",
        speed: 1
      });
      playback.emitProgress(progress(readingId, 0, 100));
      expect(wordOf(controller.snapshot())).toBe("Hello");
    });
  });
});
