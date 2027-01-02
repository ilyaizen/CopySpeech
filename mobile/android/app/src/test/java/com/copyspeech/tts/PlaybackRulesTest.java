package com.copyspeech.tts;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import androidx.media3.common.C;
import androidx.media3.common.Player;

import org.junit.Test;

public class PlaybackRulesTest {

    @Test
    public void headphonesUnpluggedAndPermanentFocusLossAreExternalPauses() {
        assertTrue(PlaybackRules.isExternalPause(Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY));
        assertTrue(PlaybackRules.isExternalPause(Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS));
        assertFalse(PlaybackRules.isExternalPause(Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST));
    }

    @Test
    public void pendingWritesAreCountedPerReading() {
        PlaybackRules.PendingWrites writes = new PlaybackRules.PendingWrites();
        writes.add(1);
        writes.add(1);
        writes.add(2);
        assertEquals(2, writes.count(1));
        assertEquals(1, writes.count(2));
        writes.settle(1);
        writes.settle(1);
        writes.settle(1); // settling an empty reading is a no-op
        assertEquals(0, writes.count(1));
        assertEquals(1, writes.count(2));
    }

    @Test
    public void replacedReadingWritesDoNotBlockFinalization() {
        PlaybackRules.PendingWrites writes = new PlaybackRules.PendingWrites();
        writes.add(1); // old reading, still in the writer thread
        // The new reading (id 2) has finished synthesis and its queue has played out.
        assertEquals(0, writes.count(2));
        assertTrue(PlaybackRules.shouldFinalize(true, writes.count(2), true, 0));
    }

    @Test
    public void readingFinalizesOnlyAfterSynthesisAndQueueEnd() {
        assertFalse(PlaybackRules.shouldFinalize(false, 0, true, 0)); // synthesis still running
        assertFalse(PlaybackRules.shouldFinalize(true, 1, true, 0)); // a chunk is still being written
        assertFalse(PlaybackRules.shouldFinalize(true, 0, false, 3)); // queue still playing
        assertTrue(PlaybackRules.shouldFinalize(true, 0, true, 3)); // ended
        assertTrue(PlaybackRules.shouldFinalize(true, 0, false, 0)); // nothing was queued
    }

    @Test
    public void wholeNumbersFromJsonAreReadWhateverJavaTypeOrgJsonUsed() {
        assertEquals(Long.valueOf(1), PlaybackRules.toWholeNumber(Integer.valueOf(1)));
        assertEquals(Long.valueOf(5000000000L), PlaybackRules.toWholeNumber(Long.valueOf(5000000000L)));
        assertEquals(Long.valueOf(3), PlaybackRules.toWholeNumber(Double.valueOf(3.0)));
        assertEquals(Long.valueOf(24000), PlaybackRules.toWholeNumber(Float.valueOf(24000f)));
    }

    @Test
    public void nonWholeOrMissingOrNonNumericValuesAreRejected() {
        assertNull(PlaybackRules.toWholeNumber(Double.valueOf(1.5)));
        assertNull(PlaybackRules.toWholeNumber(Double.NaN));
        assertNull(PlaybackRules.toWholeNumber(Double.POSITIVE_INFINITY));
        assertNull(PlaybackRules.toWholeNumber(null));
        assertNull(PlaybackRules.toWholeNumber("1"));
        assertNull(PlaybackRules.toWholeNumber(Boolean.TRUE));
    }

