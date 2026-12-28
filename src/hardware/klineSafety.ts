import {
  validateHondaKLineChecksum,
} from '../protocol/hondaAccord2007';
import {
  ALLOW_KLINE_WRITES,
  KLINE_TIMING,
} from '../protocol/klineConstants';
import {
  DecodedKLineFrame,
  formatByte,
  formatHexBytes,
  parseKLineFrame,
  validateChecksum,
} from '../protocol/klineParser';

export interface TxAllowlistResult {
  allowed: boolean;
  kind?: 'sae-mode01' | 'honda-pcm-71';
  reason: string;
}

/**
 * Transport-level read-only allowlist.
 * When ALLOW_KLINE_WRITES is false (compile-time default), ONLY:
 *  1) SAE J1979 Mode 0x01 read requests ([0x68, 0x6A, 0xF1, len, 0x01, pid, ..., csum])
 *  2) Honda 2007 PCM bundled table requests ([0x25, 0x05, 0x71, tableId, sum8])
 * are permitted on the wire. Everything else (0x2E, 0x10, 0x11, 0x22, 0x27, 0x3E, VSA, etc.) is blocked.
 */
export function validateReadOnlyTxAllowlist(
  frameBytes: number[],
  allowWrites: boolean = ALLOW_KLINE_WRITES,
): TxAllowlistResult {
  const bytes = frameBytes.map((b) => b & 0xff);
  if (bytes.length === 0) {
    return { allowed: false, reason: 'Blocked: empty frame.' };
  }

  if (allowWrites) {
    return { allowed: true, reason: 'Writes explicitly enabled.' };
  }

  // 1. Honda 2007 PCM Table Request: 25 05 71 <tableId> <sum8>
  if (bytes.length === 5 && bytes[0] === 0x25 && bytes[1] === 0x05 && bytes[2] === 0x71) {
    const csum = validateHondaKLineChecksum(bytes);
    if (!csum.valid) {
      return {
        allowed: false,
        reason: `Blocked: Honda 25 05 71 request failed SUM8 checksum (expected 0x${formatByte(csum.expected)}).`,
      };
    }
    return {
      allowed: true,
      kind: 'honda-pcm-71',
      reason: `Allowlisted Honda PCM read table 71/${formatByte(bytes[3])}.`,
    };
  }

  // 2. SAE J1979 Mode 0x01 Current Data Read Request: [0x68, 0x6A, 0xF1, len>=2, 0x01, pid, ..., csum]
  if (bytes.length >= 7 && bytes.length <= KLINE_TIMING.MAX_FRAME_BYTES) {
    const header = bytes[0];
    const target = bytes[1];
    const source = bytes[2];
    const len = bytes[3];
    const sid = bytes[4];
    if (
      header === 0x68 &&
      target === 0x6a &&
      source === 0xf1 &&
      len >= 2 &&
      len <= 7 &&
      bytes.length === 4 + len + 1 &&
      sid === 0x01
    ) {
      const csum = validateChecksum(bytes);
      if (!csum.valid) {
        return {
          allowed: false,
          reason: `Blocked: Mode 0x01 request failed modulo-256 checksum (expected 0x${formatByte(csum.expected)}).`,
        };
      }
      return {
        allowed: true,
        kind: 'sae-mode01',
        reason: `Allowlisted SAE J1979 Mode 01 PID 0x${formatByte(bytes[5])}.`,
      };
    }
  }

  const primarySid = bytes.length >= 5 && (bytes[0] === 0x68 || bytes[0] === 0x80) ? bytes[4] : bytes[0];
  return {
    allowed: false,
    reason: `Read-Only Gate (ALLOW_KLINE_WRITES=false): blocked non-allowlisted TX (SID/Mode 0x${formatByte(primarySid)}, ${formatHexBytes(bytes)}). Only SAE Mode 01 and Honda 25 05 71 XX reads are permitted.`,
  };
}

export function createBlockedTxFrame(frameBytes: number[], reason: string): DecodedKLineFrame {
  const normalized = frameBytes.map((b) => b & 0xff);
  const now = Date.now();
  const parsed = parseKLineFrame(normalized, {
    timestampMs: now,
    direction: 'TX',
    protocolDialect: normalized[0] === 0x25 || normalized[0] === 0xfe || normalized[0] === 0xa0 || normalized[0] === 0x7d || normalized[0] === 0xad ? 'honda-hds' : 'iso9141',
  });
  return {
    ...parsed,
    status: 'error',
    errorReason: reason,
    service: {
      ...parsed.service,
      statusText: 'BLOCKED (Read-Only)',
    },
  };
}

