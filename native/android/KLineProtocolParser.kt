package com.klinestudio.diagnostics.protocol

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

enum class FrameStatus { VALID, ERROR, TIMEOUT }

data class DecodedService(
    val serviceId: Int,
    val serviceName: String,
    val responseType: String, // "Request", "Positive", "Negative", "Unknown"
    val decodedValue: String,
    val statusText: String,
)

data class DecodedKLineFrame(
    val timestampMs: Long,
    val timestampText: String,
    val rawBytes: ByteArray,
    val header: Int?,
    val targetAddress: Int?,
    val sourceAddress: Int?,
    val dataLength: Int?,
    val dataBytes: ByteArray,
    val checksum: Int?,
    val checksumValid: Boolean,
    val status: FrameStatus,
    val service: DecodedService,
    val errorMessage: String? = null,
    val isHondaHds: Boolean = false,
) {
    fun toFormattedLog(): String {
        val rawHex = rawBytes.joinToString(" ") { "%02X".format(it.toInt() and 0xFF) }
        if (status == FrameStatus.TIMEOUT) {
            return "[$timestampText] TIMEOUT after 2000ms | Service: ${service.serviceName} | ${service.decodedValue}"
        }
        val dataHex = dataBytes.joinToString(" ") { "%02X".format(it.toInt() and 0xFF) }
        val mark = if (status == FrameStatus.VALID) "✓" else "✕"
        return "[$timestampText] $mark Frame received Raw: $rawHex " +
            "Header: ${header?.let { "%02X".format(it) } ?: "--"} | " +
            "Target: ${targetAddress?.let { "%02X".format(it) } ?: "--"} | " +
            "Source: ${sourceAddress?.let { "%02X".format(it) } ?: "--"} | " +
            "Length: ${dataLength?.let { "%02X".format(it) } ?: "--"} | " +
            "Data: $dataHex | " +
            "Checksum: ${checksum?.let { "%02X".format(it) } ?: "--"} $mark " +
            "Service: ${service.serviceName} (0x%02X) | Response: ${service.responseType} | Status: ${service.statusText}"
                .format(service.serviceId)
    }
}

/**
 * Fixed-capacity Circular Ring Buffer for >= 100 fps capture without GC churn.
 */
class CircularFrameBuffer<T>(private val capacity: Int) {
    private val ring = ArrayList<T?>(capacity).apply { repeat(capacity) { add(null) } }
    private var head = 0
    var size = 0
        private set
    var overflowCount = 0L
        private set

    @Synchronized
    fun push(item: T) {
        if (size == capacity) overflowCount++ else size++
        ring[head] = item
        head = (head + 1) % capacity
    }

    @Synchronized
    fun snapshotLatestFirst(): List<T> {
        val out = ArrayList<T>(size)
        val start = (head - size + capacity) % capacity
        for (i in size - 1 downTo 0) {
            ring[(start + i) % capacity]?.let { out.add(it) }
        }
        return out
    }
}

object KLineProtocolParser {
    private val timeFormatter = ThreadLocal.withInitial {
        SimpleDateFormat("HH:mm:ss.SSS", Locale.US)
    }

    /** Compute 8-bit modulo-256 sum over preceding bytes (ISO 9141-2). */
    fun calculateChecksum(bytes: ByteArray, length: Int = bytes.size): Int {
        var sum = 0
        for (i in 0 until length) {
            sum = (sum + (bytes[i].toInt() and 0xFF)) and 0xFF
        }
        return sum
    }

    /**
     * Honda OEM K-Line two's-complement SUM8 checksum: cc = (-sum(body)) & 0xFF.
     * Example: 25 05 71 17 -> sum = 0xB2, cc = 0x4E -> (0x25 + 0x05 + 0x71 + 0x17 + 0x4E) & 0xFF == 0x00.
     */
    fun calculateHondaSum8(bytes: ByteArray, length: Int = bytes.size): Int {
        var sum = 0
        for (i in 0 until length) {
            sum = (sum + (bytes[i].toInt() and 0xFF)) and 0xFF
        }
        return (-sum) and 0xFF
    }

