package com.phone2pc.mobile.protocol

import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder

object ProtocolConstants {
    const val FRAME_H264: Byte = 0x01
    const val FRAME_JPEG: Byte = 0x02

    const val FLAG_KEYFRAME: Byte = 0x01
    const val FLAG_CONFIG: Byte = 0x02

    const val DEFAULT_PORT = 45678
    const val DISCOVERY_PORT = 45679
    const val HEADER_SIZE = 14
}

data class PairingTarget(
    val name: String,
    val ips: List<String>,
    val port: Int,
    val pin: String,
    val certSha256: String = ""
)

object ProtocolCodec {
    fun buildVideoPacket(
        frameType: Byte,
        flags: Byte,
        width: Int,
        height: Int,
        timestampUs: Long,
        payload: ByteArray
    ): ByteArray {
        val packet = ByteArray(ProtocolConstants.HEADER_SIZE + payload.size)
        val buffer = ByteBuffer.wrap(packet).order(ByteOrder.BIG_ENDIAN)
        buffer.put(frameType)
        buffer.put(flags)
        buffer.putShort(width.toShort())
        buffer.putShort(height.toShort())
        buffer.putLong(timestampUs)
        buffer.put(payload)
        return packet
    }

    fun parseQrPairingPayload(raw: String): PairingTarget? {
        return try {
            val json = JSONObject(raw)
            val ipsArray = json.optJSONArray("ips") ?: return null
            val ips = buildList {
                for (i in 0 until ipsArray.length()) {
                    val ip = ipsArray.optString(i).trim()
                    if (ip.isNotEmpty()) add(ip)
                }
            }
            val port = json.optInt("port", ProtocolConstants.DEFAULT_PORT)
            val pin = json.optString("pin", "").trim()
            val name = json.optString("name", "PC")
            val certSha256 = json.optString("certSha256", "").trim().lowercase()
            if (ips.isEmpty() || pin.isEmpty()) null else PairingTarget(name, ips, port, pin, certSha256)
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Computes scaled dimensions preserving aspect ratio and rounding to multiples of 16
     * as required by most hardware H.264 MediaCodec encoders.
     */
    fun computeScaledSize(srcWidth: Int, srcHeight: Int, maxLongSide: Int): Pair<Int, Int> {
        if (srcWidth <= 0 || srcHeight <= 0) return 720 to 1280
        val longSide = maxOf(srcWidth, srcHeight)
        val scale = if (longSide > maxLongSide) maxLongSide.toFloat() / longSide else 1f
        val w = ((srcWidth * scale).toInt() / 16) * 16
        val h = ((srcHeight * scale).toInt() / 16) * 16
        return maxOf(256, w) to maxOf(256, h)
    }
}
