import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KLineSerialRxBuffer,
  matchesPendingRequest,
  runFiveBaudInitHandshake,
  validateReadOnlyTxAllowlist,
} from './klineSafety';
import { KLineTransportManager } from './klineTransport';
import { ALLOW_KLINE_WRITES, KLINE_TIMING } from '../protocol/klineConstants';
import { buildKLineFrame, DecodedKLineFrame, parseKLineFrame } from '../protocol/klineParser';
import { buildHondaKLineFrame, calculateHondaKLineChecksum } from '../protocol/hondaAccord2007';

test('ALLOW_KLINE_WRITES is false by default and allowlist blocks 0x2E/0x10/0x11/arbitrary while allowing Mode 01 & 25 05 71 XX', () => {
  assert.equal(ALLOW_KLINE_WRITES, false);

  // Allowed: SAE J1979 Mode 01 PID 0x0C
  const mode01Rpm = buildKLineFrame(0x68, 0x6a, 0xf1, [0x01, 0x0c]);
  assert.equal(validateReadOnlyTxAllowlist(mode01Rpm).allowed, true);

  // Allowed: Honda PCM 25 05 71 17 4E
  const hondaTable17 = buildHondaKLineFrame(0x25, [0x71, 0x17]);
  assert.deepEqual(hondaTable17, [0x25, 0x05, 0x71, 0x17, 0x4e]);
  assert.equal(calculateHondaKLineChecksum([0x25, 0x05, 0x71, 0x17]), 0x4e);
  assert.equal(validateReadOnlyTxAllowlist(hondaTable17).allowed, true);

  // Blocked: bad SUM8 on Honda 25 05 71
  assert.equal(validateReadOnlyTxAllowlist([0x25, 0x05, 0x71, 0x17, 0x4f]).allowed, false);

  // Blocked: 0x2E WriteDataByIdentifier
  const write2E = buildKLineFrame(0x68, 0x6a, 0xf1, [0x2e, 0x26, 0x12, 0x01]);
  assert.equal(validateReadOnlyTxAllowlist(write2E).allowed, false);

  // Blocked: 0x10 DiagnosticSessionControl
  const session10 = buildKLineFrame(0x68, 0x6a, 0xf1, [0x10, 0x03]);
  assert.equal(validateReadOnlyTxAllowlist(session10).allowed, false);

  // Blocked: 0x11 ECUReset
  const reset11 = buildKLineFrame(0x68, 0x6a, 0xf1, [0x11, 0x01]);
  assert.equal(validateReadOnlyTxAllowlist(reset11).allowed, false);

  // Blocked: 0x22, 0x3E, VSA 0xFE, arbitrary bytes
  assert.equal(validateReadOnlyTxAllowlist(buildKLineFrame(0x68, 0x6a, 0xf1, [0x22, 0x01, 0x0c])).allowed, false);
  assert.equal(validateReadOnlyTxAllowlist(buildKLineFrame(0x68, 0x6a, 0xf1, [0x3e, 0x00])).allowed, false);
  assert.equal(validateReadOnlyTxAllowlist([0xfe, 0x04, 0x91, 0x6d]).allowed, false);
  assert.equal(validateReadOnlyTxAllowlist([0xde, 0xad, 0xbe, 0xef]).allowed, false);
});

test('KLineTransportManager.sendRawBytes enforces transport allowlist and emits BLOCKED frame without TX', async () => {
  const frames: DecodedKLineFrame[] = [];
  const transport = new KLineTransportManager({
    onFrame: (f) => frames.push(f),
    onStateChange: () => {},
    onInitStep: () => {},
  });

  // Connect simulator (wait compressed init)
  await transport.connectAndInitialize();
  assert.equal(transport.getConnectionState(), 'connected');
  assert.equal(transport.getBaudRate(), 10400);

  // Attempt 0x2E write while connected -> must reject AND log BLOCKED error frame
  const blocked2E = buildKLineFrame(0x68, 0x6a, 0xf1, [0x2e, 0xf1, 0x90, 0x41]);
  await assert.rejects(
    () => transport.sendRawBytes(blocked2E),
    /Read-Only Gate/,
  );
  assert.equal(frames.length, 1);
  assert.equal(frames[0].status, 'error');
  assert.equal(frames[0].service.statusText, 'BLOCKED (Read-Only)');

  await transport.disconnect();
});

