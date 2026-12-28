/**
 * ISO 9141-2 / ISO 14230-4 (KWP2000) K-Line Protocol Constants & Registry.
 * Target Physical Layer: OBD-II DLC Pin 7 (K-Line), optional Pin 15 (L-Line).
 */

export const ALLOW_KLINE_WRITES = false as const;

export const KLINE_BAUD_RATES = [10400, 9600, 19200, 38400, 57600, 115200] as const;
export type KLineBaudRate = (typeof KLINE_BAUD_RATES)[number];

/** Standard ISO 9141-2 timing & safety constraints (milliseconds / bytes) */
export const KLINE_TIMING = {
  /** 5-baud initialization address byte (0x33 = OBD-II functional init) */
  INIT_ADDRESS_5BAUD: 0x33,
  /** Bit period at 5 baud (200 ms per bit, 10 bits = 2000 ms) */
  FIVE_BAUD_BIT_MS: 200,
  /** Expected synchronization pattern at 10.4 kbps after 5-baud wakeup */
  SYNC_BYTE: 0x55,
  /** Expected ECU inverted address acknowledgement (~0x33) */
  INVERTED_INIT_ACK: 0xcc,
  /** W4 delay between KW2 and ~KW2 tester echo (ms) */
  W4_DELAY_MS: 25,
  /** Default request-to-response timeout threshold (2 seconds) */
  RESPONSE_TIMEOUT_MS: 2000,
  /** Inter-byte gap after which an incomplete RX buffer is purged and resynced (ms) */
  INTER_BYTE_TIMEOUT_MS: 150,
  /** Maximum permitted K-Line frame total length to prevent length-byte buffer stalls */
  MAX_FRAME_BYTES: 64,
  /** Maximum automatic retries for read-only requests on timeout */
  MAX_READ_RETRIES: 2,
  /** P1: Inter-byte time for ECU response (0..20 ms) */
  P1_MAX_MS: 20,
  /** P2: Time between tester request and ECU response (25..50 ms typical) */
  P2_MIN_MS: 25,
  P2_MAX_MS: 50,
  /** P3: Time between end of ECU response and start of new tester request */
  P3_MIN_MS: 55,
  /** P4: Inter-byte time for tester request (5..20 ms) */
  P4_TYPICAL_MS: 5,
} as const;

/** Standard K-Line Frame Addresses */
export const KLINE_ADDRESSES = {
  HEADER_FUNCTIONAL_REQ: 0x68,
  HEADER_FUNCTIONAL_RES: 0x48,
  HEADER_PHYSICAL_KWP: 0x80,
  TARGET_OBD_FUNCTIONAL: 0x6a,
  TARGET_ECU_RES: 0x6b,
  TARGET_ECU_PHYSICAL: 0x10,
  SOURCE_TESTER: 0xf1,
  SOURCE_ECU_ENGINE: 0x10,
  SOURCE_ECU_TRANSMISSION: 0x18,
} as const;

/** Diagnostic Service Identifiers (SIDs) */
export const KLINE_SERVICES = {
  OBD_CURRENT_DATA: 0x01,
  OBD_FREEZE_FRAME: 0x02,
  OBD_READ_DTC: 0x03,
  OBD_CLEAR_DTC: 0x04,
  DIAGNOSTIC_SESSION_CONTROL: 0x10,
  ECU_RESET: 0x11,
  READ_ECU_IDENTIFICATION: 0x1a,
  READ_DATA_BY_LOCAL_ID: 0x21,
  READ_DATA_BY_IDENTIFIER: 0x22,
  SECURITY_ACCESS: 0x27,
  WRITE_DATA_BY_IDENTIFIER: 0x2e,
  TESTER_PRESENT: 0x3e,
  START_COMMUNICATION: 0x81,
  STOP_COMMUNICATION: 0x82,
  ACCESS_TIMING_PARAMETERS: 0x83,
  NEGATIVE_RESPONSE: 0x7f,
} as const;

export interface ServiceMetadata {
  id: number;
  name: string;
  positiveResponseId: number;
  description: string;
}

