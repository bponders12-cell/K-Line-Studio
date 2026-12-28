/**
 * ISO 9141-2 / KWP2000 K-Line Frame Parser, Checksum Validator, and Service Decoder.
 *
 * Frame Layout (Explicit Length Format):
 *   [Header] [Target Address] [Source Address] [Data Length] [Data...] [Checksum]
 *
 * Example Frame 1 (TesterPresent Echo / Positive):
 *   Raw:      48 6B 10 02 3E 00 03
 *   Header:   0x48 | Target: 0x6B | Source: 0x10 | Length: 0x02 | Data: 3E 00 | Checksum: 0x03
 *   Sum:      (0x48 + 0x6B + 0x10 + 0x02 + 0x3E + 0x00) % 256 = 0x103 % 256 = 0x03 (Valid)
 *
 * Example Frame 2 (ReadDataByIdentifier 0x22 -> 0x62 Response for RPM 2400 rpm):
 *   Raw:      48 6B 10 05 62 01 0C 25 80 79
 *   Header:   0x48 | Target: 0x6B | Source: 0x10 | Length: 0x05 | Data: 62 01 0C 25 80 | Checksum: 0x79
 *   Decoded:  ReadDataByIdentifier (0x22) | Response: Positive (0x62) | Engine RPM = 2400 rpm
 *
 * Example Frame 3 (Negative Response 0x7F):
 *   Raw:      48 6B 10 03 7F 2E 33 49
 *   Decoded:  WriteDataByIdentifier (0x2E) | Response: Negative (0x7F) | NRC 0x33: SecurityAccessDenied
 */

import {
  DIAGNOSTIC_SESSIONS,
  DID_DEFINITIONS,
  KLINE_SERVICES,
  NEGATIVE_RESPONSE_CODES,
  OBD_MODE01_PIDS,
  SERVICE_REGISTRY,
} from './klineConstants';
import { parseHondaKLineFrame } from './hondaAccord2007';

export type FrameStatus = 'valid' | 'error' | 'timeout';
export type FrameDirection = 'TX' | 'RX';
export type ProtocolDialect = 'iso9141' | 'honda-hds';

export interface ChecksumValidation {
  valid: boolean;
  expected: number;
  actual: number;
}

export interface DecodedServiceInfo {
  serviceId: number;
  serviceName: string;
  responseType: 'Request' | 'Positive' | 'Negative' | 'Unknown';
  parameters: string;
  decodedValue: string;
  statusText: string;
  negativeResponseCode?: number;
  negativeResponseName?: string;
}

export interface DecodedKLineFrame {
  id: string;
  timestampMs: number;
  timestampFormatted: string;
  direction: FrameDirection;
  protocolDialect?: ProtocolDialect;
  rawBytes: number[];
  rawHex: string;
  header: number | null;
  targetAddress: number | null;
  sourceAddress: number | null;
  dataLength: number | null;
  dataBytes: number[];
  dataHex: string;
  checksum: number | null;
  expectedChecksum: number | null;
  checksumValid: boolean;
  status: FrameStatus;
  errorReason?: string;
  service: DecodedServiceInfo;
  latencyMs?: number;
}

let frameSequenceCounter = 0;

