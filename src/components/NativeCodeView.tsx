import { useMemo, useState } from 'react';
import { Check, Copy, Download, FileCode2 } from 'lucide-react';
import {
  NATIVE_CODE_FILES,
  NativeCodeFile,
  NativePlatform,
} from '../data/nativeCodeCatalog';

interface NativeCodeViewProps {
  platform: NativePlatform;
}

export function NativeCodeView({ platform }: NativeCodeViewProps) {
  const files = useMemo(
    () => NATIVE_CODE_FILES.filter((f) => f.platform === platform),
    [platform],
  );

  const [selectedFileId, setSelectedFileId] = useState<string>(files[0]?.id ?? '');
  const [copied, setCopied] = useState(false);

  const activeFile: NativeCodeFile =
    files.find((f) => f.id === selectedFileId) ?? files[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors in headless mode
    }
  };

  const handleDownload = () => {
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFile.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const lines = useMemo(() => activeFile.content.split('\n'), [activeFile]);

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
      {/* Header Summary */}
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">
            {platform === 'android'
              ? 'Android Jetpack Compose (Kotlin) Implementation'
              : 'Windows C# WPF (.NET 8) Implementation'}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {platform === 'android'
              ? 'Modular architecture separating usb-serial-for-android hardware transport, ISO 9141-2/KWP2000 protocol parsing, Compose UI, and JUnit tests.'
              : 'Modular architecture separating System.IO.Ports Pin 7 transport, thread-safe CircularFrameBuffer protocol parser, WPF DispatcherTimer UI, and xUnit tests.'}
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <span>{files.length} modular source files</span>
          <span aria-hidden="true">·</span>
          <span>5-baud 0x33 init + read-only SAE Mode 01 / Honda 25 05 71 example (uncompiled reference)</span>
        </div>
      </div>

      {/* File Explorer + Code Viewer */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* File Tree */}
        <aside className="space-y-2 lg:col-span-3">
          {files.map((file) => {
            const active = file.id === activeFile.id;
            return (
              <button
                key={file.id}
                type="button"
                onClick={() => setSelectedFileId(file.id)}
                className={`w-full rounded-lg border p-3 text-left transition-colors ${
                  active
                    ? 'border-cyan-500/60 bg-cyan-500/10'
                    : 'border-slate-800 bg-[#111722] hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 font-mono text-xs font-semibold text-slate-100">
                    <FileCode2 className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                    {file.filename}
                  </span>
                  <span className="text-[11px] text-slate-400">{file.layer}</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                  {file.summary}
                </p>
              </button>
            );
          })}
        </aside>

        {/* Source Code Viewer */}
        <section className="overflow-hidden rounded-lg border border-slate-800 bg-[#111722] lg:col-span-9">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
            <div className="flex items-center gap-3 text-xs">
              <span className="font-mono font-semibold text-slate-100">
                {activeFile.filename}
              </span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="text-slate-400">{activeFile.layer}</span>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="font-mono tabular-nums text-slate-400">
                {lines.length} lines
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-slate-600"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copied ? 'Copied' : 'Copy Code'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownload}
                className="inline-flex items-center gap-1.5 rounded-md bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-cyan-400"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download</span>
              </button>
            </div>
          </div>

          <div className="max-h-[620px] overflow-auto bg-[#0B0F17] p-4">
            <table className="w-full border-collapse font-mono text-xs leading-relaxed">
              <tbody>
                {lines.map((line, i) => (
                  <tr key={i} className="hover:bg-slate-800/30">
                    <td className="w-10 select-none pr-4 text-right tabular-nums text-slate-600">
                      {i + 1}
                    </td>
                    <td className="whitespace-pre text-slate-200">{line || ' '}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
