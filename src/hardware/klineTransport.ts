/**
 * Modular K-Line Hardware Transport Layer (Read-Only Hardened).
 * Supports:
 *  1. Real USB-to-Serial (FTDI/CH340/CP2102) via Web Serial API on OBD-II Pin 7 (10,400 baud).
 *  2. Virtual ECU Simulator for 5-baud 0x33 init, allowlisted SAE Mode 01 & Honda 25 05 71 XX reads,
 *     fault injection (checksum errors, 2s timeouts + max 2 retries, disconnects), and >=100 FPS bursts.
 */

import {
  buildHondaKLineFrame,
  HONDA_2007_PCM_TABLES,
} from '../protocol/hondaAccord2007';
import {
  ALLOW_KLINE_WRITES,
  KLINE_ADDRESSES,
  KLINE_SERVICES,
  KLINE_TIMING,
  KLineBaudRate,
} from '../protocol/klineConstants';
import {
  buildKLineFrame,
  createTimeoutFrame,
  DecodedKLineFrame,
  formatByte,
  parseKLineFrame,
  ProtocolDialect,
} from '../protocol/klineParser';
import {
  createBlockedTxFrame,
  KLineSerialRxBuffer,
  matchesPendingRequest,
  runFiveBaudInitHandshake,
  validateReadOnlyTxAllowlist,
} from './klineSafety';

export type TransportMode = 'simulator' | 'webserial';
export type VehicleProfile = 'generic-obd2' | 'honda-accord-2007';

export type ConnectionState =
  | 'disconnected'
  | 'initializing'
  | 'connected'
  | 'reconnecting'
  | 'error';

export interface InitStepEvent {
  id: string;
  timestampMs: number;
  label: string;
  detail: string;
  bytesHex?: string;
  status: 'info' | 'ok' | 'error';
}

export interface TransportCallbacks {
  onFrame: (frame: DecodedKLineFrame) => void;
  onStateChange: (state: ConnectionState, message: string) => void;
  onInitStep: (step: InitStepEvent) => void;
}

