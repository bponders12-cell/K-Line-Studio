import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKLineFrame, parseHexString, parseKLineFrame } from './klineParser';
import {
  ACCORD_2007_CAN_PRESETS,
  buildAccordCanFrame,
  buildHondaKLineFrame,
  calculateHondaKLineChecksum,
  calculateNibbleSumChecksum,
  decodeAccordCanFrame,
  parseHondaKLineFrame,
  validateHondaKLineChecksum,
  validateNibbleSumChecksum,
} from './hondaAccord2007';

test('Honda OEM K-Line SUM8 checksum calculates two-complement sum == 0 mod 256', () => {
  // FE 04 91 6D -> 0xFE + 0x04 + 0x91 + 0x6D = 0x200 -> 0 mod 256
  assert.equal(calculateHondaKLineChecksum([0xfe, 0x04, 0x91]), 0x6d);
  assert.equal(validateHondaKLineChecksum([0xfe, 0x04, 0x91, 0x6d]).valid, true);

  // AD 04 F1 5E (StopComm)
  assert.deepEqual(buildHondaKLineFrame(0xad, [0xf1]), [0xad, 0x04, 0xf1, 0x5e]);

  // A0 05 AD 01 AD (VSA Ignition Voltage)
  assert.deepEqual(buildHondaKLineFrame(0xa0, [0xad, 0x01]), [0xa0, 0x05, 0xad, 0x01, 0xad]);
});

test('parseHondaKLineFrame decodes WakeUp, ReadData 0xA0, Reply 0x00, and catches bad checksums', () => {
  const wake = parseHondaKLineFrame([0xfe, 0x04, 0x91, 0x6d]);
  assert.equal(wake.valid, true);
  assert.match(wake.serviceName, /WakeUp/);

  const reqVig = parseHondaKLineFrame([0xa0, 0x05, 0xad, 0x01, 0xad]);
  assert.equal(reqVig.valid, true);
  assert.match(reqVig.decodedSummary, /VIG/);

  // Reply 00 04 B0 4C -> raw 0xB0 (176) * 0.078125 = 13.75 V
  const repVig = parseHondaKLineFrame([0x00, 0x04, 0xb0, 0x4c], 0xad);
  assert.equal(repVig.valid, true);
  assert.match(repVig.decodedSummary, /13\.75 V/);

  // Corrupt checksum
  const bad = parseHondaKLineFrame([0xfe, 0x04, 0x91, 0x6e]);
  assert.equal(bad.valid, false);
  assert.equal(bad.checksumValid, false);
});

test('2007 Accord F-CAN nibble-sum checksum validates 0x12C and excludes 0x1F4', () => {
  // Synthetic 0x12C example from accord-can-research: 80 5A 00 00 0B B8 10 CE
  const frame12C = [0x80, 0x5a, 0x00, 0x00, 0x0b, 0xb8, 0x10, 0xce];
  assert.equal(calculateNibbleSumChecksum(frame12C.slice(0, 7), 0xc0), 0x0e);
  assert.equal(validateNibbleSumChecksum(frame12C).valid, true);

  const decoded = decodeAccordCanFrame(0x12c, frame12C);
  assert.equal(decoded.checksumValid, true);
  assert.equal(decoded.rollingCounter, 3);
  const rpm = decoded.signals.find((s) => s.name === 'EngineRPM');
  const coolant = decoded.signals.find((s) => s.name === 'CoolantTemperature');
  const mil = decoded.signals.find((s) => s.name === 'MILStatus');
  assert.equal(rpm?.value, '3000'); // Big-endian B4:B5 without /4
  assert.equal(coolant?.value, '88'); // 0x80 (128) - 40 = 88 °C
  assert.equal(mil?.value, 'MIL ON');

  // Corrupt checksum on 0x12C
  const bad12C = decodeAccordCanFrame(0x12c, [0x80, 0x5a, 0x00, 0x00, 0x0b, 0xb8, 0x10, 0xcf]);
  assert.equal(bad12C.checksumValid, false);

  // 0x1F4 does NOT apply nibble-sum checksum rule
  const frame1F4 = buildAccordCanFrame(0x1f4, [0x20, 0x3f, 0x00, 0x03, 0x82, 0x29, 0x00], 1);
  const decoded1F4 = decodeAccordCanFrame(0x1f4, frame1F4);
  assert.equal(decoded1F4.checksumApplicable, false);
  assert.equal(decoded1F4.checksumValid, true);
});

