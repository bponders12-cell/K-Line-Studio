package com.klinestudio.diagnostics.protocol

import org.junit.Assert.*
import org.junit.Test

class KLineProtocolParserTest {
    @Test
    fun `checksum calculates modulo 256 sum`() {
        val body = byteArrayOf(0x48, 0x6B, 0x10, 0x02, 0x3E, 0x00)
        assertEquals(0x03, KLineProtocolParser.calculateChecksum(body))
    }

    @Test
    fun `sae mode 01 rpm response decodes as valid positive frame`() {
        val raw = KLineProtocolParser.buildFrame(0x48, 0x6B, 0x10, byteArrayOf(0x41, 0x0C, 0x25, 0x80.toByte()))
        val decoded = KLineProtocolParser.parseFrame(raw, isRx = true)
        assertEquals(FrameStatus.VALID, decoded.status)
        assertTrue(decoded.checksumValid)
        assertEquals("ShowCurrentData", decoded.service.serviceName)
        assertTrue(decoded.service.decodedValue.contains("2400 rpm"))
    }

    @Test
    fun `honda 25 05 71 17 4E SUM8 verifies and decodes reply as raw with UNKNOWN scaling`() {
        val req = KLineProtocolParser.buildHondaPcmTableRequest(0x17)
        assertArrayEquals(byteArrayOf(0x25, 0x05, 0x71, 0x17, 0x4E), req)
        assertTrue(KLineProtocolParser.isAllowlistedReadOnlyFrame(req, allowWrites = false).first)

        val repBody = byteArrayOf(0x00, 0x07, 0x12, 0x34, 0x56, 0x78)
        val rep = repBody + byteArrayOf(KLineProtocolParser.calculateHondaSum8(repBody).toByte())
        val decoded = KLineProtocolParser.parseHondaFrame(rep, isRx = true, pairedPcmTableId = 0x17)
        assertEquals(FrameStatus.VALID, decoded.status)
        assertTrue(decoded.service.decodedValue.contains("UNKNOWN"))
    }

    @Test
    fun `read only allowlist blocks 0x2E 0x10 0x11 and arbitrary frames`() {
        val writeReq = KLineProtocolParser.buildFrame(0x68, 0x6A, 0xF1, byteArrayOf(0x2E, 0x26, 0x12, 0x01))
        val sessionReq = KLineProtocolParser.buildFrame(0x68, 0x6A, 0xF1, byteArrayOf(0x10, 0x03))
        val resetReq = KLineProtocolParser.buildFrame(0x68, 0x6A, 0xF1, byteArrayOf(0x11, 0x01))
        val arbitrary = byteArrayOf(0xFE.toByte(), 0x04, 0x91.toByte(), 0x6D)

        assertFalse(KLineProtocolParser.isAllowlistedReadOnlyFrame(writeReq, allowWrites = false).first)
        assertFalse(KLineProtocolParser.isAllowlistedReadOnlyFrame(sessionReq, allowWrites = false).first)
        assertFalse(KLineProtocolParser.isAllowlistedReadOnlyFrame(resetReq, allowWrites = false).first)
        assertFalse(KLineProtocolParser.isAllowlistedReadOnlyFrame(arbitrary, allowWrites = false).first)
    }

    @Test
    fun `negative response 0x7F flags error with NRC name`() {
        val raw = KLineProtocolParser.buildFrame(0x48, 0x6B, 0x10, byteArrayOf(0x7F, 0x2E, 0x33))
        val decoded = KLineProtocolParser.parseFrame(raw, isRx = true)
        assertEquals(FrameStatus.ERROR, decoded.status)
        assertEquals("SecurityAccessDenied", decoded.service.decodedValue)
    }

    @Test
    fun `corrupt checksum and truncated frames are flagged`() {
        val badChecksum = byteArrayOf(0x48, 0x6B, 0x10, 0x02, 0x3E, 0x00, 0x36)
        assertEquals(FrameStatus.ERROR, KLineProtocolParser.parseFrame(badChecksum).status)

        val truncated = byteArrayOf(0x48, 0x6B, 0x10)
        assertEquals(FrameStatus.ERROR, KLineProtocolParser.parseFrame(truncated).status)
    }
}
