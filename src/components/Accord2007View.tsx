import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Gauge,
  Lock,
  Radio,
  Send,
} from 'lucide-react';
import {
  ACCORD_2007_CAN_MESSAGES,
  ACCORD_2007_CAN_PRESETS,
  buildAccordCanFrame,
  DecodedAccordCanFrame,
  decodeAccordCanFrame,
  HONDA_2007_PCM_TABLES,
  HONDA_KLINE_COMMANDS,
} from '../protocol/hondaAccord2007';
import { parseHexString } from '../protocol/klineParser';

interface Accord2007ViewProps {
  isConnected: boolean;
  onSendHondaPcmTable: (tableId: number) => Promise<void>;
}

type AccordSubTab = 'pcm' | 'vsa' | 'fcan';

function buildDriveCycleCanSnapshot(tick: number): Record<number, DecodedAccordCanFrame> {
  const now = Date.now();
  const phase = tick * 0.14;
  const speedKmh = Math.max(0, Math.round(52 + Math.sin(phase) * 34));
  const rpm = Math.round(900 + speedKmh * 28 + Math.abs(Math.cos(phase * 1.3)) * 550);
  const coolantRaw = 88 + 40; // 88 °C
  const iatRaw = 31 + 40; // 31 °C
  const throttleRaw = Math.min(208, Math.max(12, Math.round(14 + speedKmh * 1.4)));
  const gear = speedKmh < 12 ? 1 : speedKmh < 30 ? 2 : speedKmh < 52 ? 3 : speedKmh < 74 ? 4 : 5;
  const cnt = tick % 4;

  const frames: DecodedAccordCanFrame[] = [
    decodeAccordCanFrame(0x0a6, buildAccordCanFrame(0x0a6, [0x00, 0x00, throttleRaw - 2, throttleRaw, throttleRaw, 0x00, 0x00], cnt), now),
    decodeAccordCanFrame(
      0x0c8,
      buildAccordCanFrame(
        0x0c8,
        [
          ((speedKmh * 100) >> 8) & 0xff,
          (speedKmh * 100) & 0xff,
          0x00,
          0x00,
          ((speedKmh * 100) >> 8) & 0xff,
          (speedKmh * 100) & 0xff,
          (tick * 3) & 0xff,
        ],
        cnt,
      ),
      now,
    ),
    decodeAccordCanFrame(0x0d4, buildAccordCanFrame(0x0d4, [0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], cnt), now),
    decodeAccordCanFrame(
      0x12c,
      buildAccordCanFrame(0x12c, [coolantRaw, iatRaw, 0x00, 0x00, (rpm >> 8) & 0xff, rpm & 0xff, 0x08], cnt),
      now,
    ),
    decodeAccordCanFrame(0x188, buildAccordCanFrame(0x188, [gear, gear, 0x80, 0x08, 0x00, 0x00, 0x00], cnt), now),
    decodeAccordCanFrame(0x1f4, buildAccordCanFrame(0x1f4, [0x08, 0x3f, 0x00, 0x03, 0x82, (0x29 + Math.floor(tick / 10)) & 0xff, 0x00], cnt), now),
    decodeAccordCanFrame(
      0x20c,
      buildAccordCanFrame(0x20c, [0x02, 0x46, 0x00, 0x00, (rpm >> 8) & 0xff, rpm & 0xff, 0x00], cnt),
      now,
    ),
    decodeAccordCanFrame(0x224, buildAccordCanFrame(0x224, [0x00, 0x00, 0x12, (0x40 + tick) & 0xff, 0x00, 0x00, 0x00], cnt), now),
    decodeAccordCanFrame(0x2e4, buildAccordCanFrame(0x2e4, [tick < 2 ? 0xff : 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], cnt), now),
    decodeAccordCanFrame(
      0x405,
      buildAccordCanFrame(0x405, [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00], cnt),
      now,
    ),
  ];

  const map: Record<number, DecodedAccordCanFrame> = {};
  for (const f of frames) {
    map[f.canId] = f;
  }
  return map;
}