test('decodeAccordCanFrame decodes 0x0C8 speed, 0x0D4 parking brake (0x04), 0x0A6 raw B3, 0x188, 0x20C, and 0x405', () => {
  const f0A6 = buildAccordCanFrame(0x0a6, [0x02, 0x00, 0x10, 0x7f, 0x12, 0x00, 0x00], 0);
  const d0A6 = decodeAccordCanFrame(0x0a6, f0A6);
  assert.equal(d0A6.checksumValid, true);
  assert.equal(d0A6.signals.find((s) => s.name === 'ThrottleFeedbackB3')?.value, '127 (raw)');
  assert.equal(d0A6.signals.find((s) => s.name === 'FuelCutStatus')?.value, 'Active (DFCO)');

  // 0x0D4 ParkingBrake is bit 0x04 (NOT 0x08)
  const f0D4Set = buildAccordCanFrame(0x0d4, [0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 0);
  const d0D4Set = decodeAccordCanFrame(0x0d4, f0D4Set);
  assert.equal(d0D4Set.signals.find((s) => s.name === 'ParkingBrake')?.value, 'Set');

  const f0D4Bit08 = buildAccordCanFrame(0x0d4, [0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], 0);
  const d0D4Bit08 = decodeAccordCanFrame(0x0d4, f0D4Bit08);
  assert.equal(d0D4Bit08.signals.find((s) => s.name === 'ParkingBrake')?.value, 'Released');

  const f0C8 = buildAccordCanFrame(0x0c8, [0x1c, 0x52, 0x00, 0x00, 0x1d, 0x10, 0x42], 1);
  const d0C8 = decodeAccordCanFrame(0x0c8, f0C8);
  assert.equal(d0C8.checksumValid, true);
  assert.equal(d0C8.signals.find((s) => s.name === 'SpeedA')?.value, '72.50');

  const f188 = buildAccordCanFrame(0x188, [0x04, 0x04, 0x80, 0x08, 0x00, 0x00, 0x00], 2);
  const d188 = decodeAccordCanFrame(0x188, f188);
  assert.equal(d188.signals.find((s) => s.name === 'SelectorCode')?.value, 'D');
  assert.equal(d188.signals.find((s) => s.name === 'ReportedGear')?.value, '4th');

  const f20C = buildAccordCanFrame(0x20c, [0x02, 0x46, 0x00, 0x00, 0x09, 0x60, 0x00], 2);
  const d20C = decodeAccordCanFrame(0x20c, f20C);
  assert.equal(d20C.signals.find((s) => s.name === 'OilLifePercent')?.value, '70');

  const f405 = buildAccordCanFrame(0x405, [0x00, 0x00, 0x04, 0x00, 0x20, 0x00, 0x00], 1);
  const d405 = decodeAccordCanFrame(0x405, f405);
  assert.match(d405.signals.find((s) => s.name === 'Doors')?.value ?? '', /FL:Open/);
  assert.equal(d405.signals.find((s) => s.name === 'DriverBeltUnbuckledStatus')?.value, 'Unbuckled');

  for (const preset of ACCORD_2007_CAN_PRESETS) {
    const parsed = parseHexString(preset.payloadHex);
    assert.equal(parsed.error, undefined);
    const decoded = decodeAccordCanFrame(parseInt(preset.canIdHex, 16), parsed.bytes);
    assert.equal(decoded.checksumValid, true, `Preset ${preset.label} checksum should be valid`);
  }
});

test('parseKLineFrame decodes Honda 25 05 71 17 4E PCM table request & 0x00 reply with UNKNOWN scaling', () => {
  const req7117 = buildHondaKLineFrame(0x25, [0x71, 0x17]);
  assert.deepEqual(req7117, [0x25, 0x05, 0x71, 0x17, 0x4e]);

  const parsedReq = parseKLineFrame(req7117, { direction: 'TX', protocolDialect: 'honda-hds' });
  assert.equal(parsedReq.status, 'valid');
  assert.equal(parsedReq.checksumValid, true);
  assert.match(parsedReq.service.serviceName, /Table 71\/17/);

  // Reply 0x00 shows raw payload bytes and explicitly marks scaling UNKNOWN
  const repBytes = buildHondaKLineFrame(0x00, [0x11, 0x22, 0x33, 0x44]);
  const parsedRep = parseKLineFrame(repBytes, {
    direction: 'RX',
    protocolDialect: 'honda-hds',
    pairedPcmTableId: 0x17,
  });
  assert.equal(parsedRep.status, 'valid');
  assert.match(parsedRep.service.decodedValue, /Raw Payload \(4B\): 11 22 33 44/);
  assert.match(parsedRep.service.decodedValue, /Scaling: UNKNOWN/);

  // VSA (ABSNK12) still decodes separately when pairedIndexHint is explicitly provided
  const hondaVigReply = parseKLineFrame([0x00, 0x04, 0xb0, 0x4c], {
    direction: 'RX',
    protocolDialect: 'honda-hds',
    pairedIndexHint: 0xad,
  });
  assert.equal(hondaVigReply.status, 'valid');
  assert.equal(hondaVigReply.checksumValid, true);
  assert.match(hondaVigReply.service.decodedValue, /13\.75 V/);
});
