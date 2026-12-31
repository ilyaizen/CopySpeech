package com.copyspeech.tts;

import java.util.concurrent.CopyOnWriteArraySet;

/** In-process fan-out from PlaybackService to the Capacitor plugin. */
final class PlaybackEvents {

    interface Sink {
        void onPlaybackEvent(String state, long readingId, String message);
    }

    static final PlaybackEvents INSTANCE = new PlaybackEvents();

    private final CopyOnWriteArraySet<Sink> sinks = new CopyOnWriteArraySet<>();

    private PlaybackEvents() {}

    void addSink(Sink sink) {
        sinks.add(sink);
    }

    void removeSink(Sink sink) {
        sinks.remove(sink);
    }

    void emit(String state, long readingId, String message) {
        for (Sink sink : sinks) {
            sink.onPlaybackEvent(state, readingId, message);
        }
    }
}
