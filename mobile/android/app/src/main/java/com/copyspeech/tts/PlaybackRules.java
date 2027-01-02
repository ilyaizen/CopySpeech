package com.copyspeech.tts;

import androidx.annotation.Nullable;
import androidx.media3.common.C;
import androidx.media3.common.Player;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Decisions behind PlaybackService and the plugin, kept free of Android
 * framework calls so they can be unit tested on the JVM.
 */
final class PlaybackRules {

    private PlaybackRules() {}

    /**
     * True when ExoPlayer paused itself for a reason the user must undo:
     * headphones unplugged, or permanent audio focus loss. Transient focus loss
     * does not change playWhenReady (it is a playback suppression), so ExoPlayer
     * resumes on its own and is not listed here.
     */
    static boolean isExternalPause(int playWhenReadyReason) {
        return playWhenReadyReason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY
                || playWhenReadyReason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS;
    }

    /**
     * True when a playWhenReady=false change is a pause the user must undo: their own request (app, notification,
     * lock screen, Bluetooth or media key: USER_REQUEST and REMOTE), headphones unplugged, or permanent focus loss.
     * END_OF_MEDIA_ITEM and anything else are not user pauses, so the next sentence still plays.
     */
    static boolean isUserPause(int playWhenReadyReason) {
        return playWhenReadyReason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST
                || playWhenReadyReason == Player.PLAY_WHEN_READY_CHANGE_REASON_REMOTE
                || isExternalPause(playWhenReadyReason);
    }

    /** A reading ends only after synthesis is done, every chunk has reached the player, and the queue has played out. */
    static boolean shouldFinalize(boolean synthesisFinished, int pendingWritesForReading,
                                  boolean queueEnded, int queuedItems) {
        if (!synthesisFinished || pendingWritesForReading > 0) return false;
        return queueEnded || queuedItems == 0;
    }

    /** The media id of a queued sentence: its sequence number, as text. */
    static String mediaIdForSeq(long seq) {
        return String.valueOf(seq);
    }

    /**
     * The sequence number a media id carries. -1 when it carries none: no item (null), the default empty id,
     * or anything that is not a non-negative whole number.
     */
    static long seqFromMediaId(@Nullable String mediaId) {
        if (mediaId == null || mediaId.isEmpty()) return -1L;
        try {
            long seq = Long.parseLong(mediaId);
            return seq >= 0 ? seq : -1L;
        } catch (NumberFormatException error) {
            return -1L;
        }
    }

    /** A player duration in ms, or -1 when ExoPlayer does not know it yet (C.TIME_UNSET). */
    static long knownDurationMs(long playerDurationMs) {
        return playerDurationMs == C.TIME_UNSET || playerDurationMs < 0 ? -1L : playerDurationMs;
    }

    /**
     * Reads a whole number sent from JavaScript. Capacitor's typed getters (getLong, getInt) accept only
     * the exact Java type org.json produced: small JS integers arrive as Integer, so getLong returns null.
     * Returns null for anything that is not a whole number.
     */
    @Nullable
    static Long toWholeNumber(@Nullable Object value) {
        if (value instanceof Long || value instanceof Integer || value instanceof Short || value instanceof Byte) {
            return ((Number) value).longValue();
        }
        if (value instanceof Double || value instanceof Float) {
            double number = ((Number) value).doubleValue();
            if (Double.isFinite(number) && number == Math.rint(number) && Math.abs(number) <= MAX_EXACT_DOUBLE) {
                return (long) number;
            }
        }
        return null;
    }

    /** Largest integer a double holds exactly (2^53). */
    private static final double MAX_EXACT_DOUBLE = 9007199254740992.0;

    /** How many accepted selection nonces are remembered. A restored task can carry an older selection than the last one. */
    static final int REMEMBERED_NONCES = 32;

    /**
     * A null nonce (no dedupe key) is always new. Otherwise the nonce is new only if it is not among the remembered
     * ones (a comma-separated list, newest last). Checking only the newest one let a stale selection replay.
     */
    static boolean isNewIntentNonce(@Nullable String remembered, @Nullable String nonce) {
        if (nonce == null) return true;
        if (remembered == null || remembered.isEmpty()) return true;
        for (String seen : remembered.split(",")) {
            if (seen.equals(nonce)) return false;
        }
        return true;
    }

    /** A selection without a nonce is not accepted: every legitimate sender (ProcessTextActivity) sends one. */
    static boolean hasNonce(@Nullable String nonce) {
        return nonce != null && !nonce.isEmpty();
    }

