import { useMemo, useState } from 'react';
import { AlertCircle, CheckCircle2, Lock, Play } from 'lucide-react';
import {
  buildHondaKLineFrame,
  calculateHondaKLineChecksum,
} from '../protocol/hondaAccord2007';
import { ALLOW_KLINE_WRITES } from '../protocol/klineConstants';
import {
  buildKLineFrame,
  calculateChecksum,
  formatByte,
  formatDecodedOutputLine,
  formatHexBytes,
  parseHexString,
  parseKLineFrame,
  ProtocolDialect,
} from '../protocol/klineParser';

const ISO_PRESET_FRAMES = [
  {
    label: 'SAE Mode 01 RPM Response (1000 rpm)',
    hex: '48 6B 10 04 41 0C 0F A0 C0',
  },
  {
    label: 'SAE Mode 01 RPM Request (0x01 0x0C)',
    hex: '68 6A F1 02 01 0C D2',
  },
  {
    label: 'TesterPresent Checksum Mismatch (0x36)',
    hex: '48 6B 10 02 3E 00 36',
  },
  {
    label: 'Negative Response 0x7F (ServiceNotSupported)',
    hex: '48 6B 10 03 7F 22 11 7B',
  },
];

const HONDA_HDS_PRESET_FRAMES = [
  {
    label: 'PCM Table 71/17 Request (NinePfive)',
    hex: '25 05 71 17 4E',
  },
  {
    label: 'PCM Table 71/29 Request (NinePfive)',
    hex: '25 05 71 29 3C',
  },
  {
    label: 'VSA WakeUp (ABSNK12, Not PCM)',
    hex: 'FE 04 91 6D',
  },
  {
    label: 'VSA Read VIG Request (ABSNK12)',
    hex: 'A0 05 AD 01 AD',
  },
  {
    label: '[SYNTHETIC] VSA Reply (13.75 V)',
    hex: '00 04 B0 4C',
  },
];

