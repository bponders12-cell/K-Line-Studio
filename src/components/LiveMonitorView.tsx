import { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  Lock,
  PlugZap,
  Radio,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  WifiOff,
} from 'lucide-react';
import {
  ConnectionState,
  InitStepEvent,
  isWebSerialSupported,
  TransportMode,
  VehicleProfile,
} from '../hardware/klineTransport';
import {
  ALLOW_KLINE_WRITES,
  KLINE_BAUD_RATES,
  KLineBaudRate,
} from '../protocol/klineConstants';
import {
  DecodedKLineFrame,
  formatByte,
  formatDecodedOutputLine,
  formatTimestampMs,
  FrameStatus,
} from '../protocol/klineParser';

interface LiveMonitorViewProps {
  mode: TransportMode;
  onModeChange: (mode: TransportMode) => void;
  vehicleProfile: VehicleProfile;
  onVehicleProfileChange: (profile: VehicleProfile) => void;
  baudRate: KLineBaudRate;
  onBaudRateChange: (baud: KLineBaudRate) => void;
  connectionState: ConnectionState;
  connectionMessage: string;
  frames: DecodedKLineFrame[];
  totalProcessed: number;
  bufferCapacity: number;
  bufferSize: number;
  overflowCount: number;
  measuredFps: number;
  initSteps: InitStepEvent[];
  isBursting: boolean;
  onInitFiveBaud: () => void;
  onDisconnect: () => void;
  onSendSaeMode01: (pid: number) => void;
  onSendHondaPcmTable: (tableId: number) => void;
  onToggleBurst: () => void;
  onInjectChecksumError: () => void;
  onInjectTruncated: () => void;
  onInjectTimeout: () => void;
  onSimulateDisconnect: () => void;
  onClearLog: () => void;
}

type StatusFilter = 'all' | FrameStatus;

