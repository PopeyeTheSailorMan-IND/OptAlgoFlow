import React from 'react';
import { WifiOff, Zap, Settings, Loader2, AlertTriangle } from 'lucide-react';

export default function FyersDisconnectBanner({
  onConnectFyers,
  onOpenSettings,
  isConnecting = false
}) {
  return (
    <div
      role="alert"
      aria-live="assertive"
      className="fyers-alert-banner relative w-full overflow-hidden border-b-4 border-amber-400 bg-gradient-to-r from-rose-800 via-red-600 to-rose-800 text-white shadow-[0_8px_32px_rgba(225,29,72,0.5)]"
    >
      {/* Animated top hazard stripe */}
      <div className="fyers-hazard-stripe h-1.5 w-full" aria-hidden="true" />

      <div className="px-4 py-3 sm:px-5 sm:py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        {/* Left: Pulsing alert icon + headline + explanation */}
        <div className="flex items-start sm:items-center gap-3.5 min-w-0">
          <div className="relative shrink-0 mt-0.5 sm:mt-0">
            <span
              className="absolute inset-0 rounded-2xl bg-amber-300/60 animate-ping"
              aria-hidden="true"
            />
            <div className="relative flex items-center justify-center w-12 h-12 rounded-2xl bg-amber-400 text-slate-950 shadow-lg ring-2 ring-white/80">
              <WifiOff className="w-6 h-6 stroke-[2.6]" />
            </div>
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-400 text-slate-950 text-[10px] sm:text-[11px] font-black uppercase tracking-widest shadow-sm">
                <AlertTriangle className="w-3.5 h-3.5 stroke-[2.8]" />
                Action Required
              </span>
              <h2 className="text-lg sm:text-xl font-black tracking-tight text-white uppercase leading-tight drop-shadow-sm">
                FYERS Not Connected — Connect Immediately
              </h2>
            </div>
            <p className="mt-1 text-xs sm:text-sm font-semibold text-white/95 leading-snug">
              Live market data feed is offline. Option prices, Greeks, signals &amp; MTM will not update until FYERS is connected.
            </p>
          </div>
        </div>

        {/* Right: Primary Connect CTA + Settings shortcut */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onConnectFyers}
            className="fyers-connect-cta inline-flex items-center justify-center gap-2 px-5 py-2.5 sm:px-6 sm:py-3 rounded-xl bg-amber-400 hover:bg-amber-300 active:scale-[0.98] text-slate-950 font-black text-sm sm:text-base uppercase tracking-wide shadow-[0_4px_18px_rgba(251,191,36,0.55)] ring-2 ring-white/90 transition-all cursor-pointer"
          >
            {isConnecting ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin stroke-[2.6]" />
                <span>Waiting for Login… (Reopen)</span>
              </>
            ) : (
              <>
                <Zap className="w-5 h-5 fill-slate-950 stroke-slate-950" />
                <span>Connect FYERS Immediately</span>
              </>
            )}
          </button>

          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              title="Open API Credentials & Settings"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 sm:py-3 rounded-xl bg-black/25 hover:bg-black/40 border border-white/40 text-white font-bold text-xs sm:text-sm transition-all cursor-pointer"
            >
              <Settings className="w-4 h-4" />
              <span>API Settings</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
