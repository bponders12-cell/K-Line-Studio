package com.klinestudio.diagnostics.hardware

import android.hardware.usb.UsbManager
import com.hoho.android.usbserial.driver.UsbSerialPort
import com.hoho.android.usbserial.driver.UsbSerialProber
import com.klinestudio.diagnostics.protocol.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Modular USB-to-Serial K-Line Transport Layer (Android + usb-serial-for-android).
 * Safety hardened:
 *  - Transport-level allowlist (SAE Mode 01 & Honda 25 05 71 XX only while ALLOW_KLINE_WRITES=false)
 *  - Complete 5-baud 0x33 handshake verifying 0x55, W4=25ms, ~KW2, and ~0x33 (0xCC), failing closed
 *  - Single-wire Pin 7 TX echo cancellation before RX framing
 *  - Inter-byte timeout purge (150 ms), max frame length (64B), and header resync
 *  - Request-correlated timeout tracking with max 2 read retries
 */
class KLineSerialManager(
    private val usbManager: UsbManager,
    private val scope: CoroutineScope,
    private val isHondaAccord2007: Boolean = true,
) {
    private var port: UsbSerialPort? = null
    private var readJob: Job? = null
    private val rxAccumulator = ArrayList<Byte>(256)
    private val txEchoQueue = ArrayDeque<Byte>()
    private var lastRxByteMs: Long = 0L
    private var lastHondaPcmTableId: Int? = null
    private val frameBuffer = CircularFrameBuffer<DecodedKLineFrame>(capacity = 2048)

    private data class PendingRequest(
        val rawTx: ByteArray,
        val deferred: CompletableDeferred<DecodedKLineFrame>,
    )

    private val pendingRequests = CopyOnWriteArrayList<PendingRequest>()

    private val _framesFlow = MutableStateFlow<List<DecodedKLineFrame>>(emptyList())
    val framesFlow: StateFlow<List<DecodedKLineFrame>> = _framesFlow.asStateFlow()

    private val _connectionStatus = MutableStateFlow("Disconnected")
    val connectionStatus: StateFlow<String> = _connectionStatus.asStateFlow()

    init {
        scope.launch(Dispatchers.Default) {
            while (isActive) {
                delay(80L)
                _framesFlow.value = frameBuffer.snapshotLatestFirst()
            }
        }
    }

    /**
     * Open USB-Serial adapter on OBD-II Pin 7 and perform complete 5-baud 0x33 handshake.
     * Transmits NOTHING except the 5-baud address + ~KW2 inverted ack.
     */
    suspend fun connectAndFiveBaudInit(baudRate: Int = KLineConstants.DEFAULT_BAUD_RATE): Boolean =
        withContext(Dispatchers.IO) {
            val effectiveBaud = if (isHondaAccord2007) KLineConstants.DEFAULT_BAUD_RATE else baudRate
            val drivers = UsbSerialProber.getDefaultProber().findAllDrivers(usbManager)
            if (drivers.isEmpty()) {
                _connectionStatus.value = "Error: No USB-Serial K-Line adapter found"
                return@withContext false
            }

            val driver = drivers.first()
            val connection = usbManager.openDevice(driver.device) ?: return@withContext false
            val serialPort = driver.ports.first()

            try {
                serialPort.open(connection)
                serialPort.setParameters(effectiveBaud, 8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE)
                port = serialPort
                rxAccumulator.clear()
                txEchoQueue.clear()

                // 1. Send 0x33 at 5 baud (200 ms/bit using UART Break control)
                _connectionStatus.value = "Initializing 5-baud (0x33)..."
                bitBangFiveBaudByte(serialPort, KLineConstants.INIT_5BAUD_ADDRESS)

                // 2. Read Sync Byte (0x55) + KW1 + KW2 at 10.4 kbps
                val syncBuf = readExactBytes(serialPort, 3, 1_000L)
                if (syncBuf.size < 3 || (syncBuf[0].toInt() and 0xFF) != KLineConstants.SYNC_BYTE) {
                    _connectionStatus.value = "Init Failed Closed: Sync byte 0x55 missing/invalid"
                    disconnect()
                    return@withContext false
                }

                // 3. Wait W4 (25 ms), send ~KW2, skip optional Pin 7 ~KW2 echo, verify ~0x33 (0xCC)
                val kw2Inv = (syncBuf[2].toInt().inv() and 0xFF)
                delay(KLineConstants.W4_DELAY_MS)
                serialPort.write(byteArrayOf(kw2Inv.toByte()), 200)

                val ack1 = readExactBytes(serialPort, 1, 500L)
                if (ack1.isEmpty()) {
                    _connectionStatus.value = "Init Failed Closed: Timeout waiting for 0xCC"
                    disconnect()
                    return@withContext false
                }
                var ackByte = ack1[0].toInt() and 0xFF
                if (ackByte == kw2Inv) {
                    val ack2 = readExactBytes(serialPort, 1, 500L)
                    if (ack2.isEmpty()) {
                        _connectionStatus.value = "Init Failed Closed: Saw ~KW2 echo, timed out waiting for 0xCC"
                        disconnect()
                        return@withContext false
                    }
                    ackByte = ack2[0].toInt() and 0xFF
                }

                if (ackByte != KLineConstants.INVERTED_INIT_ACK) {
                    _connectionStatus.value = "Init Failed Closed: Expected 0xCC, got 0x%02X".format(ackByte)
                    disconnect()
                    return@withContext false
                }

                _connectionStatus.value = "Connected Read-Only ($effectiveBaud bps)"
                startReadLoop(serialPort)
                true
            } catch (e: Exception) {
                _connectionStatus.value = "Connection lost: ${e.message}"
                disconnect()
                false
            }
        }

    private suspend fun readExactBytes(serialPort: UsbSerialPort, count: Int, timeoutMs: Long): ByteArray {
        val out = ArrayList<Byte>(count)
        val tmp = ByteArray(16)
        val deadline = System.currentTimeMillis() + timeoutMs
        while (out.size < count) {
            val remaining = (deadline - System.currentTimeMillis()).toInt().coerceAtLeast(1)
            val n = serialPort.read(tmp, remaining)
            if (n <= 0) break
            for (i in 0 until n) {
                if (out.size < count) out.add(tmp[i])
            }
        }
        return out.toByteArray()
    }

    private suspend fun bitBangFiveBaudByte(serialPort: UsbSerialPort, address: Int) {
        serialPort.setBreak(true)
        delay(KLineConstants.FIVE_BAUD_BIT_PERIOD_MS)
        for (bit in 0 until 8) {
            val isOne = ((address shr bit) and 1) == 1
            serialPort.setBreak(!isOne)
            delay(KLineConstants.FIVE_BAUD_BIT_PERIOD_MS)
        }
        serialPort.setBreak(false)
        delay(KLineConstants.FIVE_BAUD_BIT_PERIOD_MS)
    }

    private fun startReadLoop(serialPort: UsbSerialPort) {
        readJob?.cancel()
        readJob = scope.launch(Dispatchers.IO) {
            val chunk = ByteArray(256)
            while (isActive) {
                try {
                    val len = serialPort.read(chunk, 50)
                    val now = System.currentTimeMillis()
                    if (rxAccumulator.isNotEmpty() && now - lastRxByteMs > KLineConstants.INTER_BYTE_TIMEOUT_MS) {
                        rxAccumulator.clear()
                    }
                    if (len > 0) {
                        ingestChunk(chunk, len, now)
                    }
                } catch (_: Exception) {
                    _connectionStatus.value = "Disconnected (Serial port lost)"
                    break
                }
            }
        }
    }

    @Synchronized
    private fun ingestChunk(chunk: ByteArray, len: Int, nowMs: Long) {
        for (i in 0 until len) {
            val b = chunk[i]
            // Pin 7 half-duplex TX echo cancellation before RX framing
            if (rxAccumulator.isEmpty() && txEchoQueue.isNotEmpty()) {
                if (b == txEchoQueue.first()) {
                    txEchoQueue.removeFirst()
                    continue
                } else {
                    txEchoQueue.clear()
                }
            }
            rxAccumulator.add(b)
            lastRxByteMs = nowMs
        }
        extractCompleteFrames()
    }

    private fun extractCompleteFrames() {
        while (rxAccumulator.isNotEmpty()) {
            val first = rxAccumulator[0].toInt() and 0xFF
            if (isHondaAccord2007 && (first == 0x00 || first == 0x25)) {
                if (rxAccumulator.size < 4) break
                val totalLen = rxAccumulator[1].toInt() and 0xFF
                if (totalLen < 4 || totalLen > KLineConstants.MAX_FRAME_BYTES) {
                    rxAccumulator.removeAt(0)
                    continue
                }
                if (rxAccumulator.size < totalLen) break
                val raw = ByteArray(totalLen) { rxAccumulator.removeAt(0) }
                val decoded = KLineProtocolParser.parseHondaFrame(raw, isRx = true, pairedPcmTableId = lastHondaPcmTableId)
                completeMatchingPending(decoded)
                frameBuffer.push(decoded)
                continue
            }

            if (first != 0x48 && first != 0x68 && (first and 0xF0) != 0x80 && (first and 0xF0) != 0xC0) {
                // Noise byte resync (e.g. stray 250 / 0xFA)
                rxAccumulator.removeAt(0)
                continue
            }

            if (rxAccumulator.size < 4) break
            val payloadLen = rxAccumulator[3].toInt() and 0xFF
            val totalLen = 4 + payloadLen + 1
            if (payloadLen == 0 || totalLen > KLineConstants.MAX_FRAME_BYTES) {
                rxAccumulator.removeAt(0)
                continue
            }
            if (rxAccumulator.size < totalLen) break

            val frame = ByteArray(totalLen) { rxAccumulator.removeAt(0) }
            val decoded = KLineProtocolParser.parseFrame(frame, isRx = true)
            completeMatchingPending(decoded)
            frameBuffer.push(decoded)
        }
    }

    private fun completeMatchingPending(rxFrame: DecodedKLineFrame) {
        val match = pendingRequests.firstOrNull { KLineProtocolParser.matchesPendingRequest(it.rawTx, rxFrame) }
        if (match != null) {
            pendingRequests.remove(match)
            match.deferred.complete(rxFrame)
        }
    }

    /**
     * Send SAE J1979 Mode 01 data wrapped in 68 6A F1 header, subject to Read-Only Allowlist.
     */
    suspend fun sendCommand(data: ByteArray) {
        val txFrame = KLineProtocolParser.buildFrame(
            KLineConstants.HEADER_FUNCTIONAL_REQ,
            KLineConstants.TARGET_OBD_FUNCTIONAL,
            KLineConstants.SOURCE_TESTER,
            data,
        )
        sendRawBytes(txFrame)
    }

    suspend fun sendHondaPcmTableRequest(tableId: Int) {
        sendRawBytes(KLineProtocolParser.buildHondaPcmTableRequest(tableId))
    }

    /**
     * Transport-level Read-Only Allowlist + request-correlated 2000ms timeout (max 2 retries).
     */
    suspend fun sendRawBytes(txFrame: ByteArray) = withContext(Dispatchers.IO) {
        val (allowed, reason) = KLineProtocolParser.isAllowlistedReadOnlyFrame(txFrame, KLineConstants.ALLOW_KLINE_WRITES)
        if (!allowed) {
            frameBuffer.push(
                DecodedKLineFrame(
                    System.currentTimeMillis(), "BLOCKED", txFrame,
                    txFrame.getOrNull(0)?.toInt()?.and(0xFF), null, null, null,
                    byteArrayOf(), null, false, FrameStatus.ERROR,
                    DecodedService(0, "ReadOnlyGate", "Blocked", reason, "BLOCKED"),
                    reason
                )
            )
            throw SecurityException(reason)
        }

        val activePort = port ?: return@withContext
        val isHonda = (txFrame[0].toInt() and 0xFF) == KLineConstants.HONDA_MODE_PCM_TABLE
        if (isHonda && txFrame.size >= 4) {
            lastHondaPcmTableId = txFrame[3].toInt() and 0xFF
        }

        for (attempt in 0..KLineConstants.MAX_READ_RETRIES) {
            val deferred = CompletableDeferred<DecodedKLineFrame>()
            val pending = PendingRequest(txFrame, deferred)
            pendingRequests.add(pending)

            synchronized(this@KLineSerialManager) {
                for (b in txFrame) txEchoQueue.addLast(b)
            }
            val parsedTx = if (isHonda) {
                KLineProtocolParser.parseHondaFrame(txFrame, isRx = false, pairedPcmTableId = lastHondaPcmTableId)
            } else {
                KLineProtocolParser.parseFrame(txFrame, isRx = false)
            }
            frameBuffer.push(parsedTx)
            activePort.write(txFrame, 300)

            val reply = withTimeoutOrNull(KLineConstants.RESPONSE_TIMEOUT_MS) { deferred.await() }
            pendingRequests.remove(pending)
            if (reply != null) return@withContext

            val ts = System.currentTimeMillis()
            val msg = if (attempt < KLineConstants.MAX_READ_RETRIES) {
                "Retry ${attempt + 1}/${KLineConstants.MAX_READ_RETRIES} after 2000 ms timeout"
            } else {
                "Aborted after ${KLineConstants.MAX_READ_RETRIES} retries (no ECU response)"
            }
            frameBuffer.push(
                DecodedKLineFrame(
                    ts, "TIMEOUT", byteArrayOf(), null, null, null, null,
                    byteArrayOf(), null, false,
                    if (attempt < KLineConstants.MAX_READ_RETRIES) FrameStatus.TIMEOUT else FrameStatus.ERROR,
                    parsedTx.service.copy(decodedValue = msg, statusText = if (attempt < KLineConstants.MAX_READ_RETRIES) "Retrying" else "Retry Exhausted"),
                    msg, isHondaHds = isHonda
                )
            )
        }
    }

    fun disconnect() {
        readJob?.cancel()
        pendingRequests.clear()
        txEchoQueue.clear()
        rxAccumulator.clear()
        runCatching { port?.close() }
        port = null
        _connectionStatus.value = "Disconnected"
    }
}