interface WebSerialPort {
  open(options: { baudRate: number; dataBits?: number; stopBits?: number; parity?: string }): Promise<void>;
  close(): Promise<void>;
  setSignals?(signals: { break?: boolean; dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  addEventListener?(type: string, listener: EventListener): void;
}

interface SerialApiLike {
  requestPort(): Promise<WebSerialPort>;
}

interface PendingReadRequest {
  id: string;
  frameBytes: number[];
  dialect: ProtocolDialect;
  txFrame: DecodedKLineFrame;
  retryCount: number;
  simulateTimeout: boolean;
  timerId: ReturnType<typeof setTimeout>;
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

export class KLineTransportManager {
  private mode: TransportMode = 'simulator';
  private vehicleProfile: VehicleProfile = 'honda-accord-2007';
  private baudRate: KLineBaudRate = 10400;
  private state: ConnectionState = 'disconnected';
  private initCancelled = false;
  private lastHondaA0Index: number | undefined = undefined;
  private lastHondaPcmTableId: number | undefined = undefined;

  // Real Web Serial handles & hardened RX frame extractor
  private serialPort: WebSerialPort | null = null;
  private serialReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private readonly rxBuffer = new KLineSerialRxBuffer();
  private preReadQueue: number[] = [];
  private preReadWaiter: (() => void) | null = null;
  private interByteWatchIntervalId: ReturnType<typeof setInterval> | null = null;

  // Request-correlated timeout + retry tracking (max 2 retries for read-only)
  private pendingRequests: PendingReadRequest[] = [];

  // Simulator timers & telemetry state
  private burstIntervalId: ReturnType<typeof setInterval> | null = null;
  private simRpm = 860;
  private simTempC = 88;
  private simSpeedKmh = 0;
  private burstTick = 0;

  constructor(private readonly callbacks: TransportCallbacks) {}

  getConnectionState(): ConnectionState {
    return this.state;
  }

  getMode(): TransportMode {
    return this.mode;
  }

  getVehicleProfile(): VehicleProfile {
    return this.vehicleProfile;
  }

  setVehicleProfile(profile: VehicleProfile): void {
    this.vehicleProfile = profile;
    if (profile === 'honda-accord-2007' && this.baudRate !== 10400) {
      void this.setBaudRate(10400);
    }
  }

  getBaudRate(): KLineBaudRate {
    return this.baudRate;
  }

  setMode(mode: TransportMode): void {
    if (this.state !== 'disconnected') {
      void this.disconnect();
    }
    this.mode = mode;
  }

  async setBaudRate(baud: KLineBaudRate): Promise<void> {
    if (this.vehicleProfile === 'honda-accord-2007' && baud !== 10400) {
      this.baudRate = 10400;
      return;
    }
    this.baudRate = baud;
    if (this.mode === 'webserial' && this.serialPort && this.state === 'connected') {
      await this.reopenWebSerialPort(this.baudRate);
    }
  }

  private setState(state: ConnectionState, message: string): void {
    this.state = state;
    this.callbacks.onStateChange(state, message);
  }

  private emitInitStep(label: string, detail: string, status: InitStepEvent['status'], bytesHex?: string): void {
    this.callbacks.onInitStep({
      id: `init-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestampMs: Date.now(),
      label,
      detail,
      bytesHex,
      status,
    });
  }

  /**
   * Perform ISO 9141-2 5-Baud Initialization sequence (0x33 -> 0x55 -> KW1/KW2 -> ~KW2 -> 0xCC).
   * Connect transmits NOTHING except the explicit user-initiated 5-baud 0x33 sequence.
   */
  async connectAndInitialize(_fastInit = false): Promise<void> {
    this.initCancelled = false;
    this.clearPendingRequests();
    this.rxBuffer.clear();
    this.lastHondaA0Index = undefined;
    this.lastHondaPcmTableId = undefined;

    if (this.vehicleProfile === 'honda-accord-2007') {
      this.baudRate = 10400;
    }

    if (this.mode === 'webserial') {
      await this.connectWebSerial();
      return;
    }

    await this.runSimulatedInit();
  }

  private async runSimulatedInit(): Promise<void> {
    this.setState(
      'initializing',
      `Running ISO 9141-2 5-baud wakeup (0x33 @ 10,400 bps)...`,
    );

    const result = await runFiveBaudInitHandshake({
      setBreak: async () => {},
      writeBytes: async () => {},
      readExactBytes: async (count) => {
        await this.delay(140);
        if (count === 3) return [0x55, 0x08, 0x08];
        return [0xcc];
      },
      delayMs: (ms) => this.delay(Math.min(ms, 180)), // Compressed step pacing for interactive UI
      onStep: (label, detail, status, bytesHex) => {
        if (!this.initCancelled) this.emitInitStep(label, detail, status, bytesHex);
      },
    });

    if (this.initCancelled) return;

    if (!result.ok) {
      this.setState('error', result.error ?? '5-baud init failed');
      return;
    }

    // No automatic post-init frames (FE/81) are sent on connect.
    this.setState(
      'connected',
      this.vehicleProfile === 'honda-accord-2007'
        ? 'Connected (Read-Only) · 2007 Accord Pin 7 (10,400 bps)'
        : `Connected (Read-Only) · ISO 9141-2 (${this.baudRate.toLocaleString()} bps)`,
    );
  }

  private async connectWebSerial(): Promise<void> {
    const serialApi = (navigator as unknown as { serial?: SerialApiLike }).serial;
    if (!serialApi) {
      this.setState('error', 'Web Serial API unavailable. Use Chrome/Edge over HTTPS or ECU Simulator.');
      return;
    }

    try {
      this.setState('initializing', 'Select USB-to-Serial K-Line adapter (OBD-II Pin 7)...');
      const port = await serialApi.requestPort();
      this.serialPort = port;

      port.addEventListener?.('disconnect', () => {
        void this.handleUnexpectedDisconnect();
      });

      const effectiveBaud: KLineBaudRate =
        this.vehicleProfile === 'honda-accord-2007' ? 10400 : this.baudRate;
      this.baudRate = effectiveBaud;

      await port.open({ baudRate: effectiveBaud, dataBits: 8, stopBits: 1, parity: 'none' });
      this.preReadQueue = [];
      this.startWebSerialReadLoop(port, true);

      const handshakeResult = await runFiveBaudInitHandshake({
        setBreak: async (breakActive) => {
          await port.setSignals?.({ break: breakActive });
        },
        writeBytes: async (bytes) => {
          if (!port.writable) throw new Error('Serial port is not writable.');
          const writer = port.writable.getWriter();
          try {
            await writer.write(new Uint8Array(bytes));
          } finally {
            writer.releaseLock();
          }
        },
        readExactBytes: (count, timeoutMs) => this.readHandshakeBytes(count, timeoutMs),
        delayMs: (ms) => this.delay(ms),
        onStep: (label, detail, status, bytesHex) => this.emitInitStep(label, detail, status, bytesHex),
      });

      if (!handshakeResult.ok) {
        await this.disconnect();
        this.setState('error', handshakeResult.error ?? '5-baud handshake failed');
        return;
      }

      this.startInterByteWatchdog();
      this.setState('connected', `Hardware Serial Connected · Read-Only (${effectiveBaud.toLocaleString()} bps)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize serial port';
      await this.disconnect();
      this.setState('error', msg);
      this.emitInitStep('Serial Error', msg, 'error');
    }
  }

  private async readHandshakeBytes(count: number, timeoutMs: number): Promise<number[]> {
    const deadline = Date.now() + timeoutMs;
    const collected: number[] = [];

    while (collected.length < count) {
      while (this.preReadQueue.length > 0 && collected.length < count) {
        collected.push(this.preReadQueue.shift()!);
      }
      if (collected.length >= count) break;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;

      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (this.preReadWaiter === wake) this.preReadWaiter = null;
          resolve();
        }, remaining);
        const wake = () => {
          clearTimeout(timer);
          resolve();
        };
        this.preReadWaiter = wake;
      });
    }
    return collected;
  }