test('KLineSerialRxBuffer strips single-wire Pin 7 TX echo bytes before parsing ECU reply', () => {
  const rxBuffer = new KLineSerialRxBuffer();
  const txBytes = buildKLineFrame(0x68, 0x6a, 0xf1, [0x01, 0x0c]); // 7 bytes
  const ecuReply = buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x0c, 0x25, 0x80]); // 9 bytes (RPM = 2400)

  rxBuffer.recordTxBytes(txBytes);

  // Split TX echo across 2 chunks, followed immediately by ECU reply
  const out1 = rxBuffer.ingest(txBytes.slice(0, 4), { nowMs: 1000 });
  assert.equal(out1.length, 0);
  assert.equal(rxBuffer.getPendingEchoLength(), 3);

  const out2 = rxBuffer.ingest([...txBytes.slice(4), ...ecuReply], { nowMs: 1010 });
  assert.equal(rxBuffer.strippedEchoBytes, txBytes.length);
  assert.equal(rxBuffer.getPendingEchoLength(), 0);
  assert.equal(out2.length, 1);
  assert.equal(out2[0].status, 'valid');
  assert.match(out2[0].service.decodedValue, /2400 rpm/);
});

test('KLineSerialRxBuffer recovers cleanly from stray noise byte 250, corrupt length 250, and inter-byte timeout', () => {
  const rxBuffer = new KLineSerialRxBuffer();
  const validReply = buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x0d, 0x40]); // Speed 64 km/h

  // 1. Noise byte 250 (0xFA) followed by valid frame
  const outNoise = rxBuffer.ingest([250, ...validReply], { nowMs: 1000 });
  const valid1 = outNoise.find((f) => f.status === 'valid');
  assert.ok(valid1, 'Should recover valid frame after noise byte 250');
  assert.match(valid1!.service.decodedValue, /64 km\/h/);

  // 2. Corrupt length byte 250 in broken ISO header [0x48, 0x6B, 0x10, 250] followed by valid frame
  const outBadLen = rxBuffer.ingest([0x48, 0x6b, 0x10, 250, ...validReply], { nowMs: 1020 });
  const valid2 = outBadLen.find((f) => f.status === 'valid');
  assert.ok(valid2, 'Parser must not wedge on length=250 (> MAX_FRAME_BYTES=64)');
  assert.match(valid2!.service.decodedValue, /64 km\/h/);
  assert.equal(rxBuffer.getAccumulatorLength(), 0);

  // 3. Partial bytes followed by > 150ms inter-byte timeout reset
  const partialOut = rxBuffer.ingest([0x48, 0x6b, 0x10], { nowMs: 2000 });
  assert.equal(partialOut.length, 0);
  assert.equal(rxBuffer.getAccumulatorLength(), 3);

  const afterTimeout = rxBuffer.ingest(validReply, {
    nowMs: 2000 + KLINE_TIMING.INTER_BYTE_TIMEOUT_MS + 20,
  });
  const resetErr = afterTimeout.find((f) => f.service.serviceName === 'InterByteTimeoutReset');
  const recovered = afterTimeout.find((f) => f.status === 'valid');
  assert.ok(resetErr, 'Should emit InterByteTimeoutReset on stale partial buffer');
  assert.ok(recovered, 'Should decode next valid frame cleanly after buffer purge');
});

test('matchesPendingRequest correlates RX responses strictly to their TX request', () => {
  const reqRpm = buildKLineFrame(0x68, 0x6a, 0xf1, [0x01, 0x0c]);
  const reqTemp = buildKLineFrame(0x68, 0x6a, 0xf1, [0x01, 0x05]);
  const repRpm = parseKLineFrame(buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x0c, 0x1f, 0x40]), { direction: 'RX' });
  const repTemp = parseKLineFrame(buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x05, 0x80]), { direction: 'RX' });

  assert.equal(matchesPendingRequest(reqRpm, repRpm), true);
  assert.equal(matchesPendingRequest(reqRpm, repTemp), false);
  assert.equal(matchesPendingRequest(reqTemp, repTemp), true);

  const reqHonda17 = buildHondaKLineFrame(0x25, [0x71, 0x17]);
  const repHonda = parseKLineFrame(buildHondaKLineFrame(0x00, [0xaa, 0xbb, 0xcc]), {
    direction: 'RX',
    protocolDialect: 'honda-hds',
    pairedPcmTableId: 0x17,
  });
  assert.equal(matchesPendingRequest(reqHonda17, repHonda), true);
  assert.equal(matchesPendingRequest(reqRpm, repHonda), false);
});

