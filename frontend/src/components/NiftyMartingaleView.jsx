import React, { useState } from 'react';
import {
  Layers,
  Play,
  Pause,
  RotateCcw,
  AlertTriangle,
  Clock,
  TrendingDown,
  TrendingUp,
  Target,
  BarChart2,
  FileText,
  Lock,
  Sparkles,
  XCircle,
  AlertOctagon,
  Power
} from 'lucide-react';

export default function NiftyMartingaleView({
  martingaleData,
  niftyStrikes = [],
  niftyOverview = null,
  isPaperMode,
  onUpdateConfig,
  onSetMode,
  onSimulationAction,
  onExitLeg,
  onStopAndSquareOff,
  showToast
}) {
  const md = martingaleData || {};
  const isActive = md.is_active || false;
  const state = md.state || 'IDLE';
  const lockedAtm = md.locked_atm_strike;
  const entrySpot = md.entry_spot;
  const lockedAt = md.locked_at_time;
  const currentSpot = niftyOverview?.spot_ltp || md.current_spot || 0;
  const liveAtm = niftyOverview?.atm_strike || lockedAtm || (currentSpot ? Math.round(currentSpot / 50) * 50 : 0);

  const ceLeg = md.ce_leg || {};
  const peLeg = md.pe_leg || {};
  const pnl = md.pnl || { realized: 0, unrealized: 0, total: 0, peak: 0, max_drawdown: 0 };
  const completedCycles = md.completed_cycles || 0;
  const stopLossesHit = md.stop_losses_hit || 0;
  const tradeHistory = md.trade_history || [];
  const lastStatusMessage = md.last_status_message || 'NIFTY MARTINGALE BUY ready in Standby.';

  const ceEnabled = Boolean(ceLeg.enabled);
  const peEnabled = Boolean(peLeg.enabled);
  const isCeOnly = isActive && ceEnabled && !peEnabled;
  const isPeOnly = isActive && peEnabled && !ceEnabled;
  const isBothActive = isActive && ceEnabled && peEnabled;

  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showSimPanel, setShowSimPanel] = useState(false);
  const [ceStrikeInput, setCeStrikeInput] = useState('');
  const [peStrikeInput, setPeStrikeInput] = useState('');

  const handleStrikeChange = (side, rawVal) => {
    const key = side === 'CE' ? 'ce_custom_strike' : 'pe_custom_strike';
    if (!rawVal || rawVal === 'AUTO') {
      onUpdateConfig?.({ [key]: null });
      showToast?.(`${side} Strike Updated`, `${side} set to Auto (09:20 ATM).`, 'info');
      return;
    }
    const parsed = parseInt(rawVal, 10);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed % 50 !== 0) {
      showToast?.('Invalid Strike', 'Enter a valid NIFTY strike in multiples of 50 (e.g., 25500).', 'error');
      return;
    }
    onUpdateConfig?.({ [key]: parsed });
    showToast?.(`${side} Strike Locked`, `Selected NIFTY ${parsed} ${side} for trading.`, 'success');
  };

  const renderLadderBars = (leg) => {
    const lvl = leg.current_level || 0;
    const isStopped = leg.state === 'STOPPED_OUT';
    const isWaitingReentry = leg.state === 'WAITING_REENTRY';
    const pendingLevels = new Set(
      (leg.pending_orders || [])
        .filter((p) => p.status === 'OPEN' || p.status === 'PARTIAL')
        .map((p) => Number(p.level))
    );
    const filledMap = {};
    (leg.accumulated_levels || []).forEach((item) => {
      filledMap[Number(item.level)] = item;
    });

    const steps = [
      { l: 1, name: 'L1', lots: 1, qty: 65, desc: 'Entry' },
      { l: 2, name: 'L2', lots: 1, qty: 65, desc: '-₹5' },
      { l: 3, name: 'L3', lots: 2, qty: 130, desc: '-₹5' },
      { l: 4, name: 'L4', lots: 4, qty: 260, desc: '-₹5' },
      { l: 5, name: 'L5', lots: 8, qty: 520, desc: '-₹5' },
      { l: 6, name: 'L6', lots: 16, qty: 1040, desc: '-₹5' },
      { l: 7, name: 'HARD SL', lots: 0, qty: 0, desc: 'L6 -₹5' }
    ];

    return (
      <div className="space-y-3 mt-4 bg-white/80 backdrop-blur-md p-4 rounded-2xl border border-slate-200/80 shadow-xs">
        <div className="flex items-center justify-between text-xs sm:text-sm">
          <span className="text-slate-700 font-bold flex items-center gap-2">
            <Layers className="w-4 h-4 text-indigo-600" />
            Martingale Buy Ladder (L1–L6):
          </span>
          <span
            className={`font-mono font-bold text-xs px-3 py-1 rounded-lg ${
              isStopped
                ? 'bg-rose-100 text-rose-700 border border-rose-200'
                : isWaitingReentry
                ? 'bg-emerald-100 text-emerald-700 border border-emerald-200'
                : lvl > 0
                ? 'bg-amber-100 text-amber-800 border border-amber-200'
                : 'bg-slate-100 text-slate-600 border border-slate-200'
            }`}
          >
            {isStopped
              ? 'HALTED (Hard SL Hit)'
              : isWaitingReentry
              ? 'WAITING RE-ENTRY (T+4 / T-6)'
              : lvl > 0
              ? `Level ${lvl} of 6 Active`
              : 'Standby'}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-2.5 pt-1">
          {steps.map((step) => {
            const isSlStep = step.l === 7;
            const isFilled = !isSlStep && lvl >= step.l;
            const isCurrent = !isSlStep && lvl === step.l;
            const isArmed = !isSlStep && pendingLevels.has(step.l);
            const fillInfo = filledMap[step.l];

            let cls = 'bg-slate-50/90 text-slate-500 border-slate-200/90';
            if (isSlStep) {
              cls = isStopped
                ? 'bg-rose-600 text-white border-rose-500 shadow-md animate-pulse font-bold'
                : lvl === 6
                ? 'bg-rose-100 text-rose-700 border-rose-300 font-bold'
                : 'bg-rose-50/90 text-rose-500 border-rose-200/80';
            } else if (isFilled) {
              cls = isCurrent
                ? 'bg-amber-500 text-slate-950 font-black border-amber-400 shadow-md ring-2 ring-amber-400/30'
                : 'bg-indigo-600 text-white font-bold border-indigo-500 shadow-xs';
            } else if (isArmed) {
              cls = 'bg-sky-50 text-sky-700 border-sky-300 border-dashed font-bold';
            }

            return (
              <div
                key={step.l}
                className={`flex flex-col items-center justify-center min-h-[96px] py-3.5 px-2 rounded-2xl border text-center transition-all ${cls}`}
              >
                <span className="text-xs font-extrabold uppercase tracking-wider">{step.name}</span>
                <span className="text-sm sm:text-base font-mono font-black mt-1.5 leading-tight">
                  {fillInfo ? `₹${Number(fillInfo.fill_price).toFixed(1)}` : step.desc}
                </span>
                {step.lots > 0 ? (
                  <span className="text-[11px] font-semibold opacity-90 mt-1">
                    {isArmed ? 'ARMED' : `${step.lots}L · ${step.qty}`}
                  </span>
                ) : (
                  <span className="text-[11px] font-semibold opacity-90 mt-1">Exit All</span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderLegCard = (side) => {
    const leg = side === 'CE' ? ceLeg : peLeg;
    const isCE = side === 'CE';
    const isTrade = leg.state === 'IN_TRADE';
    const isStopped = leg.state === 'STOPPED_OUT';
    const isWaiting = leg.state === 'WAITING_REENTRY';
    const enabled = Boolean(leg.enabled);
    const netPnl = leg.pnl || 0;
    const pendingOrders = (leg.pending_orders || []).filter(
      (p) => p.status === 'OPEN' || p.status === 'PARTIAL'
    );
    const pendingSellOrder =
      leg.pending_sell_order &&
      (leg.pending_sell_order.status === 'OPEN' || leg.pending_sell_order.status === 'PARTIAL')
        ? leg.pending_sell_order
        : null;
    const activeStrike = Number(leg.custom_strike || leg.strike || lockedAtm || liveAtm || 0);
    const matchedRow = activeStrike
      ? niftyStrikes.find((r) => Number(r.strike) === activeStrike)
      : null;
    const matchedLtp = matchedRow ? Number(isCE ? matchedRow.ce_ltp : matchedRow.pe_ltp) : 0;
    const liveLegLtp = matchedLtp > 0 ? matchedLtp : Number(leg.current_ltp || 0);
    const quickStrikes = (
      liveAtm > 0
        ? niftyStrikes.filter((r) => Math.abs(Number(r.strike) - liveAtm) <= 5 * 50)
        : niftyStrikes.slice(0, 11)
    );

    return (
      <div
        className={`p-5 rounded-3xl border transition-all backdrop-blur-xl ${
          isTrade
            ? isCE
              ? 'bg-gradient-to-b from-blue-50/85 via-white/95 to-blue-50/40 border-blue-300 shadow-lg shadow-blue-500/10 ring-1 ring-blue-400/20'
              : 'bg-gradient-to-b from-purple-50/85 via-white/95 to-purple-50/40 border-purple-300 shadow-lg shadow-purple-500/10 ring-1 ring-purple-400/20'
            : isStopped
            ? 'bg-rose-50/70 border-rose-300 shadow-xs'
            : isWaiting
            ? 'bg-emerald-50/60 border-emerald-300 shadow-xs'
            : 'bg-white/85 border-slate-200/90 shadow-xs'
        }`}
      >
        {/* Card Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5 border-b border-slate-200/80">
          <div className="flex items-center gap-2.5">
            <span
              className={`px-3 py-1 rounded-xl text-xs font-black tracking-wider shadow-xs ${
                isCE ? 'bg-blue-600 text-white' : 'bg-purple-600 text-white'
              }`}
            >
              {side} BUY
            </span>
            <div>
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
                {leg.strike ? `NIFTY ${leg.strike} ${side}` : `${side} ATM Contract`}
                {leg.strike && (
                  <span className="text-[10px] text-slate-500 font-mono font-medium">#{leg.strike}</span>
                )}
              </h3>
              <div className="flex items-center gap-2 mt-0.5 text-[11px] font-semibold">
                <span className={enabled ? 'text-emerald-700' : 'text-slate-400'}>
                  {enabled ? '● Side Enabled' : '○ Side Paused'}
                </span>
                {leg.cycle_count > 0 && (
                  <span className="text-slate-500 font-mono">· {leg.cycle_count} Cycle(s)</span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider shadow-2xs ${
                isTrade
                  ? 'bg-amber-100 text-amber-800 border border-amber-300 animate-pulse'
                  : isStopped
                  ? 'bg-rose-100 text-rose-700 border border-rose-300'
                  : isWaiting
                  ? 'bg-emerald-100 text-emerald-700 border border-emerald-300'
                  : 'bg-slate-100 text-slate-600 border border-slate-200'
              }`}
            >
              {leg.state || 'IDLE'}
            </span>

            {/* Per-side Start / Restart / Pause / Exit Buttons */}
            {isStopped ? (
              <button
                onClick={() => onSetMode(isCE ? 'START_CE' : 'START_PE')}
                className="flex items-center gap-1 px-3 py-1 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-all shadow-xs"
                title={`Manually restart ${side} after Hard SL`}
              >
                <Play className="w-3.5 h-3.5" />
                Restart {side}
              </button>
            ) : isTrade ? (
              <button
                onClick={() => onExitLeg(side)}
                className="px-3 py-1 text-xs font-bold text-rose-700 bg-rose-100/90 hover:bg-rose-200 border border-rose-300 rounded-xl transition-all shadow-xs"
                title={`Cancel pending limits and square off ${side} leg now`}
              >
                Exit & Pause {side}
              </button>
            ) : enabled ? (
              <button
                onClick={() => onSetMode(isCE ? 'PAUSE_CE' : 'PAUSE_PE')}
                className="flex items-center gap-1 px-3 py-1 text-xs font-bold text-amber-800 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-xl transition-all shadow-xs"
              >
                <Pause className="w-3.5 h-3.5" />
                Pause {side}
              </button>
            ) : (
              <button
                onClick={() => onSetMode(isCE ? 'START_CE' : 'START_PE')}
                className={`flex items-center gap-1 px-3 py-1 text-xs font-bold text-white rounded-xl transition-all shadow-xs ${
                  isCE ? 'bg-blue-600 hover:bg-blue-700' : 'bg-purple-600 hover:bg-purple-700'
                }`}
              >
                <Play className="w-3.5 h-3.5" />
                Start {side}
              </button>
            )}
          </div>
        </div>

        {/* Custom Strike Selector Row (Pick any specific strike or Auto 09:20 ATM) */}
        <div className="mt-3 p-2.5 rounded-2xl bg-slate-50/90 border border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-bold text-slate-600 uppercase text-[10px] tracking-wider shrink-0">
              Trade Strike:
            </span>
            <span
              className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider shrink-0 ${
                leg.custom_strike
                  ? isCE
                    ? 'bg-blue-100 text-blue-800 border border-blue-200'
                    : 'bg-purple-100 text-purple-800 border border-purple-200'
                  : 'bg-slate-200/80 text-slate-700'
              }`}
            >
              {leg.custom_strike ? 'Custom' : '09:20 ATM'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
            <select
              value={leg.custom_strike ? String(leg.custom_strike) : ''}
              disabled={isTrade}
              onChange={(e) => handleStrikeChange(side, e.target.value)}
              title={isTrade ? 'Exit open position before changing strike' : `Choose ${side} strike or Auto (09:20 ATM)`}
              className="px-2.5 py-1.5 rounded-xl border border-slate-300 bg-white text-slate-800 font-mono text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-400 disabled:opacity-50 disabled:cursor-not-allowed max-w-[230px]"
            >
              <option value="">
                Auto (09:20 ATM{lockedAtm ? ` · ${lockedAtm}` : ''})
              </option>
              {leg.custom_strike && !niftyStrikes.some((s) => Number(s.strike) === Number(leg.custom_strike)) && (
                <option value={String(leg.custom_strike)}>
                  {leg.custom_strike} {side} (Selected)
                </option>
              )}
              {niftyStrikes.map((row) => {
                const ltpVal = isCE ? row.ce_ltp : row.pe_ltp;
                return (
                  <option key={row.strike} value={String(row.strike)}>
                    {row.strike} {side}
                    {row.is_atm ? ' (ATM)' : ''} — ₹{Number(ltpVal || 0).toFixed(2)}
                  </option>
                );
              })}
            </select>

            <div className="flex items-center gap-1">
              <input
                type="number"
                step="50"
                placeholder="Strike"
                disabled={isTrade}
                value={isCE ? ceStrikeInput : peStrikeInput}
                onChange={(e) => (isCE ? setCeStrikeInput(e.target.value) : setPeStrikeInput(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const val = isCE ? ceStrikeInput : peStrikeInput;
                    handleStrikeChange(side, val);
                  }
                }}
                className="w-24 px-2 py-1.5 rounded-xl border border-slate-300 bg-white text-slate-900 font-mono text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-400 disabled:opacity-50"
              />
              <button
                type="button"
                disabled={isTrade}
                onClick={() => handleStrikeChange(side, isCE ? ceStrikeInput : peStrikeInput)}
                className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-bold disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                title="Apply custom 50-pt NIFTY strike"
              >
                Set
              </button>
              {leg.custom_strike && !isTrade && (
                <button
                  type="button"
                  onClick={() => {
                    if (isCE) setCeStrikeInput('');
                    else setPeStrikeInput('');
                    handleStrikeChange(side, null);
                  }}
                  className="px-2 py-1.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 text-[11px] font-bold transition-all"
                  title="Revert to Auto (09:20 ATM)"
                >
                  Auto
                </button>
              )}
            </div>
          </div>

          {/* Live Ticking Strike Rates Strip (ATM +- 5) */}
          {quickStrikes.length > 0 && (
            <div className="w-full pt-2 mt-1 border-t border-slate-200/70">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Live {side} Rates (Click Strike to Select)
                </span>
                <span className="text-[10px] font-mono text-slate-500">
                  Spot: ₹{Number(currentSpot || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-1.5">
                {quickStrikes.map((row) => {
                  const sNum = Number(row.strike);
                  const rowLtp = Number(isCE ? row.ce_ltp : row.pe_ltp) || 0;
                  const isSelected = activeStrike === sNum;
                  const isRowAtm = liveAtm === sNum || row.is_atm;
                  return (
                    <button
                      key={sNum}
                      type="button"
                      disabled={isTrade}
                      onClick={() => handleStrikeChange(side, String(sNum))}
                      title={isTrade ? 'Exit open trade before changing strike' : `Select NIFTY ${sNum} ${side}`}
                      className={`px-2 py-1.5 rounded-xl border text-left transition-all font-mono disabled:opacity-60 disabled:cursor-not-allowed ${
                        isSelected
                          ? isCE
                            ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                            : 'bg-purple-600 text-white border-purple-600 shadow-xs'
                          : isRowAtm
                          ? 'bg-amber-50/90 hover:bg-amber-100 text-slate-900 border-amber-300'
                          : 'bg-white hover:bg-slate-100 text-slate-800 border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[10px] font-bold">
                        <span>{sNum}</span>
                        {isRowAtm && (
                          <span className={isSelected ? 'text-amber-200' : 'text-amber-700'}>ATM</span>
                        )}
                      </div>
                      <div className={`text-xs font-black tabular-nums ${isSelected ? 'text-white' : isCE ? 'text-blue-700' : 'text-purple-700'}`}>
                        ₹{rowLtp.toFixed(2)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Pricing & Target Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-4 text-xs">
          <div className="bg-white/85 backdrop-blur-md p-3 rounded-2xl border border-slate-200/80 shadow-2xs">
            <span className="text-slate-500 block text-[10px] uppercase tracking-wide font-bold">
              {isTrade ? 'Last Fill Price' : 'L1 Entry (P₀)'}
            </span>
            <span className="text-base font-mono font-black text-slate-900 mt-0.5 block">
              {leg.last_fill_price ? `₹${Number(leg.last_fill_price).toFixed(2)}` : leg.p0 ? `₹${Number(leg.p0).toFixed(2)}` : '—'}
            </span>
            <span className="text-[10px] text-slate-500 block mt-0.5">
              {leg.p0 ? `L1: ₹${Number(leg.p0).toFixed(2)}` : 'Actual Broker Fill'}
            </span>
          </div>

          <div className="bg-white/85 backdrop-blur-md p-3 rounded-2xl border border-slate-200/80 shadow-2xs">
            <span className="text-slate-500 block text-[10px] uppercase tracking-wide font-bold">Current LTP</span>
            <span className="text-base font-mono font-black text-indigo-700 mt-0.5 block tabular-nums">
              {liveLegLtp > 0 ? `₹${liveLegLtp.toFixed(2)}` : '—'}
            </span>
            <span className="text-[10px] text-slate-500 block mt-0.5">
              {leg.weighted_avg_price ? `Avg: ₹${Number(leg.weighted_avg_price).toFixed(2)}` : 'No open lots'}
            </span>
          </div>

          <div className="bg-emerald-50/75 backdrop-blur-md p-3 rounded-2xl border border-emerald-200/80 shadow-2xs">
            <span className="text-emerald-800 block text-[10px] uppercase tracking-wide font-bold flex items-center gap-1">
              <Target className="w-3 h-3 text-emerald-600" /> Target Price
            </span>
            <span className="text-base font-mono font-black text-emerald-700 mt-0.5 block">
              {leg.dynamic_target_price ? `₹${Number(leg.dynamic_target_price).toFixed(2)}` : '—'}
            </span>
            <span className="text-[10px] text-emerald-600 font-semibold block mt-0.5">
              {leg.current_level === 1 ? 'L1 + ₹2.00' : leg.current_level >= 2 ? 'Last Fill + ₹6.00' : '+₹2 (L1) / +₹6 (L2+)'}
            </span>
          </div>

          <div className="bg-rose-50/75 backdrop-blur-md p-3 rounded-2xl border border-rose-200/80 shadow-2xs">
            <span className="text-rose-800 block text-[10px] uppercase tracking-wide font-bold flex items-center gap-1">
              <AlertTriangle className="w-3 h-3 text-rose-600" /> Hard SL (L6)
            </span>
            <span className="text-base font-mono font-black text-rose-700 mt-0.5 block">
              {leg.sl_price ? `₹${Number(leg.sl_price).toFixed(2)}` : 'At L6'}
            </span>
            <span className="text-[10px] text-rose-600 font-semibold block mt-0.5">L6 Fill − ₹5.00</span>
          </div>
        </div>

        {/* Active Position Details */}
        {isTrade && (
          <div className="grid grid-cols-3 gap-2 mt-3 text-xs bg-white/95 backdrop-blur-md p-3 rounded-2xl border border-slate-200/80 shadow-xs">
            <div>
              <span className="text-slate-500 block text-[10px] font-semibold">Open Position Size</span>
              <span className="font-mono font-black text-slate-900">
                {leg.total_lots} Lot{leg.total_lots > 1 ? 's' : ''} ({leg.total_qty} Qty)
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-semibold">Next Scale / SL</span>
              <span className="font-mono font-bold text-indigo-700">
                {leg.current_level < 6
                  ? `L${leg.current_level + 1} @ ₹${Number(leg.next_trigger_price).toFixed(2)}`
                  : `Hard SL @ ₹${Number(leg.sl_price).toFixed(2)}`}
              </span>
            </div>
            <div className="text-right">
              <span className="text-slate-500 block text-[10px] font-semibold">Unrealized Leg P&L</span>
              <span className={`font-mono font-black text-sm ${netPnl >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                {netPnl >= 0 ? '+' : ''}₹{netPnl.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
              </span>
            </div>
          </div>
        )}

        {/* Waiting Re-Entry Zone Banner */}
        {isWaiting && (
          <div className="mt-3 p-3 rounded-2xl bg-emerald-100/70 border border-emerald-300 text-xs flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold text-emerald-900 block">
                Waiting for Re-Entry (Last Actual Exit T = ₹{Number(leg.reentry_ref_price || 0).toFixed(2)})
              </span>
              <span className="text-[11px] text-emerald-800">
                Fresh L1 triggers automatically on whichever hits first (before 15:00):
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono font-black">
              <span className="px-2.5 py-1 rounded-xl bg-white text-emerald-700 border border-emerald-300">
                ↑ ≥ ₹{Number(leg.reentry_upper_price || 0).toFixed(2)} (T+4)
              </span>
              <span className="px-2.5 py-1 rounded-xl bg-white text-indigo-700 border border-indigo-300">
                ↓ ≤ ₹{Number(leg.reentry_lower_price || 0).toFixed(2)} (T-6)
              </span>
            </div>
          </div>
        )}

        {/* Pre-Placed Resting Target SELL LIMIT Order */}
        {pendingSellOrder && (
          <div className="mt-3 p-3 rounded-2xl bg-emerald-50/90 border border-emerald-200 text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-emerald-900 uppercase text-[10px] tracking-wider flex items-center gap-1">
                <Target className="w-3 h-3 text-emerald-600" />
                Armed Target SELL LIMIT Order ({isPaperMode ? 'Paper Sim' : 'Live XTS'})
              </span>
              <span className="text-[10px] text-emerald-700 font-semibold">
                Cancel &amp; replace on level fill
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="px-2.5 py-1.5 rounded-xl bg-white border border-emerald-200 font-mono text-[11px] text-slate-800 shadow-2xs">
                <span className="font-black text-emerald-700">L{pendingSellOrder.level} TGT</span>:{' '}
                {Number(pendingSellOrder.qty || 0) - Number(pendingSellOrder.filled_qty || 0)} qty (
                {pendingSellOrder.lots}L) @{' '}
                <span className="font-bold">₹{Number(pendingSellOrder.limit_price).toFixed(2)}</span>
                {pendingSellOrder.slices?.length > 1 && (
                  <span className="ml-1 text-[10px] text-amber-700 font-bold">
                    [{pendingSellOrder.slices.map((s) => s.qty).join('+')}]
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Pre-Placed XTS Resting BUY LIMIT Orders */}
        {pendingOrders.length > 0 && (
          <div className="mt-3 p-3 rounded-2xl bg-sky-50/90 border border-sky-200 text-xs space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-bold text-sky-900 uppercase text-[10px] tracking-wider">
                Armed Resting BUY LIMIT Orders ({isPaperMode ? 'Paper Sim' : 'Live XTS'})
              </span>
              <span className="text-[10px] text-sky-700 font-semibold">Auto-cancelled if Target hits</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {pendingOrders.map((po) => (
                <div
                  key={po.level}
                  className="px-2.5 py-1.5 rounded-xl bg-white border border-sky-200 font-mono text-[11px] text-slate-800 shadow-2xs"
                >
                  <span className="font-black text-sky-700">L{po.level}</span>: {po.qty} qty ({po.lots}L) @{' '}
                  <span className="font-bold">₹{Number(po.limit_price).toFixed(2)}</span>
                  {po.slices?.length > 1 && (
                    <span className="ml-1 text-[10px] text-amber-700 font-bold">
                      [{po.slices.map((s) => s.qty).join('+')}]
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Error Alert */}
        {leg.last_error && (
          <div className="mt-3 p-2.5 rounded-xl bg-rose-100 border border-rose-300 text-rose-800 text-[11px] font-semibold">
            ⚠️ {leg.last_error}
          </div>
        )}

        {renderLadderBars(leg)}
      </div>
    );
  };

  return (
    <div className="w-full px-4 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-5 animate-in fade-in duration-200 text-slate-900">
      {/* 1. Header Bar & Main Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white/85 backdrop-blur-xl border border-slate-200/90 p-5 rounded-3xl shadow-sm ring-1 ring-slate-900/5">
        <div className="flex items-center gap-3.5">
          <div className="p-3 bg-gradient-to-tr from-emerald-500 to-indigo-600 rounded-2xl shadow-md shadow-emerald-500/20 text-white">
            <Layers className="w-6 h-6" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg sm:text-xl font-black tracking-tight text-slate-900">
                NIFTY MARTINGALE BUY
              </h1>
              <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200">
                Buy Only · L1–L6 · Step -₹5
              </span>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-md uppercase tracking-wider ${
                  isPaperMode
                    ? 'bg-amber-100 text-amber-800 border border-amber-200'
                    : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                }`}
              >
                {isPaperMode ? 'PAPER MODE' : 'LIVE BROKER'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5 font-medium">
              09:20 ATM Lock · 2-Level Pre-Placed BUY LIMITs &amp; Auto-Updating Target SELL LIMIT · Auto-Slice &gt; 1,000 Qty · T+4 / T-6 Re-Entry
            </p>
          </div>
        </div>

        {/* Utility & Emergency Stop Buttons */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => setShowRulesModal(true)}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold bg-slate-100/90 hover:bg-slate-200/80 border border-slate-200 text-slate-700 rounded-xl transition-all shadow-2xs"
          >
            <FileText className="w-4 h-4 text-indigo-600" />
            <span>Rules</span>
          </button>

          <button
            onClick={() => setShowSimPanel(!showSimPanel)}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-bold border rounded-xl transition-all shadow-2xs ${
              showSimPanel
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-md shadow-indigo-600/20'
                : 'bg-indigo-50/80 hover:bg-indigo-100 border-indigo-200 text-indigo-700'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            <span>Simulate / Test</span>
          </button>

          <button
            onClick={onStopAndSquareOff}
            className="flex items-center gap-2 px-4 py-2 text-xs font-black uppercase tracking-wider bg-rose-600 hover:bg-rose-700 text-white rounded-xl transition-all shadow-md shadow-rose-600/20"
            title="Immediately stop automation, cancel all pending BUY LIMIT orders, and square off all open positions"
          >
            <Power className="w-4 h-4" />
            <span>Stop Automation &amp; Square Off</span>
          </button>
        </div>
      </div>

      {/* 2. Side Selection Buttons (CE Only / PE Only / Both Simultaneously) + Live Status */}
      <div className="bg-white/85 backdrop-blur-xl border border-slate-200/90 p-4 rounded-3xl shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-black uppercase tracking-wider text-slate-600 mr-1">
            Select Side to Trade:
          </span>

          <button
            onClick={() => onSetMode('CE_ONLY')}
            className={`flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider transition-all border ${
              isCeOnly
                ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-600/25 ring-2 ring-blue-400/30'
                : 'bg-blue-50 hover:bg-blue-100 text-blue-800 border-blue-200'
            }`}
          >
            <TrendingUp className="w-4 h-4" />
            <span>Trade CE Only</span>
          </button>

          <button
            onClick={() => onSetMode('PE_ONLY')}
            className={`flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider transition-all border ${
              isPeOnly
                ? 'bg-purple-600 text-white border-purple-600 shadow-md shadow-purple-600/25 ring-2 ring-purple-400/30'
                : 'bg-purple-50 hover:bg-purple-100 text-purple-800 border-purple-200'
            }`}
          >
            <TrendingDown className="w-4 h-4" />
            <span>Trade PE Only</span>
          </button>

          <button
            onClick={() => onSetMode('BOTH')}
            className={`flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider transition-all border ${
              isBothActive
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-md shadow-emerald-600/25 ring-2 ring-emerald-400/30'
                : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-200'
            }`}
          >
            <Play className="w-4 h-4" />
            <span>Trade Both (CE + PE)</span>
          </button>
        </div>

        <div className="text-xs text-slate-600 font-medium bg-slate-50 px-3.5 py-2 rounded-2xl border border-slate-200/80 flex items-center gap-2">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              isActive ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
            }`}
          />
          <span className="truncate max-w-md" title={lastStatusMessage}>
            {lastStatusMessage}
          </span>
        </div>
      </div>

      {/* 3. Interactive Testing & Simulation Panel */}
      {showSimPanel && (
        <div className="bg-gradient-to-r from-indigo-50/90 via-white/95 to-purple-50/90 border border-indigo-200/80 p-5 rounded-3xl shadow-lg backdrop-blur-xl">
          <div className="flex items-center justify-between pb-3 border-b border-indigo-200/60">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              <h3 className="text-xs font-black uppercase tracking-wider text-indigo-900">
                Simulation &amp; Verification Console (Use in Paper Mode)
              </h3>
            </div>
            <span className="text-[11px] text-slate-500 font-medium">
              Tests 09:20 lock, L1–L6 averaging, Target, T+4/T-6 Re-entry &amp; Hard SL
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-4 text-xs">
            <button
              onClick={() => onSimulationAction('lock_0920_and_enter', { side: 'BOTH', ce_ltp: 200.0, pe_ltp: 200.0 })}
              className="p-3 bg-white hover:bg-slate-50 border border-slate-200 rounded-2xl text-left shadow-2xs"
            >
              <div className="font-bold text-slate-900 flex items-center justify-between">
                <span>09:20 Lock &amp; Enter L1</span>
                <Lock className="w-3.5 h-3.5 text-indigo-600" />
              </div>
              <p className="text-[11px] text-slate-500 mt-1">Lock ATM &amp; buy L1 CE+PE @ ₹200 (arms L2 &amp; L3)</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_ce_drop_level')}
              className="p-3 bg-blue-50/80 hover:bg-blue-100/80 border border-blue-200 rounded-2xl text-left shadow-2xs"
            >
              <div className="font-bold text-blue-900 flex items-center justify-between">
                <span>CE Drop -₹5 (Fill Next Level)</span>
                <TrendingDown className="w-3.5 h-3.5 text-blue-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">Trigger next CE resting BUY LIMIT fill</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_ce_target_hit')}
              className="p-3 bg-emerald-50/80 hover:bg-emerald-100/80 border border-emerald-200 rounded-2xl text-left shadow-2xs"
            >
              <div className="font-bold text-emerald-900 flex items-center justify-between">
                <span>CE Book Target</span>
                <Target className="w-3.5 h-3.5 text-emerald-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">Cancel limits, sell CE &amp; wait T+4 / T-6</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_ce_reentry_lower')}
              className="p-3 bg-sky-50/80 hover:bg-sky-100/80 border border-sky-200 rounded-2xl text-left shadow-2xs"
            >
              <div className="font-bold text-sky-900 flex items-center justify-between">
                <span>CE Re-Entry (T - ₹6)</span>
                <Play className="w-3.5 h-3.5 text-sky-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">Trigger fresh L1 at T - 6 pullback</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_pe_drop_level')}
              className="p-3 bg-purple-50/80 hover:bg-purple-100/80 border border-purple-200 rounded-2xl text-left shadow-2xs"
            >
              <div className="font-bold text-purple-900 flex items-center justify-between">
                <span>PE Drop -₹5 (Fill Next Level)</span>
                <TrendingDown className="w-3.5 h-3.5 text-purple-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">Trigger next PE resting BUY LIMIT fill</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_pe_target_hit')}
              className="p-3 bg-emerald-50/80 hover:bg-emerald-100/80 border border-emerald-200 rounded-2xl text-left shadow-2xs"
            >
              <div className="font-bold text-emerald-900 flex items-center justify-between">
                <span>PE Book Target</span>
                <Target className="w-3.5 h-3.5 text-emerald-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">Cancel limits, sell PE &amp; wait T+4 / T-6</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_ce_hard_sl')}
              className="p-3 bg-rose-50/80 hover:bg-rose-100/80 border border-rose-200 rounded-2xl text-left shadow-2xs"
            >
              <div className="font-bold text-rose-900 flex items-center justify-between">
                <span>CE Hard SL (L6 - ₹5)</span>
                <AlertOctagon className="w-3.5 h-3.5 text-rose-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">At L6: Exit all 2,080 qty &amp; halt CE</p>
            </button>

            <button
              onClick={() => onSimulationAction('reset_session')}
              className="p-3 bg-white hover:bg-slate-50 border border-slate-200 rounded-2xl text-left shadow-2xs"
            >
              <div className="font-bold text-slate-900 flex items-center justify-between">
                <span>Reset Day Session</span>
                <RotateCcw className="w-3.5 h-3.5 text-indigo-600" />
              </div>
              <p className="text-[11px] text-slate-500 mt-1">Cancel orders, clear history &amp; reset to IDLE</p>
            </button>
          </div>
        </div>
      )}

      {/* 4. Real-Time Telemetry Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white/85 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Net Daily P&amp;L</span>
          <span className={`text-xl font-black font-mono mt-1 block ${pnl.total >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
            {pnl.total >= 0 ? '+' : ''}₹{pnl.total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">
            Realized: ₹{pnl.realized.toLocaleString('en-IN')}
          </span>
        </div>

        <div className="bg-white/85 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Booked Targets</span>
          <span className="text-xl font-black font-mono text-emerald-600 mt-1 block">
            {completedCycles} <span className="text-xs font-semibold text-slate-400">Wins</span>
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">L1 +2 / L2–L6 +6</span>
        </div>

        <div className="bg-white/85 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Hard SL Hits</span>
          <span className={`text-xl font-black font-mono mt-1 block ${stopLossesHit > 0 ? 'text-rose-600' : 'text-slate-700'}`}>
            {stopLossesHit} <span className="text-xs font-semibold text-slate-400">SL</span>
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">L6 − ₹5.00</span>
        </div>

        <div className="bg-white/85 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Locked 09:20 ATM</span>
          <span className="text-xl font-black font-mono text-indigo-700 mt-1 block">
            {lockedAtm || 'Pending'}
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">
            {entrySpot ? `Spot: ${entrySpot.toFixed(1)} (${lockedAt || '09:20'})` : `Spot: ${currentSpot ? currentSpot.toFixed(1) : '—'}`}
          </span>
        </div>

        <div className="bg-white/85 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Auto-Slice &amp; Max Qty</span>
          <span className="text-xl font-black font-mono text-slate-900 mt-1 block">
            32L <span className="text-xs font-semibold text-slate-400">(2,080)</span>
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">Slices ≤ 975 if &gt; 1,000</span>
        </div>

        <div className="bg-white/85 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Time Rules (IST)</span>
          <span className="text-sm font-black font-mono text-slate-900 mt-1.5 block">
            09:20 · 15:00 · 15:15
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">
            State: <strong className="text-slate-700">{state}</strong>
          </span>
        </div>
      </div>

      {/* 5. CE & PE Independent Leg Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {renderLegCard('CE')}
        {renderLegCard('PE')}
      </div>

      {/* 6. L1–L6 Buying Ladder Reference Table */}
      <div className="bg-white/85 backdrop-blur-xl border border-slate-200/90 rounded-3xl p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3.5 border-b border-slate-200/80">
          <div className="flex items-center gap-2">
            <BarChart2 className="w-4 h-4 text-indigo-600" />
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
              NIFTY MARTINGALE BUY Ladder Matrix (65 Qty / Lot)
            </h3>
          </div>
          <span className="text-[11px] text-slate-500 font-mono font-medium">
            Schedule: [1, 1, 2, 4, 8, 16] · Step -₹5 · Max L6 · Auto-Slice &gt; 1,000 Qty
          </span>
        </div>

        <div className="overflow-x-auto mt-3">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[10px] uppercase tracking-wider font-bold">
                <th className="py-2.5 px-3">Level</th>
                <th className="py-2.5 px-3">Trigger (Example @ 200)</th>
                <th className="py-2.5 px-3">Add Lots / Qty</th>
                <th className="py-2.5 px-3">Total Lots / Qty</th>
                <th className="py-2.5 px-3">Target Formula</th>
                <th className="py-2.5 px-3">Example Target &amp; Profit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              <tr>
                <td className="py-2 px-3 font-bold">L1</td>
                <td className="py-2 px-3">Market Entry (₹200)</td>
                <td className="py-2 px-3">1 Lot (65)</td>
                <td className="py-2 px-3">1 Lot (65)</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">L1 + ₹2.00</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">₹202 (+₹130)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-bold">L2</td>
                <td className="py-2 px-3">L1 − ₹5 (₹195)</td>
                <td className="py-2 px-3">+1 Lot (65)</td>
                <td className="py-2 px-3">2 Lots (130)</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">L2 + ₹6.00</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">₹201 (+₹455)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-bold">L3</td>
                <td className="py-2 px-3">L2 − ₹5 (₹190)</td>
                <td className="py-2 px-3">+2 Lots (130)</td>
                <td className="py-2 px-3">4 Lots (260)</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">L3 + ₹6.00</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">₹196 (+₹585)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-bold">L4</td>
                <td className="py-2 px-3">L3 − ₹5 (₹185)</td>
                <td className="py-2 px-3">+4 Lots (260)</td>
                <td className="py-2 px-3">8 Lots (520)</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">L4 + ₹6.00</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">₹191 (+₹845)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-bold">L5</td>
                <td className="py-2 px-3">L4 − ₹5 (₹180)</td>
                <td className="py-2 px-3">+8 Lots (520)</td>
                <td className="py-2 px-3">16 Lots (1,040 · Sliced)</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">L5 + ₹6.00</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">₹186 (+₹1,365)</td>
              </tr>
              <tr>
                <td className="py-2 px-3 font-bold">L6</td>
                <td className="py-2 px-3">L5 − ₹5 (₹175)</td>
                <td className="py-2 px-3">+16 Lots (1,040 · Sliced)</td>
                <td className="py-2 px-3">32 Lots (2,080 · Sliced)</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">L6 + ₹6.00</td>
                <td className="py-2 px-3 text-emerald-700 font-bold">₹181 (+₹2,405)</td>
              </tr>
              <tr className="bg-rose-50/80 text-rose-800 font-bold">
                <td className="py-2 px-3">HARD SL</td>
                <td className="py-2 px-3">L6 − ₹5 (₹170)</td>
                <td className="py-2 px-3">NO MORE LOTS</td>
                <td className="py-2 px-3">Exit 32 Lots (2,080)</td>
                <td className="py-2 px-3 uppercase">Market Exit &amp; Halt Leg</td>
                <td className="py-2 px-3">₹170 (−₹20,475)</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 7. Trade Audit Ledger */}
      <div className="bg-white/85 backdrop-blur-xl border border-slate-200/90 rounded-3xl p-5 shadow-xs">
        <div className="flex items-center justify-between pb-3.5 border-b border-slate-200/80">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-indigo-600" />
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
              Completed Cycles &amp; Trade Audit Ledger ({tradeHistory.length})
            </h3>
          </div>
          <span className="text-[11px] text-slate-500 font-medium">Actual Fill Price Accounting</span>
        </div>

        {tradeHistory.length === 0 ? (
          <div className="py-8 text-center text-slate-400 text-xs font-medium">
            No closed trades yet today. Select CE Only, PE Only, or Both to arm automation.
          </div>
        ) : (
          <div className="overflow-x-auto mt-3">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[10px] uppercase tracking-wider font-bold">
                  <th className="py-2.5 px-3">Time</th>
                  <th className="py-2.5 px-3">Side</th>
                  <th className="py-2.5 px-3">Contract</th>
                  <th className="py-2.5 px-3">Peak Level</th>
                  <th className="py-2.5 px-3">Avg Buy → Exit (T)</th>
                  <th className="py-2.5 px-3">Lots / Qty</th>
                  <th className="py-2.5 px-3">Exit Reason</th>
                  <th className="py-2.5 px-3 text-right">Net P&amp;L (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {tradeHistory.map((tr, idx) => (
                  <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-2.5 px-3 text-slate-500">{tr.exit_time}</td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          tr.side === 'CE'
                            ? 'bg-blue-100 text-blue-700 border border-blue-200'
                            : 'bg-purple-100 text-purple-700 border border-purple-200'
                        }`}
                      >
                        {tr.side}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-slate-800">{tr.symbol}</td>
                    <td className="py-2.5 px-3 text-amber-700 font-bold">L{tr.peak_level}</td>
                    <td className="py-2.5 px-3 text-slate-700">
                      ₹{Number(tr.weighted_avg_price || 0).toFixed(2)} → ₹{Number(tr.exit_price || 0).toFixed(2)}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">
                      {tr.total_lots}L ({tr.total_qty} Qty)
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          tr.reason === 'TARGET_PROFIT'
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                            : tr.reason === 'SL_HIT'
                            ? 'bg-rose-100 text-rose-800 border border-rose-300'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {tr.reason}
                      </span>
                    </td>
                    <td className={`py-2.5 px-3 text-right font-black ${tr.net_pnl >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                      {tr.net_pnl >= 0 ? '+' : ''}₹{Number(tr.net_pnl || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 8. Rules Modal */}
      {showRulesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white/95 backdrop-blur-2xl border border-slate-200/90 rounded-3xl p-6 max-w-2xl w-full max-h-[85vh] overflow-y-auto shadow-2xl space-y-4 text-slate-800 text-xs ring-1 ring-slate-900/10">
            <div className="flex items-center justify-between pb-3.5 border-b border-slate-200/80">
              <h3 className="font-black text-base text-slate-900 flex items-center gap-2">
                <FileText className="w-5 h-5 text-indigo-600" />
                NIFTY MARTINGALE BUY — Official Rules
              </h3>
              <button onClick={() => setShowRulesModal(false)} className="text-slate-400 hover:text-slate-700 p-1 rounded-lg">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 leading-relaxed">
              <ul className="list-disc pl-5 space-y-1.5 text-slate-700 font-medium">
                <li><strong>Buying Only:</strong> Only BUY entries and SELL exits. No option selling or hedges.</li>
                <li><strong>09:20 ATM Lock:</strong> Lock ATM CE &amp; PE strikes at 09:20 AM and trade only those two strikes all day.</li>
                <li><strong>Side Control:</strong> Trade CE Only, PE Only, or Both CE &amp; PE simultaneously.</li>
                <li><strong>Ladder &amp; Targets:</strong> L1 (1L) targets +₹2. L2 (1L), L3 (2L), L4 (4L), L5 (8L), L6 (16L) trigger every -₹5 drop and target Last Actual Fill + ₹6 for the whole position.</li>
                <li><strong>Pre-Placed BUY &amp; SELL LIMITs &amp; Auto-Slicing:</strong> Keeps 2 upcoming BUY levels armed on XTS AND keeps a resting Target SELL LIMIT order for the open qty (cancelling the previous SELL LIMIT and placing an updated one on every level fill), auto-slicing any order &gt; 1,000 qty into ≤ 975 qty chunks.</li>
                <li><strong>Hard Stop Loss:</strong> L6 Fill − ₹5.00. Exits all 32 lots and halts that leg until manually restarted.</li>
                <li><strong>Re-Entry (Option A):</strong> After booking Target at Actual Exit Price <code>T</code>, wait flat until <code>LTP ≥ T + 4</code> or <code>LTP ≤ T - 6</code>, then start fresh L1.</li>
                <li><strong>Time Rules:</strong> No new L1 entries after <strong>15:00</strong> (open trades keep averaging until 15:15). Mandatory square-off of all open positions &amp; pending orders at <strong>15:15</strong>.</li>
              </ul>
            </div>

            <div className="text-right pt-2 border-t border-slate-200/80">
              <button
                onClick={() => setShowRulesModal(false)}
                className="px-5 py-2 text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl transition-all shadow-xs"
              >
                Close
              </button>
            </div>
          </div>

          {/* Live Ticking Strike Rates Strip (ATM +- 5) */}
          {quickStrikes.length > 0 && (
            <div className="w-full pt-2 mt-1 border-t border-slate-200/70">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Live {side} Rates (Click Strike to Select)
                </span>
                <span className="text-[10px] font-mono text-slate-500">
                  Spot: ₹{Number(currentSpot || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-1.5">
                {quickStrikes.map((row) => {
                  const sNum = Number(row.strike);
                  const rowLtp = Number(isCE ? row.ce_ltp : row.pe_ltp) || 0;
                  const isSelected = activeStrike === sNum;
                  const isRowAtm = liveAtm === sNum || row.is_atm;
                  return (
                    <button
                      key={sNum}
                      type="button"
                      disabled={isTrade}
                      onClick={() => handleStrikeChange(side, String(sNum))}
                      title={isTrade ? 'Exit open trade before changing strike' : `Select NIFTY ${sNum} ${side}`}
                      className={`px-2 py-1.5 rounded-xl border text-left transition-all font-mono disabled:opacity-60 disabled:cursor-not-allowed ${
                        isSelected
                          ? isCE
                            ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                            : 'bg-purple-600 text-white border-purple-600 shadow-xs'
                          : isRowAtm
                          ? 'bg-amber-50/90 hover:bg-amber-100 text-slate-900 border-amber-300'
                          : 'bg-white hover:bg-slate-100 text-slate-800 border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[10px] font-bold">
                        <span>{sNum}</span>
                        {isRowAtm && (
                          <span className={isSelected ? 'text-amber-200' : 'text-amber-700'}>ATM</span>
                        )}
                      </div>
                      <div className={`text-xs font-black tabular-nums ${isSelected ? 'text-white' : isCE ? 'text-blue-700' : 'text-purple-700'}`}>
                        ₹{rowLtp.toFixed(2)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