export function Accord2007View({
  isConnected,
  onSendHondaPcmTable,
}: Accord2007ViewProps) {
  const [subTab, setSubTab] = useState<AccordSubTab>('pcm');
  const [fcanStreaming, setFcanStreaming] = useState(false);
  const [simTick, setSimTick] = useState(0);
  const [selectedCanId, setSelectedCanId] = useState<number>(0x12c);

  const [canIdHex, setCanIdHex] = useState('12C');
  const [payloadHex, setPayloadHex] = useState('80 5A 00 00 0B B8 10 CE');

  useEffect(() => {
    if (!fcanStreaming) return;
    const timer = setInterval(() => {
      setSimTick((t) => t + 1);
    }, 100);
    return () => clearInterval(timer);
  }, [fcanStreaming]);

  const liveSnapshot = useMemo(() => buildDriveCycleCanSnapshot(simTick), [simTick]);

  const decodedManualFrame = useMemo(() => {
    const cleanId = canIdHex.trim().replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]{1,3}$/.test(cleanId)) {
      return { error: 'CAN ID must be 1–3 hex digits (11-bit standard ID, e.g. 12C).', frame: null };
    }
    const parsedBytes = parseHexString(payloadHex);
    if (parsedBytes.error) {
      return { error: parsedBytes.error, frame: null };
    }
    if (parsedBytes.bytes.length !== 8) {
      return {
        error: `2007 Accord F-CAN frames require 8 bytes (got ${parsedBytes.bytes.length}).`,
        frame: null,
      };
    }
    const idNum = parseInt(cleanId, 16);
    return { error: null, frame: decodeAccordCanFrame(idNum, parsedBytes.bytes) };
  }, [canIdHex, payloadHex]);

  const kpiRpm = liveSnapshot[0x12c]?.signals.find((s) => s.name === 'EngineRPM')?.value ?? '0';
  const kpiSpeed = liveSnapshot[0x0c8]?.signals.find((s) => s.name === 'SpeedA')?.value ?? '0.00';
  const kpiGear = liveSnapshot[0x188]?.signals.find((s) => s.name === 'ReportedGear')?.value ?? '--';
  const kpiSelector = liveSnapshot[0x188]?.signals.find((s) => s.name === 'SelectorCode')?.value ?? '--';
  const kpiOil = liveSnapshot[0x20c]?.signals.find((s) => s.name === 'OilLifePercent')?.value ?? '--';
  const kpiOdo = liveSnapshot[0x1f4]?.signals.find((s) => s.name === 'OdometerRaw')?.value.split(' (')[0] ?? '--';
  const kpiThrottle = liveSnapshot[0x0a6]?.signals.find((s) => s.name === 'ThrottleFeedbackB3')?.value ?? '--';

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 sm:px-6">
      {/* Header & Module Sub-Tabs */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-800 bg-[#111722] p-5">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">
            2007 Honda Accord (J30A5 V6) · DLC Pin 7 K-Line (10,400 baud Locked)
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Read-only Pin 7 diagnostic map (<span className="font-mono text-slate-200">25 05 71 XX</span> PCM tables from NinePfive ISO-9141.md). Zero real J30A5 vehicle captures recorded yet.
          </p>
        </div>

        <div className="flex flex-wrap gap-1 rounded-md bg-[#0B0F17] p-1" role="tablist" aria-label="2007 Accord modules">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'pcm'}
            onClick={() => setSubTab('pcm')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'pcm' ? 'bg-slate-800 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            PCM Pin 7 (25 05 71 XX)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'vsa'}
            onClick={() => setSubTab('vsa')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'vsa' ? 'bg-slate-800 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            VSA (ABSNK12 · Separate Module)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'fcan'}
            onClick={() => setSubTab('fcan')}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'fcan' ? 'bg-slate-800 text-amber-300' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            F-CAN 500k (2.4L Sim Only)
          </button>
        </div>
      </section>

      {/* SUB-TAB 1: 2007 Accord PCM Pin 7 Table Requests (25 05 71 XX) */}
      {subTab === 'pcm' && (
        <section className="rounded-lg border border-slate-800 bg-[#111722] p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                2007 Accord PCM K-Line Bundled Tables (25 05 71 XX · SUM8)
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Source: <span className="font-mono text-slate-300">Ldalvik/NinePfive CAN/firmware dbc/2007 Accord/ISO-9141.md</span>. Replies are displayed strictly as <span className="font-semibold text-amber-300">Raw Hex + Table ID</span>; byte offsets &amp; scalings are <span className="font-semibold text-amber-300">UNKNOWN</span> until proven on a real parked J30A5 V6 capture.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-950/20 px-2.5 py-1 text-xs font-medium text-emerald-300">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Allowlisted Read-Only (10,400 bps)
            </span>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            {Object.values(HONDA_2007_PCM_TABLES).map((tbl) => (
              <div
                key={tbl.tableId}
                className="rounded-md border border-slate-800 bg-[#0B0F17] p-3.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-slate-100">
                    <span className="mr-2 font-mono text-cyan-400">
                      71/{tbl.tableId.toString(16).toUpperCase().padStart(2, '0')}
                    </span>
                    {tbl.name}
                  </div>
                  <button
                    type="button"
                    disabled={!isConnected}
                    onClick={() => void onSendHondaPcmTable(tbl.tableId)}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-700 bg-[#111722] px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-cyan-500/60 hover:text-cyan-300 disabled:opacity-40"
                  >
                    <Send className="h-3 w-3" aria-hidden="true" />
                    <span>{isConnected ? 'Poll Table' : 'Connect Pin 7'}</span>
                  </button>
                </div>
                <div className="mt-1.5 font-mono text-[11px] text-cyan-300">
                  TX Request (SUM8): {tbl.requestHex}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  NinePfive Signals: {tbl.shortnames.join(', ')}
                </p>
                <p className="mt-1 font-mono text-[11px] text-amber-300">
                  Scaling: {tbl.scalingStatus}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* SUB-TAB 2: Separate VSA (ABSNK12) Module Reference */}
      {subTab === 'vsa' && (
        <section className="rounded-lg border border-slate-800 bg-[#111722] p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                VSA / ABS Controller (ABSNK12) — Separate Module Reference
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Source: <span className="font-mono text-slate-300">NinePfive/UDS/KLINE/VSA/*.md</span> (`ABSNK12` Layer `HONDA`). Separate ECU from the PCM (`37805-RAD-A820`).
              </p>
            </div>
            <Radio className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
          </div>

          <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-950/20 px-3.5 py-2.5 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
            <span>
              <strong>Read-Only Allowlist Active:</strong> Transport allows only SAE J1979 Mode 01 and PCM <code>25 05 71 XX</code> reads while <code>ALLOW_KLINE_WRITES = false</code>. VSA commands (<code>0xFE/0x7D/0xA0/0xAD</code>) are shown for protocol documentation only and are blocked from wire transmission. No synthetic replies are claimed as vehicle captures.
            </span>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {HONDA_KLINE_COMMANDS.map((cmd) => (
              <div
                key={cmd.id}
                className="flex items-center justify-between gap-3 rounded-md border border-slate-800 bg-[#0B0F17] px-3 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 font-semibold text-slate-100">
                    <span>{cmd.name}</span>
                    <span className="font-mono text-[10px] text-slate-400">[{cmd.module}]</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">{cmd.description}</div>
                  <div className="mt-1 font-mono text-[11px] text-cyan-300">
                    Request Format: {cmd.requestHex}
                  </div>
                </div>
                <span className="shrink-0 rounded border border-slate-700 bg-[#111722] px-2 py-1 text-[10px] font-medium text-slate-400">
                  Ref Only
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* SUB-TAB 3: 500 kbps F-CAN Simulator & Offline Decoder */}
      {subTab === 'fcan' && (
        <div className="space-y-6">
          {/* Mandatory Research & Bus Attribution Banner */}
          <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-950/25 px-4 py-3 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
            <div className="space-y-1">
              <div className="font-semibold text-amber-100">
                2007 2.4L 4-Cyl AT Research Reference · Simulator-Only · NOT on OBD-II DLC Pin 7
              </div>
              <p className="text-amber-200/90">
                500 kbps F-CAN is <strong>NOT present on OBD-II DLC Pin 7</strong> (and DLC has no CAN bus on this 7th-gen chassis — never touch Pin 14 or use ATSP6). Frame definitions are from a 2007 Accord 2.4L 4-cylinder AT and are <strong>UNVERIFIED on the J30A5 V6</strong>. Source attribution: <code>Small-ed1/accord-can-research</code> (no distribution/reuse license applied).
              </p>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setFcanStreaming((v) => !v)}
              className={`flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                fcanStreaming
                  ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
              }`}
            >
              <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{fcanStreaming ? 'Stop F-CAN Simulator' : 'Simulate 500 kbps F-CAN Drive Cycle'}</span>
            </button>
          </div>

          {/* Live 2007 Accord Telemetry KPI Grid */}
          <section
            aria-label="2007 Accord simulated F-CAN telemetry"
            className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-slate-800 bg-slate-800 md:grid-cols-6"
          >
            <div className="bg-[#111722] px-4 py-3">
              <p className="text-xs font-medium text-slate-400">Engine RPM (0x12C)</p>
              <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-cyan-400">
                {kpiRpm} <span className="text-xs font-normal text-slate-400">rpm</span>
              </p>
            </div>
            <div className="bg-[#111722] px-4 py-3">
              <p className="text-xs font-medium text-slate-400">SpeedA (0x0C8)</p>
              <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-100">
                {kpiSpeed} <span className="text-xs font-normal text-slate-400">km/h</span>
              </p>
            </div>
            <div className="bg-[#111722] px-4 py-3">
              <p className="text-xs font-medium text-slate-400">Gear / Selector (0x188)</p>
              <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-100">
                {kpiSelector} · {kpiGear}
              </p>
            </div>
            <div className="bg-[#111722] px-4 py-3">
              <p className="text-xs font-medium text-slate-400">Throttle B3 Raw (0x0A6)</p>
              <p className="mt-1 truncate font-mono text-sm font-semibold tabular-nums text-slate-100">
                {kpiThrottle}
              </p>
            </div>
            <div className="bg-[#111722] px-4 py-3">
              <p className="text-xs font-medium text-slate-400">Oil Life (0x20C)</p>
              <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-emerald-400">
                {kpiOil}%
              </p>
            </div>
            <div className="bg-[#111722] px-4 py-3">
              <p className="text-xs font-medium text-slate-400">Odometer (0x1F4)</p>
              <p className="mt-1 truncate font-mono text-sm font-semibold tabular-nums text-slate-100">
                {kpiOdo}
              </p>
            </div>
          </section>

          {/* Main Split: F-CAN Matrix + Interactive Decoder */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left: 10 Observed F-CAN IDs */}
            <section className="rounded-lg border border-slate-800 bg-[#111722] lg:col-span-7">
              <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Gauge className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-slate-100">
                    Simulated 500 kbps F-CAN Frames (2.4L 4-Cyl Ref · 10 IDs)
                  </h2>
                </div>
                <span className="font-mono text-xs text-slate-400">Click row to decode</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full table-fixed border-collapse text-left text-xs">
                  <thead className="border-b border-slate-800 bg-[#0E141F] text-slate-400">
                    <tr>
                      <th className="w-[68px] px-3 py-2.5 font-medium">CAN ID</th>
                      <th className="w-[64px] px-2 py-2.5 font-medium">Rate</th>
                      <th className="w-[46px] px-2 py-2.5 font-medium">Cnt</th>
                      <th className="w-[172px] px-2.5 py-2.5 font-medium">Payload (8 Bytes)</th>
                      <th className="px-2.5 py-2.5 font-medium">Decoded Highlight</th>
                      <th className="w-[96px] px-3 py-2.5 text-right font-medium">Nibble Sum</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {ACCORD_2007_CAN_MESSAGES.map((meta) => {
                      const frame = liveSnapshot[meta.canId];
                      const active = selectedCanId === meta.canId;
                      const topSignal = frame?.signals[0];
                      return (
                        <tr
                          key={meta.canId}
                          onClick={() => {
                            setSelectedCanId(meta.canId);
                            setCanIdHex(meta.idHex.replace('0x', ''));
                            if (frame) setPayloadHex(frame.rawHex);
                          }}
                          className={`cursor-pointer transition-colors ${
                            active ? 'bg-cyan-500/10' : 'hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="px-3 py-2 font-mono font-semibold text-cyan-300">
                            {meta.idHex}
                          </td>
                          <td className="px-2 py-2 font-mono tabular-nums text-slate-400">
                            {meta.rateHz} Hz
                          </td>
                          <td className="px-2 py-2 font-mono tabular-nums text-slate-300">
                            {frame?.rollingCounter ?? 0}/3
                          </td>
                          <td className="px-2.5 py-2 font-mono tabular-nums text-slate-200">
                            <span className="block truncate">{frame?.rawHex}</span>
                          </td>
                          <td className="px-2.5 py-2 text-slate-300">
                            <span className="block truncate">
                              {topSignal ? `${topSignal.name}: ${topSignal.value}` : meta.description}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right font-mono whitespace-nowrap">
                            {!meta.usesNibbleChecksum ? (
                              <span className="text-slate-400">No Csum</span>
                            ) : frame?.checksumValid ? (
                              <span className="inline-flex items-center gap-1 text-emerald-400">
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>OK</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-rose-400">
                                <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Bad</span>
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Right: Interactive F-CAN Frame Decoder */}
            <section className="rounded-lg border border-slate-800 bg-[#111722] p-5 lg:col-span-5">
              <h2 className="text-sm font-semibold text-slate-100">
                Offline F-CAN Frame Decoder
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Verify B7[3:0] nibble-sum checksums and extract B7[7:6] rolling counters offline.
              </p>

              <div className="mt-3 flex flex-wrap gap-1.5">
                {ACCORD_2007_CAN_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setCanIdHex(preset.canIdHex);
                      setPayloadHex(preset.payloadHex);
                    }}
                    className={`rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                      canIdHex.toUpperCase() === preset.canIdHex &&
                      payloadHex.trim().toUpperCase() === preset.payloadHex
                        ? 'border-cyan-500/60 bg-cyan-500/10 text-cyan-300'
                        : 'border-slate-700 bg-[#0B0F17] text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="mt-3 grid grid-cols-4 gap-2.5">
                <div>
                  <label htmlFor="fcan-id-input" className="block text-xs font-medium text-slate-400">
                    CAN ID (Hex)
                  </label>
                  <input
                    id="fcan-id-input"
                    type="text"
                    value={canIdHex}
                    onChange={(e) => setCanIdHex(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-700 bg-[#0B0F17] px-2.5 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div className="col-span-3">
                  <label htmlFor="fcan-payload-input" className="block text-xs font-medium text-slate-400">
                    8-Byte Payload (Hex)
                  </label>
                  <input
                    id="fcan-payload-input"
                    type="text"
                    value={payloadHex}
                    onChange={(e) => setPayloadHex(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
              </div>

              {decodedManualFrame.error && (
                <div className="mt-3 flex items-center gap-2 rounded-md border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-300">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{decodedManualFrame.error}</span>
                </div>
              )}

              {decodedManualFrame.frame && (
                <div className="mt-4 space-y-3">
                  <div
                    className={`flex items-start gap-2 rounded-md border px-3 py-2.5 text-xs ${
                      decodedManualFrame.frame.checksumValid
                        ? 'border-emerald-500/40 bg-emerald-950/20 text-emerald-300'
                        : 'border-rose-500/40 bg-rose-950/20 text-rose-300'
                    }`}
                  >
                    {decodedManualFrame.frame.checksumValid ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    ) : (
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                    <div>
                      <div className="font-semibold">
                        {decodedManualFrame.frame.canIdHex} · Counter {decodedManualFrame.frame.rollingCounter}/3 ·{' '}
                        {!decodedManualFrame.frame.checksumApplicable
                          ? 'Checksum Not Applied (0x1F4)'
                          : decodedManualFrame.frame.checksumValid
                            ? `Nibble Sum OK (0x${decodedManualFrame.frame.actualChecksum.toString(16).toUpperCase()})`
                            : `Nibble Sum Mismatch (got 0x${decodedManualFrame.frame.actualChecksum.toString(16).toUpperCase()}, exp 0x${decodedManualFrame.frame.expectedChecksum?.toString(16).toUpperCase()})`}
                      </div>
                      <div className="mt-0.5 text-slate-300">{decodedManualFrame.frame.description}</div>
                    </div>
                  </div>

                  <div className="overflow-hidden rounded-md border border-slate-800">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="border-b border-slate-800 bg-[#0E141F] text-slate-400">
                        <tr>
                          <th className="px-3 py-2 font-medium">Signal</th>
                          <th className="px-3 py-2 font-medium">Decoded Value</th>
                          <th className="px-3 py-2 font-medium">Confidence</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 bg-[#0B0F17]">
                        {decodedManualFrame.frame.signals.map((sig) => (
                          <tr key={sig.name}>
                            <td className="px-3 py-2 font-mono text-slate-200">{sig.name}</td>
                            <td className="px-3 py-2 font-mono font-semibold text-cyan-300">
                              {sig.value}
                              {sig.unit && sig.unit !== 'bool' && sig.unit !== 'raw' ? ` ${sig.unit}` : ''}
                            </td>
                            <td className="px-3 py-2 text-slate-400">{sig.confidence}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