    @Test
    public void holdIsReleasedByItsOwningReadingOnly() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        ledger.hold();
        ledger.claim(1);
        assertFalse(ledger.release(2)); // a reading that never owned the hold
        assertTrue(ledger.isHeld());
        assertTrue(ledger.release(1));
        assertFalse(ledger.isHeld());
    }

    @Test
    public void lateReleaseOfOlderReadingDoesNotDropNewerHold() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        ledger.claim(1);
        ledger.hold(); // replacing selection keeps the hold and its owner
        ledger.claim(2);
        assertFalse(ledger.release(1)); // late release from the replaced reading
        assertTrue(ledger.isHeld());
        assertTrue(ledger.release(2));
        assertFalse(ledger.isHeld());
    }

    @Test
    public void replacingSelectionMakesTheHoldUnclaimedEvenWhenHeld() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        ledger.claim(5);
        ledger.hold(); // new selection while reading 5 is up
        assertTrue(ledger.isHeld()); // the hold stays up for the new selection
        assertTrue(ledger.isUnclaimed()); // but it no longer belongs to reading 5
        assertFalse(ledger.release(5)); // so a late release from 5 cannot end it
        assertTrue(ledger.timeoutUnclaimed());
    }

    @Test
    public void onlyAnUnclaimedHoldExpiresByTimeout() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        ledger.hold();
        assertTrue(ledger.isUnclaimed());
        assertTrue(ledger.timeoutUnclaimed());
        assertFalse(ledger.isHeld());

        ledger.claim(3);
        assertFalse(ledger.timeoutUnclaimed()); // a claimed reading ends through its own release
        assertTrue(ledger.isHeld());
    }

    @Test
    public void releaseAllReportsWhetherAHoldWasUp() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        assertFalse(ledger.releaseAll());
        ledger.hold();
        assertTrue(ledger.releaseAll());
        assertFalse(ledger.isHeld());
    }

    @Test
    public void cancelBeforeBeginRefusesTheDiscardedSelectionsBeginOnce() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        ledger.hold(); // ProcessText selection accepted, WebView has not begun it
        assertEquals(PlaybackRules.HoldLedger.UNCLAIMED, ledger.cancel(1_000L));
        assertFalse(ledger.isHeld());
        assertTrue(ledger.consumeRefusedBegin(1_500L)); // the discarded selection's begin is refused
        assertFalse(ledger.consumeRefusedBegin(1_600L)); // and only once
    }

    @Test
    public void unrelatedPlayLaterThanTheRefusalWindowIsNotRefused() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        ledger.hold();
        ledger.cancel(0L);
        // The user opens the app later, types text and taps Play: that begin must run.
        assertFalse(ledger.consumeRefusedBegin(PlaybackRules.HoldLedger.REFUSE_WINDOW_MS + 1));
    }

    @Test
    public void clearingTheRefusalWhenTheDiscardedTextIsGoneStopsItRefusingPlay() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        ledger.hold();
        ledger.cancel(0L);
        ledger.clearRefusal(); // the WebView consumed no text, so no begin will come for it
        assertFalse(ledger.consumeRefusedBegin(10L));
    }

    @Test
    public void cancelWhileClaimedStopsTheOwnerAndDoesNotRefuseBegins() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        ledger.hold();
        ledger.claim(4);
        assertEquals(4L, ledger.cancel(0L));
        assertFalse(ledger.isHeld());
        assertFalse(ledger.consumeRefusedBegin(0L)); // a begin for a later reading still runs
    }

    @Test
    public void releaseAllForgetsARefusalSoALaterPlayIsNotRefused() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        ledger.hold();
        ledger.cancel(0L);
        ledger.releaseAll(); // the stop path of the gate rejection
        assertFalse(ledger.consumeRefusedBegin(1L));
    }

    @Test
    public void aSelectionWithoutANonceIsNotAccepted() {
        assertFalse(PlaybackRules.hasNonce(null));
        assertFalse(PlaybackRules.hasNonce(""));
        assertTrue(PlaybackRules.hasNonce("abc"));
    }

    @Test
    public void cancelWithNothingHeldReportsNone() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        assertEquals(PlaybackRules.HoldLedger.NONE, ledger.cancel(0L));
        assertFalse(ledger.consumeRefusedBegin(0L));
    }

    @Test
    public void newSelectionClearsAnEarlierCancelAndTimeoutClearsIt() {
        PlaybackRules.HoldLedger ledger = new PlaybackRules.HoldLedger();
        ledger.hold();
        ledger.cancel(0L);
        ledger.hold(); // a new selection
        assertFalse(ledger.consumeRefusedBegin(0L));

        ledger.hold();
        ledger.cancel(0L);
        ledger.hold();
        assertTrue(ledger.timeoutUnclaimed());
        assertFalse(ledger.consumeRefusedBegin(0L));
    }

    @Test
    public void onlyTheUserRemoteNoisyAndFocusLossReasonsAreUserPauses() {
        assertTrue(PlaybackRules.isUserPause(Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST));
        assertTrue(PlaybackRules.isUserPause(Player.PLAY_WHEN_READY_CHANGE_REASON_REMOTE));
        assertTrue(PlaybackRules.isUserPause(Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY));
        assertTrue(PlaybackRules.isUserPause(Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS));
        assertFalse(PlaybackRules.isUserPause(Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM));
    }

    @Test
    public void aStaleSelectionReplayedAfterANewerOneIsDropped() {
        // Accepted in order: first, then second (the newest). A restored task re-delivers the first one.
        String remembered = PlaybackRules.rememberNonce(null, "first");
        remembered = PlaybackRules.rememberNonce(remembered, "second");
        assertFalse(PlaybackRules.isNewIntentNonce(remembered, "first"));
        assertFalse(PlaybackRules.isNewIntentNonce(remembered, "second"));
        assertTrue(PlaybackRules.isNewIntentNonce(remembered, "third"));
    }

    @Test
    public void rememberedNoncesAreBounded() {
        String remembered = null;
        for (int i = 0; i < PlaybackRules.REMEMBERED_NONCES + 5; i++) {
            remembered = PlaybackRules.rememberNonce(remembered, "n" + i);
        }
        assertEquals(PlaybackRules.REMEMBERED_NONCES, remembered.split(",").length);
        assertTrue(PlaybackRules.isNewIntentNonce(remembered, "n0")); // forgotten once the list is full
        assertFalse(PlaybackRules.isNewIntentNonce(remembered, "n" + (PlaybackRules.REMEMBERED_NONCES + 4)));
    }

    @Test
    public void sameSelectionDeliveredTwiceIsDroppedButNewSelectionsAreAccepted() {
        assertTrue(PlaybackRules.isNewIntentNonce(null, null));
        assertTrue(PlaybackRules.isNewIntentNonce(null, "a"));
        assertFalse(PlaybackRules.isNewIntentNonce("a", "a")); // replayed after process death
        assertTrue(PlaybackRules.isNewIntentNonce("a", "b")); // identical text, new selection
    }

    @Test
    public void aSentenceSeqRoundTripsThroughItsMediaId() {
        assertEquals("0", PlaybackRules.mediaIdForSeq(0));
        assertEquals("17", PlaybackRules.mediaIdForSeq(17));
        assertEquals(0L, PlaybackRules.seqFromMediaId(PlaybackRules.mediaIdForSeq(0)));
        assertEquals(17L, PlaybackRules.seqFromMediaId(PlaybackRules.mediaIdForSeq(17)));
    }

    @Test
    public void aMediaIdWithoutASentenceSeqReadsAsMinusOne() {
        assertEquals(-1L, PlaybackRules.seqFromMediaId(null)); // no item
        assertEquals(-1L, PlaybackRules.seqFromMediaId("")); // the default media id
        assertEquals(-1L, PlaybackRules.seqFromMediaId("speech-3"));
        assertEquals(-1L, PlaybackRules.seqFromMediaId("-2"));
        assertEquals(-1L, PlaybackRules.seqFromMediaId("1.5"));
    }

    @Test
    public void anUnknownPlayerDurationIsReportedAsMinusOne() {
        assertEquals(-1L, PlaybackRules.knownDurationMs(C.TIME_UNSET));
        assertEquals(-1L, PlaybackRules.knownDurationMs(-5L));
        assertEquals(0L, PlaybackRules.knownDurationMs(0L));
        assertEquals(1234L, PlaybackRules.knownDurationMs(1234L));
    }
}
