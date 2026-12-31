package com.copyspeech.tts;

import static org.junit.Assert.assertEquals;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

import org.junit.Test;

public class PlaybackWavHeaderTest {

    @Test
    public void writesMono16BitPcmWavHeader() {
        byte[] header = PlaybackService.wavHeader(1000, 24000);
        assertEquals(44, header.length);

        ByteBuffer view = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN);
        assertEquals("RIFF", new String(header, 0, 4));
        assertEquals(36 + 1000, view.getInt(4));
        assertEquals("WAVEfmt ", new String(header, 8, 8));
        assertEquals(16, view.getInt(16));
        assertEquals(1, view.getShort(20));
        assertEquals(1, view.getShort(22));
        assertEquals(24000, view.getInt(24));
        assertEquals(48000, view.getInt(28));
        assertEquals(2, view.getShort(32));
        assertEquals(16, view.getShort(34));
        assertEquals("data", new String(header, 36, 4));
        assertEquals(1000, view.getInt(40));
    }
}
