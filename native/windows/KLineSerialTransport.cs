using System;
using System.Collections.Generic;
using System.IO.Ports;
using System.Threading;
using System.Threading.Tasks;
using KLineStudio.Windows.Protocol;

namespace KLineStudio.Windows.Hardware
{
    /// <summary>
    /// Windows System.IO.Ports Serial Communication Layer for OBD-II Pin 7 USB-to-Serial Adapters.
    /// Safety hardened:
    ///  - Transport-level allowlist (SAE Mode 01 & Honda 25 05 71 XX only while AllowKlineWrites=false)
    ///  - Complete 5-baud 0x33 handshake verifying 0x55, W4=25ms, ~KW2, and ~0x33 (0xCC), failing closed
    ///  - Single-wire Pin 7 TX echo cancellation before RX framing
    ///  - Inter-byte timeout purge (150 ms), max frame length (64B), and header resync
    ///  - Request-correlated timeout tracking with max 2 read retries
    /// </summary>
    public sealed class KLineSerialTransport : IDisposable
    {
        private SerialPort? _port;
        private CancellationTokenSource? _cts;
        private readonly List<byte> _rxAccumulator = new(256);
        private readonly Queue<byte> _txEchoQueue = new();
        private readonly object _rxLock = new();
        private DateTime _lastRxByteUtc = DateTime.MinValue;
        private byte? _lastHondaPcmTableId;
        private readonly bool _isHondaAccord2007;

        private sealed record PendingRequest(byte[] RawTx, TaskCompletionSource<DecodedKLineFrame> Tcs);
        private readonly List<PendingRequest> _pendingRequests = new();

        public CircularFrameBuffer<DecodedKLineFrame> FrameBuffer { get; } = new(2048);

        public event Action<string>? ConnectionStateChanged;

        public KLineSerialTransport(bool isHondaAccord2007 = true)
        {
            _isHondaAccord2007 = isHondaAccord2007;
        }

        public async Task<bool> ConnectAndFiveBaudInitAsync(string comPortName, int baudRate = KLineConstants.DefaultBaudRate)
        {
            Disconnect();
            _cts = new CancellationTokenSource();
            int effectiveBaud = _isHondaAccord2007 ? KLineConstants.DefaultBaudRate : baudRate;

            try
            {
                _port = new SerialPort(comPortName, effectiveBaud, Parity.None, 8, StopBits.One)
                {
                    ReadTimeout = 500,
                    WriteTimeout = 500
                };
                _port.Open();
                lock (_rxLock)
                {
                    _rxAccumulator.Clear();
                    _txEchoQueue.Clear();
                }

                // 1. Send 0x33 at 5 baud (200 ms/bit via SerialPort.BreakState)
                ConnectionStateChanged?.Invoke("Initializing 5-baud (0x33)...");
                await SendFiveBaudAddressAsync(_port, KLineConstants.Init5BaudAddress, _cts.Token);

                // 2. Read Sync 0x55 + KW1 + KW2
                var syncBuf = await ReadExactBytesAsync(_port, 3, 1000, _cts.Token);
                if (syncBuf.Length < 3 || syncBuf[0] != KLineConstants.SyncByte)
                {
                    ConnectionStateChanged?.Invoke("Init Failed Closed: Sync byte 0x55 missing/invalid");
                    Disconnect();
                    return false;
                }

                // 3. Wait W4 (25 ms), send ~KW2, skip optional Pin 7 ~KW2 echo, verify ~0x33 (0xCC)
                await Task.Delay(KLineConstants.W4DelayMs, _cts.Token);
                byte kw2Inv = (byte)~syncBuf[2];
                _port.Write(new[] { kw2Inv }, 0, 1);

                var ack1 = await ReadExactBytesAsync(_port, 1, 500, _cts.Token);
                if (ack1.Length == 0)
                {
                    ConnectionStateChanged?.Invoke("Init Failed Closed: Timeout waiting for 0xCC");
                    Disconnect();
                    return false;
                }

                byte ackByte = ack1[0];
                if (ackByte == kw2Inv)
                {
                    var ack2 = await ReadExactBytesAsync(_port, 1, 500, _cts.Token);
                    if (ack2.Length == 0)
                    {
                        ConnectionStateChanged?.Invoke("Init Failed Closed: Saw ~KW2 echo, timed out waiting for 0xCC");
                        Disconnect();
                        return false;
                    }
                    ackByte = ack2[0];
                }

                if (ackByte != KLineConstants.InvertedInitAck)
                {
                    ConnectionStateChanged?.Invoke($"Init Failed Closed: Expected 0xCC, got 0x{ackByte:X2}");
                    Disconnect();
                    return false;
                }

                ConnectionStateChanged?.Invoke($"Connected Read-Only ({comPortName} @ {effectiveBaud} bps)");
                _ = Task.Run(() => ReadLoopAsync(_cts.Token));
                return true;
            }
            catch (Exception ex)
            {
                ConnectionStateChanged?.Invoke($"Connection error: {ex.Message}");
                Disconnect();
                return false;
            }
        }

