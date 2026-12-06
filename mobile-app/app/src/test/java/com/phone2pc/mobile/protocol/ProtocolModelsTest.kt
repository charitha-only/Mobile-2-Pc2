package com.phone2pc.mobile.protocol

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class ProtocolModelsTest {

    @Test
    fun buildVideoPacket_encodesHeaderAndPayloadInBigEndian() {
        val payload = byteArrayOf(0x00, 0x00, 0x00, 0x01, 0x67)
        val packet = ProtocolCodec.buildVideoPacket(
            frameType = ProtocolConstants.FRAME_H264,
            flags = ProtocolConstants.FLAG_KEYFRAME,
            width = 1080,
            height = 2400,
            timestampUs = 123456789L,
            payload = payload
        )

        assertEquals(ProtocolConstants.HEADER_SIZE + payload.size, packet.size)
        val buf = ByteBuffer.wrap(packet).order(ByteOrder.BIG_ENDIAN)
        assertEquals(ProtocolConstants.FRAME_H264, buf.get())
        assertEquals(ProtocolConstants.FLAG_KEYFRAME, buf.get())
        assertEquals(1080.toShort(), buf.getShort())
        assertEquals(2400.toShort(), buf.getShort())
        assertEquals(123456789L, buf.getLong())

        val actualPayload = ByteArray(payload.size)
        buf.get(actualPayload)
        assertArrayEquals(payload, actualPayload)
    }

    @Test
    fun computeScaledSize_maintainsAspectAndMultiplesOf16() {
        val (w, h) = ProtocolCodec.computeScaledSize(1080, 2400, 1080)
        assertEquals(0, w % 16)
        assertEquals(0, h % 16)
        assertEquals(480, w)
        assertEquals(1072, h)
    }

    @Test
    fun parseQrPairingPayload_parsesValidJsonWithCertFingerprintAndRejectsInvalid() {
        val raw = """{"v":2,"name":"WORKSTATION","ips":["192.168.1.25"],"port":45678,"pin":"654321","certSha256":"AbCdEf0123"}"""
        val parsed = ProtocolCodec.parseQrPairingPayload(raw)
        assertNotNull(parsed)
        assertEquals("WORKSTATION", parsed!!.name)
        assertEquals(listOf("192.168.1.25"), parsed.ips)
        assertEquals(45678, parsed.port)
        assertEquals("654321", parsed.pin)
        assertEquals("abcdef0123", parsed.certSha256)

        assertNull(ProtocolCodec.parseQrPairingPayload("""{"ips":[]}"""))
        assertNull(ProtocolCodec.parseQrPairingPayload("not-json"))
    }
}