export function FrameDecoderView() {
  const [dialect, setDialect] = useState<ProtocolDialect>('honda-hds');
  const [rawInput, setRawInput] = useState('25 05 71 17 4E');

  // Offline Frame Builder state (no transmit in Read-Only mode)
  const [headerHex, setHeaderHex] = useState('25');
  const [targetHex, setTargetHex] = useState('6A');
  const [sourceHex, setSourceHex] = useState('F1');
  const [payloadHex, setPayloadHex] = useState('71 17');

  const decodedResult = useMemo(() => {
    const parsed = parseHexString(rawInput);
    if (parsed.error) {
      return { error: parsed.error, frame: null };
    }
    const frame = parseKLineFrame(parsed.bytes, {
      direction: 'RX',
      protocolDialect: dialect,
      pairedIndexHint: parsed.bytes[0] === 0x00 && parsed.bytes[2] === 0xb0 ? 0xad : undefined,
    });
    return { error: null, frame };
  }, [rawInput, dialect]);

  const builtPacket = useMemo(() => {
    const h = parseHexString(headerHex);
    const p = parseHexString(payloadHex);

    if (dialect === 'honda-hds') {
      if (h.error || p.error || h.bytes.length !== 1 || p.bytes.length === 0) {
        return {
          error: 'Honda Mode must be 1 byte (e.g. 25, A0, FE) and Payload must have at least 1 byte.',
          bytes: [] as number[],
          hex: '',
          checksum: 0,
        };
      }
      const bytes = buildHondaKLineFrame(h.bytes[0], p.bytes);
      const checksum = calculateHondaKLineChecksum(bytes.slice(0, -1));
      return {
        error: null,
        bytes,
        hex: formatHexBytes(bytes),
        checksum,
      };
    }

    const t = parseHexString(targetHex);
    const s = parseHexString(sourceHex);

    if (
      h.error ||
      t.error ||
      s.error ||
      p.error ||
      h.bytes.length !== 1 ||
      t.bytes.length !== 1 ||
      s.bytes.length !== 1 ||
      p.bytes.length === 0
    ) {
      return {
        error: 'Header, Target, and Source must each be 1 byte; Data must have at least 1 byte.',
        bytes: [] as number[],
        hex: '',
        checksum: 0,
      };
    }

    const bytes = buildKLineFrame(h.bytes[0], t.bytes[0], s.bytes[0], p.bytes);
    const checksum = calculateChecksum(bytes.slice(0, -1));
    return {
      error: null,
      bytes,
      hex: formatHexBytes(bytes),
      checksum,
    };
  }, [dialect, headerHex, targetHex, sourceHex, payloadHex]);

  const presets = dialect === 'honda-hds' ? HONDA_HDS_PRESET_FRAMES : ISO_PRESET_FRAMES;

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 px-4 py-6 sm:px-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Raw Hex Frame Decoder */}
        <section className="rounded-lg border border-slate-800 bg-[#111722] p-5 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-lg font-semibold text-slate-100">
                Offline K-Line Frame Decoder
              </h1>
              <p className="mt-1 text-sm text-slate-400">
                {dialect === 'honda-hds'
                  ? 'Inspect Honda OEM Pin 7 frames ([Mode][TotalLen][Payload][SUM8]) for 2007 Accord PCM (25 05 71 XX) & VSA (ABSNK12).'
                  : 'Inspect ISO 9141-2 byte structure, validate modulo-256 checksums, and decode SAE Mode 01 payloads.'}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-1 rounded-md bg-[#0B0F17] p-1">
              <button
                type="button"
                onClick={() => {
                  setDialect('iso9141');
                  setRawInput('48 6B 10 04 41 0C 0F A0 C0');
                  setHeaderHex('68');
                  setPayloadHex('01 0C');
                }}
                className={`rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  dialect === 'iso9141' ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                ISO 9141-2
              </button>
              <button
                type="button"
                onClick={() => {
                  setDialect('honda-hds');
                  setRawInput('25 05 71 17 4E');
                  setHeaderHex('25');
                  setPayloadHex('71 17');
                }}
                className={`rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  dialect === 'honda-hds' ? 'bg-slate-800 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Honda K-Line (SUM8)
              </button>
            </div>
          </div>

          {/* Preset Loaders */}
          <div className="mt-4 flex flex-wrap gap-2">
            {presets.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => setRawInput(preset.hex)}
                className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  rawInput.trim().toUpperCase() === preset.hex
                    ? 'border-cyan-500/60 bg-cyan-500/10 text-cyan-300'
                    : 'border-slate-700 bg-[#0B0F17] text-slate-300 hover:border-slate-600'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="mt-4">
            <label htmlFor="raw-hex-input" className="block text-xs font-medium text-slate-400">
              Raw Frame Hex Bytes
            </label>
            <input
              id="raw-hex-input"
              type="text"
              value={rawInput}
              onChange={(e) => setRawInput(e.target.value)}
              placeholder="25 05 71 17 4E"
              className="mt-1.5 w-full rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-2.5 font-mono text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          {decodedResult.error && (
            <div className="mt-4 flex items-center gap-2 rounded-md border border-rose-500/40 bg-rose-950/30 px-3 py-2.5 text-xs text-rose-300">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{decodedResult.error}</span>
            </div>
          )}

          {decodedResult.frame && (
            <div className="mt-5 space-y-4">
              {/* Byte Map */}
              <div className="flex flex-wrap gap-2">
                {decodedResult.frame.rawBytes.map((b, idx) => {
                  const len = decodedResult.frame!.rawBytes.length;
                  let role = dialect === 'honda-hds' ? `Data[${idx - 2}]` : `Data[${idx - 4}]`;
                  if (dialect === 'honda-hds') {
                    if (idx === 0) role = 'Mode';
                    else if (idx === 1) role = 'TotalLen';
                    else if (idx === len - 1) role = 'SUM8';
                  } else {
                    if (idx === 0) role = 'Header';
                    else if (idx === 1) role = 'Target';
                    else if (idx === 2) role = 'Source';
                    else if (idx === 3) role = 'Length';
                    else if (idx === len - 1) role = 'Checksum';
                  }

                  const isCsum = idx === len - 1;
                  const csumColor = isCsum
                    ? decodedResult.frame!.checksumValid
                      ? 'border-emerald-500/50 text-emerald-300'
                      : 'border-rose-500/50 text-rose-300'
                    : 'border-slate-800 text-slate-100';

                  return (
                    <div
                      key={`${idx}-${b}`}
                      className={`min-w-[64px] rounded-md border bg-[#0B0F17] px-2.5 py-2 text-center font-mono ${csumColor}`}
                    >
                      <div className="text-[10px] text-slate-400">{role}</div>
                      <div className="mt-0.5 text-sm font-semibold">0x{formatByte(b)}</div>
                    </div>
                  );
                })}
              </div>

              {/* Validation Banner */}
              <div
                className={`flex items-start gap-2.5 rounded-md border px-3.5 py-3 text-xs ${
                  decodedResult.frame.status === 'valid'
                    ? 'border-emerald-500/40 bg-emerald-950/20 text-emerald-300'
                    : 'border-rose-500/40 bg-rose-950/20 text-rose-300'
                }`}
              >
                {decodedResult.frame.status === 'valid' ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <div>
                  <div className="font-semibold">
                    {decodedResult.frame.service.serviceName} (0x
                    {formatByte(decodedResult.frame.service.serviceId)}) ·{' '}
                    {decodedResult.frame.service.responseType} ·{' '}
                    {decodedResult.frame.service.statusText}
                  </div>
                  <div className="mt-0.5 text-slate-300">
                    {decodedResult.frame.errorReason ?? decodedResult.frame.service.decodedValue}
                  </div>
                </div>
              </div>

              {/* Formatted Diagnostic Output */}
              <div className="rounded-md border border-slate-800 bg-[#0B0F17] p-3">
                <div className="mb-1 text-xs font-medium text-slate-400">
                  Formatted Diagnostic Output
                </div>
                <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-200">
                  {formatDecodedOutputLine(decodedResult.frame)}
                </pre>
              </div>
            </div>
          )}
        </section>

        {/* Right: Offline Frame Builder & Checksum Calculator (Transmit Disabled) */}
        <section className="rounded-lg border border-slate-800 bg-[#111722] p-5 lg:col-span-5">
          <h2 className="text-lg font-semibold text-slate-100">
            Offline Frame &amp; Checksum Calculator
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Assemble packets offline with automatic length and checksum verification. Unrestricted wire transmit is disabled.
          </p>

          <div className="mt-3 flex items-start gap-2 rounded border border-emerald-500/30 bg-emerald-950/20 px-3 py-2 text-xs text-emerald-300">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Transmit blocked here ({ALLOW_KLINE_WRITES ? 'ON' : 'ALLOW_KLINE_WRITES = false'}). Use Live Monitor or 2007 Accord for allowlisted Mode 01 &amp; 25 05 71 XX reads.
            </span>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3">
            <div>
              <label htmlFor="bld-header" className="block text-xs font-medium text-slate-400">
                {dialect === 'honda-hds' ? 'Mode Byte' : 'Header'}
              </label>
              <input
                id="bld-header"
                type="text"
                value={headerHex}
                onChange={(e) => setHeaderHex(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="bld-target" className="block text-xs font-medium text-slate-400">
                Target Addr
              </label>
              <input
                id="bld-target"
                type="text"
                disabled={dialect === 'honda-hds'}
                value={targetHex}
                onChange={(e) => setTargetHex(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-40"
              />
            </div>
            <div>
              <label htmlFor="bld-source" className="block text-xs font-medium text-slate-400">
                Source Addr
              </label>
              <input
                id="bld-source"
                type="text"
                disabled={dialect === 'honda-hds'}
                value={sourceHex}
                onChange={(e) => setSourceHex(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-40"
              />
            </div>
          </div>

          <div className="mt-3">
            <label htmlFor="bld-payload" className="block text-xs font-medium text-slate-400">
              Payload Data (Hex)
            </label>
            <input
              id="bld-payload"
              type="text"
              value={payloadHex}
              onChange={(e) => setPayloadHex(e.target.value)}
              placeholder="01 0C"
              className="mt-1 w-full rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDialect('iso9141');
                  setHeaderHex('68');
                  setTargetHex('6A');
                  setSourceHex('F1');
                  setPayloadHex('01 0C');
                }}
                className="rounded border border-slate-700 bg-[#0B0F17] px-2 py-1 font-mono text-[11px] text-slate-300 hover:text-cyan-300"
              >
                0x01 0C Mode 01 RPM
              </button>
              <button
                type="button"
                onClick={() => {
                  setDialect('honda-hds');
                  setHeaderHex('25');
                  setPayloadHex('71 17');
                }}
                className="rounded border border-slate-700 bg-[#0B0F17] px-2 py-1 font-mono text-[11px] text-slate-300 hover:text-cyan-300"
              >
                25 05 71 17 PCM
              </button>
            </div>
          </div>

          <div className="mt-4 rounded-md border border-slate-800 bg-[#0B0F17] p-3">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Assembled Frame</span>
              {!builtPacket.error && (
                <span className="font-mono text-emerald-400">
                  Checksum: 0x{formatByte(builtPacket.checksum)}
                </span>
              )}
            </div>
            <p className="mt-1.5 font-mono text-sm text-slate-100">
              {builtPacket.error ?? builtPacket.hex}
            </p>
          </div>

          <div className="mt-4 flex gap-2">
            <button
              type="button"
              disabled={Boolean(builtPacket.error)}
              onClick={() => setRawInput(builtPacket.hex)}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 disabled:opacity-40"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Decode Offline Above</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