export const SERVICE_REGISTRY: Record<number, ServiceMetadata> = {
  [KLINE_SERVICES.OBD_CURRENT_DATA]: {
    id: 0x01,
    name: 'ShowCurrentData',
    positiveResponseId: 0x41,
    description: 'OBD-II Mode 01 live powertrain data',
  },
  [KLINE_SERVICES.OBD_READ_DTC]: {
    id: 0x03,
    name: 'ReadDiagnosticTroubleCodes',
    positiveResponseId: 0x43,
    description: 'OBD-II Mode 03 stored emissions DTCs',
  },
  [KLINE_SERVICES.DIAGNOSTIC_SESSION_CONTROL]: {
    id: 0x10,
    name: 'DiagnosticSessionControl',
    positiveResponseId: 0x50,
    description: 'Switch ECU diagnostic session (Default, Programming, Extended)',
  },
  [KLINE_SERVICES.ECU_RESET]: {
    id: 0x11,
    name: 'ECUReset',
    positiveResponseId: 0x51,
    description: 'Command ECU hardware or software reset',
  },
  [KLINE_SERVICES.READ_ECU_IDENTIFICATION]: {
    id: 0x1a,
    name: 'ReadECUIdentification',
    positiveResponseId: 0x5a,
    description: 'KWP2000 ECU hardware/software identification',
  },
  [KLINE_SERVICES.READ_DATA_BY_LOCAL_ID]: {
    id: 0x21,
    name: 'ReadDataByLocalIdentifier',
    positiveResponseId: 0x61,
    description: 'KWP2000 block read by 1-byte local identifier (0x6X format)',
  },
  [KLINE_SERVICES.READ_DATA_BY_IDENTIFIER]: {
    id: 0x22,
    name: 'ReadDataByIdentifier',
    positiveResponseId: 0x62,
    description: 'Read live measurement or calibration DID (0x6X format)',
  },
  [KLINE_SERVICES.SECURITY_ACCESS]: {
    id: 0x27,
    name: 'SecurityAccess',
    positiveResponseId: 0x67,
    description: 'Seed-key unlock challenge (0x6X format)',
  },
  [KLINE_SERVICES.WRITE_DATA_BY_IDENTIFIER]: {
    id: 0x2e,
    name: 'WriteDataByIdentifier',
    positiveResponseId: 0x6e,
    description: 'Write configuration or variant coding DID (0x6X format)',
  },
  [KLINE_SERVICES.TESTER_PRESENT]: {
    id: 0x3e,
    name: 'TesterPresent',
    positiveResponseId: 0x7e,
    description: 'Keep-alive heartbeat to prevent diagnostic session timeout',
  },
  [KLINE_SERVICES.START_COMMUNICATION]: {
    id: 0x81,
    name: 'StartCommunication',
    positiveResponseId: 0xc1,
    description: 'KWP2000 fast-init communication handshake',
  },
  [KLINE_SERVICES.STOP_COMMUNICATION]: {
    id: 0x82,
    name: 'StopCommunication',
    positiveResponseId: 0xc2,
    description: 'Close active KWP2000 diagnostic link',
  },
  [KLINE_SERVICES.ACCESS_TIMING_PARAMETERS]: {
    id: 0x83,
    name: 'AccessTimingParameters',
    positiveResponseId: 0xc3,
    description: 'Read or modify P2/P3 bus timing parameters',
  },
};

/** Diagnostic Session sub-functions for Service 0x10 */
export const DIAGNOSTIC_SESSIONS: Record<number, string> = {
  0x01: 'Default Session',
  0x02: 'Programming Session',
  0x03: 'Extended Diagnostic Session',
  0x81: 'Standard Diagnostic Session (KWP2000)',
  0x85: 'ECU Programming Mode (KWP2000)',
  0x89: 'Vehicle Manufacturer Specific Session',
};