export function LiveMonitorView({
  mode,
  onModeChange,
  vehicleProfile,
  onVehicleProfileChange,
  baudRate,
  onBaudRateChange,
  connectionState,
  connectionMessage,
  frames,
  totalProcessed,
  bufferCapacity,
  bufferSize,
  overflowCount,
  measuredFps,
  initSteps,
  isBursting,
  onInitFiveBaud,
  onDisconnect,
  onSendSaeMode01,
  onSendHondaPcmTable,
  onToggleBurst,
  onInjectChecksumError,
  onInjectTruncated,
  onInjectTimeout,
  onSimulateDisconnect,
  onClearLog,
}: LiveMonitorViewProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const webSerialAvailable = isWebSerialSupported();
  const isConnected = connectionState === 'connected';
  const isBusy = connectionState === 'initializing' || connectionState === 'reconnecting';
  const isHondaAccord = vehicleProfile === 'honda-accord-2007';
  const availableBaudRates: readonly KLineBaudRate[] = isHondaAccord
    ? [10400]
    : KLINE_BAUD_RATES;

  const counts = useMemo(() => {
    let valid = 0;
    let error = 0;
    let timeout = 0;
    for (const f of frames) {
      if (f.status === 'valid') valid += 1;
      else if (f.status === 'error') error += 1;
      else if (f.status === 'timeout') timeout += 1;
    }
    return { valid, error, timeout };
  }, [frames]);

  const filteredFrames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return frames.filter((f) => {
      if (statusFilter !== 'all' && f.status !== statusFilter) return false;
      if (!q) return true;
      return (
        f.rawHex.toLowerCase().includes(q) ||
        f.service.serviceName.toLowerCase().includes(q) ||
        f.service.decodedValue.toLowerCase().includes(q) ||
        f.service.parameters.toLowerCase().includes(q)
      );
    });
  }, [frames, statusFilter, searchQuery]);

  const selectedFrame = useMemo(() => {
    if (selectedFrameId) {
      const match = frames.find((f) => f.id === selectedFrameId);
      if (match) return match;
    }
    return filteredFrames[0] ?? frames[0] ?? null;
  }, [frames, filteredFrames, selectedFrameId]);

  const handleCopyFormatted = async (frame: DecodedKLineFrame) => {
    try {
      await navigator.clipboard.writeText(formatDecodedOutputLine(frame));
      setCopiedId(frame.id);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore clipboard denial in headless context
    }
  };

  const handleExportLog = () => {
    const lines = frames
      .slice()
      .reverse()
      .map(formatDecodedOutputLine)
      .join('\n');
    const blob = new Blob([lines], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kline-capture-${Date.now()}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6">
      {/* Top Status & KPI Strip */}
      <section
        aria-label="Bus telemetry summary"
        className="mb-5 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-slate-800 bg-slate-800 md:grid-cols-5"
      >
        <div className="bg-[#111722] px-4 py-3">
          <p className="text-xs font-medium text-slate-400">Pin 7 Interface</p>
          <div className="mt-1 flex items-center gap-2">
            <span
              className={`inline-block h-2 w-2 rounded-full ${
                isConnected
                  ? 'bg-emerald-400'
                  : isBusy
                    ? 'bg-amber-400'
                    : connectionState === 'error'
                      ? 'bg-rose-500'
                      : 'bg-slate-600'
              }`}
              aria-hidden="true"
            />
            <span className="truncate text-sm font-semibold text-slate-100">
              {connectionState === 'connected'
                ? `Online · ${baudRate.toLocaleString()} bps`
                : connectionState === 'initializing'
                  ? 'Initializing...'
                  : connectionState === 'reconnecting'
                    ? 'Reconnecting...'
                    : connectionState === 'error'
                      ? 'Interface Error'
                      : 'Standby'}
            </span>
          </div>
        </div>

        <div className="bg-[#111722] px-4 py-3">
          <p className="text-xs font-medium text-slate-400">Frames Captured</p>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-100">
            {totalProcessed.toLocaleString()}
          </p>
        </div>

        <div className="bg-[#111722] px-4 py-3">
          <p className="text-xs font-medium text-slate-400">Capture Throughput</p>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-cyan-400">
            {measuredFps} <span className="text-xs font-normal text-slate-400">fps</span>
          </p>
        </div>

        <div className="bg-[#111722] px-4 py-3">
          <p className="text-xs font-medium text-slate-400">Ring Buffer ({bufferCapacity})</p>
          <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-100">
            {bufferSize}{' '}
            <span className="text-xs font-normal text-slate-400">
              · Overflows: {overflowCount}
            </span>
          </p>
        </div>

        <div className="col-span-2 bg-[#111722] px-4 py-3 md:col-span-1">
          <p className="text-xs font-medium text-slate-400">Valid / Error / Timeout</p>
          <p className="mt-1 font-mono text-sm font-semibold tabular-nums">
            <span className="text-emerald-400">{counts.valid}</span>
            <span className="mx-1.5 text-slate-600">/</span>
            <span className="text-rose-400">{counts.error}</span>
            <span className="mx-1.5 text-slate-600">/</span>
            <span className="text-amber-400">{counts.timeout}</span>
          </p>
        </div>
      </section>

      {/* Main 3-Zone Workbench Grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left Control Rail */}
        <aside className="space-y-4 lg:col-span-3">
          {/* Hardware Interface Panel */}
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-100">Hardware Interface (DLC Pin 7)</h2>
              <ShieldCheck className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            </div>
            <p className="mt-1 text-xs text-slate-400">{connectionMessage}</p>

            {/* Compile-Time Read-Only Gate Notice */}
            <div className="mt-2.5 flex items-start gap-2 rounded border border-emerald-500/30 bg-emerald-950/20 px-2.5 py-2 text-[11px] text-emerald-300">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                Read-Only Gate ({ALLOW_KLINE_WRITES ? 'WRITES ON' : 'ALLOW_KLINE_WRITES=false'}): only SAE Mode 01 &amp; 25 05 71 XX reads permitted. No auto-TX on connect.
              </span>
            </div>

            {/* Transport Mode Segmented Switch */}
            <div className="mt-3 grid grid-cols-2 gap-1 rounded-md bg-[#0B0F17] p-1">
              <button
                type="button"
                onClick={() => onModeChange('simulator')}
                className={`rounded px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'simulator'
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                ECU Simulator
              </button>
              <button
                type="button"
                onClick={() => onModeChange('webserial')}
                className={`rounded px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'webserial'
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                USB Serial
              </button>
            </div>

            {mode === 'webserial' && !webSerialAvailable && (
              <p className="mt-2 text-xs text-amber-400">
                Web Serial requires Chrome or Edge on desktop. Use ECU Simulator to test in this browser.
              </p>
            )}

            {/* Vehicle Protocol Profile */}
            <div className="mt-3">
              <label htmlFor="profile-select" className="block text-xs font-medium text-slate-400">
                Vehicle Profile
              </label>
              <select
                id="profile-select"
                value={vehicleProfile}
                onChange={(e) => onVehicleProfileChange(e.target.value as VehicleProfile)}
                className="mt-1 w-full rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
              >
                <option value="honda-accord-2007">2007 Honda Accord J30A5 V6 (Pin 7 · 10.4k)</option>
                <option value="generic-obd2">Generic ISO 9141-2 (Mode 01 Read-Only)</option>
              </select>
            </div>

            {/* Baud Rate Selector (locked to 10400 for 2007 Honda Accord) */}
            <div className="mt-3">
              <label htmlFor="baud-select" className="block text-xs font-medium text-slate-400">
                UART Baud Rate {isHondaAccord ? '(Locked for 2007 Accord)' : ''}
              </label>
              <select
                id="baud-select"
                value={baudRate}
                disabled={isHondaAccord}
                onChange={(e) => onBaudRateChange(Number(e.target.value) as KLineBaudRate)}
                className="mt-1 w-full rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-80"
              >
                {availableBaudRates.map((rate) => (
                  <option key={rate} value={rate}>
                    {rate.toLocaleString()} bps{' '}
                    {rate === 10400 ? '(ISO 9141-2 Pin 7 Std)' : ''}
                  </option>
                ))}
              </select>
            </div>

            {/* Init Actions (5-Baud 0x33 only; Fast Init removed) */}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={onInitFiveBaud}
                className="flex items-center justify-center gap-1.5 rounded-md bg-cyan-500 px-3 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-400 disabled:opacity-50"
              >
                <PlugZap className="h-3.5 w-3.5" aria-hidden="true" />
                <span>5-Baud Init (0x33)</span>
              </button>
              <button
                type="button"
                disabled={!isConnected && !isBusy}
                onClick={onDisconnect}
                className="flex items-center justify-center gap-1.5 rounded-md border border-slate-700 bg-[#0B0F17] px-2.5 py-2 text-xs font-medium text-slate-300 transition-colors hover:border-slate-600 hover:bg-slate-800 disabled:opacity-40"
              >
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Disconnect</span>
              </button>
            </div>
          </div>

          {/* Allowlisted Read-Only Diagnostic Polls */}
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
            <h2 className="text-sm font-semibold text-slate-100">Read-Only Diagnostic Polls</h2>
            <p className="mt-1 text-xs text-slate-400">
              Allowlisted SAE J1979 Mode 01 &amp; Honda 25 05 71 XX reads only. Write/session commands blocked.
            </p>
            <div className="mt-3 space-y-2">
              <button
                type="button"
                disabled={!isConnected}
                onClick={() => onSendSaeMode01(0x00)}
                className="flex w-full items-center justify-between rounded-md border border-slate-700/80 bg-[#0B0F17] px-3 py-2 text-left text-xs font-medium text-slate-100 transition-colors hover:border-cyan-500/60 hover:bg-slate-800/70 disabled:opacity-40"
              >
                <span>SAE Mode 01: Supported PIDs</span>
                <span className="font-mono text-cyan-400">01 00</span>
              </button>

              <button
                type="button"
                disabled={!isConnected}
                onClick={() => onSendSaeMode01(0x0c)}
                className="flex w-full items-center justify-between rounded-md border border-slate-700/80 bg-[#0B0F17] px-3 py-2 text-left text-xs font-medium text-slate-100 transition-colors hover:border-cyan-500/60 hover:bg-slate-800/70 disabled:opacity-40"
              >
                <span>SAE Mode 01: Engine RPM</span>
                <span className="font-mono text-cyan-400">01 0C</span>
              </button>

              <button
                type="button"
                disabled={!isConnected}
                onClick={() => onSendSaeMode01(0x05)}
                className="flex w-full items-center justify-between rounded-md border border-slate-700/80 bg-[#0B0F17] px-3 py-2 text-left text-xs font-medium text-slate-100 transition-colors hover:border-cyan-500/60 hover:bg-slate-800/70 disabled:opacity-40"
              >
                <span>SAE Mode 01: Coolant Temp</span>
                <span className="font-mono text-cyan-400">01 05</span>
              </button>

              <button
                type="button"
                disabled={!isConnected}
                onClick={() => onSendSaeMode01(0x0d)}
                className="flex w-full items-center justify-between rounded-md border border-slate-700/80 bg-[#0B0F17] px-3 py-2 text-left text-xs font-medium text-slate-100 transition-colors hover:border-cyan-500/60 hover:bg-slate-800/70 disabled:opacity-40"
              >
                <span>SAE Mode 01: Vehicle Speed</span>
                <span className="font-mono text-cyan-400">01 0D</span>
              </button>

              {isHondaAccord && (
                <div className="mt-2 space-y-2 border-t border-slate-800 pt-2">
                  <div className="text-[11px] font-medium text-cyan-400">
                    2007 Accord PCM Tables (25 05 71 XX · Raw Hex Only)
                  </div>
                  <button
                    type="button"
                    disabled={!isConnected}
                    onClick={() => onSendHondaPcmTable(0x00)}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-slate-700/80 bg-[#0B0F17] px-3 py-2 text-left text-xs font-medium text-slate-100 transition-colors hover:border-cyan-500/60 hover:bg-slate-800/70 disabled:opacity-40"
                  >
                    <span className="truncate">PCM Table 71/00 (Identity)</span>
                    <span className="shrink-0 whitespace-nowrap font-mono text-cyan-400">25 05 71 00</span>
                  </button>
                  <button
                    type="button"
                    disabled={!isConnected}
                    onClick={() => onSendHondaPcmTable(0x17)}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-slate-700/80 bg-[#0B0F17] px-3 py-2 text-left text-xs font-medium text-slate-100 transition-colors hover:border-cyan-500/60 hover:bg-slate-800/70 disabled:opacity-40"
                  >
                    <span className="truncate">PCM Table 71/17 (NE/ECT/MAP)</span>
                    <span className="shrink-0 whitespace-nowrap font-mono text-cyan-400">25 05 71 17</span>
                  </button>
                  <button
                    type="button"
                    disabled={!isConnected}
                    onClick={() => onSendHondaPcmTable(0x18)}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-slate-700/80 bg-[#0B0F17] px-3 py-2 text-left text-xs font-medium text-slate-100 transition-colors hover:border-cyan-500/60 hover:bg-slate-800/70 disabled:opacity-40"
                  >
                    <span className="truncate">PCM Table 71/18 (APP/TP)</span>
                    <span className="shrink-0 whitespace-nowrap font-mono text-cyan-400">25 05 71 18</span>
                  </button>
                  <button
                    type="button"
                    disabled={!isConnected}
                    onClick={() => onSendHondaPcmTable(0x29)}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-slate-700/80 bg-[#0B0F17] px-3 py-2 text-left text-xs font-medium text-slate-100 transition-colors hover:border-cyan-500/60 hover:bg-slate-800/70 disabled:opacity-40"
                  >
                    <span className="truncate">PCM Table 71/29 (AF/STFT/LTFT)</span>
                    <span className="shrink-0 whitespace-nowrap font-mono text-cyan-400">25 05 71 29</span>
                  </button>
                  <button
                    type="button"
                    disabled={!isConnected}
                    onClick={() => onSendHondaPcmTable(0xd1)}
                    className="flex w-full items-center justify-between gap-2 rounded-md border border-slate-700/80 bg-[#0B0F17] px-3 py-2 text-left text-xs font-medium text-slate-100 transition-colors hover:border-cyan-500/60 hover:bg-slate-800/70 disabled:opacity-40"
                  >
                    <span className="truncate">PCM Table 71/D1 (Brake/Cruise)</span>
                    <span className="shrink-0 whitespace-nowrap font-mono text-cyan-400">25 05 71 D1</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Stress & Edge-Case Verification */}
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
            <h2 className="text-sm font-semibold text-slate-100">Throughput &amp; Fault Tests</h2>
            <div className="mt-3 space-y-2">
              <button
                type="button"
                disabled={!isConnected}
                onClick={onToggleBurst}
                className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-xs font-semibold transition-colors disabled:opacity-40 ${
                  isBursting
                    ? 'border border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                    : 'border border-slate-700 bg-[#0B0F17] text-slate-100 hover:bg-slate-800'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                  {isBursting ? 'Stop 120 FPS Stream' : 'Start 120 FPS Burst'}
                </span>
                <span className="font-mono">{isBursting ? 'ACTIVE' : 'IDLE'}</span>
              </button>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={onInjectChecksumError}
                  className="rounded-md border border-slate-700 bg-[#0B0F17] px-2.5 py-2 text-xs font-medium text-rose-300 transition-colors hover:border-rose-500/50 hover:bg-rose-950/30"
                >
                  Bad Checksum
                </button>
                <button
                  type="button"
                  onClick={onInjectTruncated}
                  className="rounded-md border border-slate-700 bg-[#0B0F17] px-2.5 py-2 text-xs font-medium text-rose-300 transition-colors hover:border-rose-500/50 hover:bg-rose-950/30"
                >
                  Truncated Frame
                </button>
                <button
                  type="button"
                  disabled={!isConnected}
                  onClick={onInjectTimeout}
                  className="rounded-md border border-slate-700 bg-[#0B0F17] px-2.5 py-2 text-xs font-medium text-amber-300 transition-colors hover:border-amber-500/50 hover:bg-amber-950/30 disabled:opacity-40"
                >
                  2s Timeout
                </button>
                <button
                  type="button"
                  disabled={!isConnected}
                  onClick={onSimulateDisconnect}
                  className="rounded-md border border-slate-700 bg-[#0B0F17] px-2.5 py-2 text-xs font-medium text-slate-300 transition-colors hover:border-slate-500 hover:bg-slate-800 disabled:opacity-40"
                >
                  Drop Link
                </button>
              </div>
            </div>
          </div>
        </aside>

        {/* Center Real-Time Frame Stream Table */}
        <section className="flex flex-col rounded-lg border border-slate-800 bg-[#111722] lg:col-span-6">
          {/* Table Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
            <div className="flex items-center gap-1 rounded-md bg-[#0B0F17] p-1">
              {(
                [
                  { id: 'all', label: `All (${frames.length})` },
                  { id: 'valid', label: `Valid (${counts.valid})` },
                  { id: 'error', label: `Errors (${counts.error})` },
                  { id: 'timeout', label: `Timeouts (${counts.timeout})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    statusFilter === tab.id
                      ? 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  aria-label="Filter captured frames"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter hex, service, table..."
                  className="w-44 rounded-md border border-slate-700 bg-[#0B0F17] py-1.5 pl-8 pr-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none sm:w-52"
                />
              </div>
              <button
                type="button"
                onClick={handleExportLog}
                aria-label="Export frame log"
                title="Export .log"
                className="rounded-md border border-slate-700 bg-[#0B0F17] p-1.5 text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onClearLog}
                aria-label="Clear captured frames"
                title="Clear capture"
                className="rounded-md border border-slate-700 bg-[#0B0F17] p-1.5 text-slate-300 transition-colors hover:border-rose-500/50 hover:text-rose-300"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* High-Density Scrollable Frame Table */}
          <div className="max-h-[580px] min-h-[420px] flex-1 overflow-auto">
            {filteredFrames.length === 0 ? (
              <div className="flex h-80 flex-col items-center justify-center px-6 text-center">
                <Radio className="h-7 w-7 text-slate-600" aria-hidden="true" />
                <p className="mt-3 text-sm font-medium text-slate-200">
                  No K-Line frames captured yet
                </p>
                <p className="mt-1 max-w-sm text-xs text-slate-400">
                  Run 5-Baud Init (0x33) to establish communication on OBD-II Pin 7 at 10,400 bps, then transmit an allowlisted SAE Mode 01 or 25 05 71 XX read request.
                </p>
              </div>
            ) : (
              <table className="w-full table-fixed border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-slate-800 bg-[#0E141F] text-slate-400">
                  <tr>
                    <th className="w-[92px] px-2.5 py-2.5 font-medium">Timestamp</th>
                    <th className="w-[44px] px-1.5 py-2.5 font-medium">Dir</th>
                    <th className="w-[164px] px-2.5 py-2.5 font-medium">Raw Hex Frame</th>
                    <th className="px-2.5 py-2.5 font-medium">Service &amp; Decoded Output</th>
                    <th className="w-[82px] px-2.5 py-2.5 text-right font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {filteredFrames.map((frame) => {
                    const selected = selectedFrame?.id === frame.id;
                    const statusStyle =
                      frame.status === 'valid'
                        ? 'text-emerald-400'
                        : frame.status === 'timeout'
                          ? 'text-amber-400'
                          : 'text-rose-400';

                    return (
                      <tr
                        key={frame.id}
                        onClick={() => setSelectedFrameId(frame.id)}
                        className={`cursor-pointer transition-colors ${
                          selected
                            ? 'bg-cyan-500/10'
                            : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="px-2.5 py-2 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                          {frame.timestampFormatted}
                        </td>
                        <td className="px-1.5 py-2 font-mono text-[11px] text-slate-300 whitespace-nowrap">
                          {frame.direction === 'TX' ? (
                            <span className="inline-flex items-center gap-1 text-cyan-400">
                              <Send className="h-2.5 w-2.5" aria-hidden="true" />
                              TX
                            </span>
                          ) : (
                            <span className="text-slate-300">RX</span>
                          )}
                        </td>
                        <td className="px-2.5 py-2 font-mono tabular-nums text-slate-200">
                          <span className="block truncate" title={frame.rawHex}>
                            {frame.rawHex}
                          </span>
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="truncate font-medium text-slate-100">
                            {frame.service.serviceName}{' '}
                            <span className="font-mono text-slate-400">
                              (0x{formatByte(frame.service.serviceId)})
                            </span>
                          </div>
                          <div className="truncate text-[11px] text-slate-400">
                            {frame.errorReason ?? frame.service.decodedValue}
                          </div>
                        </td>
                        <td className={`px-2.5 py-2 text-right font-medium whitespace-nowrap ${statusStyle}`}>
                          <span className="inline-flex items-center justify-end gap-1">
                            {frame.status === 'valid' && (
                              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            )}
                            {frame.status === 'error' && (
                              <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            )}
                            {frame.status === 'timeout' && (
                              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            )}
                            <span>
                              {frame.status === 'valid'
                                ? 'OK'
                                : frame.status === 'timeout'
                                  ? 'Timeout'
                                  : 'Error'}
                            </span>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>

        {/* Right Frame Inspector & 5-Baud Handshake Trace */}
        <aside className="space-y-4 lg:col-span-3">
          {/* Selected Frame Breakdown */}
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">Frame Inspector</h2>
              {selectedFrame && (
                <button
                  type="button"
                  onClick={() => handleCopyFormatted(selectedFrame)}
                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-[#0B0F17] px-2 py-1 text-[11px] font-medium text-slate-300 hover:text-slate-100"
                >
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  <span>{copiedId === selectedFrame.id ? 'Copied' : 'Copy Log'}</span>
                </button>
              )}
            </div>

            {!selectedFrame ? (
              <p className="mt-3 text-xs text-slate-400">
                Select any captured frame to inspect its header, addressing, payload bytes, and checksum math.
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                {/* Frame Structure Cells */}
                <div className="grid grid-cols-3 gap-1.5 font-mono text-xs">
                  <div className="rounded border border-slate-800 bg-[#0B0F17] p-2">
                    <div className="text-[10px] text-slate-400">Header</div>
                    <div className="mt-0.5 font-semibold text-slate-100">
                      {selectedFrame.header !== null ? `0x${formatByte(selectedFrame.header)}` : '--'}
                    </div>
                  </div>
                  <div className="rounded border border-slate-800 bg-[#0B0F17] p-2">
                    <div className="text-[10px] text-slate-400">Target</div>
                    <div className="mt-0.5 font-semibold text-slate-100">
                      {selectedFrame.targetAddress !== null
                        ? `0x${formatByte(selectedFrame.targetAddress)}`
                        : '--'}
                    </div>
                  </div>
                  <div className="rounded border border-slate-800 bg-[#0B0F17] p-2">
                    <div className="text-[10px] text-slate-400">Source</div>
                    <div className="mt-0.5 font-semibold text-slate-100">
                      {selectedFrame.sourceAddress !== null
                        ? `0x${formatByte(selectedFrame.sourceAddress)}`
                        : '--'}
                    </div>
                  </div>
                  <div className="rounded border border-slate-800 bg-[#0B0F17] p-2">
                    <div className="text-[10px] text-slate-400">Length</div>
                    <div className="mt-0.5 font-semibold text-slate-100">
                      {selectedFrame.dataLength !== null
                        ? `0x${formatByte(selectedFrame.dataLength)}`
                        : '--'}
                    </div>
                  </div>
                  <div className="col-span-2 rounded border border-slate-800 bg-[#0B0F17] p-2">
                    <div className="text-[10px] text-slate-400">
                      {selectedFrame.protocolDialect === 'honda-hds' ? 'SUM8 Checksum' : 'Checksum (Sum % 256)'}
                    </div>
                    <div
                      className={`mt-0.5 font-semibold ${
                        selectedFrame.checksumValid ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {selectedFrame.checksum !== null
                        ? `0x${formatByte(selectedFrame.checksum)}`
                        : '--'}{' '}
                      {selectedFrame.expectedChecksum !== null &&
                        !selectedFrame.checksumValid &&
                        `(exp 0x${formatByte(selectedFrame.expectedChecksum)})`}
                    </div>
                  </div>
                </div>

                {/* Decoded Key-Values */}
                <dl className="space-y-1.5 border-t border-slate-800 pt-3 text-xs">
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-400">Service</dt>
                    <dd className="text-right font-mono text-slate-100">
                      {selectedFrame.service.serviceName} (0x{formatByte(selectedFrame.service.serviceId)})
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-400">Response</dt>
                    <dd className="text-right text-slate-100">{selectedFrame.service.responseType}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-400">Parameters</dt>
                    <dd className="text-right font-mono text-slate-200">
                      {selectedFrame.service.parameters}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate-400">Decoded Value</dt>
                    <dd className="text-right font-medium text-cyan-300">
                      {selectedFrame.service.decodedValue}
                    </dd>
                  </div>
                  {selectedFrame.latencyMs !== undefined && (
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-400">Latency (P2)</dt>
                      <dd className="text-right font-mono tabular-nums text-slate-200">
                        {selectedFrame.latencyMs} ms
                      </dd>
                    </div>
                  )}
                </dl>

                {/* Formatted Single-Line Diagnostic Output */}
                <div className="rounded border border-slate-800 bg-[#0B0F17] p-2.5">
                  <div className="mb-1 text-[10px] font-medium text-slate-400">
                    Decoded Diagnostic Line
                  </div>
                  <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-slate-300">
                    {formatDecodedOutputLine(selectedFrame)}
                  </pre>
                </div>
              </div>
            )}
          </div>

          {/* 5-Baud Init Handshake Sequence */}
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
            <h2 className="text-sm font-semibold text-slate-100">Initialization Handshake</h2>
            <p className="mt-1 text-xs text-slate-400">
              ISO 9141-2 5-baud wakeup (0x33 → 0x55 → KW1/2 → ~KW2 → 0xCC). Fails closed on mismatch.
            </p>
            <div className="mt-3 max-h-56 space-y-2 overflow-auto pr-1">
              {initSteps.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Trigger 5-Baud Init (0x33) to verify physical wakeup handshake.
                </p>
              ) : (
                initSteps.map((step) => (
                  <div
                    key={step.id}
                    className="rounded border border-slate-800 bg-[#0B0F17] px-2.5 py-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`font-medium ${
                          step.status === 'ok'
                            ? 'text-emerald-400'
                            : step.status === 'error'
                              ? 'text-rose-400'
                              : 'text-cyan-400'
                        }`}
                      >
                        {step.label}
                      </span>
                      <span className="font-mono text-[10px] tabular-nums text-slate-500">
                        {formatTimestampMs(step.timestampMs)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-400">{step.detail}</p>
                    {step.bytesHex && (
                      <p className="mt-1 font-mono text-[11px] text-slate-200">
                        Bytes: {step.bytesHex}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
