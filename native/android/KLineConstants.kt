package com.klinestudio.diagnostics.protocol

/**
 * ISO 9141-2 / ISO 14230-4 (KWP2000) Constants for OBD-II Pin 7 (K-Line).
 * Read-only safety hardened for 2007 Honda Accord J30A5 V6 (10,400 baud locked).
 */
object KLineConstants {
    // Compile-time Read-Only Gate (default OFF — no writes permitted on Pin 7)
    const val ALLOW_KLINE_WRITES: Boolean = false

    // Supported UART baud rates (2007 Honda Accord profile is locked to 10,400 bps)
    val SUPPORTED_BAUD_RATES = listOf(10_400, 9_600, 19_200, 38_400, 57_600, 115_200)
    const val DEFAULT_BAUD_RATE = 10_400

    // 5-Baud Initialization sequence constants & serial framing safety bounds
    const val INIT_5BAUD_ADDRESS: Int = 0x33
    const val FIVE_BAUD_BIT_PERIOD_MS: Long = 200L // 1 bit = 200 ms -> 10 bits = 2.0 s
    const val SYNC_BYTE: Int = 0x55
    const val INVERTED_INIT_ACK: Int = 0xCC // ~0x33 confirmation from ECU
    const val W4_DELAY_MS: Long = 25L
    const val RESPONSE_TIMEOUT_MS: Long = 2_000L
    const val INTER_BYTE_TIMEOUT_MS: Long = 150L
    const val MAX_FRAME_BYTES: Int = 64
    const val MAX_READ_RETRIES: Int = 2

    // Standard frame addressing
    const val HEADER_FUNCTIONAL_REQ: Int = 0x68
    const val HEADER_FUNCTIONAL_RES: Int = 0x48
    const val TARGET_OBD_FUNCTIONAL: Int = 0x6A
    const val TARGET_TESTER_RES: Int = 0x6B
    const val SOURCE_TESTER: Int = 0xF1
    const val SOURCE_ECU_ENGINE: Int = 0x10

    // Core K-Line Service Identifiers (SIDs)
    const val SID_OBD_CURRENT_DATA: Int = 0x01
    const val SID_DIAGNOSTIC_SESSION_CONTROL: Int = 0x10
    const val SID_ECU_RESET: Int = 0x11
    const val SID_READ_DATA_BY_LOCAL_ID: Int = 0x21
    const val SID_READ_DATA_BY_IDENTIFIER: Int = 0x22
    const val SID_WRITE_DATA_BY_IDENTIFIER: Int = 0x2E
    const val SID_TESTER_PRESENT: Int = 0x3E
    const val SID_START_COMMUNICATION: Int = 0x81
    const val SID_NEGATIVE_RESPONSE: Int = 0x7F

    // Common Data Identifiers (DIDs) for offline decoding
    const val DID_VIN: Int = 0xF190
    const val DID_ECU_PART_NUMBER: Int = 0xF187
    const val DID_ENGINE_RPM: Int = 0x010C
    const val DID_COOLANT_TEMP: Int = 0x0105
    const val DID_VEHICLE_SPEED: Int = 0x010D
    const val DID_BATTERY_VOLTAGE: Int = 0x0142

    // 2007 Honda Accord PCM K-Line Bundled Table Mode (NinePfive ISO-9141.md: 25 05 71 XX)
    // Scaling & byte offsets remain UNKNOWN until verified on a real J30A5 V6 capture.
    const val HONDA_MODE_REPLY: Int = 0x00
    const val HONDA_MODE_PCM_TABLE: Int = 0x25
    const val HONDA_PCM_SUB_TABLE: Int = 0x71

    // Separate VSA / ABS (ABSNK12) K-Line Modes (NOT PCM; blocked by PCM read-only gate)
    const val HONDA_VSA_MODE_WAKEUP: Int = 0xFE
    const val HONDA_VSA_MODE_ACQUIRE_INFO: Int = 0x7D
    const val HONDA_VSA_MODE_READ_DATA: Int = 0xA0
    const val HONDA_VSA_MODE_STOP_COMM: Int = 0xAD

    // 2007 Honda Accord 2.4L 4-cyl 500 kbps F-CAN Research Reference IDs (NOT on DLC Pin 7)
    const val HONDA_FCAN_BITRATE: Int = 500_000
    const val HONDA_FCAN_THROTTLE_0A6: Int = 0x0A6
    const val HONDA_FCAN_SPEED_0C8: Int = 0x0C8
    const val HONDA_FCAN_STATUS_0D4: Int = 0x0D4
    const val HONDA_FCAN_ENGINE_12C: Int = 0x12C
    const val HONDA_FCAN_GEAR_188: Int = 0x188
    const val HONDA_FCAN_ODOMETER_1F4: Int = 0x1F4 // Note: 0x1F4 excludes nibble-sum checksum
    const val HONDA_FCAN_OIL_LIFE_20C: Int = 0x20C
    const val HONDA_FCAN_BODY_405: Int = 0x405

    val SERVICE_NAMES = mapOf(
        0x01 to "ShowCurrentData",
        0x10 to "DiagnosticSessionControl",
        0x11 to "ECUReset",
        0x21 to "ReadDataByLocalIdentifier",
        0x22 to "ReadDataByIdentifier",
        0x2E to "WriteDataByIdentifier",
        0x3E to "TesterPresent",
        0x81 to "StartCommunication",
        0x82 to "StopCommunication",
    )

    val NEGATIVE_RESPONSE_CODES = mapOf(
        0x10 to "GeneralReject",
        0x11 to "ServiceNotSupported",
        0x12 to "SubFunctionNotSupported",
        0x13 to "IncorrectMessageLength",
        0x22 to "ConditionsNotCorrect",
        0x31 to "RequestOutOfRange",
        0x33 to "SecurityAccessDenied",
        0x78 to "ResponsePending",
    )
}
