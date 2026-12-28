using System.Collections.Generic;

namespace KLineStudio.Windows.Protocol
{
    /// <summary>
    /// ISO 9141-2 / ISO 14230-4 (KWP2000) Constants for OBD-II Pin 7 (K-Line).
    /// Read-only safety hardened for 2007 Honda Accord J30A5 V6 (10,400 baud locked).
    /// </summary>
    public static class KLineConstants
    {
        // Compile-time Read-Only Gate (default OFF — no writes permitted on Pin 7)
        public const bool AllowKlineWrites = false;

        public static readonly int[] SupportedBaudRates = { 10400, 9600, 19200, 38400, 57600, 115200 };
        public const int DefaultBaudRate = 10400;

        // 5-Baud Initialization sequence constants & serial framing safety bounds
        public const byte Init5BaudAddress = 0x33;
        public const int FiveBaudBitPeriodMs = 200; // 200 ms per bit (2.0 s per byte)
        public const byte SyncByte = 0x55;
        public const byte InvertedInitAck = 0xCC; // ~0x33 ECU confirmation
        public const int W4DelayMs = 25;
        public const int ResponseTimeoutMs = 2000;
        public const int InterByteTimeoutMs = 150;
        public const int MaxFrameBytes = 64;
        public const int MaxReadRetries = 2;

        // Standard Frame Addresses
        public const byte HeaderFunctionalReq = 0x68;
        public const byte HeaderFunctionalRes = 0x48;
        public const byte TargetObdFunctional = 0x6A;
        public const byte TargetTesterRes = 0x6B;
        public const byte SourceTester = 0xF1;
        public const byte SourceEcuEngine = 0x10;

        // Service IDs (SIDs)
        public const byte SidObdCurrentData = 0x01;
        public const byte SidDiagnosticSessionControl = 0x10;
        public const byte SidEcuReset = 0x11;
        public const byte SidReadDataByLocalId = 0x21;
        public const byte SidReadDataByIdentifier = 0x22;
        public const byte SidWriteDataByIdentifier = 0x2E;
        public const byte SidTesterPresent = 0x3E;
        public const byte SidStartCommunication = 0x81;
        public const byte SidNegativeResponse = 0x7F;

        // 2007 Honda Accord PCM K-Line Bundled Table Mode (NinePfive ISO-9141.md: 25 05 71 XX)
        // Scaling & byte offsets remain UNKNOWN until verified on a real J30A5 V6 capture.
        public const byte HondaModeReply = 0x00;
        public const byte HondaModePcmTable = 0x25;
        public const byte HondaPcmSubTable = 0x71;

        // Separate VSA / ABS (ABSNK12) K-Line Modes (NOT PCM; blocked by PCM read-only gate)
        public const byte HondaVsaModeWakeUp = 0xFE;
        public const byte HondaVsaModeAcquireInfo = 0x7D;
        public const byte HondaVsaModeReadData = 0xA0;
        public const byte HondaVsaModeStopComm = 0xAD;

        // 2007 Honda Accord 2.4L 4-cyl 500 kbps F-CAN Research Reference IDs (NOT on DLC Pin 7)
        public const int HondaFCanBitrate = 500_000;
        public const int HondaFCanThrottle0A6 = 0x0A6;
        public const int HondaFCanSpeed0C8 = 0x0C8;
        public const int HondaFCanStatus0D4 = 0x0D4;
        public const int HondaFCanEngine12C = 0x12C;
        public const int HondaFCanGear188 = 0x188;
        public const int HondaFCanOdometer1F4 = 0x1F4;
        public const int HondaFCanOilLife20C = 0x20C;
        public const int HondaFCanBody405 = 0x405;

        public static readonly IReadOnlyDictionary<byte, string> ServiceNames = new Dictionary<byte, string>
        {
            [0x01] = "ShowCurrentData",
            [0x10] = "DiagnosticSessionControl",
            [0x11] = "ECUReset",
            [0x21] = "ReadDataByLocalIdentifier",
            [0x22] = "ReadDataByIdentifier",
            [0x2E] = "WriteDataByIdentifier",
            [0x3E] = "TesterPresent",
            [0x81] = "StartCommunication",
            [0x82] = "StopCommunication",
        };

        public static readonly IReadOnlyDictionary<byte, string> NegativeResponseCodes = new Dictionary<byte, string>
        {
            [0x10] = "GeneralReject",
            [0x11] = "ServiceNotSupported",
            [0x12] = "SubFunctionNotSupported",
            [0x13] = "IncorrectMessageLength",
            [0x22] = "ConditionsNotCorrect",
            [0x31] = "RequestOutOfRange",
            [0x33] = "SecurityAccessDenied",
            [0x78] = "ResponsePending",
        };
    }
}
