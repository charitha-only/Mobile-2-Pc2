package com.phone2pc.mobile.network

import com.phone2pc.mobile.protocol.ProtocolConstants
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.NetworkInterface

data class DiscoveredPc(
    val name: String,
    val ips: List<String>,
    val port: Int,
    val certSha256: String = ""
)

object LanDiscovery {
    fun discover(timeoutMs: Int = 1500): List<DiscoveredPc> {
        val found = LinkedHashMap<String, DiscoveredPc>()
        var socket: DatagramSocket? = null
        try {
            socket = DatagramSocket().apply {
                broadcast = true
                soTimeout = 350
            }

            val probe = "PHONE2PC_DISCOVER".toByteArray(Charsets.UTF_8)
            val targets = collectBroadcastAddresses()
            for (addr in targets) {
                try {
                    val pkt = DatagramPacket(probe, probe.size, addr, ProtocolConstants.DISCOVERY_PORT)
                    socket.send(pkt)
                } catch (_: Exception) {
                }
            }

            val deadline = System.currentTimeMillis() + timeoutMs
            val buf = ByteArray(2048)
            while (System.currentTimeMillis() < deadline) {
                val pkt = DatagramPacket(buf, buf.size)
                try {
                    socket.receive(pkt)
                    val text = String(pkt.data, 0, pkt.length, Charsets.UTF_8)
                    val json = JSONObject(text)
                    if (json.optString("type") == "pc_beacon") {
                        val name = json.optString("name", "PC")
                        val port = json.optInt("port", ProtocolConstants.DEFAULT_PORT)
                        val certSha256 = json.optString("certSha256", "").trim().lowercase()
                        val ipsArr = json.optJSONArray("ips")
                        val ips = mutableListOf<String>()
                        val senderIp = pkt.address?.hostAddress
                        if (!senderIp.isNullOrBlank()) ips.add(senderIp)
                        if (ipsArr != null) {
                            for (i in 0 until ipsArr.length()) {
                                val ip = ipsArr.optString(i)
                                if (ip.isNotBlank() && !ips.contains(ip)) ips.add(ip)
                            }
                        }
                        if (ips.isNotEmpty()) {
                            found["$name:$port"] = DiscoveredPc(name, ips, port, certSha256)
                        }
                    }
                } catch (_: Exception) {
                }
            }
        } catch (_: Exception) {
        } finally {
            try {
                socket?.close()
            } catch (_: Exception) {
            }
        }
        return found.values.toList()
    }

    private fun collectBroadcastAddresses(): List<InetAddress> {
        val list = mutableListOf<InetAddress>()
        try {
            list.add(InetAddress.getByName("255.255.255.255"))
            val interfaces = NetworkInterface.getNetworkInterfaces()
            while (interfaces.hasMoreElements()) {
                val iface = interfaces.nextElement()
                if (iface.isLoopback || !iface.isUp) continue
                for (ifAddr in iface.interfaceAddresses) {
                    val bcast = ifAddr.broadcast
                    if (bcast != null && !list.contains(bcast)) {
                        list.add(bcast)
                    }
                }
            }
        } catch (_: Exception) {
        }
        return list
    }
}