test('runFiveBaudInitHandshake verifies 0x55, W4=25ms, ~KW2, and ~0x33 (0xCC), failing closed on mismatch', async () => {
  const written: number[] = [];
  const delays: number[] = [];
  const breaks: boolean[] = [];

  // Success case including Pin 7 single-wire echo of ~KW2 (0xF7) before ECU 0xCC
  const okQueue = [0x55, 0x08, 0x08, 0xf7, 0xcc];
  const okRes = await runFiveBaudInitHandshake({
    setBreak: async (b) => { breaks.push(b); },
    writeBytes: async (bytes) => { written.push(...bytes); },
    readExactBytes: async (count) => okQueue.splice(0, count),
    delayMs: async (ms) => { delays.push(ms); },
  });

  assert.equal(okRes.ok, true);
  assert.equal(okRes.kw1, 0x08);
  assert.equal(okRes.kw2, 0x08);
  assert.equal(okRes.ackByte, 0xcc);
  assert.deepEqual(written, [0xf7]); // ~0x08 = 0xF7
  assert.ok(delays.includes(25)); // W4 = 25 ms
  assert.equal(breaks[0], true); // Start bit LOW
  assert.equal(breaks[breaks.length - 1], false); // Stop bit HIGH

  // Fail closed: wrong sync byte 0x54
  const badSync = [0x54, 0x08, 0x08];
  const failSync = await runFiveBaudInitHandshake({
    setBreak: async () => {},
    writeBytes: async () => {},
    readExactBytes: async (count) => badSync.splice(0, count),
    delayMs: async () => {},
  });
  assert.equal(failSync.ok, false);
  assert.match(failSync.error ?? '', /expected sync 0x55/);

  // Fail closed: wrong ~0x33 acknowledgement (0xCD instead of 0xCC)
  const badAck = [0x55, 0x08, 0x08, 0xcd];
  const failAck = await runFiveBaudInitHandshake({
    setBreak: async () => {},
    writeBytes: async () => {},
    readExactBytes: async (count) => badAck.splice(0, count),
    delayMs: async () => {},
  });
  assert.equal(failAck.ok, false);
  assert.match(failAck.error ?? '', /expected ~0x33 \(0xCC\), got 0xCD/);
});

test('KLineTransportManager caps read timeouts at MAX_READ_RETRIES (2) and unrelated packets do not cancel timeout', async (t) => {
  const frames: DecodedKLineFrame[] = [];
  const transport = new KLineTransportManager({
    onFrame: (f) => frames.push(f),
    onStateChange: () => {},
    onInitStep: () => {},
  });

  await transport.connectAndInitialize();
  assert.equal(transport.getConnectionState(), 'connected');

  const flushMicrotasks = () => new Promise<void>((resolve) => setImmediate(resolve));
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const reqRpm = buildKLineFrame(0x68, 0x6a, 0xf1, [0x01, 0x0c]);
  await transport.sendRawBytes(reqRpm, { simulateTimeout: true });

  // Inject an unrelated Mode 01 PID 0x05 Coolant reply while PID 0x0C is pending;
  // it must NOT cancel the pending PID 0x0C timeout.
  const unrelatedTemp = buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x05, 0x80]);
  (transport as unknown as { ingestSerialChunk: (c: Uint8Array) => void }).ingestSerialChunk(
    new Uint8Array(unrelatedTemp),
  );

  // Advance through 3 full 2000ms windows (attempt 0 + retry 1 + retry 2)
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(2005);
    await flushMicrotasks();
  }

  const txFrames = frames.filter((f) => f.direction === 'TX');
  const retryNotices = frames.filter((f) => f.status === 'timeout');
  const exhausted = frames.filter((f) => f.service.statusText === 'Retry Exhausted');

  assert.equal(txFrames.length, 3); // initial + max 2 retries
  assert.equal(retryNotices.length, 2);
  assert.equal(exhausted.length, 1);

  t.mock.timers.reset();
  await transport.disconnect();
});