  private async reopenWebSerialPort(baud: KLineBaudRate): Promise<void> {
    if (!this.serialPort) return;
    try {
      await this.serialReader?.cancel();
      await this.serialPort.close();
      await this.serialPort.open({ baudRate: baud, dataBits: 8, stopBits: 1, parity: 'none' });
      this.startWebSerialReadLoop(this.serialPort, false);
      this.setState('connected', `Hardware Serial Connected (${baud.toLocaleString()} bps)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Baud switch failed';
      this.setState('error', msg);
    }
  }

  private startWebSerialReadLoop(port: WebSerialPort, handshakePhase: boolean): void {
    if (!port.readable) return;
    const reader = port.readable.getReader();
    this.serialReader = reader;

    void (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.length > 0) {
            if (handshakePhase && this.state === 'initializing') {
              for (let i = 0; i < value.length; i++) {
                this.preReadQueue.push(value[i]);
              }
              this.preReadWaiter?.();
              this.preReadWaiter = null;
            } else {
              this.ingestSerialChunk(value);
            }
          }
        }
      } catch {
        if (this.state === 'connected') {
          await this.handleUnexpectedDisconnect();
        }
      } finally {
        reader.releaseLock();
      }
    })();
  }

  private startInterByteWatchdog(): void {
    this.stopInterByteWatchdog();
    this.interByteWatchIntervalId = setInterval(() => {
      const resetFrame = this.rxBuffer.checkInterByteTimeout(Date.now());
      if (resetFrame) {
        this.callbacks.onFrame(resetFrame);
      }
    }, 60);
  }

  private stopInterByteWatchdog(): void {
    if (this.interByteWatchIntervalId) {
      clearInterval(this.interByteWatchIntervalId);
      this.interByteWatchIntervalId = null;
    }
  }

  /**
   * Process incoming serial bytes through Pin 7 TX-echo cancellation, max-length resync,
   * and request-correlated timeout matching.
   */
  private ingestSerialChunk(chunk: Uint8Array): void {
    const decodedFrames = this.rxBuffer.ingest(chunk, {
      nowMs: Date.now(),
      allowHondaHds: this.vehicleProfile === 'honda-accord-2007',
      pairedIndexHint: this.lastHondaA0Index,
      pairedPcmTableId: this.lastHondaPcmTableId,
    });

    for (const frame of decodedFrames) {
      this.resolveMatchingPendingRequest(frame);
      this.callbacks.onFrame(frame);
    }
  }

  private resolveMatchingPendingRequest(rxFrame: DecodedKLineFrame): void {
    const idx = this.pendingRequests.findIndex((pending) =>
      matchesPendingRequest(pending.frameBytes, rxFrame),
    );
    if (idx !== -1) {
      const [matched] = this.pendingRequests.splice(idx, 1);
      clearTimeout(matched.timerId);
    }
  }

  private async handleUnexpectedDisconnect(): Promise<void> {
    this.stopBurstStream();
    this.stopInterByteWatchdog();
    this.clearPendingRequests();
    this.setState('reconnecting', 'USB-Serial link lost — attempting graceful recovery...');
    this.emitInitStep('Connection Lost', 'Serial adapter disconnected unexpectedly', 'error');
    await this.delay(900);
    if (this.mode === 'simulator' && this.state === 'reconnecting') {
      await this.runSimulatedInit();
    } else if (this.state === 'reconnecting') {
      this.setState('disconnected', 'Serial port disconnected. Reconnect adapter to resume.');
    }
  }

  async disconnect(): Promise<void> {
    this.initCancelled = true;
    this.stopBurstStream();
    this.stopInterByteWatchdog();
    this.clearPendingRequests();
    this.rxBuffer.clear();
    this.preReadQueue = [];
    this.preReadWaiter?.();
    this.preReadWaiter = null;

    if (this.serialReader) {
      try {
        await this.serialReader.cancel();
      } catch {
        // ignore cancel errors
      }
      this.serialReader = null;
    }

    if (this.serialPort) {
      try {
        await this.serialPort.close();
      } catch {
        // ignore close errors
      }
      this.serialPort = null;
    }

    this.setState('disconnected', 'Disconnected from OBD-II Pin 7');
  }

  /**
   * Transmit a K-Line frame subject to transport-level Read-Only Allowlist enforcement.
   * Only SAE J1979 Mode 01 and Honda 25 05 71 XX read requests may transmit while ALLOW_KLINE_WRITES = false.
   */
  async sendRawBytes(
    frameBytes: number[],
    options: { simulateTimeout?: boolean; protocolDialect?: ProtocolDialect } = {},
  ): Promise<void> {
    const allowCheck = validateReadOnlyTxAllowlist(frameBytes, ALLOW_KLINE_WRITES);
    if (!allowCheck.allowed) {
      this.callbacks.onFrame(createBlockedTxFrame(frameBytes, allowCheck.reason));
      throw new Error(allowCheck.reason);
    }

    if (this.state !== 'connected') {
      throw new Error('Cannot transmit: K-Line interface is not connected.');
    }

    const dialect: ProtocolDialect =
      allowCheck.kind === 'honda-pcm-71'
        ? 'honda-hds'
        : options.protocolDialect ?? 'iso9141';

    if (dialect === 'honda-hds' && frameBytes[0] === 0x25 && frameBytes[2] === 0x71) {
      this.lastHondaPcmTableId = frameBytes[3] & 0xff;
      this.lastHondaA0Index = undefined;
    } else if (dialect === 'honda-hds' && frameBytes[0] === 0xa0 && frameBytes.length >= 3) {
      this.lastHondaA0Index = frameBytes[2] & 0xff;
      this.lastHondaPcmTableId = undefined;
    }

    await this.transmitAttempt(frameBytes, dialect, 0, Boolean(options.simulateTimeout));
  }

  private async transmitAttempt(
    frameBytes: number[],
    dialect: ProtocolDialect,
    retryCount: number,
    simulateTimeout: boolean,
  ): Promise<void> {
    const txFrame = parseKLineFrame(frameBytes, {
      direction: 'TX',
      protocolDialect: dialect,
    });
    this.callbacks.onFrame(txFrame);

    const requestRecord: PendingReadRequest = {
      id: txFrame.id,
      frameBytes: frameBytes.slice(),
      dialect,
      txFrame,
      retryCount,
      simulateTimeout,
      timerId: setTimeout(() => {
        void this.handleRequestTimeout(requestRecord);
      }, KLINE_TIMING.RESPONSE_TIMEOUT_MS),
    };
    this.pendingRequests.push(requestRecord);

    if (this.mode === 'webserial') {
      if (!this.serialPort?.writable) {
        this.removePendingRequest(requestRecord.id);
        throw new Error('Serial port is not writable.');
      }
      this.rxBuffer.recordTxBytes(frameBytes);
      const writer = this.serialPort.writable.getWriter();
      try {
        await writer.write(new Uint8Array(frameBytes));
      } finally {
        writer.releaseLock();
      }
      return;
    }

    // Simulator mode
    if (simulateTimeout) {
      return;
    }

    const latencyMs = 26 + Math.floor(Math.random() * 18);
    await this.delay(latencyMs);
    if (this.state !== 'connected') return;

    const responseBytes =
      dialect === 'honda-hds'
        ? this.generateSimulatedHondaPcmResponse(frameBytes)
        : this.generateSimulatedSaeMode01Response(txFrame.dataBytes);

    if (responseBytes) {
      const rxFrame = parseKLineFrame(responseBytes, {
        direction: 'RX',
        latencyMs,
        protocolDialect: dialect,
        pairedPcmTableId: dialect === 'honda-hds' ? this.lastHondaPcmTableId : undefined,
      });
      if (matchesPendingRequest(frameBytes, rxFrame)) {
        this.removePendingRequest(requestRecord.id);
      }
      this.callbacks.onFrame(rxFrame);
    }
  }

  private async handleRequestTimeout(req: PendingReadRequest): Promise<void> {
    this.removePendingRequest(req.id);
    if (this.state !== 'connected') return;

    // Double-check allowlist before any retry (never auto-retry writes)
    const isAllowlistedRead = validateReadOnlyTxAllowlist(req.frameBytes, false).allowed;
    if (isAllowlistedRead && req.retryCount < KLINE_TIMING.MAX_READ_RETRIES) {
      const nextRetry = req.retryCount + 1;
      const retryNotice = createTimeoutFrame(req.txFrame, KLINE_TIMING.RESPONSE_TIMEOUT_MS);
      retryNotice.errorReason = `Timeout after ${KLINE_TIMING.RESPONSE_TIMEOUT_MS} ms — retrying (${nextRetry}/${KLINE_TIMING.MAX_READ_RETRIES})...`;
      retryNotice.service.decodedValue = `Retry ${nextRetry}/${KLINE_TIMING.MAX_READ_RETRIES} after 2000 ms timeout`;
      this.callbacks.onFrame(retryNotice);

      await this.transmitAttempt(req.frameBytes, req.dialect, nextRetry, req.simulateTimeout);
      return;
    }

    const exhausted = createTimeoutFrame(req.txFrame, KLINE_TIMING.RESPONSE_TIMEOUT_MS);
    exhausted.status = 'error';
    exhausted.errorReason = `Failed after ${req.retryCount} retries (max ${KLINE_TIMING.MAX_READ_RETRIES}): no ECU response for ${req.txFrame.service.serviceName}.`;
    exhausted.service.decodedValue = `Aborted after ${req.retryCount} retries (no ECU response)`;
    exhausted.service.statusText = 'Retry Exhausted';
    this.callbacks.onFrame(exhausted);
  }

  private removePendingRequest(id: string): void {
    const idx = this.pendingRequests.findIndex((r) => r.id === id);
    if (idx !== -1) {
      clearTimeout(this.pendingRequests[idx].timerId);
      this.pendingRequests.splice(idx, 1);
    }
  }

  /**
   * Synthetic simulator reply for Honda 25 05 71 XX tables.
   * Returned payload is unscaled placeholder bytes; parser shows raw hex + UNKNOWN scaling.
   */
  private generateSimulatedHondaPcmResponse(reqBytes: number[]): number[] | null {
    if (reqBytes.length !== 5 || reqBytes[0] !== 0x25 || reqBytes[2] !== 0x71) {
      return null;
    }
    const tableId = reqBytes[3] & 0xff;
    const tableDef = HONDA_2007_PCM_TABLES[tableId];
    const placeholderLen = Math.max(4, Math.min(16, tableDef ? tableDef.shortnames.length : 8));
    const syntheticPayload = Array.from({ length: placeholderLen }, (_, i) => ((tableId + i * 17) & 0xff));
    return buildHondaKLineFrame(0x00, syntheticPayload);
  }

  /**
   * Generate SAE J1979 Mode 01 positive response (0x41) for simulator testing.
   */
  private generateSimulatedSaeMode01Response(reqData: number[]): number[] | null {
    if (reqData.length < 2) return null;
    const sid = reqData[0] & 0xff;
    const pid = reqData[1] & 0xff;

    if (sid === KLINE_SERVICES.OBD_CURRENT_DATA) {
      if (pid === 0x00) {
        return buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x00, 0x98, 0x18, 0x00, 0x01]);
      }
      if (pid === 0x0c) {
        const raw = Math.round(this.simRpm * 4);
        return buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x0c, (raw >> 8) & 0xff, raw & 0xff]);
      }
      if (pid === 0x05) {
        return buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x05, this.simTempC + 40]);
      }
      if (pid === 0x0d) {
        return buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x0d, this.simSpeedKmh]);
      }
      return buildKLineFrame(0x48, 0x6b, 0x10, [0x7f, 0x01, 0x12]);
    }
    return buildKLineFrame(0x48, 0x6b, 0x10, [0x7f, sid, 0x11]);
  }

  injectChecksumError(): void {
    this.callbacks.onFrame(parseKLineFrame([0x48, 0x6b, 0x10, 0x02, 0x3e, 0x00, 0x36], { direction: 'RX' }));
  }

  injectTruncatedFrame(): void {
    this.callbacks.onFrame(parseKLineFrame([0x48, 0x6b, 0x10, 0x04], { direction: 'RX' }));
  }

  async injectTimeoutScenario(): Promise<void> {
    if (this.state !== 'connected') return;
    const req = buildKLineFrame(
      KLINE_ADDRESSES.HEADER_FUNCTIONAL_REQ,
      KLINE_ADDRESSES.TARGET_OBD_FUNCTIONAL,
      KLINE_ADDRESSES.SOURCE_TESTER,
      [0x01, 0x0c],
    );
    await this.sendRawBytes(req, { simulateTimeout: true });
  }

  async simulateConnectionLoss(): Promise<void> {
    if (this.state !== 'connected') return;
    await this.handleUnexpectedDisconnect();
  }

  startBurstStream(targetFps = 120): void {
    this.stopBurstStream();
    const framesPerTick = Math.max(1, Math.round(targetFps / 20));

    this.burstIntervalId = setInterval(() => {
      if (this.state !== 'connected') {
        this.stopBurstStream();
        return;
      }

      for (let i = 0; i < framesPerTick; i++) {
        this.burstTick += 1;
        this.simRpm = 850 + Math.round(Math.sin(this.burstTick * 0.08) * 1450 + 1450);
        this.simSpeedKmh = Math.max(0, Math.round(Math.sin(this.burstTick * 0.04) * 55 + 55));
        this.simTempC = 86 + (this.burstTick % 7);

        const mod = this.burstTick % 3;
        if (mod === 0) {
          const rawRpm = Math.round(this.simRpm * 4);
          const frame = buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x0c, (rawRpm >> 8) & 0xff, rawRpm & 0xff]);
          this.callbacks.onFrame(parseKLineFrame(frame, { direction: 'RX', latencyMs: 14 }));
        } else if (mod === 1) {
          const frame = buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x0d, this.simSpeedKmh]);
          this.callbacks.onFrame(parseKLineFrame(frame, { direction: 'RX', latencyMs: 12 }));
        } else {
          const frame = buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x05, this.simTempC + 40]);
          this.callbacks.onFrame(parseKLineFrame(frame, { direction: 'RX', latencyMs: 15 }));
        }
      }
    }, 50);
  }

  stopBurstStream(): void {
    if (this.burstIntervalId) {
      clearInterval(this.burstIntervalId);
      this.burstIntervalId = null;
    }
  }

  isBurstStreaming(): boolean {
    return this.burstIntervalId !== null;
  }

  private clearPendingRequests(): void {
    for (const req of this.pendingRequests) {
      clearTimeout(req.timerId);
    }
    this.pendingRequests = [];
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
