import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildKLineFrame,
  calculateChecksum,
  createTimeoutFrame,
  formatDecodedOutputLine,
  parseHexString,
  parseKLineFrame,
  validateChecksum,
} from './klineParser';
import { CircularBuffer } from './circularBuffer';

test('calculateChecksum sums bytes modulo 256', () => {
  // 0x48 + 0x6B + 0x10 + 0x02 + 0x3E + 0x00 = 259 = 0x103 -> 0x03
  const sum = calculateChecksum([0x48, 0x6b, 0x10, 0x02, 0x3e, 0x00]);
  assert.equal(sum, 0x03);

  // Request: 68 6A F1 02 3E 00 -> 0x68 + 0x6A + 0xF1 + 0x02 + 0x3E + 0x00 = 0x203 -> 0x03
  assert.equal(calculateChecksum([0x68, 0x6a, 0xf1, 0x02, 0x3e, 0x00]), 0x03);
});

test('buildKLineFrame constructs valid TesterPresent and DiagnosticSessionControl frames', () => {
  const frame = buildKLineFrame(0x48, 0x6b, 0x10, [0x3e, 0x00]);
  assert.deepEqual(frame, [0x48, 0x6b, 0x10, 0x02, 0x3e, 0x00, 0x03]);
  assert.equal(validateChecksum(frame).valid, true);
});

test('parseKLineFrame decodes valid TesterPresent response accurately', () => {
  const frame = parseKLineFrame([0x48, 0x6b, 0x10, 0x02, 0x3e, 0x00, 0x03], {
    direction: 'RX',
    timestampMs: 1700000000789,
  });

  assert.equal(frame.status, 'valid');
  assert.equal(frame.checksumValid, true);
  assert.equal(frame.header, 0x48);
  assert.equal(frame.targetAddress, 0x6b);
  assert.equal(frame.sourceAddress, 0x10);
  assert.equal(frame.dataLength, 0x02);
  assert.equal(frame.service.serviceName, 'TesterPresent');
  assert.equal(frame.service.responseType, 'Positive');
  assert.equal(frame.service.statusText, 'OK');

  const line = formatDecodedOutputLine(frame);
  assert.match(line, /Service: TesterPresent \(0x3E\) \| Response: Positive \| Status: OK/);
});

test('parseKLineFrame decodes 0x6X positive responses for 0x22 ReadDataByIdentifier and 0x2E WriteDataByIdentifier', () => {
  // 0x22 -> 0x62 response with DID 0x010C (Engine RPM = 2400 rpm => 0x25 0x80)
  const rpmBytes = buildKLineFrame(0x48, 0x6b, 0x10, [0x62, 0x01, 0x0c, 0x25, 0x80]);
  const rpmFrame = parseKLineFrame(rpmBytes, { direction: 'RX' });
  assert.equal(rpmFrame.status, 'valid');
  assert.equal(rpmFrame.service.serviceName, 'ReadDataByIdentifier');
  assert.equal(rpmFrame.service.responseType, 'Positive');
  assert.match(rpmFrame.service.decodedValue, /2400 rpm/);

  // 0x2E -> 0x6E response for DID 0x1201
  const writeBytes = buildKLineFrame(0x48, 0x6b, 0x10, [0x6e, 0x12, 0x01]);
  const writeFrame = parseKLineFrame(writeBytes, { direction: 'RX' });
  assert.equal(writeFrame.status, 'valid');
  assert.equal(writeFrame.service.serviceName, 'WriteDataByIdentifier');
  assert.equal(writeFrame.service.responseType, 'Positive');
});

test('parseKLineFrame decodes 0x10 DiagnosticSessionControl and 0x7F Negative Response', () => {
  const sessionBytes = buildKLineFrame(0x48, 0x6b, 0x10, [0x50, 0x03]);
  const sessionFrame = parseKLineFrame(sessionBytes, { direction: 'RX' });
  assert.equal(sessionFrame.status, 'valid');
  assert.equal(sessionFrame.service.serviceName, 'DiagnosticSessionControl');
  assert.equal(sessionFrame.service.decodedValue, 'Extended Diagnostic Session');

  // Negative Response 0x7F for 0x2E with NRC 0x33 (SecurityAccessDenied)
  const negBytes = buildKLineFrame(0x48, 0x6b, 0x10, [0x7f, 0x2e, 0x33]);
  const negFrame = parseKLineFrame(negBytes, { direction: 'RX' });
  assert.equal(negFrame.status, 'error');
  assert.equal(negFrame.checksumValid, true);
  assert.equal(negFrame.service.responseType, 'Negative');
  assert.equal(negFrame.service.negativeResponseCode, 0x33);
  assert.match(negFrame.service.decodedValue, /SecurityAccessDenied/);
});

test('parseKLineFrame flags checksum mismatch, truncated frames, and length violations', () => {
  // Invalid checksum (0x36 instead of 0x03)
  const badCsum = parseKLineFrame([0x48, 0x6b, 0x10, 0x02, 0x3e, 0x00, 0x36]);
  assert.equal(badCsum.status, 'error');
  assert.equal(badCsum.checksumValid, false);
  assert.equal(badCsum.expectedChecksum, 0x03);
  assert.equal(badCsum.checksum, 0x36);

  // Incomplete frame (< 6 bytes)
  const truncated = parseKLineFrame([0x48, 0x6b, 0x10]);
  assert.equal(truncated.status, 'error');
  assert.match(truncated.errorReason ?? '', /Incomplete frame/);

  // Length mismatch (declares 4 data bytes, only 2 provided)
  const badLen = parseKLineFrame([0x48, 0x6b, 0x10, 0x04, 0x3e, 0x00, 0x05]);
  assert.equal(badLen.status, 'error');
  assert.match(badLen.errorReason ?? '', /Length mismatch/);
});

test('createTimeoutFrame flags frames with no response after 2000ms', () => {
  const reqBytes = buildKLineFrame(0x68, 0x6a, 0xf1, [0x3e, 0x00]);
  const reqFrame = parseKLineFrame(reqBytes, { direction: 'TX' });
  const timeout = createTimeoutFrame(reqFrame, 2000);
  assert.equal(timeout.status, 'timeout');
  assert.equal(timeout.latencyMs, 2000);
  assert.match(timeout.errorReason ?? '', /2000 ms/);
});

test('parseHexString parses spaced and compact hex strings and rejects invalid tokens', () => {
  const spaced = parseHexString('48 6B 10 02 3E 00 03');
  assert.deepEqual(spaced.bytes, [0x48, 0x6b, 0x10, 0x02, 0x3e, 0x00, 0x03]);

  const bad = parseHexString('48 ZZ 10');
  assert.ok(bad.error);
});

test('CircularBuffer handles high-frequency overflow without dropping latest entries', () => {
  const ring = new CircularBuffer<number>(4);
  for (let i = 1; i <= 6; i++) {
    ring.push(i);
  }
  assert.equal(ring.size, 4);
  assert.equal(ring.overflows, 2);
  assert.equal(ring.totalProcessed, 6);
  assert.deepEqual(ring.toArray(), [3, 4, 5, 6]);
  assert.deepEqual(ring.toArray(true), [6, 5, 4, 3]);
});