/**
 * Determine if an incoming RX frame correlates to a pending TX request frame.
 */
export function matchesPendingRequest(reqBytes: number[], rxFrame: DecodedKLineFrame): boolean {
  if (rxFrame.direction !== 'RX') return false;

  // Honda 25 05 71 <tableId> -> matches Honda 0x00 reply
  if (reqBytes.length === 5 && reqBytes[0] === 0x25 && reqBytes[2] === 0x71) {
    return rxFrame.protocolDialect === 'honda-hds' && rxFrame.header === 0x00 && rxFrame.checksumValid;
  }

  // SAE Mode 0x01 <pid> -> matches 0x41 <pid> or 0x7F 0x01 <nrc>
  if (reqBytes.length >= 7 && reqBytes[4] === 0x01) {
    const reqPid = reqBytes[5] & 0xff;
    if (rxFrame.protocolDialect === 'honda-hds' || !rxFrame.checksumValid) {
      return false;
    }
    if (rxFrame.service.responseType === 'Negative' && rxFrame.service.serviceId === 0x01) {
      return true;
    }
    return (
      rxFrame.dataBytes.length >= 2 &&
      rxFrame.dataBytes[0] === 0x41 &&
      rxFrame.dataBytes[1] === reqPid
    );
  }

  return false;
}

function isValidIsoHeader(byte: number): boolean {
  return byte === 0x48 || byte === 0x68 || (byte >= 0x80 && byte <= 0x8f) || (byte >= 0xc0 && byte <= 0xcf);
}

function isValidHondaHeader(byte: number): boolean {
  return byte === 0x00 || byte === 0x25 || byte === 0xfe || byte === 0x7d || byte === 0xa0 || byte === 0xad;
}

/**
 * Single-wire K-Line RX reassembly & safety filter:
 *  - Strips exact Pin 7 half-duplex TX echo bytes before parsing
 *  - Enforces inter-byte timeout purge (resets incomplete garbage buffer)
 *  - Enforces max frame size bound & header resync (e.g., noise byte 250 cannot wedge parser)
 */
export class KLineSerialRxBuffer {
  private txEchoQueue: number[] = [];
  private rxAccumulator: number[] = [];
  private lastRxByteMs: number | null = null;
  public strippedEchoBytes = 0;

  recordTxBytes(bytes: number[]): void {
    for (let i = 0; i < bytes.length; i++) {
      this.txEchoQueue.push(bytes[i] & 0xff);
    }
  }

  clear(): void {
    this.txEchoQueue = [];
    this.rxAccumulator = [];
    this.lastRxByteMs = null;
  }

  getPendingEchoLength(): number {
    return this.txEchoQueue.length;
  }

  getAccumulatorLength(): number {
    return this.rxAccumulator.length;
  }

  checkInterByteTimeout(nowMs: number = Date.now()): DecodedKLineFrame | null {
    if (
      this.rxAccumulator.length > 0 &&
      this.lastRxByteMs !== null &&
      nowMs - this.lastRxByteMs > KLINE_TIMING.INTER_BYTE_TIMEOUT_MS
    ) {
      const stale = this.rxAccumulator.splice(0, this.rxAccumulator.length);
      this.lastRxByteMs = null;
      const base = parseKLineFrame(stale, { direction: 'RX', timestampMs: nowMs });
      return {
        ...base,
        status: 'error',
        errorReason: `Inter-byte timeout (${KLINE_TIMING.INTER_BYTE_TIMEOUT_MS} ms): purged ${stale.length} incomplete byte(s) [${formatHexBytes(stale)}].`,
        service: {
          ...base.service,
          serviceName: 'InterByteTimeoutReset',
          statusText: 'Buffer Reset',
        },
      };
    }
    return null;
  }