    fun buildFrame(header: Int, target: Int, source: Int, data: ByteArray): ByteArray {
        val frame = ByteArray(4 + data.size + 1)
        frame[0] = header.toByte()
        frame[1] = target.toByte()
        frame[2] = source.toByte()
        frame[3] = data.size.toByte()
        data.copyInto(frame, destinationOffset = 4)
        frame[frame.lastIndex] = calculateChecksum(frame, frame.size - 1).toByte()
        return frame
    }

    fun buildHondaPcmTableRequest(tableId: Int): ByteArray {
        val frame = ByteArray(5)
        frame[0] = KLineConstants.HONDA_MODE_PCM_TABLE.toByte()
        frame[1] = 0x05
        frame[2] = KLineConstants.HONDA_PCM_SUB_TABLE.toByte()
        frame[3] = (tableId and 0xFF).toByte()
        frame[4] = calculateHondaSum8(frame, 4).toByte()
        return frame
    }

    /**
     * Transport-level Read-Only TX Allowlist.
     * When ALLOW_KLINE_WRITES is false, ONLY SAE J1979 Mode 0x01 and Honda 25 05 71 XX requests
     * with valid checksums may be transmitted.
     */
    fun isAllowlistedReadOnlyFrame(
        frameBytes: ByteArray,
        allowWrites: Boolean = KLineConstants.ALLOW_KLINE_WRITES,
    ): Pair<Boolean, String> {
        if (frameBytes.isEmpty()) return false to "Blocked: empty frame."
        if (allowWrites) return true to "Writes explicitly enabled."

        // 1. Honda 2007 PCM Table Request: 25 05 71 <tableId> <sum8>
        if (frameBytes.size == 5 &&
            (frameBytes[0].toInt() and 0xFF) == KLineConstants.HONDA_MODE_PCM_TABLE &&
            (frameBytes[1].toInt() and 0xFF) == 0x05 &&
            (frameBytes[2].toInt() and 0xFF) == KLineConstants.HONDA_PCM_SUB_TABLE
        ) {
            val expected = calculateHondaSum8(frameBytes, 4)
            val actual = frameBytes[4].toInt() and 0xFF
            return if (expected == actual) {
                true to "Allowlisted Honda PCM table 71/%02X".format(frameBytes[3].toInt() and 0xFF)
            } else {
                false to "Blocked: Honda 25 05 71 SUM8 mismatch (expected 0x%02X)".format(expected)
            }
        }

        // 2. SAE J1979 Mode 0x01 Read Request: [0x68, 0x6A, 0xF1, len(2..7), 0x01, pid..., csum]
        if (frameBytes.size in 7..KLineConstants.MAX_FRAME_BYTES) {
            val hdr = frameBytes[0].toInt() and 0xFF
            val tgt = frameBytes[1].toInt() and 0xFF
            val src = frameBytes[2].toInt() and 0xFF
            val len = frameBytes[3].toInt() and 0xFF
            val sid = frameBytes[4].toInt() and 0xFF
            if (hdr == 0x68 && tgt == 0x6A && src == 0xF1 && len in 2..7 && frameBytes.size == 4 + len + 1 && sid == 0x01) {
                val expected = calculateChecksum(frameBytes, frameBytes.size - 1)
                val actual = frameBytes.last().toInt() and 0xFF
                return if (expected == actual) {
                    true to "Allowlisted SAE J1979 Mode 01 PID 0x%02X".format(frameBytes[5].toInt() and 0xFF)
                } else {
                    false to "Blocked: SAE Mode 01 checksum mismatch (expected 0x%02X)".format(expected)
                }
            }
        }

        val sid = if (frameBytes.size >= 5) frameBytes[4].toInt() and 0xFF else frameBytes[0].toInt() and 0xFF
        return false to "Read-Only Gate (ALLOW_KLINE_WRITES=false): blocked non-allowlisted SID/Mode 0x%02X".format(sid)
    }

