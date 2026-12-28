import { useCallback, useEffect, useRef, useState } from 'react';
import { Accord2007View } from './components/Accord2007View';
import { AppView, TopBar } from './components/TopBar';
import { LiveMonitorView } from './components/LiveMonitorView';
import { FrameDecoderView } from './components/FrameDecoderView';
import { NativeCodeView } from './components/NativeCodeView';
import {
  ConnectionState,
  InitStepEvent,
  KLineTransportManager,
  TransportMode,
  VehicleProfile,
} from './hardware/klineTransport';
import { buildHondaKLineFrame } from './protocol/hondaAccord2007';
import { CircularBuffer } from './protocol/circularBuffer';
import { KLineBaudRate, KLINE_ADDRESSES } from './protocol/klineConstants';
import {
  buildKLineFrame,
  DecodedKLineFrame,
  parseKLineFrame,
} from './protocol/klineParser';

const BUFFER_CAPACITY = 2048;

function createSeedFrames(): DecodedKLineFrame[] {
  const now = Date.now();
  const reqRpm = buildKLineFrame(0x68, 0x6a, 0xf1, [0x01, 0x0c]);
  const resRpm = buildKLineFrame(0x48, 0x6b, 0x10, [0x41, 0x0c, 0x0f, 0xa0]); // 1000 rpm
  const reqTable17 = buildHondaKLineFrame(0x25, [0x71, 0x17]);

  return [
    parseKLineFrame(reqRpm, { direction: 'TX', timestampMs: now - 140 }),
    parseKLineFrame(resRpm, { direction: 'RX', timestampMs: now - 108, latencyMs: 32 }),
    parseKLineFrame(reqTable17, {
      direction: 'TX',
      timestampMs: now - 42,
      protocolDialect: 'honda-hds',
    }),
  ];
}

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('monitor');
  const [mode, setMode] = useState<TransportMode>('simulator');
  const [vehicleProfile, setVehicleProfile] = useState<VehicleProfile>('honda-accord-2007');
  const [baudRate, setBaudRate] = useState<KLineBaudRate>(10400);
  const [connectionState, setConnectionState] = useState<ConnectionState>('disconnected');
  const [connectionMessage, setConnectionMessage] = useState(
    'Standby (Read-Only Gate) · 2007 Accord Pin 7 locked to 10,400 bps',
  );
  const [initSteps, setInitSteps] = useState<InitStepEvent[]>([]);
  const [isBursting, setIsBursting] = useState(false);

  // High-frequency circular ring buffer decoupled from React render cycle
  const ringBufferRef = useRef<CircularBuffer<DecodedKLineFrame>>(
    new CircularBuffer<DecodedKLineFrame>(BUFFER_CAPACITY),
  );
  const dirtyRef = useRef(false);
  const fpsTimestampsRef = useRef<number[]>([]);

  const [framesSnapshot, setFramesSnapshot] = useState<DecodedKLineFrame[]>(() => {
    const seeds = createSeedFrames();
    for (const s of seeds) {
      ringBufferRef.current.push(s);
    }
    return ringBufferRef.current.toArray(true);
  });
  const [totalProcessed, setTotalProcessed] = useState(ringBufferRef.current.totalProcessed);
  const [overflowCount, setOverflowCount] = useState(0);
  const [measuredFps, setMeasuredFps] = useState(0);

  const transportRef = useRef<KLineTransportManager | null>(null);

  if (!transportRef.current) {
    transportRef.current = new KLineTransportManager({
      onFrame: (frame) => {
        ringBufferRef.current.push(frame);
        fpsTimestampsRef.current.push(performance.now());
        dirtyRef.current = true;
      },
      onStateChange: (state, message) => {
        setConnectionState(state);
        setConnectionMessage(message);
        if (state !== 'connected') {
          setIsBursting(false);
        }
      },
      onInitStep: (step) => {
        setInitSteps((prev) => [step, ...prev].slice(0, 24));
      },
    });
  }

  // Batched ~12.5 FPS UI flush (80 ms) only when buffer is dirty -> minimal idle CPU
  useEffect(() => {
    const flushTimer = setInterval(() => {
      const now = performance.now();
      const recent = fpsTimestampsRef.current.filter((t) => now - t <= 1000);
      fpsTimestampsRef.current = recent;
      setMeasuredFps(recent.length);

      if (dirtyRef.current) {
        dirtyRef.current = false;
        const ring = ringBufferRef.current;
        setFramesSnapshot(ring.toArray(true));
        setTotalProcessed(ring.totalProcessed);
        setOverflowCount(ring.overflows);
      }
    }, 80);

    return () => {
      clearInterval(flushTimer);
      void transportRef.current?.disconnect();
    };
  }, []);

  const handleModeChange = useCallback((nextMode: TransportMode) => {
    setMode(nextMode);
    transportRef.current?.setMode(nextMode);
    setConnectionMessage(
      nextMode === 'webserial'
        ? 'USB Serial selected (Read-Only) · Click 5-Baud Init (0x33) to pair Pin 7 adapter'
        : 'ECU Simulator selected (Read-Only) · Click 5-Baud Init (0x33) to begin',
    );
  }, []);

  const handleVehicleProfileChange = useCallback((profile: VehicleProfile) => {
    setVehicleProfile(profile);
    transportRef.current?.setVehicleProfile(profile);
    if (profile === 'honda-accord-2007') {
      setBaudRate(10400);
    }
  }, []);

  const handleBaudChange = useCallback(
    async (nextBaud: KLineBaudRate) => {
      if (vehicleProfile === 'honda-accord-2007' && nextBaud !== 10400) {
        setBaudRate(10400);
        return;
      }
      setBaudRate(nextBaud);
      await transportRef.current?.setBaudRate(nextBaud);
    },
    [vehicleProfile],
  );

  const handleInitFiveBaud = useCallback(async () => {
    setInitSteps([]);
    await transportRef.current?.connectAndInitialize(false);
  }, []);

  const handleDisconnect = useCallback(async () => {
    await transportRef.current?.disconnect();
  }, []);

  const handleToggleConnect = useCallback(async () => {
    if (
      connectionState === 'connected' ||
      connectionState === 'initializing' ||
      connectionState === 'reconnecting'
    ) {
      await handleDisconnect();
    } else {
      await handleInitFiveBaud();
    }
  }, [connectionState, handleDisconnect, handleInitFiveBaud]);

  const handleSendSaeMode01 = useCallback(async (pid: number) => {
    const frame = buildKLineFrame(
      KLINE_ADDRESSES.HEADER_FUNCTIONAL_REQ,
      KLINE_ADDRESSES.TARGET_OBD_FUNCTIONAL,
      KLINE_ADDRESSES.SOURCE_TESTER,
      [0x01, pid & 0xff],
    );
    try {
      await transportRef.current?.sendRawBytes(frame, { protocolDialect: 'iso9141' });
    } catch {
      // Blocked or disconnected errors are already logged into the frame stream
    }
  }, []);

  const handleSendHondaPcmTable = useCallback(async (tableId: number) => {
    const frame = buildHondaKLineFrame(0x25, [0x71, tableId & 0xff]);
    try {
      await transportRef.current?.sendRawBytes(frame, { protocolDialect: 'honda-hds' });
    } catch {
      // Blocked or disconnected errors are already logged into the frame stream
    }
  }, []);

  const handleSendPcmTableFromAccordView = useCallback(
    async (tableId: number) => {
      await handleSendHondaPcmTable(tableId);
      setActiveView('monitor');
    },
    [handleSendHondaPcmTable],
  );

  const handleToggleBurst = useCallback(() => {
    const transport = transportRef.current;
    if (!transport) return;
    if (transport.isBurstStreaming()) {
      transport.stopBurstStream();
      setIsBursting(false);
    } else {
      transport.startBurstStream(120);
      setIsBursting(true);
    }
  }, []);

  const handleClearLog = useCallback(() => {
    ringBufferRef.current.clear();
    fpsTimestampsRef.current = [];
    setFramesSnapshot([]);
    setTotalProcessed(0);
    setOverflowCount(0);
    setMeasuredFps(0);
  }, []);

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100">
      <TopBar
        activeView={activeView}
        onNavigate={setActiveView}
        connectionState={connectionState}
        onToggleConnect={handleToggleConnect}
      />

      <main>
        {activeView === 'monitor' && (
          <LiveMonitorView
            mode={mode}
            onModeChange={handleModeChange}
            vehicleProfile={vehicleProfile}
            onVehicleProfileChange={handleVehicleProfileChange}
            baudRate={baudRate}
            onBaudRateChange={handleBaudChange}
            connectionState={connectionState}
            connectionMessage={connectionMessage}
            frames={framesSnapshot}
            totalProcessed={totalProcessed}
            bufferCapacity={BUFFER_CAPACITY}
            bufferSize={framesSnapshot.length}
            overflowCount={overflowCount}
            measuredFps={measuredFps}
            initSteps={initSteps}
            isBursting={isBursting}
            onInitFiveBaud={handleInitFiveBaud}
            onDisconnect={handleDisconnect}
            onSendSaeMode01={handleSendSaeMode01}
            onSendHondaPcmTable={handleSendHondaPcmTable}
            onToggleBurst={handleToggleBurst}
            onInjectChecksumError={() => transportRef.current?.injectChecksumError()}
            onInjectTruncated={() => transportRef.current?.injectTruncatedFrame()}
            onInjectTimeout={() => void transportRef.current?.injectTimeoutScenario()}
            onSimulateDisconnect={() => void transportRef.current?.simulateConnectionLoss()}
            onClearLog={handleClearLog}
          />
        )}

        {activeView === 'accord2007' && (
          <Accord2007View
            isConnected={connectionState === 'connected'}
            onSendHondaPcmTable={handleSendPcmTableFromAccordView}
          />
        )}

        {activeView === 'decoder' && <FrameDecoderView />}

        {activeView === 'android' && <NativeCodeView key="android" platform="android" />}
        {activeView === 'windows' && <NativeCodeView key="windows" platform="windows" />}
      </main>
    </div>
  );
}