  ingest(
    chunk: Uint8Array | number[],
    options: {
      nowMs?: number;
      allowHondaHds?: boolean;
      pairedIndexHint?: number;
      pairedPcmTableId?: number;
    } = {},
  ): DecodedKLineFrame[] {
    const nowMs = options.nowMs ?? Date.now();
    const allowHondaHds = options.allowHondaHds ?? false;
    const out: DecodedKLineFrame[] = [];

    const timedOut = this.checkInterByteTimeout(nowMs);
    if (timedOut) {
      out.push(timedOut);
    }

    // 1. TX Echo Cancellation (only strip if no partial RX frame is mid-assembly)
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i] & 0xff;
      if (this.rxAccumulator.length === 0 && this.txEchoQueue.length > 0) {
        if (b === this.txEchoQueue[0]) {
          this.txEchoQueue.shift();
          this.strippedEchoBytes += 1;
          continue;
        } else {
          // Adapter already suppressed echo or bus collision occurred; stop echo stripping so RX isn't lost
          this.txEchoQueue = [];
        }
      }
      this.rxAccumulator.push(b);
      this.lastRxByteMs = nowMs;
    }

    // 2. Extract complete frames with header resync & max-length guard
    while (this.rxAccumulator.length > 0) {
      const first = this.rxAccumulator[0];

      // Honda SUM8 frame branch
      if (allowHondaHds && isValidHondaHeader(first)) {
        if (this.rxAccumulator.length < 4) break;
        const totalLen = this.rxAccumulator[1];
        if (totalLen < 4 || totalLen > KLINE_TIMING.MAX_FRAME_BYTES) {
          const dropped = this.rxAccumulator.shift()!;
          const base = parseKLineFrame([dropped], {
            timestampMs: nowMs,
            direction: 'RX',
            protocolDialect: 'honda-hds',
          });
          out.push({
            ...base,
            id: `noise-${nowMs}-${dropped}`,
            errorReason: `Resync: invalid Honda frame length ${totalLen} (max ${KLINE_TIMING.MAX_FRAME_BYTES}); discarded 0x${formatByte(dropped)}.`,
            service: {
              ...base.service,
              serviceName: 'CorruptLengthResync',
              parameters: `Length: ${totalLen}`,
              decodedValue: 'Discarded corrupt Honda header byte',
              statusText: 'Resync',
            },
          });
          continue;
        }
        if (this.rxAccumulator.length < totalLen) break;

        const hondaBytes = this.rxAccumulator.splice(0, totalLen);
        if (this.rxAccumulator.length === 0) this.lastRxByteMs = null;
        out.push(
          parseKLineFrame(hondaBytes, {
            timestampMs: nowMs,
            direction: 'RX',
            protocolDialect: 'honda-hds',
            pairedIndexHint: options.pairedIndexHint,
            pairedPcmTableId: options.pairedPcmTableId,
          }),
        );
        continue;
      }

      // ISO 9141-2 / KWP2000 header resync
      if (!isValidIsoHeader(first)) {
        const noise = this.rxAccumulator.shift()!;
        if (this.rxAccumulator.length === 0) this.lastRxByteMs = null;
        const truncated = parseKLineFrame([noise], { timestampMs: nowMs, direction: 'RX' });
        out.push({
          ...truncated,
          errorReason: `Header resync: discarded unexpected noise byte 0x${formatByte(noise)} (${noise}).`,
          service: {
            ...truncated.service,
            serviceName: 'NoiseByteResync',
            decodedValue: `Skipped stray byte 0x${formatByte(noise)}`,
          },
        });
        continue;
      }

      if (this.rxAccumulator.length < 4) break;
      const declaredLen = this.rxAccumulator[3];
      const expectedTotal = 4 + declaredLen + 1;

      if (declaredLen === 0 || expectedTotal > KLINE_TIMING.MAX_FRAME_BYTES) {
        const dropped = this.rxAccumulator.shift()!;
        if (this.rxAccumulator.length === 0) this.lastRxByteMs = null;
        const bad = parseKLineFrame([dropped], { timestampMs: nowMs, direction: 'RX' });
        out.push({
          ...bad,
          errorReason: `Max-length resync: declared payload length ${declaredLen} invalid (max frame ${KLINE_TIMING.MAX_FRAME_BYTES}B); discarded 0x${formatByte(dropped)}.`,
          service: {
            ...bad.service,
            serviceName: 'CorruptLengthResync',
            decodedValue: `Invalid length ${declaredLen}, resyncing`,
          },
        });
        continue;
      }

      if (this.rxAccumulator.length < expectedTotal) break;

      const frameBytes = this.rxAccumulator.splice(0, expectedTotal);
      if (this.rxAccumulator.length === 0) this.lastRxByteMs = null;
      out.push(parseKLineFrame(frameBytes, { timestampMs: nowMs, direction: 'RX' }));
    }

    return out;
  }
}

export interface FiveBaudIo {
  setBreak: (breakActive: boolean) => Promise<void>;
  writeBytes: (bytes: number[]) => Promise<void>;
  readExactBytes: (count: number, timeoutMs: number) => Promise<number[]>;
  delayMs: (ms: number) => Promise<void>;
  onStep?: (label: string, detail: string, status: 'info' | 'ok' | 'error', bytesHex?: string) => void;
}

export interface FiveBaudInitResult {
  ok: boolean;
  kw1?: number;
  kw2?: number;
  ackByte?: number;
  error?: string;
}