    fun matchesPendingRequest(reqBytes: ByteArray, rxFrame: DecodedKLineFrame): Boolean {
        if (!rxFrame.checksumValid) return false
        if (reqBytes.size == 5 &&
            (reqBytes[0].toInt() and 0xFF) == KLineConstants.HONDA_MODE_PCM_TABLE &&
            (reqBytes[2].toInt() and 0xFF) == KLineConstants.HONDA_PCM_SUB_TABLE
        ) {
            return rxFrame.isHondaHds && rxFrame.header == KLineConstants.HONDA_MODE_REPLY
        }
        if (reqBytes.size >= 7 && (reqBytes[4].toInt() and 0xFF) == KLineConstants.SID_OBD_CURRENT_DATA) {
            if (rxFrame.isHondaHds) return false
            if (rxFrame.service.responseType == "Negative" && rxFrame.service.serviceId == 0x01) return true
            val reqPid = reqBytes[5].toInt() and 0xFF
            return rxFrame.dataBytes.size >= 2 &&
                (rxFrame.dataBytes[0].toInt() and 0xFF) == 0x41 &&
                (rxFrame.dataBytes[1].toInt() and 0xFF) == reqPid
        }
        return false
    }

    fun parseHondaFrame(
        raw: ByteArray,
        timestampMs: Long = System.currentTimeMillis(),
        isRx: Boolean = true,
        pairedPcmTableId: Int? = null,
    ): DecodedKLineFrame {
        val tsText = timeFormatter.get()!!.format(Date(timestampMs))
        if (raw.size < 4) {
            return DecodedKLineFrame(
                timestampMs, tsText, raw, raw.getOrNull(0)?.toInt()?.and(0xFF),
                null, null, raw.getOrNull(1)?.toInt()?.and(0xFF), byteArrayOf(),
                null, false, FrameStatus.ERROR,
                DecodedService(0, "TruncatedHondaFrame", "Unknown", "Incomplete (${raw.size}B)", "Corrupt"),
                "Incomplete Honda frame", isHondaHds = true
            )
        }
        val mode = raw[0].toInt() and 0xFF
        val totalLen = raw[1].toInt() and 0xFF
        val actualSum = raw.last().toInt() and 0xFF
        val expectedSum = calculateHondaSum8(raw, raw.size - 1)
        val csumValid = totalLen == raw.size && actualSum == expectedSum
        val payload = if (raw.size >= 3) raw.copyOfRange(2, raw.size - 1) else byteArrayOf()

        val summary = when {
            !csumValid -> "SUM8 or length mismatch (expected csum 0x%02X, got 0x%02X)".format(expectedSum, actualSum)
            mode == KLineConstants.HONDA_MODE_PCM_TABLE && payload.size >= 2 && (payload[0].toInt() and 0xFF) == 0x71 ->
                "PCM Table 71/%02X request (Scaling: UNKNOWN until J30A5 capture)".format(payload[1].toInt() and 0xFF)
            mode == KLineConstants.HONDA_MODE_REPLY -> {
                val hex = payload.joinToString(" ") { "%02X".format(it.toInt() and 0xFF) }
                val tblLabel = pairedPcmTableId?.let { "Table 71/%02X · ".format(it) } ?: ""
                "${tblLabel}Raw Payload (${payload.size}B): $hex · Scaling: UNKNOWN (unverified on J30A5 V6)"
            }
            else -> "Honda Mode 0x%02X payload: %s".format(mode, payload.joinToString(" ") { "%02X".format(it.toInt() and 0xFF) })
        }

        val svcName = when (mode) {
            KLineConstants.HONDA_MODE_PCM_TABLE -> "HondaPcmTableRequest"
            KLineConstants.HONDA_MODE_REPLY -> "HondaPcmReply"
            KLineConstants.HONDA_VSA_MODE_WAKEUP,
            KLineConstants.HONDA_VSA_MODE_ACQUIRE_INFO,
            KLineConstants.HONDA_VSA_MODE_READ_DATA,
            KLineConstants.HONDA_VSA_MODE_STOP_COMM -> "HondaVsaAbsnk12"
            else -> "HondaKLineMode"
        }

        return DecodedKLineFrame(
            timestampMs, tsText, raw, mode, null, null, totalLen,
            payload, actualSum, csumValid,
            if (csumValid) FrameStatus.VALID else FrameStatus.ERROR,
            DecodedService(mode, svcName, if (isRx) "Positive" else "Request", summary, if (csumValid) "OK" else "SUM8 Error"),
            if (csumValid) null else summary,
            isHondaHds = true
        )
    }

