package com.klinestudio.diagnostics.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.klinestudio.diagnostics.hardware.KLineSerialManager
import com.klinestudio.diagnostics.protocol.*
import kotlinx.coroutines.launch

/**
 * Jetpack Compose Diagnostic Monitor Screen (Read-Only Hardened).
 */
@Composable
fun KLineMonitorScreen(serialManager: KLineSerialManager) {
    val frames by serialManager.framesFlow.collectAsState()
    val status by serialManager.connectionStatus.collectAsState()
    val scope = rememberCoroutineScope()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color(0xFF0B0F17))
            .padding(16.dp)
    ) {
        Text(
            text = "K-Line OBD-II Pin 7 Monitor · $status",
            color = Color(0xFFF1F5F9),
            style = MaterialTheme.typography.titleMedium
        )
        Text(
            text = "Read-Only Gate: ALLOW_KLINE_WRITES=${KLineConstants.ALLOW_KLINE_WRITES} · 10,400 bps locked",
            color = Color(0xFF10B981),
            style = MaterialTheme.typography.labelSmall
        )
        Spacer(Modifier.height(12.dp))

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { scope.launch { runMinimalMode01Example(serialManager) } }) {
                Text("Init & Mode 01 RPM (01 0C)")
            }
            OutlinedButton(onClick = {
                scope.launch {
                    serialManager.sendHondaPcmTableRequest(0x17) // 25 05 71 17 4E
                }
            }) {
                Text("Poll Honda 71/17 (25 05 71 17)")
            }
        }

        Spacer(Modifier.height(16.dp))
        LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            items(frames) { frame ->
                val badgeColor = when (frame.status) {
                    FrameStatus.VALID -> Color(0xFF10B981)
                    FrameStatus.ERROR -> Color(0xFFEF4444)
                    FrameStatus.TIMEOUT -> Color(0xFFF59E0B)
                }
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(Color(0xFF121822))
                        .padding(10.dp)
                ) {
                    Text(
                        text = frame.toFormattedLog(),
                        color = badgeColor,
                        fontFamily = FontFamily.Monospace,
                        style = MaterialTheme.typography.bodySmall
                    )
                }
            }
        }
    }
}

/**
 * Minimal Read-Only Working Example:
 * 1. Initialize K-Line via complete 5-baud 0x33 handshake at 10.4 kbps (verify 0x55 -> ~KW2 -> 0xCC)
 * 2. Transmit allowlisted SAE J1979 Mode 01 PID 0x0C (Engine RPM)
 * 3. Receive and decode ECU response into KLineMonitorScreen
 */
suspend fun runMinimalMode01Example(serialManager: KLineSerialManager) {
    val initialized = serialManager.connectAndFiveBaudInit(KLineConstants.DEFAULT_BAUD_RATE)
    if (initialized) {
        serialManager.sendCommand(byteArrayOf(KLineConstants.SID_OBD_CURRENT_DATA.toByte(), 0x0C))
    }
}
