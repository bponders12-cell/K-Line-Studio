import type { ConnectionState } from '../hardware/klineTransport';

export type AppView = 'monitor' | 'accord2007' | 'decoder' | 'android' | 'windows';

interface TopBarProps {
  activeView: AppView;
  onNavigate: (view: AppView) => void;
  connectionState: ConnectionState;
  onToggleConnect: () => void;
}

const NAV_ITEMS: { id: AppView; label: string; mobileLabel: string }[] = [
  { id: 'monitor', label: 'Live Monitor', mobileLabel: 'Monitor' },
  { id: 'accord2007', label: '2007 Accord', mobileLabel: 'Accord 07' },
  { id: 'decoder', label: 'Frame Decoder', mobileLabel: 'Decoder' },
  { id: 'android', label: 'Android Kotlin', mobileLabel: 'Android' },
  { id: 'windows', label: 'Windows WPF', mobileLabel: 'Windows' },
];

export function TopBar({
  activeView,
  onNavigate,
  connectionState,
  onToggleConnect,
}: TopBarProps) {
  const isConnected =
    connectionState === 'connected' ||
    connectionState === 'initializing' ||
    connectionState === 'reconnecting';

  return (
    <header className="border-b border-slate-800 bg-[#0D121C]">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6">
        {/* Zone 1: Single-line brand wordmark */}
        <a
          href="#monitor"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('monitor');
          }}
          className="text-base font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
        >
          K-Line Studio
        </a>

        {/* Zone 2: 4 single-line navigation links (desktop) */}
        <nav aria-label="Primary sections" className="hidden md:flex items-center gap-7">
          {NAV_ITEMS.map((item) => {
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`relative py-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                  active
                    ? 'text-cyan-400'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {item.label}
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 bg-cyan-400" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 primary action */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={onToggleConnect}
            className={`rounded-md px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
              isConnected
                ? 'border border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700'
                : 'bg-cyan-500 text-slate-950 hover:bg-cyan-400'
            }`}
          >
            {isConnected ? 'Disconnect' : 'Connect Pin 7'}
          </button>
        </div>
      </div>

      {/* Mobile navigation strip so all 5 views are reachable without clipping */}
      <nav aria-label="Mobile sections" className="grid grid-cols-5 border-t border-slate-800 md:hidden">
        {NAV_ITEMS.map((item) => {
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`py-2.5 text-center text-[11px] font-medium transition-colors whitespace-nowrap px-1 ${
                active
                  ? 'border-b-2 border-cyan-400 text-cyan-400'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.mobileLabel}
            </button>
          );
        })}
      </nav>
    </header>
  );
}
