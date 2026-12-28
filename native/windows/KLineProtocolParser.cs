using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace KLineStudio.Windows.Protocol
{
    public enum FrameStatus { Valid, Error, Timeout }

    public sealed record DecodedService(
        byte ServiceId,
        string ServiceName,
        string ResponseType,
        string DecodedValue,
        string StatusText
    );

    public sealed record DecodedKLineFrame(
        DateTime Timestamp,
        byte[] RawBytes,
        byte? Header,
        byte? TargetAddress,
        byte? SourceAddress,
        byte? DataLength,
        byte[] DataBytes,
        byte? Checksum,
        bool ChecksumValid,
        FrameStatus Status,
        DecodedService Service,
        string? ErrorMessage = null,
        bool IsHondaHds = false
    )
    {
        public string TimestampText => Timestamp.ToString("HH:mm:ss.fff");
        public string RawHex => BitConverter.ToString(RawBytes).Replace("-", " ");

        public string ToFormattedLog()
        {
            if (Status == FrameStatus.Timeout)
                return $"[{TimestampText}] TIMEOUT after 2000ms | Service: {Service.ServiceName} | {Service.DecodedValue}";

            var dataHex = BitConverter.ToString(DataBytes).Replace("-", " ");
            var mark = Status == FrameStatus.Valid ? "✓" : "✕";
            return $"[{TimestampText}] {mark} Frame received Raw: {RawHex} " +
                   $"Header: {Header:X2} | Target: {TargetAddress:X2} | Source: {SourceAddress:X2} | " +
                   $"Length: {DataLength:X2} | Data: {dataHex} | Checksum: {Checksum:X2} {mark} " +
                   $"Service: {Service.ServiceName} (0x{Service.ServiceId:X2}) | Response: {Service.ResponseType} | Status: {Service.StatusText}";
        }
    }

    /// <summary>
    /// Thread-safe fixed-capacity Circular Ring Buffer for >=100 fps K-Line capture.
    /// </summary>
    public sealed class CircularFrameBuffer<T>
    {
        private readonly T?[] _buffer;
        private readonly object _sync = new();
        private int _head;
        private int _count;

        public long OverflowCount { get; private set; }
        public int Capacity => _buffer.Length;

        public CircularFrameBuffer(int capacity = 2048)
        {
            _buffer = new T?[capacity];
        }

        public void Push(T item)
        {
            lock (_sync)
            {
                if (_count == _buffer.Length) OverflowCount++;
                else _count++;
                _buffer[_head] = item;
                _head = (_head + 1) % _buffer.Length;
            }
        }

        public List<T> SnapshotLatestFirst()
        {
            lock (_sync)
            {
                var result = new List<T>(_count);
                int start = (_head - _count + _buffer.Length) % _buffer.Length;
                for (int i = _count - 1; i >= 0; i--)
                {
                    var item = _buffer[(start + i) % _buffer.Length];
                    if (item is not null) result.Add(item);
                }
                return result;
            }
        }
    }

    public static class KLineProtocolParser
    {
        public static byte CalculateChecksum(ReadOnlySpan<byte> bytes)
        {
            int sum = 0;
            foreach (byte b in bytes) sum = (sum + b) & 0xFF;
            return (byte)sum;
        }

        /// <summary>
        /// Honda OEM K-Line two's-complement SUM8 checksum: cc = (-sum(body)) & 0xFF.
        /// Example: 25 05 71 17 -> cc = 0x4E.
        /// </summary>
        public static byte CalculateHondaSum8(ReadOnlySpan<byte> bytes)
        {
            int sum = 0;
            foreach (byte b in bytes) sum = (sum + b) & 0xFF;
            return (byte)((-sum) & 0xFF);
        }

        public static byte[] BuildFrame(byte header, byte target, byte source, ReadOnlySpan<byte> data)
        {
            var frame = new byte[4 + data.Length + 1];
            frame[0] = header;
            frame[1] = target;
            frame[2] = source;
            frame[3] = (byte)data.Length;
            data.CopyTo(frame.AsSpan(4));
            frame[^1] = CalculateChecksum(frame.AsSpan(0, frame.Length - 1));
            return frame;
        }

        public static byte[] BuildHondaPcmTableRequest(byte tableId)
        {
            var frame = new byte[5];
            frame[0] = KLineConstants.HondaModePcmTable;
            frame[1] = 0x05;
            frame[2] = KLineConstants.HondaPcmSubTable;
            frame[3] = tableId;
            frame[4] = CalculateHondaSum8(frame.AsSpan(0, 4));
            return frame;
        }

        /// <summary>
        /// Transport-level Read-Only TX Allowlist.
        /// Permits ONLY SAE J1979 Mode 0x01 and Honda 25 05 71 XX requests while AllowKlineWrites is false.
        /// </summary>
        public static (bool Allowed, string Reason) IsAllowlistedReadOnlyFrame(
            byte[] frameBytes,
            bool allowWrites = KLineConstants.AllowKlineWrites)
        {
            if (frameBytes.Length == 0) return (false, "Blocked: empty frame.");
            if (allowWrites) return (true, "Writes explicitly enabled.");

            if (frameBytes.Length == 5 &&
                frameBytes[0] == KLineConstants.HondaModePcmTable &&
                frameBytes[1] == 0x05 &&
                frameBytes[2] == KLineConstants.HondaPcmSubTable)
            {
                byte expected = CalculateHondaSum8(frameBytes.AsSpan(0, 4));
                return frameBytes[4] == expected
                    ? (true, $"Allowlisted Honda PCM table 71/{frameBytes[3]:X2}")
                    : (false, $"Blocked: Honda 25 05 71 SUM8 mismatch (expected 0x{expected:X2})");
            }

            if (frameBytes.Length >= 7 && frameBytes.Length <= KLineConstants.MaxFrameBytes)
            {
                byte hdr = frameBytes[0], tgt = frameBytes[1], src = frameBytes[2], len = frameBytes[3], sid = frameBytes[4];
                if (hdr == 0x68 && tgt == 0x6A && src == 0xF1 && len is >= 2 and <= 7 && frameBytes.Length == 4 + len + 1 && sid == 0x01)
                {
                    byte expected = CalculateChecksum(frameBytes.AsSpan(0, frameBytes.Length - 1));
                    return frameBytes[^1] == expected
                        ? (true, $"Allowlisted SAE J1979 Mode 01 PID 0x{frameBytes[5]:X2}")
                        : (false, $"Blocked: Mode 01 checksum mismatch (expected 0x{expected:X2})");
                }
            }

            byte badSid = frameBytes.Length >= 5 ? frameBytes[4] : frameBytes[0];
            return (false, $"Read-Only Gate (AllowKlineWrites=false): blocked non-allowlisted SID/Mode 0x{badSid:X2}");
        }

        public static bool MatchesPendingRequest(byte[] reqBytes, DecodedKLineFrame rxFrame)
        {
            if (!rxFrame.ChecksumValid) return false;
            if (reqBytes.Length == 5 && reqBytes[0] == KLineConstants.HondaModePcmTable && reqBytes[2] == KLineConstants.HondaPcmSubTable)
            {
                return rxFrame.IsHondaHds && rxFrame.Header == KLineConstants.HondaModeReply;
            }
            if (reqBytes.Length >= 7 && reqBytes[4] == KLineConstants.SidObdCurrentData)
            {
                if (rxFrame.IsHondaHds) return false;
                if (rxFrame.Service.ResponseType == "Negative" && rxFrame.Service.ServiceId == 0x01) return true;
                byte pid = reqBytes[5];
                return rxFrame.DataBytes.Length >= 2 && rxFrame.DataBytes[0] == 0x41 && rxFrame.DataBytes[1] == pid;
            }
            return false;
        }

        public static DecodedKLineFrame ParseHondaFrame(byte[] raw, DateTime? timestamp = null, bool isRx = true, byte? pairedPcmTableId = null)
        {
            var ts = timestamp ?? DateTime.Now;
            if (raw.Length < 4)
            {
                return new DecodedKLineFrame(
                    ts, raw, raw.Length > 0 ? raw[0] : null, null, null, raw.Length > 1 ? raw[1] : null,
                    Array.Empty<byte>(), null, false, FrameStatus.Error,
                    new DecodedService(0, "TruncatedHondaFrame", "Unknown", $"Incomplete ({raw.Length}B)", "Corrupt"),
                    "Incomplete Honda frame", IsHondaHds: true);
            }

            byte mode = raw[0], totalLen = raw[1], actualSum = raw[^1];
            byte expectedSum = CalculateHondaSum8(raw.AsSpan(0, raw.Length - 1));
            bool csumValid = totalLen == raw.Length && actualSum == expectedSum;
            var payload = raw.AsSpan(2, raw.Length - 3).ToArray();
            string payloadHex = BitConverter.ToString(payload).Replace("-", " ");

            string summary = !csumValid
                ? $"SUM8 or length mismatch (expected csum 0x{expectedSum:X2}, got 0x{actualSum:X2})"
                : mode == KLineConstants.HondaModePcmTable && payload.Length >= 2 && payload[0] == 0x71
                    ? $"PCM Table 71/{payload[1]:X2} request (Scaling: UNKNOWN until J30A5 capture)"
                    : mode == KLineConstants.HondaModeReply
                        ? $"{(pairedPcmTableId.HasValue ? $"Table 71/{pairedPcmTableId.Value:X2} · " : "")}Raw Payload ({payload.Length}B): {payloadHex} · Scaling: UNKNOWN (unverified on J30A5 V6)"
                        : $"Honda Mode 0x{mode:X2} payload: {payloadHex}";

            string svcName = mode switch
            {
                KLineConstants.HondaModePcmTable => "HondaPcmTableRequest",
                KLineConstants.HondaModeReply => "HondaPcmReply",
                KLineConstants.HondaVsaModeWakeUp or KLineConstants.HondaVsaModeAcquireInfo
                    or KLineConstants.HondaVsaModeReadData or KLineConstants.HondaVsaModeStopComm => "HondaVsaAbsnk12",
                _ => "HondaKLineMode"
            };

            return new DecodedKLineFrame(
                ts, raw, mode, null, null, totalLen, payload, actualSum, csumValid,
                csumValid ? FrameStatus.Valid : FrameStatus.Error,
                new DecodedService(mode, svcName, isRx ? "Positive" : "Request", summary, csumValid ? "OK" : "SUM8 Error"),
                csumValid ? null : summary,
                IsHondaHds: true);
        }

        public static DecodedKLineFrame ParseFrame(byte[] raw, DateTime? timestamp = null, bool isRx = true)
        {
            var ts = timestamp ?? DateTime.Now;
            if (raw.Length < 6)
            {
                return new DecodedKLineFrame(
                    ts, raw,
                    raw.Length > 0 ? raw[0] : null,
                    raw.Length > 1 ? raw[1] : null,
                    raw.Length > 2 ? raw[2] : null,
                    raw.Length > 3 ? raw[3] : null,
                    Array.Empty<byte>(), null, false, FrameStatus.Error,
                    new DecodedService(0, "TruncatedFrame", "Unknown", $"Incomplete ({raw.Length} bytes)", "Corrupt"),
                    "Incomplete frame: minimum 6 bytes required.");
            }

            byte header = raw[0], target = raw[1], source = raw[2], length = raw[3];
            int expectedTotal = 4 + length + 1;
            if (length == 0 || expectedTotal > KLineConstants.MaxFrameBytes || raw.Length != expectedTotal)
            {
                return new DecodedKLineFrame(
                    ts, raw, header, target, source, length,
                    Array.Empty<byte>(), raw[^1], false, FrameStatus.Error,
                    new DecodedService(0, "ProtocolViolation", "Unknown", "Length mismatch", "Corrupt"),
                    $"Length byte ({length}) invalid or mismatches frame size ({raw.Length}).");
            }

            var data = raw.AsSpan(4, length).ToArray();
            byte actualCsum = raw[^1];
            byte expectedCsum = CalculateChecksum(raw.AsSpan(0, raw.Length - 1));
            bool checksumValid = actualCsum == expectedCsum;
            var service = DecodeService(data, isRx);

            var status = (!checksumValid || service.ResponseType == "Negative")
                ? FrameStatus.Error
                : FrameStatus.Valid;

            string? err = !checksumValid
                ? $"Checksum mismatch: expected 0x{expectedCsum:X2}, got 0x{actualCsum:X2}"
                : null;

            return new DecodedKLineFrame(ts, raw, header, target, source, length, data, actualCsum, checksumValid, status, service, err);
        }

        public static DecodedService DecodeService(byte[] data, bool isRx)
        {
            byte sid = data[0];
            if (sid == KLineConstants.SidNegativeResponse)
            {
                byte reqSid = data.Length > 1 ? data[1] : (byte)0;
                byte nrc = data.Length > 2 ? data[2] : (byte)0;
                string reqName = KLineConstants.ServiceNames.GetValueOrDefault(reqSid, $"Service 0x{reqSid:X2}");
                string nrcName = KLineConstants.NegativeResponseCodes.GetValueOrDefault(nrc, $"NRC 0x{nrc:X2}");
                return new DecodedService(reqSid, reqName, "Negative", nrcName, $"Negative ({nrcName})");
            }

            bool isPosOffset = (sid >= 0x41 && sid <= 0x7E) || (sid & 0xF0) == 0xC0;
            byte baseSid = isPosOffset ? (byte)(sid - 0x40) : sid;
            bool isPos = isPosOffset || (sid == KLineConstants.SidTesterPresent && isRx);
            string respType = isPos ? "Positive" : (!isRx ? "Request" : "Unknown");
            string name = KLineConstants.ServiceNames.GetValueOrDefault(baseSid, $"Service 0x{baseSid:X2}");

            string value = baseSid switch
            {
                KLineConstants.SidObdCurrentData => DecodeSaeMode01(data, isPos),
                KLineConstants.SidTesterPresent => "Keep-Alive Active",
                KLineConstants.SidDiagnosticSessionControl => data.Length > 1 ? $"Session 0x{data[1]:X2}" : "Session",
                KLineConstants.SidReadDataByIdentifier or KLineConstants.SidWriteDataByIdentifier when data.Length >= 3 =>
                    DecodeDid((ushort)((data[1] << 8) | data[2]), data.AsSpan(3).ToArray()),
                _ => BitConverter.ToString(data.Skip(1).ToArray()).Replace("-", " ")
            };

            return new DecodedService(baseSid, name, respType, value, isPos ? "OK" : "Sent");
        }

        private static string DecodeSaeMode01(byte[] data, bool isPos)
        {
            byte pid = data.Length > 1 ? data[1] : (byte)0;
            if (!isPos) return $"Request PID 0x{pid:X2}";
            return pid switch
            {
                0x0C when data.Length >= 4 => $"Engine RPM = {((data[2] << 8) | data[3]) / 4} rpm",
                0x05 when data.Length >= 3 => $"Coolant = {data[2] - 40} °C",
                0x0D when data.Length >= 3 => $"Vehicle Speed = {data[2]} km/h",
                _ => $"PID 0x{pid:X2}: {BitConverter.ToString(data.Skip(2).ToArray()).Replace("-", " ")}"
            };
        }

        private static string DecodeDid(ushort did, byte[] payload) => did switch
        {
            0x010C when payload.Length >= 2 => $"Engine RPM = {((payload[0] << 8) | payload[1]) / 4} rpm",
            0x0105 when payload.Length >= 1 => $"Coolant = {payload[0] - 40} °C",
            0xF190 => $"VIN = {Encoding.ASCII.GetString(payload)}",
            _ => $"DID 0x{did:X4}: {BitConverter.ToString(payload).Replace("-", " ")}"
        };

        /// <summary>
        /// Validates 2007 Honda Accord 500 kbps F-CAN B7[3:0] nibble-sum checksum (0x1F4 excluded).
        /// Simulator-only research reference (Small-ed1/accord-can-research; NOT on DLC Pin 7).
        /// </summary>
        public static bool ValidateAccordCanNibbleSum(int canId, ReadOnlySpan<byte> data)
        {
            if (data.Length != 8) return false;
            if (canId == KLineConstants.HondaFCanOdometer1F4) return true;
            int nibbleSum = 0;
            foreach (byte b in data)
                nibbleSum += (b >> 4) + (b & 0x0F);
            return (nibbleSum & 0x0F) == 0;
        }
    }
}
