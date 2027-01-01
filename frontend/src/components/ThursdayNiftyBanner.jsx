import React from 'react';
import { AlertTriangle, Clock, X, Layers } from 'lucide-react';

export default function ThursdayNiftyBanner({
  slotLabel = '3:00 PM',
  slotStep = '1/4',
  isPreview = false,
  openNiftyCount = 0,
  openNiftyPnl = 0,
  onDismiss
}) {
  const hasOpenNifty = openNiftyCount > 0;
  const pnlSign = openNiftyPnl >= 0 ? '+' : '−';
  const formattedPnl = `${pnlSign}₹${Math.abs(Math.round(openNiftyPnl)).toLocaleString('en-IN')}`;

  return (
    <div
      role="alert"
      aria-live="assertive"
      className={`thursday-alert-banner relative w-full overflow-hidden border-b-4 text-white ${
        hasOpenNifty && !isPreview
          ? 'border-yellow-300 bg-gradient-to-r from-red-800 via-orange-600 to-amber-700'
          : 'border-amber-200 bg-gradient-to-r from-amber-700 via-orange-600 to-amber-700'
      }`}
    >
      {/* Animated top hazard stripe */}
      <div className="thursday-hazard-stripe h-1.5 w-full" aria-hidden="true" />

      <div className="px-4 py-3 sm:px-5 sm:py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        {/* Left: Pulsing warning icon + badges + exact headline */}
        <div className="flex items-start sm:items-center gap-3.5 min-w-0">
          <div className="relative shrink-0 mt-0.5 sm:mt-0">
            <span
              className="absolute inset-0 rounded-2xl bg-yellow-300/60 animate-ping"
              aria-hidden="true"
            />
            <div className="relative flex items-center justify-center w-12 h-12 rounded-2xl bg-yellow-300 text-slate-950 shadow-lg ring-2 ring-white/85">
              <AlertTriangle className="w-6 h-6 stroke-[2.7]" />
            </div>
          </div>

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-yellow-300 text-slate-950 text-[10px] sm:text-[11px] font-black uppercase tracking-widest shadow-sm">
                <Clock className="w-3.5 h-3.5 stroke-[2.8]" />
                {isPreview ? 'Preview • Thursday Rule' : `Thursday Closing • ${slotLabel} IST (${slotStep})`}
              </span>

              {hasOpenNifty && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-950/80 border border-yellow-300/80 text-yellow-200 text-[10px] sm:text-[11px] font-extrabold tracking-wide shadow-sm tabular-nums">
                  <Layers className="w-3.5 h-3.5 text-yellow-300" />
                  {openNiftyCount} Open NIFTY {openNiftyCount === 1 ? 'Leg' : 'Legs'} ({formattedPnl})
                </span>
              )}
            </div>

            <h2 className="mt-1 text-base sm:text-xl font-black tracking-tight text-white leading-snug drop-shadow-sm">
              On Thursday Closing, Dont take Overnight Position in NIFTY, NO Actual Decay in Straddle Price
            </h2>

            <p className="mt-0.5 text-[11px] sm:text-xs font-semibold text-amber-50/95 leading-snug">
              Reminder schedule: 3:00 PM &rarr; 3:15 PM &rarr; 3:30 PM &rarr; 3:40 PM IST &bull; Stays visible until dismissed and re-appears at the next slot.
            </p>
          </div>
        </div>

        {/* Right: Dismiss button */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onDismiss}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 sm:px-5 sm:py-2.5 rounded-xl bg-white hover:bg-yellow-50 active:scale-[0.98] text-slate-950 font-black text-xs sm:text-sm uppercase tracking-wide shadow-[0_4px_16px_rgba(0,0,0,0.22)] ring-2 ring-yellow-200/90 transition-all cursor-pointer"
          >
            <X className="w-4 h-4 stroke-[2.8]" />
            <span>{isPreview ? 'Close Preview' : 'Dismiss'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
