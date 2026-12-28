import androidConstants from '../../native/android/KLineConstants.kt?raw';
import androidParser from '../../native/android/KLineProtocolParser.kt?raw';
import androidSerial from '../../native/android/KLineSerialManager.kt?raw';
import androidUi from '../../native/android/KLineMonitorScreen.kt?raw';
import androidTests from '../../native/android/KLineProtocolParserTest.kt?raw';

import winConstants from '../../native/windows/KLineConstants.cs?raw';
import winParser from '../../native/windows/KLineProtocolParser.cs?raw';
import winSerial from '../../native/windows/KLineSerialTransport.cs?raw';
import winXaml from '../../native/windows/MainWindow.xaml?raw';
import winCodeBehind from '../../native/windows/MainWindow.xaml.cs?raw';
import winTests from '../../native/windows/KLineProtocolTests.cs?raw';

export type NativePlatform = 'android' | 'windows';

export interface NativeCodeFile {
  id: string;
  platform: NativePlatform;
  filename: string;
  layer: 'Protocol' | 'Hardware Serial' | 'UI Layer' | 'Unit Tests';
  language: 'kotlin' | 'csharp' | 'xml';
  summary: string;
  content: string;
}

export const NATIVE_CODE_FILES: NativeCodeFile[] = [
  {
    id: 'android-constants',
    platform: 'android',
    filename: 'KLineConstants.kt',
    layer: 'Protocol',
    language: 'kotlin',
    summary: 'ISO 9141-2 / KWP2000 service IDs, 5-baud timing, baud rates, DIDs, and NRCs.',
    content: androidConstants,
  },
  {
    id: 'android-parser',
    platform: 'android',
    filename: 'KLineProtocolParser.kt',
    layer: 'Protocol',
    language: 'kotlin',
    summary: 'Modulo-256 checksum validator, CircularFrameBuffer, 0x6X/0x7F service decoder, and log examples.',
    content: androidParser,
  },
  {
    id: 'android-serial',
    platform: 'android',
    filename: 'KLineSerialManager.kt',
    layer: 'Hardware Serial',
    language: 'kotlin',
    summary: 'usb-serial-for-android transport with 5-baud 0x33 bit-banging, 2s timeout, and 12 FPS flow throttling.',
    content: androidSerial,
  },
  {
    id: 'android-ui',
    platform: 'android',
    filename: 'KLineMonitorScreen.kt',
    layer: 'UI Layer',
    language: 'kotlin',
    summary: 'Jetpack Compose real-time monitor with read-only gate and minimal SAE Mode 01 / Honda 71/17 example.',
    content: androidUi,
  },
  {
    id: 'android-tests',
    platform: 'android',
    filename: 'KLineProtocolParserTest.kt',
    layer: 'Unit Tests',
    language: 'kotlin',
    summary: 'JUnit test suite for checksum math, Honda 25 05 71 17 4E SUM8, read-only allowlist, and error handling.',
    content: androidTests,
  },
  {
    id: 'win-constants',
    platform: 'windows',
    filename: 'KLineConstants.cs',
    layer: 'Protocol',
    language: 'csharp',
    summary: 'C# constants for K-Line baud rates (10.4k–115.2k), 5-baud timing, read-only gate, SIDs, and NRCs.',
    content: winConstants,
  },
  {
    id: 'win-parser',
    platform: 'windows',
    filename: 'KLineProtocolParser.cs',
    layer: 'Protocol',
    language: 'csharp',
    summary: 'Thread-safe CircularFrameBuffer<T>, frame parser, modulo-256 & SUM8 checksums, and read-only allowlist.',
    content: winParser,
  },
  {
    id: 'win-serial',
    platform: 'windows',
    filename: 'KLineSerialTransport.cs',
    layer: 'Hardware Serial',
    language: 'csharp',
    summary: 'System.IO.Ports Pin 7 transport with BreakState 5-baud 0x33 init, TX echo strip, resync, and max 2 retries.',
    content: winSerial,
  },
  {
    id: 'win-xaml',
    platform: 'windows',
    filename: 'MainWindow.xaml',
    layer: 'UI Layer',
    language: 'xml',
    summary: 'WPF dark instrument layout with COM port selector, read-only gate indicator, and color-coded ListView.',
    content: winXaml,
  },
  {
    id: 'win-cs',
    platform: 'windows',
    filename: 'MainWindow.xaml.cs',
    layer: 'UI Layer',
    language: 'csharp',
    summary: 'WPF code-behind with 12.5 FPS DispatcherTimer and minimal read-only SAE Mode 01 / Honda 71/17 example.',
    content: winCodeBehind,
  },
  {
    id: 'win-tests',
    platform: 'windows',
    filename: 'KLineProtocolTests.cs',
    layer: 'Unit Tests',
    language: 'csharp',
    summary: 'xUnit test suite validating checksums, Honda 25 05 71 17 4E SUM8, allowlist blocking, and edge cases.',
    content: winTests,
  },
];
