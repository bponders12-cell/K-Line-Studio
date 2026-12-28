/**
 * 2007 Honda Accord (7th Gen CM5/CM6) Diagnostic & Telemetry Protocol Support.
 *
 * Grounded in research from:
 *  - Ldalvik/NinePfive: Honda OEM K-Line (Modes 0xFE, 0x7D, 0xA0, 0xAD; SUM8 checksum)
 *    and Honda UDS-over-FCAN Mode 0x22 PCM DIDs (0x2612, 0x2613, 0x2620, 0x2621).
 *  - Small-ed1/accord-can-research: 2007 Accord 500 kbps F-CAN frames (0x0A6..0x405),
 *    nibble-sum checksums, 2-bit rolling counters, and calibrated signal scaling.
 */

function formatByte(byte: number): string {
  return (byte & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

function formatHexBytes(bytes: number[]): string {
  return bytes.map(formatByte).join(' ');
}

function formatTimestampMs(timestampMs: number): string {
  const date = new Date(timestampMs);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const mmm = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

// ---------------------------------------------------------------------------
// 1. Honda OEM K-Line (Pin 7 HDS Protocol: VSA / ABS / MICU)
// ---------------------------------------------------------------------------

export interface HondaKLineCommandDef {
  id: string;
  module: 'VSA (ABSNK12)';
  mode: number;
  name: string;
  requestHex: string;
  description: string;
}

/**
 * VSA / ABS (ABSNK12) K-Line commands from NinePfive/UDS/KLINE/VSA/*.md.
 * Separate controller from the 2007 Accord PCM (37805-RAD-A820).
 * No synthetic reply payloads are claimed as vehicle captures.
 */
export const HONDA_KLINE_COMMANDS: HondaKLineCommandDef[] = [
  {
    id: 'vsa-wakeup',
    module: 'VSA (ABSNK12)',
    mode: 0xfe,
    name: 'VSA Wake Up (CallUpCode)',
    requestHex: 'FE 04 91 6D',
    description: 'ABSNK12 VSA/ABS controller wakeup (NinePfive UDS/KLINE/VSA Mode FE). Not PCM.',
  },
  {
    id: 'vsa-prog-id',
    module: 'VSA (ABSNK12)',
    mode: 0x7d,
    name: 'VSA Acquire Program ID',
    requestHex: '7D 06 91 01 00 EB',
    description: 'ABSNK12 ECU program identifier query at 0x9100 (Mode 7D). Not PCM.',
  },
  {
    id: 'vsa-vig',
    module: 'VSA (ABSNK12)',
    mode: 0xa0,
    name: 'Read VSA Ignition Voltage (VIG)',
    requestHex: 'A0 05 AD 01 AD',
    description: 'ABSNK12 Index 0xAD (1 byte): V_IG = 0.078125 * raw V.',
  },
  {
    id: 'vsa-svcc',
    module: 'VSA (ABSNK12)',
    mode: 0xa0,
    name: 'Read VSA Sensor Supply (SVCC)',
    requestHex: 'A0 05 4F 01 0B',
    description: 'ABSNK12 Index 0x4F (1 byte): SVCC = 0.1 * raw V.',
  },
  {
    id: 'vsa-steering',
    module: 'VSA (ABSNK12)',
    mode: 0xa0,
    name: 'Read VSA Steering Angle (STRCNT)',
    requestHex: 'A0 05 47 01 13',
    description: 'ABSNK12 Index 0x47 (1 byte signed): signed * 4 deg.',
  },
  {
    id: 'vsa-throttle',
    module: 'VSA (ABSNK12)',
    mode: 0xa0,
    name: 'Read VSA Throttle Sensor (THSNS)',
    requestHex: 'A0 05 52 01 08',
    description: 'ABSNK12 Index 0x52 (1 byte): 0.0195 * raw V / 0.3906 * raw - 9.375 deg.',
  },
  {
    id: 'vsa-scs',
    module: 'VSA (ABSNK12)',
    mode: 0xa0,
    name: 'Read VSA SCS Line Status',
    requestHex: 'A0 05 3F 01 1B',
    description: 'ABSNK12 Index 0x3F (1 byte): 0=SHORT, 1=OPEN (Service Check Signal).',
  },
  {
    id: 'vsa-stop',
    module: 'VSA (ABSNK12)',
    mode: 0xad,
    name: 'VSA Stop Communication',
    requestHex: 'AD 04 F1 5E',
    description: 'Closes ABSNK12 VSA K-Line session (Mode AD).',
  },
];

export interface HondaA0RegisterDef {
  index: number;
  shortname: string;
  name: string;
  unit: string;
  decode: (rawByte: number) => string;
}

export const HONDA_VSA_A0_REGISTERS: Record<number, HondaA0RegisterDef> = {
  0x3f: {
    index: 0x3f,
    shortname: 'SCSSTS',
    name: 'Service Check Signal (SCS)',
    unit: 'state',
    decode: (b) => (b === 0 ? 'SHORT (0)' : 'OPEN (1)'),
  },
  0x41: {
    index: 0x41,
    shortname: 'W_LSTS / TCS',
    name: 'ABS & VSA Warning Indicators',
    unit: 'bitmask',
    decode: (b) =>
      `ABS=${(b & 0x01) === 0 ? 'ON' : 'OFF'}, TCSOFF=${(b & 0x08) === 0 ? 'ON' : 'OFF'}, TSA=${(b & 0x40) === 0 ? 'ON' : 'OFF'}`,
  },
  0x47: {
    index: 0x47,
    shortname: 'STRCNT',
    name: 'Steering Angle',
    unit: 'deg',
    decode: (b) => {
      const signed = b >= 128 ? b - 256 : b;
      return `${signed * 4} deg (raw 0x${formatByte(b)})`;
    },
  },
  0x4f: {
    index: 0x4f,
    shortname: 'SVCC',
    name: 'Sensor Supply Voltage',
    unit: 'V',
    decode: (b) => `${(b * 0.1).toFixed(1)} V`,
  },
  0x52: {
    index: 0x52,
    shortname: 'THSNS',
    name: 'Throttle Angle Sensor',
    unit: 'V / deg',
    decode: (b) => `${(b * 0.0195).toFixed(2)} V (${(b * 0.3906 - 9.375).toFixed(1)} deg)`,
  },
  0x57: {
    index: 0x57,
    shortname: 'TPADLF',
    name: 'Front Left Brake Pad Temp',
    unit: '°C',
    decode: (b) => `${b * 4} °C`,
  },
  0x5e: {
    index: 0x5e,
    shortname: 'STALLST / THRTLST',
    name: 'Engine Stall & Throttle State',
    unit: 'flags',
    decode: (b) => `Stall=${(b & 0x04) !== 0 ? 'ON' : 'OFF'}, Throttle=${(b & 0x08) !== 0 ? 'CLOSED' : 'OPEN'}`,
  },
  0xad: {
    index: 0xad,
    shortname: 'VIG',
    name: 'Ignition Supply Voltage',
    unit: 'V',
    decode: (b) => `${(b * 0.078125).toFixed(2)} V`,
  },
};

/**
 * Honda OEM K-Line two's-complement SUM8 checksum:
 *   cc = (-sum(previousBytes)) & 0xFF
 * Complete frame satisfies: sum(allBytes) & 0xFF === 0
 */
export function calculateHondaKLineChecksum(bytesWithoutChecksum: number[]): number {
  let sum = 0;
  for (let i = 0; i < bytesWithoutChecksum.length; i++) {
    sum = (sum + (bytesWithoutChecksum[i] & 0xff)) & 0xff;
  }
  return (-sum) & 0xff;
}

export function validateHondaKLineChecksum(frameBytes: number[]): {
  valid: boolean;
  expected: number;
  actual: number;
} {
  if (frameBytes.length < 3) {
    return { valid: false, expected: 0, actual: 0 };
  }
  const body = frameBytes.slice(0, -1);
  const actual = frameBytes[frameBytes.length - 1] & 0xff;
  const expected = calculateHondaKLineChecksum(body);
  return { valid: expected === actual, expected, actual };
}

/**
 * Build a Honda OEM K-Line packet: [Mode/Header] [TotalLength] [Payload...] [SUM8 Checksum]
 * Note: In Honda K-Line, byte[1] is the TOTAL frame length including header, length, payload, and checksum.
 */
export function buildHondaKLineFrame(mode: number, payload: number[]): number[] {
  const totalLen = 2 + payload.length + 1;
  const body = [mode & 0xff, totalLen & 0xff, ...payload.map((b) => b & 0xff)];
  const csum = calculateHondaKLineChecksum(body);
  return [...body, csum];
}

export interface DecodedHondaKLineFrame {
  rawHex: string;
  mode: number;
  declaredLength: number;
  payloadBytes: number[];
  checksum: number;
  expectedChecksum: number;
  checksumValid: boolean;
  valid: boolean;
  serviceName: string;
  decodedSummary: string;
  errorReason?: string;
}

export function parseHondaKLineFrame(
  rawBytes: number[],
  pairedIndexHint?: number,
  pairedPcmTableId?: number,
): DecodedHondaKLineFrame {
  const normalized = rawBytes.map((b) => b & 0xff);
  const rawHex = formatHexBytes(normalized);

  if (normalized.length < 4) {
    return {
      rawHex,
      mode: normalized[0] ?? 0,
      declaredLength: normalized[1] ?? 0,
      payloadBytes: [],
      checksum: normalized[normalized.length - 1] ?? 0,
      expectedChecksum: 0,
      checksumValid: false,
      valid: false,
      serviceName: 'TruncatedHondaFrame',
      decodedSummary: `Incomplete Honda K-Line frame (${normalized.length} bytes, minimum 4).`,
      errorReason: `Incomplete frame (${normalized.length} bytes).`,
    };
  }

  const mode = normalized[0];
  const declaredLength = normalized[1];
  const payloadBytes = normalized.slice(2, -1);
  const csumCheck = validateHondaKLineChecksum(normalized);

  if (declaredLength !== normalized.length) {
    return {
      rawHex,
      mode,
      declaredLength,
      payloadBytes,
      checksum: csumCheck.actual,
      expectedChecksum: csumCheck.expected,
      checksumValid: csumCheck.valid,
      valid: false,
      serviceName: 'HondaLengthMismatch',
      decodedSummary: `Length byte declares ${declaredLength} total bytes, received ${normalized.length}.`,
      errorReason: `Length mismatch (${declaredLength} vs ${normalized.length}).`,
    };
  }

  if (!csumCheck.valid) {
    return {
      rawHex,
      mode,
      declaredLength,
      payloadBytes,
      checksum: csumCheck.actual,
      expectedChecksum: csumCheck.expected,
      checksumValid: false,
      valid: false,
      serviceName: `HondaMode 0x${formatByte(mode)}`,
      decodedSummary: `SUM8 checksum mismatch: expected 0x${formatByte(csumCheck.expected)}, got 0x${formatByte(csumCheck.actual)}.`,
      errorReason: `SUM8 checksum mismatch (expected 0x${formatByte(csumCheck.expected)}).`,
    };
  }

  if (mode === 0x25 && payloadBytes[0] === 0x71 && payloadBytes.length >= 2) {
    const tableId = payloadBytes[1];
    const tableMeta = HONDA_2007_PCM_TABLES[tableId];
    return {
      rawHex,
      mode,
      declaredLength,
      payloadBytes,
      checksum: csumCheck.actual,
      expectedChecksum: csumCheck.expected,
      checksumValid: true,
      valid: true,
      serviceName: `Honda PCM Table 71/${formatByte(tableId)}`,
      decodedSummary: tableMeta
        ? `${tableMeta.name} · Signals: ${tableMeta.shortnames.join(', ')} (Scaling: UNKNOWN until J30A5 capture)`
        : `PCM Table 71/${formatByte(tableId)} request (Scaling: UNKNOWN)`,
    };
  }

  if (mode === 0xfe) {
    return {
      rawHex,
      mode,
      declaredLength,
      payloadBytes,
      checksum: csumCheck.actual,
      expectedChecksum: csumCheck.expected,
      checksumValid: true,
      valid: true,
      serviceName: 'Honda VSA WakeUp (ABSNK12)',
      decodedSummary: `CallUpCode 0x${formatByte(payloadBytes[0] ?? 0)} — VSA K-Line wakeup (not PCM)`,
    };
  }

  if (mode === 0x7d) {
    const addr = ((payloadBytes[0] ?? 0) << 8) | (payloadBytes[2] ?? 0);
    return {
      rawHex,
      mode,
      declaredLength,
      payloadBytes,
      checksum: csumCheck.actual,
      expectedChecksum: csumCheck.expected,
      checksumValid: true,
      valid: true,
      serviceName: 'Honda VSA AcquireInfo (ABSNK12)',
      decodedSummary: `Query VSA memory/program ID at 0x${addr.toString(16).toUpperCase().padStart(4, '0')}`,
    };
  }

  if (mode === 0xa0) {
    const idx = payloadBytes[0] ?? 0;
    const count = payloadBytes[1] ?? 1;
    const reg = HONDA_VSA_A0_REGISTERS[idx];
    return {
      rawHex,
      mode,
      declaredLength,
      payloadBytes,
      checksum: csumCheck.actual,
      expectedChecksum: csumCheck.expected,
      checksumValid: true,
      valid: true,
      serviceName: 'Honda VSA ReadData (ABSNK12)',
      decodedSummary: reg
        ? `Read ${reg.shortname} (${reg.name}) [Index 0x${formatByte(idx)}, Count ${count}]`
        : `Read VSA Index 0x${formatByte(idx)}, Count ${count}`,
    };
  }

  if (mode === 0xad) {
    return {
      rawHex,
      mode,
      declaredLength,
      payloadBytes,
      checksum: csumCheck.actual,
      expectedChecksum: csumCheck.expected,
      checksumValid: true,
      valid: true,
      serviceName: 'Honda VSA StopComm (ABSNK12)',
      decodedSummary: `Stop VSA session (param 0x${formatByte(payloadBytes[0] ?? 0)})`,
    };
  }

  if (mode === 0x00) {
    if (pairedPcmTableId !== undefined) {
      const tableMeta = HONDA_2007_PCM_TABLES[pairedPcmTableId];
      return {
        rawHex,
        mode,
        declaredLength,
        payloadBytes,
        checksum: csumCheck.actual,
        expectedChecksum: csumCheck.expected,
        checksumValid: true,
        valid: true,
        serviceName: `Honda PCM Table 71/${formatByte(pairedPcmTableId)} Reply`,
        decodedSummary:
          `Table 71/${formatByte(pairedPcmTableId)}${tableMeta ? ` (${tableMeta.name})` : ''} · ` +
          `Raw Payload (${payloadBytes.length}B): ${formatHexBytes(payloadBytes)} · ` +
          `Scaling: UNKNOWN (unverified on real J30A5 V6)`,
      };
    }

    const reg = pairedIndexHint !== undefined ? HONDA_VSA_A0_REGISTERS[pairedIndexHint] : undefined;
    const firstByte = payloadBytes[0] ?? 0;
    return {
      rawHex,
      mode,
      declaredLength,
      payloadBytes,
      checksum: csumCheck.actual,
      expectedChecksum: csumCheck.expected,
      checksumValid: true,
      valid: true,
      serviceName: 'Honda ECU Reply',
      decodedSummary: reg
        ? `${reg.shortname}: ${reg.decode(firstByte)}`
        : `Raw Reply (${payloadBytes.length}B): ${formatHexBytes(payloadBytes)} · Scaling: UNKNOWN`,
    };
  }

  return {
    rawHex,
    mode,
    declaredLength,
    payloadBytes,
    checksum: csumCheck.actual,
    expectedChecksum: csumCheck.expected,
    checksumValid: true,
    valid: true,
    serviceName: `Honda K-Line Mode`,
    decodedSummary: `Raw Payload: ${formatHexBytes(payloadBytes)}`,
  };
}

// ---------------------------------------------------------------------------
// 2. 2007 Accord PCM K-Line Bundled Table Requests (NinePfive ISO-9141.md)
//    Note: Byte offsets and scalings are UNKNOWN until verified on a real
//    J30A5 V6 capture. Only request framing & signal names from NinePfive exist.
// ---------------------------------------------------------------------------

export interface HondaPcmTableDef {
  tableId: number;
  requestBytes: number[];
  requestHex: string;
  name: string;
  shortnames: string[];
  signals: string[];
  scalingStatus: 'UNKNOWN — awaiting real J30A5 V6 capture';
}

function makeTableReq(tableId: number): { requestBytes: number[]; requestHex: string } {
  const bytes = buildHondaKLineFrame(0x25, [0x71, tableId]);
  return { requestBytes: bytes, requestHex: formatHexBytes(bytes) };
}

export const HONDA_2007_PCM_TABLES: Record<number, HondaPcmTableDef> = {
  0x00: {
    tableId: 0x00,
    ...makeTableReq(0x00),
    name: 'Identity / Configuration (71/00)',
    shortnames: ['CONFIG'],
    signals: ['Identity/configuration'],
    scalingStatus: 'UNKNOWN — awaiting real J30A5 V6 capture',
  },
  0x0f: {
    tableId: 0x0f,
    ...makeTableReq(0x0f),
    name: 'Diagnostic / System Word (71/0F)',
    shortnames: ['SYSWORD'],
    signals: ['Diagnostic/system word'],
    scalingStatus: 'UNKNOWN — awaiting real J30A5 V6 capture',
  },
  0x17: {
    tableId: 0x17,
    ...makeTableReq(0x17),
    name: 'Core Engine, MAP, Battery & Injector (71/17)',
    shortnames: ['NE', 'ABSTH', 'RELTH', 'TW', 'ECT', 'TA', 'IAT', 'PB', 'MAP', 'PA', 'BARO', 'VSP', 'CLV', 'IG', 'VB', 'ACGF', 'TOUT', 'ACS', 'WARN', 'RDNSCD'],
    signals: ['Engine Speed', 'TP Sensor', 'REL TP Sensor', 'ECT Sensor 1', 'IAT Sensor', 'MAP Sensor', 'Baro Sensor', 'Vehicle Speed', 'CLV', 'Spark Advance', 'Battery', 'Alternator', 'F Injector', 'A/C Switch', 'MIL', 'RDNSCD'],
    scalingStatus: 'UNKNOWN — awaiting real J30A5 V6 capture',
  },
  0x18: {
    tableId: 0x18,
    ...makeTableReq(0x18),
    name: 'APP & Throttle Body Sensors (71/18)',
    shortnames: ['APPS1', 'APPS2', 'APP', 'TH-1', 'TH-2', 'RELTHW', 'THO', 'THICMD'],
    signals: ['APP Sensor A', 'APP Sensor B', 'APP Sensor', 'TP Sensor A', 'TP Sensor B', 'Throttle VLV', 'Target TH VLV', 'Idle Target TH'],
    scalingStatus: 'UNKNOWN — awaiting real J30A5 V6 capture',
  },
  0x29: {
    tableId: 0x29,
    ...makeTableReq(0x29),
    name: 'AF Lambda & STFT/LTFT Fuel Trims (71/29)',
    shortnames: ['XILAF', 'LAMBDA', 'LAMBDA_AFR', 'KLAF', 'KLAFAVE', 'FSS', 'SVO2', 'HTCNT', 'SHTCNT'],
    signals: ['AF Sensor', 'AF Lambda', 'Air Fuel Ratio', 'AF FB (ST Fuel Trim)', 'AF FB AVE (LT Fuel Trim)', 'FSS', 'HO2S S2', 'HO2S S1 Heater', 'HO2S S2 Heater'],
    scalingStatus: 'UNKNOWN — awaiting real J30A5 V6 capture',
  },
  0xd1: {
    tableId: 0xd1,
    ...makeTableReq(0xd1),
    name: 'Brake, SCS & Cruise Control Switches (71/D1)',
    shortnames: ['BKSW', 'SCS', 'IG1LVL', 'CRMSW', 'CRSETSW', 'CRRESSW', 'CRPL'],
    signals: ['Brake Switch', 'SCS', 'IG1 Level', 'Cruise Master Sw', 'Cruise Set Sw', 'Cruise Resume Sw', 'Cruise Indicator'],
    scalingStatus: 'UNKNOWN — awaiting real J30A5 V6 capture',
  },
  0xd3: {
    tableId: 0xd3,
    ...makeTableReq(0xd3),
    name: 'Idle Air Lean, MIL Dist & Oil Life (71/D3)',
    shortnames: ['IAIRBL', 'THIDLL', 'DSTMIL', 'ROLF'],
    signals: ['Idle Air Block Lean', 'THIDLL', 'MIL Dist', 'Engine Oil Life'],
    scalingStatus: 'UNKNOWN — awaiting real J30A5 V6 capture',
  },
};

// ---------------------------------------------------------------------------
// 3. 2007 Honda Accord 500 kbps F-CAN Protocol (accord-can-research)
// ---------------------------------------------------------------------------

/** IDs in 2007 Honda Accord F-CAN that enforce the B7[3:0] nibble-sum checksum. (0x1F4 does NOT). */
export const ACCORD_2007_CHECKSUM_CAN_IDS = new Set<number>([
  0x0a6, 0x0c8, 0x0d4, 0x12c, 0x188, 0x20c, 0x224, 0x2e4, 0x405,
]);

export interface Accord2007CanMessageMeta {
  canId: number;
  idHex: string;
  rateHz: number;
  description: string;
  usesNibbleChecksum: boolean;
}

export const ACCORD_2007_CAN_MESSAGES: Accord2007CanMessageMeta[] = [
  { canId: 0x0a6, idHex: '0x0A6', rateHz: 100, description: 'Throttle feedback & deceleration fuel cut', usesNibbleChecksum: true },
  { canId: 0x0c8, idHex: '0x0C8', rateHz: 100, description: 'Vehicle speed (SpeedA/SpeedB) & distance ticks', usesNibbleChecksum: true },
  { canId: 0x0d4, idHex: '0x0D4', rateHz: 100, description: 'Cruise switches, parking brake & oil warning', usesNibbleChecksum: true },
  { canId: 0x12c, idHex: '0x12C', rateHz: 100, description: 'Engine RPM (B4:B5 direct), coolant, IAT & MIL', usesNibbleChecksum: true },
  { canId: 0x188, idHex: '0x188', rateHz: 100, description: 'Automatic transmission reported/target gear & selector', usesNibbleChecksum: true },
  { canId: 0x1f4, idHex: '0x1F4', rateHz: 25, description: 'Meter status, wipers, turn signals, dimmer & odometer', usesNibbleChecksum: false },
  { canId: 0x20c, idHex: '0x20C', rateHz: 50, description: 'Ignition ON status, Maintenance Minder Oil Life % & RPM copy', usesNibbleChecksum: true },
  { canId: 0x224, idHex: '0x224', rateHz: 10, description: 'Fuel accumulator counter & charging warning', usesNibbleChecksum: true },
  { canId: 0x2e4, idHex: '0x2E4', rateHz: 10, description: 'Initialization sentinel', usesNibbleChecksum: true },
  { canId: 0x405, idHex: '0x405', rateHz: 3.33, description: 'Doors, trunk, driver belt & slow lamp mirrors', usesNibbleChecksum: true },
];

export interface DecodedCanSignal {
  name: string;
  value: string;
  unit?: string;
  confidence: string;
}

export interface DecodedAccordCanFrame {
  id: string;
  timestampMs: number;
  timestampFormatted: string;
  canId: number;
  canIdHex: string;
  description: string;
  rawBytes: number[];
  rawHex: string;
  rollingCounter: number;
  checksumApplicable: boolean;
  checksumValid: boolean;
  expectedChecksum: number | null;
  actualChecksum: number;
  signals: DecodedCanSignal[];
}

/**
 * Compute Honda F-CAN nibble-sum checksum stored in B7[3:0]:
 *   sum of all 16 payload nibbles (B0..B7) == 0 mod 16
 */
export function calculateNibbleSumChecksum(bytes0To6: number[], b7UpperNibble: number): number {
  let nibbleSum = 0;
  for (let i = 0; i < 7; i++) {
    const b = (bytes0To6[i] ?? 0) & 0xff;
    nibbleSum += (b >> 4) + (b & 0x0f);
  }
  nibbleSum += (b7UpperNibble >> 4) & 0x0f;
  return (-nibbleSum) & 0x0f;
}

export function validateNibbleSumChecksum(bytes8: number[]): {
  valid: boolean;
  expected: number;
  actual: number;
} {
  if (bytes8.length !== 8) return { valid: false, expected: 0, actual: 0 };
  const b7 = bytes8[7] & 0xff;
  const actual = b7 & 0x0f;
  const expected = calculateNibbleSumChecksum(bytes8.slice(0, 7), b7 & 0xf0);
  return { valid: expected === actual, expected, actual };
}

/**
 * Construct an 8-byte 2007 Accord F-CAN frame with rolling counter (0..3) and auto nibble-sum checksum.
 */
export function buildAccordCanFrame(
  canId: number,
  bytes0To6: number[],
  rollingCounter: number,
): number[] {
  const counterBits = (rollingCounter & 0x03) << 6;
  const b0To6 = Array.from({ length: 7 }, (_, i) => (bytes0To6[i] ?? 0) & 0xff);
  const checksumApplicable = ACCORD_2007_CHECKSUM_CAN_IDS.has(canId);
  const checksumNibble = checksumApplicable
    ? calculateNibbleSumChecksum(b0To6, counterBits)
    : 0;
  return [...b0To6, counterBits | checksumNibble];
}

const GEAR_LABELS: Record<number, string> = {
  0: 'P/N (Use Selector)',
  1: '1st',
  2: '2nd',
  3: '3rd',
  4: '4th',
  5: '5th',
  6: 'Reverse',
  7: 'Transition',
};

const SELECTOR_LABELS: Record<number, string> = {
  0: 'Between / Unknown',
  1: 'P',
  2: 'R',
  4: 'N',
  8: 'D',
  32: 'D3',
  64: '2',
  128: '1',
};

const CRUISE_BUTTON_LABELS: Record<number, string> = {
  0x00: 'None',
  0x40: 'SET / DECEL',
  0x80: 'RESUME / ACCEL',
  0xc0: 'CANCEL',
};

const WIPER_LABELS: Record<number, string> = {
  0: 'Off',
  1: 'Intermittent',
  2: 'Low',
  3: 'High / Manual-Up',
};

let canFrameSeq = 0;

export function decodeAccordCanFrame(
  canId: number,
  rawBytes: number[],
  timestampMs = Date.now(),
): DecodedAccordCanFrame {
  const bytes = Array.from({ length: 8 }, (_, i) => (rawBytes[i] ?? 0) & 0xff);
  const canIdHex = `0x${canId.toString(16).toUpperCase().padStart(3, '0')}`;
  const meta = ACCORD_2007_CAN_MESSAGES.find((m) => m.canId === canId);
  const rollingCounter = (bytes[7] >> 6) & 0x03;
  const checksumApplicable = ACCORD_2007_CHECKSUM_CAN_IDS.has(canId);
  const csum = validateNibbleSumChecksum(bytes);

  const signals: DecodedCanSignal[] = [];

  if (canId === 0x0a6) {
    const fuelCut = (bytes[0] & 0x02) !== 0;
    const throttleFb = bytes[3];
    signals.push(
      { name: 'ThrottleFeedbackB3', value: `${throttleFb} (raw)`, unit: 'raw', confidence: 'obd-calibrated' },
      { name: 'FuelCutStatus', value: fuelCut ? 'Active (DFCO)' : 'Inactive', unit: 'bool', confidence: 'high' },
      { name: 'ThrottleRequestLikeB2', value: String(bytes[2]), unit: 'raw', confidence: 'experimental' },
      { name: 'ThrottleRequestLikeB4', value: String(bytes[4]), unit: 'raw', confidence: 'experimental' },
    );
  } else if (canId === 0x0c8) {
    const speedA = ((bytes[0] << 8) | bytes[1]) * 0.01;
    const speedB = ((bytes[4] << 8) | bytes[5]) * 0.01;
    const ticks = bytes[6];
    signals.push(
      { name: 'SpeedA', value: speedA.toFixed(2), unit: 'km/h', confidence: 'high' },
      { name: 'SpeedB', value: speedB.toFixed(2), unit: 'km/h', confidence: 'high' },
      { name: 'DistanceTicksRaw', value: `${ticks} (164 ticks/mi)`, unit: 'tick', confidence: 'high' },
    );
  } else if (canId === 0x0d4) {
    const cruiseMain = (bytes[0] & 0x20) !== 0;
    const cruiseBtn = CRUISE_BUTTON_LABELS[bytes[0] & 0xc0] ?? 'Unknown';
    const oilWarn = (bytes[2] & 0x80) !== 0;
    const accessoryBit = (bytes[2] & 0x40) !== 0;
    const parkBrake = (bytes[0] & 0x04) !== 0;
    signals.push(
      { name: 'CruiseMain', value: cruiseMain ? 'ON' : 'OFF', unit: 'bool', confidence: 'high' },
      { name: 'CruiseButton', value: cruiseBtn, unit: 'code', confidence: 'high' },
      { name: 'ParkingBrake', value: parkBrake ? 'Set' : 'Released', unit: 'bool', confidence: 'high' },
      { name: 'OilWarningStatus', value: oilWarn ? 'Warning' : 'OK', unit: 'bool', confidence: 'high' },
      { name: 'AccessoryControlCandidate', value: accessoryBit ? 'Asserted' : 'Clear', unit: 'bool', confidence: 'experimental' },
    );
  } else if (canId === 0x12c) {
    const coolantC = bytes[0] - 40;
    const iatC = bytes[1] - 40;
    const rpm = (bytes[4] << 8) | bytes[5]; // Direct BE16 without /4!
    const brake = (bytes[6] & 0x01) !== 0;
    const cruiseEngaged = (bytes[6] & 0x08) !== 0;
    const mil = (bytes[6] & 0x10) !== 0;
    signals.push(
      { name: 'EngineRPM', value: String(rpm), unit: 'rpm (BE16)', confidence: 'high' },
      { name: 'CoolantTemperature', value: String(coolantC), unit: '°C', confidence: 'high' },
      { name: 'IntakeAirTemperature', value: String(iatC), unit: '°C', confidence: 'high' },
      { name: 'ServiceBrake', value: brake ? 'Pressed' : 'Released', unit: 'bool', confidence: 'high' },
      { name: 'CruiseEngaged', value: cruiseEngaged ? 'Engaged' : 'Off', unit: 'bool', confidence: 'high' },
      { name: 'MILStatus', value: mil ? 'MIL ON' : 'OFF', unit: 'bool', confidence: 'high' },
    );
  } else if (canId === 0x188) {
    const reported = GEAR_LABELS[bytes[0]] ?? `Code ${bytes[0]}`;
    const target = GEAR_LABELS[bytes[1]] ?? `Code ${bytes[1]}`;
    const dLamp = (bytes[2] & 0x80) !== 0;
    const selector = SELECTOR_LABELS[bytes[3]] ?? `Code ${bytes[3]}`;
    signals.push(
      { name: 'SelectorCode', value: selector, unit: 'pos', confidence: 'high' },
      { name: 'ReportedGear', value: reported, unit: 'gear', confidence: 'high' },
      { name: 'TargetGear', value: target, unit: 'gear', confidence: 'high' },
      { name: 'DIndicatorStatus', value: dLamp ? 'ON' : 'OFF', unit: 'bool', confidence: 'high' },
    );
  } else if (canId === 0x1f4) {
    const absStart = (bytes[0] & 0x02) !== 0;
    const wiper = WIPER_LABELS[(bytes[0] >> 3) & 0x03] ?? 'Unknown';
    const leftTurn = (bytes[0] & 0x20) !== 0;
    const rightTurn = (bytes[0] & 0x40) !== 0;
    const dimmer = bytes[1] & 0x7f;
    const odoRaw = (bytes[3] << 16) | (bytes[4] << 8) | bytes[5];
    const odoMiles = odoRaw / 1.61;
    signals.push(
      { name: 'OdometerRaw', value: `${odoMiles.toFixed(1)} mi (raw ${odoRaw})`, unit: 'mi', confidence: 'maintainer-confirmed-scale' },
      { name: 'WiperMode', value: wiper, unit: 'mode', confidence: 'high' },
      { name: 'TurnSignals', value: `L:${leftTurn ? 'ON' : 'OFF'} R:${rightTurn ? 'ON' : 'OFF'}`, unit: 'bool', confidence: 'high' },
      { name: 'DimmerLevelCode', value: String(dimmer), unit: 'raw', confidence: 'working-interpretation' },
      { name: 'ABSStartupWarningStatus', value: absStart ? 'ON' : 'OFF', unit: 'bool', confidence: 'high' },
    );
  } else if (canId === 0x20c) {
    const ignOn = (bytes[0] & 0x02) !== 0;
    const oilLife = bytes[1];
    const rpmCopy = (bytes[4] << 8) | bytes[5];
    signals.push(
      { name: 'OilLifePercent', value: `${oilLife}`, unit: '%', confidence: 'maintainer-confirmed' },
      { name: 'IgnitionOnAssociated', value: ignOn ? 'ON' : 'Not ON', unit: 'bool', confidence: 'high' },
      { name: 'EngineRPMCopy', value: String(rpmCopy), unit: 'rpm', confidence: 'high' },
    );
  } else if (canId === 0x224) {
    const fuelAccum = (bytes[2] << 8) | bytes[3];
    const chargingWarn = (bytes[6] & 0x02) !== 0;
    signals.push(
      { name: 'FuelAccumulatorRaw', value: String(fuelAccum), unit: 'raw tick', confidence: 'high' },
      { name: 'ChargingWarningStatus', value: chargingWarn ? 'Warning' : 'OK', unit: 'bool', confidence: 'high' },
    );
  } else if (canId === 0x2e4) {
    signals.push({
      name: 'InitializationSentinelRaw',
      value: bytes[0] === 0xff ? '0xFF Init Burst' : `0x${formatByte(bytes[0])} Ordinary`,
      unit: 'code',
      confidence: 'observed-behavior',
    });
  } else if (canId === 0x405) {
    const fl = (bytes[4] & 0x20) !== 0;
    const fr = (bytes[4] & 0x40) !== 0;
    const rl = (bytes[4] & 0x80) !== 0;
    const rr = (bytes[5] & 0x01) !== 0;
    const trunk = (bytes[5] & 0x02) !== 0;
    const beltUnbuckled = (bytes[2] & 0x04) !== 0;
    signals.push(
      { name: 'Doors', value: `FL:${fl ? 'Open' : 'Closed'} FR:${fr ? 'Open' : 'Closed'} RL:${rl ? 'Open' : 'Closed'} RR:${rr ? 'Open' : 'Closed'}`, unit: 'closures', confidence: 'high' },
      { name: 'TrunkOpen', value: trunk ? 'Open' : 'Closed', unit: 'bool', confidence: 'high' },
      { name: 'DriverBeltUnbuckledStatus', value: beltUnbuckled ? 'Unbuckled' : 'Buckled', unit: 'bool', confidence: 'high' },
    );
  } else {
    signals.push({
      name: 'UnmappedCanPayload',
      value: formatHexBytes(bytes),
      unit: 'raw',
      confidence: 'unknown',
    });
  }

  return {
    id: `can-${timestampMs}-${++canFrameSeq}`,
    timestampMs,
    timestampFormatted: formatTimestampMs(timestampMs),
    canId,
    canIdHex,
    description: meta?.description ?? 'Unmapped 500 kbps F-CAN frame',
    rawBytes: bytes,
    rawHex: formatHexBytes(bytes),
    rollingCounter,
    checksumApplicable,
    checksumValid: checksumApplicable ? csum.valid : true,
    expectedChecksum: checksumApplicable ? csum.expected : null,
    actualChecksum: csum.actual,
    signals,
  };
}

export const ACCORD_2007_CAN_PRESETS: { label: string; canIdHex: string; payloadHex: string }[] = [
  {
    label: '0x12C Engine RPM (3000 rpm, 88°C)',
    canIdHex: '12C',
    payloadHex: '80 5A 00 00 0B B8 10 CE',
  },
  {
    label: '0x0C8 Speed (72.5 km/h)',
    canIdHex: '0C8',
    payloadHex: formatHexBytes(buildAccordCanFrame(0x0c8, [0x1c, 0x52, 0x00, 0x00, 0x1d, 0x10, 0x42], 1)),
  },
  {
    label: '0x188 Gear 4th / Selector D',
    canIdHex: '188',
    payloadHex: formatHexBytes(buildAccordCanFrame(0x188, [0x04, 0x04, 0x80, 0x08, 0x00, 0x00, 0x00], 1)),
  },
  {
    label: '0x20C Oil Life 70% / Ign ON',
    canIdHex: '20C',
    payloadHex: formatHexBytes(buildAccordCanFrame(0x20c, [0x02, 0x46, 0x00, 0x00, 0x09, 0x60, 0x00], 2)),
  },
  {
    label: '0x1F4 Odometer (142,500 mi)',
    canIdHex: '1F4',
    payloadHex: formatHexBytes(buildAccordCanFrame(0x1f4, [0x20, 0x3f, 0x00, 0x03, 0x82, 0x29, 0x00], 1)),
  },
  {
    label: '0x405 Driver Door Open & Belt Unbuckled',
    canIdHex: '405',
    payloadHex: formatHexBytes(buildAccordCanFrame(0x405, [0x00, 0x00, 0x04, 0x00, 0x20, 0x00, 0x00], 1)),
  },
];
