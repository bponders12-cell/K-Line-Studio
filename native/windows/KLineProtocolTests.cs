using Xunit;
using KLineStudio.Windows.Protocol;

namespace KLineStudio.Windows.Tests
{
    public class KLineProtocolTests
    {
        [Fact]
        public void CalculateChecksum_SumsBytesModulo256()
        {
            byte[] body = { 0x48, 0x6B, 0x10, 0x02, 0x3E, 0x00 };
            Assert.Equal(0x03, KLineProtocolParser.CalculateChecksum(body));
        }

        [Fact]
        public void ParseFrame_DecodesSaeMode01RpmResponse()
        {
            byte[] raw = KLineProtocolParser.BuildFrame(0x48, 0x6B, 0x10, new byte[] { 0x41, 0x0C, 0x25, 0x80 });
            var decoded = KLineProtocolParser.ParseFrame(raw, isRx: true);

            Assert.Equal(FrameStatus.Valid, decoded.Status);
            Assert.Contains("2400 rpm", decoded.Service.DecodedValue);
        }

        [Fact]
        public void HondaPcmTable71_17_ChecksumAndUnknownScaling()
        {
            byte[] req = KLineProtocolParser.BuildHondaPcmTableRequest(0x17);
            Assert.Equal(new byte[] { 0x25, 0x05, 0x71, 0x17, 0x4E }, req);
            Assert.True(KLineProtocolParser.IsAllowlistedReadOnlyFrame(req, allowWrites: false).Allowed);

            byte[] repBody = { 0x00, 0x07, 0x12, 0x34, 0x56, 0x78 };
            byte[] rep = new byte[7];
            repBody.CopyTo(rep, 0);
            rep[6] = KLineProtocolParser.CalculateHondaSum8(repBody);
            var decoded = KLineProtocolParser.ParseHondaFrame(rep, isRx: true, pairedPcmTableId: 0x17);

            Assert.Equal(FrameStatus.Valid, decoded.Status);
            Assert.Contains("UNKNOWN", decoded.Service.DecodedValue);
        }

        [Fact]
        public void ReadOnlyAllowlist_BlocksWritesSessionsResetsAndArbitraryFrames()
        {
            byte[] writeReq = KLineProtocolParser.BuildFrame(0x68, 0x6A, 0xF1, new byte[] { 0x2E, 0x26, 0x12, 0x01 });
            byte[] sessionReq = KLineProtocolParser.BuildFrame(0x68, 0x6A, 0xF1, new byte[] { 0x10, 0x03 });
            byte[] resetReq = KLineProtocolParser.BuildFrame(0x68, 0x6A, 0xF1, new byte[] { 0x11, 0x01 });
            byte[] arbitrary = { 0xFE, 0x04, 0x91, 0x6D };

            Assert.False(KLineProtocolParser.IsAllowlistedReadOnlyFrame(writeReq, allowWrites: false).Allowed);
            Assert.False(KLineProtocolParser.IsAllowlistedReadOnlyFrame(sessionReq, allowWrites: false).Allowed);
            Assert.False(KLineProtocolParser.IsAllowlistedReadOnlyFrame(resetReq, allowWrites: false).Allowed);
            Assert.False(KLineProtocolParser.IsAllowlistedReadOnlyFrame(arbitrary, allowWrites: false).Allowed);
        }

        [Fact]
        public void ParseFrame_FlagsNegativeResponse0x7F()
        {
            byte[] raw = KLineProtocolParser.BuildFrame(0x48, 0x6B, 0x10, new byte[] { 0x7F, 0x2E, 0x33 });
            var decoded = KLineProtocolParser.ParseFrame(raw, isRx: true);

            Assert.Equal(FrameStatus.Error, decoded.Status);
            Assert.Equal("SecurityAccessDenied", decoded.Service.DecodedValue);
        }

        [Fact]
        public void ParseFrame_RejectsBadChecksumAndTruncatedFrame()
        {
            byte[] badCsum = { 0x48, 0x6B, 0x10, 0x02, 0x3E, 0x00, 0x36 };
            Assert.Equal(FrameStatus.Error, KLineProtocolParser.ParseFrame(badCsum).Status);

            byte[] truncated = { 0x48, 0x6B, 0x10 };
            Assert.Equal(FrameStatus.Error, KLineProtocolParser.ParseFrame(truncated).Status);
        }
    }
}