export function formatByte(byte: number): string {
  return (byte & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

export function formatHexBytes(bytes: number[]): string {
  return bytes.map(formatByte).join(' ');
}

export function formatTimestampMs(timestampMs: number): string {
  const date = new Date(timestampMs);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const mmm = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${mmm}`;
}

/**
 * Compute ISO 9141-2 / KWP2000 8-bit modulo-256 sum checksum over all preceding bytes.
 */
export function calculateChecksum(bytes: number[]): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) {
    sum = (sum + (bytes[i] & 0xff)) & 0xff;
  }
  return sum;
}

/**
 * Validate frame checksum where the last byte is the checksum over [0 .. len-2].
 */
export function validateChecksum(frameBytes: number[]): ChecksumValidation {
  if (frameBytes.length < 2) {
    return { valid: false, expected: 0, actual: 0 };
  }
  const body = frameBytes.slice(0, -1);
  const actual = frameBytes[frameBytes.length - 1] & 0xff;
  const expected = calculateChecksum(body);
  return {
    valid: expected === actual,
    expected,
    actual,
  };
}

/**
 * Build a complete K-Line frame [Header, Target, Source, Length, ...Data, Checksum].
 */
export function buildKLineFrame(
  header: number,
  targetAddress: number,
  sourceAddress: number,
  data: number[],
): number[] {
  const payload = data.map((b) => b & 0xff);
  const frameWithoutChecksum = [
    header & 0xff,
    targetAddress & 0xff,
    sourceAddress & 0xff,
    payload.length & 0xff,
    ...payload,
  ];
  const checksum = calculateChecksum(frameWithoutChecksum);
  return [...frameWithoutChecksum, checksum];
}

/**
 * Parse a whitespace/comma/0x-delimited hex string into a validated byte array.
 */
export function parseHexString(input: string): { bytes: number[]; error?: string } {
  const cleaned = input.trim();
  if (!cleaned) {
    return { bytes: [], error: 'Hex input is empty.' };
  }

  // Support both space-separated ("48 6B 10") and contiguous hex ("486B10")
  const tokens = cleaned
    .replace(/0x/gi, '')
    .split(/[\s,:-]+/)
    .filter(Boolean);

  const bytes: number[] = [];
  for (const token of tokens) {
    if (!/^[0-9a-fA-F]+$/.test(token)) {
      return { bytes: [], error: `Invalid hex token "${token}".` };
    }
    if (token.length % 2 !== 0) {
      return { bytes: [], error: `Odd number of hex nibbles in "${token}".` };
    }
    for (let i = 0; i < token.length; i += 2) {
      bytes.push(parseInt(token.slice(i, i + 2), 16));
    }
  }

  return { bytes };
}

/**
 * Decode K-Line service payload (Data bytes excluding header/addresses/length/checksum).
 */
export function decodeServicePayload(
  dataBytes: number[],
  direction: FrameDirection = 'RX',
): DecodedServiceInfo {
  if (dataBytes.length === 0) {
    return {
      serviceId: 0,
      serviceName: 'EmptyPayload',
      responseType: 'Unknown',
      parameters: '-',
      decodedValue: 'No service bytes present',
      statusText: 'Protocol Error',
    };
  }

  const sid = dataBytes[0] & 0xff;

  // 1. Negative Response (0x7F [RequestedSID] [NRC])
  if (sid === KLINE_SERVICES.NEGATIVE_RESPONSE) {
    const reqSid = dataBytes[1] ?? 0;
    const nrc = dataBytes[2] ?? 0;
    const reqService = SERVICE_REGISTRY[reqSid];
    const nrcName = NEGATIVE_RESPONSE_CODES[nrc] ?? `UnknownNRC (0x${formatByte(nrc)})`;
    return {
      serviceId: reqSid,
      serviceName: reqService ? reqService.name : `Service 0x${formatByte(reqSid)}`,
      responseType: 'Negative',
      parameters: `ReqSID: 0x${formatByte(reqSid)}, NRC: 0x${formatByte(nrc)}`,
      decodedValue: `${nrcName} (0x${formatByte(nrc)})`,
      statusText: `Negative (${nrcName})`,
      negativeResponseCode: nrc,
      negativeResponseName: nrcName,
    };
  }

  // 2. Check if SID is a positive response (e.g. 0x50 for 0x10, 0x62 for 0x22, 0x6E for 0x2E, 0x7E for 0x3E)
  const matchingPositiveMeta = Object.values(SERVICE_REGISTRY).find(
    (meta) => meta.positiveResponseId === sid,
  );
  const matchingRequestMeta = SERVICE_REGISTRY[sid];

  // Note: Some ECUs echo 0x3E 00 directly for TesterPresent positive acknowledgment
  const isTesterPresentEcho =
    sid === KLINE_SERVICES.TESTER_PRESENT && direction === 'RX';

  const isPositiveResponse = Boolean(matchingPositiveMeta) || isTesterPresentEcho;
  const meta = matchingPositiveMeta ?? matchingRequestMeta;
  const baseServiceId = meta ? meta.id : sid;
  const serviceName = meta ? meta.name : `CustomService (0x${formatByte(sid)})`;

  const responseType: DecodedServiceInfo['responseType'] = isPositiveResponse
    ? 'Positive'
    : direction === 'TX'
      ? 'Request'
      : 'Unknown';

  // Service-specific decoding
  if (baseServiceId === KLINE_SERVICES.DIAGNOSTIC_SESSION_CONTROL) {
    const sessionByte = dataBytes[1];
    const sessionLabel =
      sessionByte !== undefined
        ? DIAGNOSTIC_SESSIONS[sessionByte] ?? `Session 0x${formatByte(sessionByte)}`
        : 'Unspecified';
    return {
      serviceId: baseServiceId,
      serviceName,
      responseType,
      parameters:
        sessionByte !== undefined ? `Session: 0x${formatByte(sessionByte)}` : 'None',
      decodedValue: sessionLabel,
      statusText: isPositiveResponse ? 'OK' : 'Request Sent',
    };
  }

  if (baseServiceId === KLINE_SERVICES.TESTER_PRESENT) {
    const subFunc = dataBytes[1];
    return {
      serviceId: baseServiceId,
      serviceName,
      responseType,
      parameters: subFunc !== undefined ? `SubFunc: 0x${formatByte(subFunc)}` : 'None',
      decodedValue:
        subFunc === 0x00 || subFunc === undefined
          ? 'Keep-Alive Active'
          : `Sub-function 0x${formatByte(subFunc)}`,
      statusText: isPositiveResponse ? 'OK' : 'Keep-Alive Request',
    };
  }

  if (
    baseServiceId === KLINE_SERVICES.READ_DATA_BY_IDENTIFIER ||
    baseServiceId === KLINE_SERVICES.WRITE_DATA_BY_IDENTIFIER
  ) {
    if (dataBytes.length >= 3) {
      const did = ((dataBytes[1] & 0xff) << 8) | (dataBytes[2] & 0xff);
      const didHex = `0x${did.toString(16).toUpperCase().padStart(4, '0')}`;
      const def = DID_DEFINITIONS[did];
      const valueBytes = dataBytes.slice(3);

      let decodedValue = valueBytes.length > 0 ? formatHexBytes(valueBytes) : 'Confirmed';
      if (def && valueBytes.length > 0) {
        decodedValue = `${def.name}: ${def.decode(valueBytes)}`;
      } else if (def && valueBytes.length === 0) {
        decodedValue =
          baseServiceId === KLINE_SERVICES.WRITE_DATA_BY_IDENTIFIER && isPositiveResponse
            ? `${def.name} Written`
            : def.name;
      }

      return {
        serviceId: baseServiceId,
        serviceName,
        responseType,
        parameters: `DID: ${didHex}${def ? ` (${def.name})` : ''}`,
        decodedValue,
        statusText: isPositiveResponse ? 'OK' : 'Request Sent',
      };
    }
  }

  if (baseServiceId === KLINE_SERVICES.OBD_CURRENT_DATA && dataBytes.length >= 2) {
    const pid = dataBytes[1] & 0xff;
    const pidDef = OBD_MODE01_PIDS[pid];
    const valueBytes = dataBytes.slice(2);
    return {
      serviceId: baseServiceId,
      serviceName,
      responseType,
      parameters: `PID: 0x${formatByte(pid)}${pidDef ? ` (${pidDef.name})` : ''}`,
      decodedValue:
        isPositiveResponse && pidDef
          ? pidDef.decode(valueBytes)
          : valueBytes.length > 0
            ? formatHexBytes(valueBytes)
            : 'PID Query',
      statusText: isPositiveResponse ? 'OK' : 'Request Sent',
    };
  }

  if (baseServiceId === KLINE_SERVICES.START_COMMUNICATION) {
    return {
      serviceId: baseServiceId,
      serviceName,
      responseType,
      parameters: dataBytes.length > 1 ? `KeyBytes: ${formatHexBytes(dataBytes.slice(1))}` : 'Fast Init',
      decodedValue: isPositiveResponse ? 'KWP2000 Link Established' : 'Initiate Link',
      statusText: isPositiveResponse ? 'OK' : 'Request Sent',
    };
  }

  if (baseServiceId === KLINE_SERVICES.READ_DATA_BY_LOCAL_ID && dataBytes.length >= 2) {
    const localId = dataBytes[1];
    const rest = dataBytes.slice(2);
    return {
      serviceId: baseServiceId,
      serviceName,
      responseType,
      parameters: `LocalID: 0x${formatByte(localId)}`,
      decodedValue: rest.length > 0 ? formatHexBytes(rest) : 'Local Block Query',
      statusText: isPositiveResponse ? 'OK' : 'Request Sent',
    };
  }

  // Fallback for generic / 0x6X custom services
  const is0x6XPositive = (sid & 0xf0) === 0x60;
  return {
    serviceId: is0x6XPositive ? sid - 0x40 : sid,
    serviceName: is0x6XPositive
      ? `Service 0x${formatByte(sid - 0x40)} Response`
      : serviceName,
    responseType: is0x6XPositive ? 'Positive' : responseType,
    parameters: dataBytes.length > 1 ? formatHexBytes(dataBytes.slice(1)) : 'None',
    decodedValue: dataBytes.length > 1 ? formatHexBytes(dataBytes.slice(1)) : `SID 0x${formatByte(sid)}`,
    statusText: is0x6XPositive || isPositiveResponse ? 'OK' : 'Raw Frame',
  };
}

/**
 * Parse a raw K-Line frame into a structured, validated diagnostic record.
 * Expected format: [Header] [Target] [Source] [Length] [Data...] [Checksum]
 */
export function parseKLineFrame(
  rawBytes: number[],
  options: {
    timestampMs?: number;
    direction?: FrameDirection;
    latencyMs?: number;
    protocolDialect?: ProtocolDialect;
    pairedIndexHint?: number;
    pairedPcmTableId?: number;
  } = {},
): DecodedKLineFrame {
  const timestampMs = options.timestampMs ?? Date.now();
  const direction = options.direction ?? 'RX';
  const dialect = options.protocolDialect ?? 'iso9141';
  const normalized = rawBytes.map((b) => b & 0xff);
  const id = `frame-${timestampMs}-${++frameSequenceCounter}`;
  const rawHex = formatHexBytes(normalized);

  if (dialect === 'honda-hds') {
    const honda = parseHondaKLineFrame(
      normalized,
      options.pairedIndexHint,
      options.pairedPcmTableId,
    );
    const isTesterCmd =
      honda.mode === 0x25 ||
      honda.mode === 0xfe ||
      honda.mode === 0x7d ||
      honda.mode === 0xa0 ||
      honda.mode === 0xad;
    const responseType: DecodedServiceInfo['responseType'] =
      honda.mode === 0x00
        ? 'Positive'
        : isTesterCmd || direction === 'TX'
          ? 'Request'
          : 'Unknown';
    return {
      id,
      timestampMs,
      timestampFormatted: formatTimestampMs(timestampMs),
      direction,
      protocolDialect: 'honda-hds',
      rawBytes: normalized,
      rawHex,
      header: normalized[0] ?? null,
      targetAddress: null,
      sourceAddress: null,
      dataLength: normalized[1] ?? null,
      dataBytes: honda.payloadBytes,
      dataHex: honda.payloadBytes.length > 0 ? formatHexBytes(honda.payloadBytes) : '-',
      checksum: normalized.length >= 3 ? honda.checksum : null,
      expectedChecksum: honda.expectedChecksum,
      checksumValid: honda.checksumValid,
      status: honda.valid ? 'valid' : 'error',
      errorReason: honda.errorReason,
      service: {
        serviceId: honda.mode,
        serviceName: honda.serviceName,
        responseType,
        parameters: `TotalLen: ${honda.declaredLength} (SUM8)`,
        decodedValue: honda.decodedSummary,
        statusText: honda.valid ? 'OK (SUM8)' : 'Error',
      },
      latencyMs: options.latencyMs,
    };
  }

  // Minimum valid frame: Header(1) + Target(1) + Source(1) + Length(1) + Data(>=1) + Checksum(1) = 6 bytes
  if (normalized.length < 6) {
    return {
      id,
      timestampMs,
      timestampFormatted: formatTimestampMs(timestampMs),
      direction,
      rawBytes: normalized,
      rawHex,
      header: normalized[0] ?? null,
      targetAddress: normalized[1] ?? null,
      sourceAddress: normalized[2] ?? null,
      dataLength: normalized[3] ?? null,
      dataBytes: [],
      dataHex: '-',
      checksum: normalized.length >= 2 ? normalized[normalized.length - 1] : null,
      expectedChecksum: null,
      checksumValid: false,
      status: 'error',
      errorReason: `Incomplete frame: received ${normalized.length} bytes (minimum 6 required).`,
      service: {
        serviceId: 0,
        serviceName: 'TruncatedFrame',
        responseType: 'Unknown',
        parameters: `Bytes: ${normalized.length}`,
        decodedValue: 'Frame truncated before header/checksum completion',
        statusText: 'Corrupt Frame',
      },
      latencyMs: options.latencyMs,
    };
  }

  const header = normalized[0];
  const targetAddress = normalized[1];
  const sourceAddress = normalized[2];
  const declaredLength = normalized[3];
  const expectedTotalLength = 4 + declaredLength + 1;

  if (declaredLength === 0) {
    return {
      id,
      timestampMs,
      timestampFormatted: formatTimestampMs(timestampMs),
      direction,
      rawBytes: normalized,
      rawHex,
      header,
      targetAddress,
      sourceAddress,
      dataLength: declaredLength,
      dataBytes: [],
      dataHex: '-',
      checksum: normalized[normalized.length - 1],
      expectedChecksum: calculateChecksum(normalized.slice(0, -1)),
      checksumValid: false,
      status: 'error',
      errorReason: 'Protocol violation: Data Length byte cannot be 0x00.',
      service: {
        serviceId: 0,
        serviceName: 'ProtocolViolation',
        responseType: 'Unknown',
        parameters: 'Length: 0x00',
        decodedValue: 'Zero-length diagnostic payload',
        statusText: 'Protocol Violation',
      },
      latencyMs: options.latencyMs,
    };
  }

  if (normalized.length !== expectedTotalLength) {
    return {
      id,
      timestampMs,
      timestampFormatted: formatTimestampMs(timestampMs),
      direction,
      rawBytes: normalized,
      rawHex,
      header,
      targetAddress,
      sourceAddress,
      dataLength: declaredLength,
      dataBytes: normalized.slice(4, -1),
      dataHex: formatHexBytes(normalized.slice(4, -1)),
      checksum: normalized[normalized.length - 1],
      expectedChecksum: calculateChecksum(normalized.slice(0, -1)),
      checksumValid: false,
      status: 'error',
      errorReason: `Length mismatch: length byte declares ${declaredLength} data bytes (${expectedTotalLength} total), got ${normalized.length} bytes.`,
      service: {
        serviceId: 0,
        serviceName: 'LengthMismatch',
        responseType: 'Unknown',
        parameters: `Declared: ${declaredLength}, Actual: ${Math.max(0, normalized.length - 5)}`,
        decodedValue: 'Frame boundary mismatch',
        statusText: 'Corrupt Frame',
      },
      latencyMs: options.latencyMs,
    };
  }

  const dataBytes = normalized.slice(4, 4 + declaredLength);
  const checksumCheck = validateChecksum(normalized);
  const service = decodeServicePayload(dataBytes, direction);

  if (!checksumCheck.valid) {
    return {
      id,
      timestampMs,
      timestampFormatted: formatTimestampMs(timestampMs),
      direction,
      rawBytes: normalized,
      rawHex,
      header,
      targetAddress,
      sourceAddress,
      dataLength: declaredLength,
      dataBytes,
      dataHex: formatHexBytes(dataBytes),
      checksum: checksumCheck.actual,
      expectedChecksum: checksumCheck.expected,
      checksumValid: false,
      status: 'error',
      errorReason: `Checksum mismatch: expected 0x${formatByte(checksumCheck.expected)}, got 0x${formatByte(checksumCheck.actual)}.`,
      service,
      latencyMs: options.latencyMs,
    };
  }

  const isNegative = service.responseType === 'Negative';

  return {
    id,
    timestampMs,
    timestampFormatted: formatTimestampMs(timestampMs),
    direction,
    rawBytes: normalized,
    rawHex,
    header,
    targetAddress,
    sourceAddress,
    dataLength: declaredLength,
    dataBytes,
    dataHex: formatHexBytes(dataBytes),
    checksum: checksumCheck.actual,
    expectedChecksum: checksumCheck.expected,
    checksumValid: true,
    status: isNegative ? 'error' : 'valid',
    errorReason: isNegative ? `ECU Negative Response: ${service.decodedValue}` : undefined,
    service,
    latencyMs: options.latencyMs,
  };
}

/**
 * Create a synthetic Timeout record when a request receives no response within 2,000 ms.
 */
export function createTimeoutFrame(
  requestFrame: DecodedKLineFrame,
  elapsedMs = 2000,
): DecodedKLineFrame {
  const timestampMs = Date.now();
  return {
    id: `timeout-${timestampMs}-${++frameSequenceCounter}`,
    timestampMs,
    timestampFormatted: formatTimestampMs(timestampMs),
    direction: 'RX',
    rawBytes: [],
    rawHex: 'NO RESPONSE (TIMEOUT)',
    header: requestFrame.header,
    targetAddress: requestFrame.targetAddress,
    sourceAddress: requestFrame.sourceAddress,
    dataLength: null,
    dataBytes: [],
    dataHex: '-',
    checksum: null,
    expectedChecksum: null,
    checksumValid: false,
    status: 'timeout',
    errorReason: `ECU response timeout after ${elapsedMs} ms (limit: 2000 ms) for ${requestFrame.service.serviceName}.`,
    service: {
      serviceId: requestFrame.service.serviceId,
      serviceName: requestFrame.service.serviceName,
      responseType: 'Unknown',
      parameters: requestFrame.service.parameters,
      decodedValue: `No response within ${elapsedMs} ms`,
      statusText: 'Timeout (2000 ms)',
    },
    latencyMs: elapsedMs,
  };
}

/**
 * Format a decoded frame into the structured diagnostic log line.
 */
export function formatDecodedOutputLine(frame: DecodedKLineFrame): string {
  const mark = frame.status === 'valid' ? '✓' : frame.status === 'timeout' ? '⏱' : '✕';
  if (frame.status === 'timeout') {
    return `[${frame.timestampFormatted}] ${mark} Timeout after ${frame.latencyMs ?? 2000}ms | Service: ${frame.service.serviceName} (0x${formatByte(frame.service.serviceId)}) | Status: TIMEOUT`;
  }

  const h = frame.header !== null ? formatByte(frame.header) : '--';
  const t = frame.targetAddress !== null ? formatByte(frame.targetAddress) : '--';
  const s = frame.sourceAddress !== null ? formatByte(frame.sourceAddress) : '--';
  const l = frame.dataLength !== null ? formatByte(frame.dataLength) : '--';
  const c = frame.checksum !== null ? formatByte(frame.checksum) : '--';

  if (frame.protocolDialect === 'honda-hds') {
    return (
      `[${frame.timestampFormatted}] ${mark} Honda K-Line Raw: ${frame.rawHex} ` +
      `Mode: ${h} | TotalLen: ${l} | Payload: ${frame.dataHex} | SUM8: ${c} ` +
      `${mark} Service: ${frame.service.serviceName} | Decoded: ${frame.service.decodedValue} | Status: ${frame.service.statusText}`
    );
  }

  return (
    `[${frame.timestampFormatted}] ${mark} Frame received Raw: ${frame.rawHex} ` +
    `Header: ${h} | Target: ${t} | Source: ${s} | Length: ${l} | Data: ${frame.dataHex} | Checksum: ${c} ` +
    `${mark} Service: ${frame.service.serviceName} (0x${formatByte(frame.service.serviceId)}) | ` +
    `Response: ${frame.service.responseType} | Status: ${frame.service.statusText}`
  );
}