    fun parseFrame(raw: ByteArray, timestampMs: Long = System.currentTimeMillis(), isRx: Boolean = true): DecodedKLineFrame {
        val tsText = timeFormatter.get()!!.format(Date(timestampMs))
        if (raw.size < 6) {
            return DecodedKLineFrame(
                timestampMs, tsText, raw,
                raw.getOrNull(0)?.toInt()?.and(0xFF),
                raw.getOrNull(1)?.toInt()?.and(0xFF),
                raw.getOrNull(2)?.toInt()?.and(0xFF),
                raw.getOrNull(3)?.toInt()?.and(0xFF),
                byteArrayOf(), null, false, FrameStatus.ERROR,
                DecodedService(0, "TruncatedFrame", "Unknown", "Incomplete (${raw.size} bytes)", "Corrupt"),
                "Incomplete frame: minimum 6 bytes required."
            )
        }

        val header = raw[0].toInt() and 0xFF
        val target = raw[1].toInt() and 0xFF
        val source = raw[2].toInt() and 0xFF
        val declaredLen = raw[3].toInt() and 0xFF
        val expectedTotal = 4 + declaredLen + 1

        if (declaredLen == 0 || expectedTotal > KLineConstants.MAX_FRAME_BYTES || raw.size != expectedTotal) {
            return DecodedKLineFrame(
                timestampMs, tsText, raw, header, target, source, declaredLen,
                byteArrayOf(), raw.last().toInt() and 0xFF, false, FrameStatus.ERROR,
                DecodedService(0, "ProtocolViolation", "Unknown", "Length mismatch", "Corrupt"),
                "Length byte ($declaredLen) invalid or mismatches frame size (${raw.size})."
            )
        }

        val data = raw.copyOfRange(4, 4 + declaredLen)
        val actualChecksum = raw.last().toInt() and 0xFF
        val expectedChecksum = calculateChecksum(raw, raw.size - 1)
        val checksumValid = actualChecksum == expectedChecksum
        val decodedService = decodeService(data, isRx)

        val status = when {
            !checksumValid -> FrameStatus.ERROR
            decodedService.responseType == "Negative" -> FrameStatus.ERROR
            else -> FrameStatus.VALID
        }

        val errorMsg = if (!checksumValid) {
            "Checksum mismatch: expected 0x%02X, got 0x%02X".format(expectedChecksum, actualChecksum)
        } else null

        return DecodedKLineFrame(
            timestampMs, tsText, raw, header, target, source, declaredLen,
            data, actualChecksum, checksumValid, status, decodedService, errorMsg
        )
    }