    /** Adds an accepted nonce to the remembered list, keeping the newest REMEMBERED_NONCES. */
    static String rememberNonce(@Nullable String remembered, String nonce) {
        List<String> kept = new ArrayList<>();
        if (remembered != null && !remembered.isEmpty()) {
            for (String seen : remembered.split(",")) kept.add(seen);
        }
        kept.add(nonce);
        while (kept.size() > REMEMBERED_NONCES) kept.remove(0);
        return String.join(",", kept);
    }

    /**
     * Who holds the synthesis hold (SynthesisHoldService). A hold starts unclaimed when a selection is accepted,
     * is claimed by a reading when the WebView begins it, and a release only ends the hold for the reading that
     * owns it, so a late release from an older reading cannot drop a newer reading's hold.
     */
    static final class HoldLedger {
        static final long UNCLAIMED = -1L;
        /** cancel() result when no hold was up. */
        static final long NONE = -2L;

        private boolean held = false;
        private long owner = UNCLAIMED;
        /** How long a pre-begin cancel refuses a begin. The discarded selection's begin follows within moments. */
        static final long REFUSE_WINDOW_MS = 15_000L;

        /** Set when the user stops a selection before the WebView began it; that selection's begin must not start. */
        private boolean refuseBegin = false;
        private long refusedAtMs = 0L;

        /**
         * A new selection takes the hold as unclaimed, even when a hold is already up (its old owner may be
         * replaced). A replacing selection keeps the hold itself up, and it clears an earlier cancel.
         */
        void hold() {
            held = true;
            owner = UNCLAIMED;
            refuseBegin = false;
        }

        /**
         * Stop from the hold notification. Returns the reading that was claimed (its owner), UNCLAIMED when the
         * selection was not begun yet (its begin is refused for REFUSE_WINDOW_MS), or NONE when no hold was up.
         */
        long cancel(long nowMs) {
            if (!held) return NONE;
            long previous = owner;
            if (owner == UNCLAIMED) {
                refuseBegin = true;
                refusedAtMs = nowMs;
            }
            held = false;
            owner = UNCLAIMED;
            return previous;
        }

        /** True once for a begin that arrives within the window after a pre-begin cancel; later begins run. */
        boolean consumeRefusedBegin(long nowMs) {
            boolean refused = refuseBegin && nowMs - refusedAtMs <= REFUSE_WINDOW_MS;
            refuseBegin = false;
            return refused;
        }

        /** The discarded selection can no longer be begun (its text was consumed as absent): forget the refusal. */
        void clearRefusal() {
            refuseBegin = false;
        }

        void claim(long readingId) {
            held = true;
            owner = readingId;
        }

        /** Returns true when this release ended the hold. */
        boolean release(long readingId) {
            if (!held || owner != readingId) return false;
            held = false;
            owner = UNCLAIMED;
            return true;
        }

        /**
         * Returns true when a hold was up. Also forgets a pending pre-begin refusal: releaseAll only runs on stop paths
         * (stop, gate rejection, destroy), and the controller behind a stopped selection does not begin it. A new
         * selection clears the refusal through hold() anyway.
         */
        boolean releaseAll() {
            boolean wasHeld = held;
            held = false;
            owner = UNCLAIMED;
            refuseBegin = false;
            return wasHeld;
        }

        /** Only a hold nobody claimed expires by timeout; a claimed reading ends through its own release. */
        boolean timeoutUnclaimed() {
            if (!held || owner != UNCLAIMED) return false;
            held = false;
            refuseBegin = false;
            return true;
        }

        boolean isHeld() {
            return held;
        }

        boolean isUnclaimed() {
            return held && owner == UNCLAIMED;
        }
    }

    /** Chunk writes still in flight, counted per reading, so a replaced reading cannot hold up another one's end. */
    static final class PendingWrites {
        private final Map<Long, Integer> counts = new HashMap<>();

        void add(long readingId) {
            Integer current = counts.get(readingId);
            counts.put(readingId, current == null ? 1 : current + 1);
        }

        void settle(long readingId) {
            Integer current = counts.get(readingId);
            if (current == null) return;
            if (current <= 1) {
                counts.remove(readingId);
            } else {
                counts.put(readingId, current - 1);
            }
        }

        int count(long readingId) {
            Integer current = counts.get(readingId);
            return current == null ? 0 : current;
        }
    }
}