/**
 * ISO 9141-2 5-Baud (0x33) Initialization State Machine:
 *  1) Bit-bang 0x33 (start LOW + 8 LSB-first bits + stop HIGH, 200 ms/bit)
 *  2) Read 3 bytes: Sync (0x55), KW1, KW2 (fail closed if missing or Sync !== 0x55)
 *  3) Wait W4 = 25 ms, send ~KW2
 *  4) Read ~0x33 (0xCC) acknowledgement (ignoring single-wire ~KW2 echo if present); fail closed if !== 0xCC
 */
export async function runFiveBaudInitHandshake(io: FiveBaudIo): Promise<FiveBaudInitResult> {
  const bitMs = KLINE_TIMING.FIVE_BAUD_BIT_MS;
  const addr = KLINE_TIMING.INIT_ADDRESS_5BAUD;

  io.onStep?.('TX 5-Baud Address', 'Sending 0x33 at 5 bps (200 ms/bit, 2000 ms frame)', 'info', '33');
  await io.setBreak(true); // Start bit LOW
  await io.delayMs(bitMs);
  for (let bit = 0; bit < 8; bit++) {
    const isOne = ((addr >> bit) & 1) === 1;
    await io.setBreak(!isOne);
    await io.delayMs(bitMs);
  }
  await io.setBreak(false); // Stop bit HIGH
  await io.delayMs(bitMs);

  // Read [0x55, KW1, KW2]
  const syncAndKeys = await io.readExactBytes(3, 1000);
  if (syncAndKeys.length < 3) {
    const err = `5-baud init failed closed: expected 3 bytes [0x55, KW1, KW2], got ${syncAndKeys.length} (${formatHexBytes(syncAndKeys)}).`;
    io.onStep?.('Init Failed', err, 'error');
    return { ok: false, error: err };
  }

  const sync = syncAndKeys[0] & 0xff;
  const kw1 = syncAndKeys[1] & 0xff;
  const kw2 = syncAndKeys[2] & 0xff;

  if (sync !== KLINE_TIMING.SYNC_BYTE) {
    const err = `5-baud init failed closed: expected sync 0x55, got 0x${formatByte(sync)} (raw: ${formatHexBytes(syncAndKeys)}).`;
    io.onStep?.('Sync Error', err, 'error', formatHexBytes(syncAndKeys));
    return { ok: false, error: err };
  }

  io.onStep?.(
    'RX Sync & Key Bytes',
    `Sync 0x55 verified, KW1=0x${formatByte(kw1)}, KW2=0x${formatByte(kw2)}`,
    'ok',
    formatHexBytes([sync, kw1, kw2]),
  );

  // Wait W4 (25 ms) and echo ~KW2
  await io.delayMs(KLINE_TIMING.W4_DELAY_MS);
  const kw2Inv = (~kw2) & 0xff;
  io.onStep?.('TX ~KW2', `Echoing inverted KW2 (0x${formatByte(kw2Inv)}) after W4=${KLINE_TIMING.W4_DELAY_MS} ms`, 'info', formatByte(kw2Inv));
  await io.writeBytes([kw2Inv]);

  // Read ECU ~0x33 (0xCC), skipping Pin 7 single-wire echo of ~KW2 if echoed first
  const ackBuf = await io.readExactBytes(1, 500);
  if (ackBuf.length === 0) {
    const err = '5-baud init failed closed: timed out waiting for ECU ~0x33 (0xCC) confirmation.';
    io.onStep?.('Ack Timeout', err, 'error');
    return { ok: false, error: err };
  }

  let ackByte = ackBuf[0] & 0xff;
  if (ackByte === kw2Inv) {
    // Single-wire echo of ~KW2 consumed; read actual ECU 0xCC response
    const nextAck = await io.readExactBytes(1, 500);
    if (nextAck.length === 0) {
      const err = `5-baud init failed closed: saw ~KW2 echo (0x${formatByte(kw2Inv)}) but timed out waiting for ECU 0xCC.`;
      io.onStep?.('Ack Timeout', err, 'error');
      return { ok: false, error: err };
    }
    ackByte = nextAck[0] & 0xff;
  }

  if (ackByte !== KLINE_TIMING.INVERTED_INIT_ACK) {
    const err = `5-baud init failed closed: expected ~0x33 (0xCC), got 0x${formatByte(ackByte)}.`;
    io.onStep?.('Ack Error', err, 'error', formatByte(ackByte));
    return { ok: false, error: err };
  }

  io.onStep?.('RX 0xCC Confirmed', 'ECU confirmed ~0x33 (0xCC) — ISO 9141-2 link initialized', 'ok', 'CC');
  return { ok: true, kw1, kw2, ackByte };
}