    fun decodeService(data: ByteArray, isRx: Boolean): DecodedService {
        val sid = data[0].toInt() and 0xFF

        if (sid == KLineConstants.SID_NEGATIVE_RESPONSE) {
            val reqSid = data.getOrElse(1) { 0 }.toInt() and 0xFF
            val nrc = data.getOrElse(2) { 0 }.toInt() and 0xFF
            val reqName = KLineConstants.SERVICE_NAMES[reqSid] ?: "Service 0x%02X".format(reqSid)
            val nrcName = KLineConstants.NEGATIVE_RESPONSE_CODES[nrc] ?: "NRC 0x%02X".format(nrc)
            return DecodedService(reqSid, reqName, "Negative", nrcName, "Negative ($nrcName)")
        }

        val isPositiveOffset = sid in 0x41..0x7E || (sid and 0xF0) == 0xC0
        val baseSid = if (isPositiveOffset) sid - 0x40 else sid
        val isPositive = isPositiveOffset || (sid == KLineConstants.SID_TESTER_PRESENT && isRx)
        val responseType = when {
            isPositive -> "Positive"
            !isRx -> "Request"
            else -> "Unknown"
        }
        val name = KLineConstants.SERVICE_NAMES[baseSid] ?: "Service 0x%02X".format(baseSid)

        val value = when (baseSid) {
            KLineConstants.SID_OBD_CURRENT_DATA -> decodeSaeMode01(data, isPositive)
            KLineConstants.SID_TESTER_PRESENT -> "Keep-Alive Active"
            KLineConstants.SID_DIAGNOSTIC_SESSION_CONTROL ->
                "Session 0x%02X".format(data.getOrElse(1) { 0 }.toInt() and 0xFF)
            KLineConstants.SID_READ_DATA_BY_IDENTIFIER, KLineConstants.SID_WRITE_DATA_BY_IDENTIFIER -> {
                if (data.size >= 3) {
                    val did = ((data[1].toInt() and 0xFF) shl 8) or (data[2].toInt() and 0xFF)
                    decodeDidValue(did, data.copyOfRange(3, data.size))
                } else "Malformed DID payload"
            }
            else -> data.drop(1).joinToString(" ") { "%02X".format(it.toInt() and 0xFF) }
        }

        return DecodedService(baseSid, name, responseType, value, if (isPositive) "OK" else "Sent")
    }

    private fun decodeSaeMode01(data: ByteArray, isPositive: Boolean): String {
        val pid = data.getOrElse(1) { 0 }.toInt() and 0xFF
        if (!isPositive) return "Request PID 0x%02X".format(pid)
        return when (pid) {
            0x0C -> if (data.size >= 4) {
                val rpm = (((data[2].toInt() and 0xFF) shl 8) or (data[3].toInt() and 0xFF)) / 4
                "Engine RPM = $rpm rpm"
            } else "PID 0x0C"
            0x05 -> if (data.size >= 3) "Coolant = ${(data[2].toInt() and 0xFF) - 40} °C" else "PID 0x05"
            0x0D -> if (data.size >= 3) "Vehicle Speed = ${data[2].toInt() and 0xFF} km/h" else "PID 0x0D"
            else -> "PID 0x%02X: %s".format(pid, data.drop(2).joinToString(" ") { "%02X".format(it.toInt() and 0xFF) })
        }
    }

    private fun decodeDidValue(did: Int, payload: ByteArray): String = when (did) {
        KLineConstants.DID_ENGINE_RPM -> if (payload.size >= 2) {
            val rpm = (((payload[0].toInt() and 0xFF) shl 8) or (payload[1].toInt() and 0xFF)) / 4
            "Engine RPM = $rpm rpm"
        } else "Invalid RPM length"
        KLineConstants.DID_COOLANT_TEMP -> if (payload.isNotEmpty()) {
            "Coolant = ${(payload[0].toInt() and 0xFF) - 40} °C"
        } else "Invalid Temp length"
        KLineConstants.DID_VIN -> "VIN = ${String(payload, Charsets.US_ASCII)}"
        else -> "DID 0x%04X: %s".format(did, payload.joinToString(" ") { "%02X".format(it.toInt() and 0xFF) })
    }

    /**
     * Validates 2007 Honda Accord 500 kbps F-CAN B7[3:0] nibble-sum checksum (0x1F4 excluded).
     * Simulator-only research reference (Small-ed1/accord-can-research; NOT on DLC Pin 7).
     */
    fun validateAccordCanNibbleSum(canId: Int, data: ByteArray): Boolean {
        if (data.size != 8) return false
        if (canId == KLineConstants.HONDA_FCAN_ODOMETER_1F4) return true
        var nibbleSum = 0
        for (b in data) {
            val v = b.toInt() and 0xFF
            nibbleSum += (v ushr 4) + (v and 0x0F)
        }
        return (nibbleSum and 0x0F) == 0
    }
}