/** Negative Response Codes (Service 0x7F) */
export const NEGATIVE_RESPONSE_CODES: Record<number, string> = {
  0x10: 'GeneralReject',
  0x11: 'ServiceNotSupported',
  0x12: 'SubFunctionNotSupported',
  0x13: 'IncorrectMessageLengthOrInvalidFormat',
  0x21: 'BusyRepeatRequest',
  0x22: 'ConditionsNotCorrect',
  0x24: 'RequestSequenceError',
  0x31: 'RequestOutOfRange',
  0x33: 'SecurityAccessDenied',
  0x35: 'InvalidKey',
  0x36: 'ExceededNumberOfAttempts',
  0x78: 'RequestCorrectlyReceivedResponsePending',
  0x80: 'ServiceNotSupportedInActiveSession',
};

export interface DidDefinition {
  did: number;
  name: string;
  unit?: string;
  decode: (payload: number[]) => string;
}

/** Common 2-byte Data Identifiers (DIDs) for Services 0x22 / 0x2E */
export const DID_DEFINITIONS: Record<number, DidDefinition> = {
  0xf190: {
    did: 0xf190,
    name: 'Vehicle Identification Number (VIN)',
    decode: (payload) =>
      payload.map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join(''),
  },
  0xf187: {
    did: 0xf187,
    name: 'ECU Part Number',
    decode: (payload) =>
      payload.map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join(''),
  },
  0xf18c: {
    did: 0xf18c,
    name: 'ECU Serial Number',
    decode: (payload) =>
      payload.map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join(''),
  },
  0x010c: {
    did: 0x010c,
    name: 'Engine RPM',
    unit: 'rpm',
    decode: (payload) => {
      if (payload.length < 2) return 'Insufficient bytes';
      const rpm = ((payload[0] << 8) | payload[1]) / 4;
      return `${rpm.toFixed(0)} rpm`;
    },
  },
  0x0105: {
    did: 0x0105,
    name: 'Engine Coolant Temperature',
    unit: '°C',
    decode: (payload) => {
      if (payload.length < 1) return 'Insufficient bytes';
      return `${payload[0] - 40} °C`;
    },
  },
  0x010d: {
    did: 0x010d,
    name: 'Vehicle Speed',
    unit: 'km/h',
    decode: (payload) => {
      if (payload.length < 1) return 'Insufficient bytes';
      return `${payload[0]} km/h`;
    },
  },
  0x0142: {
    did: 0x0142,
    name: 'Control Module Voltage',
    unit: 'V',
    decode: (payload) => {
      if (payload.length < 2) return 'Insufficient bytes';
      const volts = ((payload[0] << 8) | payload[1]) / 1000;
      return `${volts.toFixed(2)} V`;
    },
  },
  0x1201: {
    did: 0x1201,
    name: 'Idle Speed Target Offset',
    unit: 'rpm',
    decode: (payload) => {
      if (payload.length < 2) return 'Insufficient bytes';
      const rpm = (payload[0] << 8) | payload[1];
      return `${rpm} rpm`;
    },
  },
};

/** OBD-II Mode 01 PIDs (Service 0x01 / 0x41) */
export const OBD_MODE01_PIDS: Record<number, { name: string; decode: (data: number[]) => string }> = {
  0x05: {
    name: 'Engine Coolant Temp',
    decode: (d) => (d.length >= 1 ? `${d[0] - 40} °C` : 'Invalid length'),
  },
  0x0c: {
    name: 'Engine RPM',
    decode: (d) => (d.length >= 2 ? `${(((d[0] << 8) | d[1]) / 4).toFixed(0)} rpm` : 'Invalid length'),
  },
  0x0d: {
    name: 'Vehicle Speed',
    decode: (d) => (d.length >= 1 ? `${d[0]} km/h` : 'Invalid length'),
  },
  0x11: {
    name: 'Throttle Position',
    decode: (d) => (d.length >= 1 ? `${((d[0] * 100) / 255).toFixed(1)} %` : 'Invalid length'),
  },
  0x42: {
    name: 'Control Module Voltage',
    decode: (d) => (d.length >= 2 ? `${(((d[0] << 8) | d[1]) / 1000).toFixed(2)} V` : 'Invalid length'),
  },
};