        private static async Task<byte[]> ReadExactBytesAsync(SerialPort port, int count, int timeoutMs, CancellationToken ct)
        {
            var outBuf = new List<byte>(count);
            var tmp = new byte[16];
            var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);

            while (outBuf.Count < count)
            {
                int remainingMs = (int)(deadline - DateTime.UtcNow).TotalMilliseconds;
                if (remainingMs <= 0) break;

                using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                timeoutCts.CancelAfter(remainingMs);
                try
                {
                    int n = await port.BaseStream.ReadAsync(tmp, 0, Math.Min(tmp.Length, count - outBuf.Count), timeoutCts.Token);
                    if (n <= 0) break;
                    for (int i = 0; i < n; i++) outBuf.Add(tmp[i]);
                }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested)
                {
                    break;
                }
            }
            return outBuf.ToArray();
        }

        private static async Task SendFiveBaudAddressAsync(SerialPort port, byte address, CancellationToken ct)
        {
            port.BreakState = true;
            await Task.Delay(KLineConstants.FiveBaudBitPeriodMs, ct);
            for (int bit = 0; bit < 8; bit++)
            {
                bool isOne = ((address >> bit) & 1) == 1;
                port.BreakState = !isOne;
                await Task.Delay(KLineConstants.FiveBaudBitPeriodMs, ct);
            }
            port.BreakState = false;
            await Task.Delay(KLineConstants.FiveBaudBitPeriodMs, ct);
        }

        private async Task ReadLoopAsync(CancellationToken ct)
        {
            var chunk = new byte[256];
            while (!ct.IsCancellationRequested && _port is { IsOpen: true })
            {
                try
                {
                    int len = await _port.BaseStream.ReadAsync(chunk, 0, chunk.Length, ct);
                    var now = DateTime.UtcNow;
                    lock (_rxLock)
                    {
                        if (_rxAccumulator.Count > 0 && (now - _lastRxByteUtc).TotalMilliseconds > KLineConstants.InterByteTimeoutMs)
                        {
                            _rxAccumulator.Clear();
                        }
                        if (len > 0)
                        {
                            IngestChunkLocked(chunk, len, now);
                        }
                    }
                }
                catch (OperationCanceledException) { break; }
                catch
                {
                    ConnectionStateChanged?.Invoke("Serial port disconnected");
                    break;
                }
            }
        }

        private void IngestChunkLocked(byte[] chunk, int len, DateTime nowUtc)
        {
            for (int i = 0; i < len; i++)
            {
                byte b = chunk[i];
                if (_rxAccumulator.Count == 0 && _txEchoQueue.Count > 0)
                {
                    if (b == _txEchoQueue.Peek())
                    {
                        _txEchoQueue.Dequeue();
                        continue;
                    }
                    _txEchoQueue.Clear();
                }
                _rxAccumulator.Add(b);
                _lastRxByteUtc = nowUtc;
            }
            ExtractFramesLocked();
        }

        private void ExtractFramesLocked()
        {
            while (_rxAccumulator.Count > 0)
            {
                byte first = _rxAccumulator[0];
                if (_isHondaAccord2007 && (first == 0x00 || first == 0x25))
                {
                    if (_rxAccumulator.Count < 4) break;
                    int totalLen = _rxAccumulator[1];
                    if (totalLen < 4 || totalLen > KLineConstants.MaxFrameBytes)
                    {
                        _rxAccumulator.RemoveAt(0);
                        continue;
                    }
                    if (_rxAccumulator.Count < totalLen) break;
                    var raw = _rxAccumulator.GetRange(0, totalLen).ToArray();
                    _rxAccumulator.RemoveRange(0, totalLen);
                    var decoded = KLineProtocolParser.ParseHondaFrame(raw, isRx: true, pairedPcmTableId: _lastHondaPcmTableId);
                    CompleteMatchingPending(decoded);
                    FrameBuffer.Push(decoded);
                    continue;
                }

                if (first != 0x48 && first != 0x68 && (first & 0xF0) != 0x80 && (first & 0xF0) != 0xC0)
                {
                    _rxAccumulator.RemoveAt(0);
                    continue;
                }

                if (_rxAccumulator.Count < 4) break;
                int payloadLen = _rxAccumulator[3];
                int totalIsoLen = 4 + payloadLen + 1;
                if (payloadLen == 0 || totalIsoLen > KLineConstants.MaxFrameBytes)
                {
                    _rxAccumulator.RemoveAt(0);
                    continue;
                }
                if (_rxAccumulator.Count < totalIsoLen) break;

                var frame = _rxAccumulator.GetRange(0, totalIsoLen).ToArray();
                _rxAccumulator.RemoveRange(0, totalIsoLen);
                var isoDecoded = KLineProtocolParser.ParseFrame(frame, isRx: true);
                CompleteMatchingPending(isoDecoded);
                FrameBuffer.Push(isoDecoded);
            }
        }

        private void CompleteMatchingPending(DecodedKLineFrame rxFrame)
        {
            lock (_pendingRequests)
            {
                for (int i = 0; i < _pendingRequests.Count; i++)
                {
                    if (KLineProtocolParser.MatchesPendingRequest(_pendingRequests[i].RawTx, rxFrame))
                    {
                        var matched = _pendingRequests[i];
                        _pendingRequests.RemoveAt(i);
                        matched.Tcs.TrySetResult(rxFrame);
                        return;
                    }
                }
            }
        }

        public Task SendCommandAsync(byte[] data)
        {
            var tx = KLineProtocolParser.BuildFrame(
                KLineConstants.HeaderFunctionalReq,
                KLineConstants.TargetObdFunctional,
                KLineConstants.SourceTester,
                data);
            return SendRawBytesAsync(tx);
        }

        public Task SendHondaPcmTableRequestAsync(byte tableId)
        {
            return SendRawBytesAsync(KLineProtocolParser.BuildHondaPcmTableRequest(tableId));
        }

        public async Task SendRawBytesAsync(byte[] tx)
        {
            var (allowed, reason) = KLineProtocolParser.IsAllowlistedReadOnlyFrame(tx, KLineConstants.AllowKlineWrites);
            if (!allowed)
            {
                FrameBuffer.Push(new DecodedKLineFrame(
                    DateTime.Now, tx, tx.Length > 0 ? tx[0] : null, null, null, null,
                    Array.Empty<byte>(), null, false, FrameStatus.Error,
                    new DecodedService(0, "ReadOnlyGate", "Blocked", reason, "BLOCKED"),
                    reason));
                throw new InvalidOperationException(reason);
            }

            if (_port is not { IsOpen: true }) return;

            bool isHonda = tx[0] == KLineConstants.HondaModePcmTable;
            if (isHonda && tx.Length >= 4) _lastHondaPcmTableId = tx[3];

            for (int attempt = 0; attempt <= KLineConstants.MaxReadRetries; attempt++)
            {
                var pending = new PendingRequest(tx, new TaskCompletionSource<DecodedKLineFrame>(TaskCreationOptions.RunContinuationsAsynchronously));
                lock (_pendingRequests) _pendingRequests.Add(pending);
                lock (_rxLock)
                {
                    foreach (byte b in tx) _txEchoQueue.Enqueue(b);
                }

                var parsedTx = isHonda
                    ? KLineProtocolParser.ParseHondaFrame(tx, isRx: false, pairedPcmTableId: _lastHondaPcmTableId)
                    : KLineProtocolParser.ParseFrame(tx, isRx: false);
                FrameBuffer.Push(parsedTx);
                _port.Write(tx, 0, tx.Length);

                var winner = await Task.WhenAny(pending.Tcs.Task, Task.Delay(KLineConstants.ResponseTimeoutMs));
                lock (_pendingRequests) _pendingRequests.Remove(pending);
                if (winner == pending.Tcs.Task) return;

                string msg = attempt < KLineConstants.MaxReadRetries
                    ? $"Retry {attempt + 1}/{KLineConstants.MaxReadRetries} after 2000 ms timeout"
                    : $"Aborted after {KLineConstants.MaxReadRetries} retries (no ECU response)";
                FrameBuffer.Push(new DecodedKLineFrame(
                    DateTime.Now, Array.Empty<byte>(), null, null, null, null,
                    Array.Empty<byte>(), null, false,
                    attempt < KLineConstants.MaxReadRetries ? FrameStatus.Timeout : FrameStatus.Error,
                    parsedTx.Service with
                    {
                        DecodedValue = msg,
                        StatusText = attempt < KLineConstants.MaxReadRetries ? "Retrying" : "Retry Exhausted"
                    },
                    msg, IsHondaHds: isHonda));
            }
        }

        public void Disconnect()
        {
            _cts?.Cancel();
            lock (_pendingRequests)
            {
                foreach (var p in _pendingRequests) p.Tcs.TrySetCanceled();
                _pendingRequests.Clear();
            }
            lock (_rxLock)
            {
                _txEchoQueue.Clear();
                _rxAccumulator.Clear();
            }
            if (_port is { IsOpen: true }) _port.Close();
            _port?.Dispose();
            _port = null;
        }

        public void Dispose() => Disconnect();
    }
}
