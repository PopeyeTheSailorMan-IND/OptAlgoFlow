import React, { useState, useEffect } from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  FileText,
  Lock,
  Play,
  Pause,
  Plus,
  Power,
  Shield,
  Sliders,
  Trash2,
  TrendingUp,
  XCircle,
  Zap
} from 'lucide-react';

export default function DeltaNeutralView({
  deltaNeutralData,
  onStartAutomation,
  onStopAutomation,
  onSquareOffAll,
  onUpdateConfig,
  showToast
}) {
  const dn = deltaNeutralData || {};
  const isActive = Boolean(dn.is_active);
  const state = dn.state || 'IDLE';
  const schedule = dn.schedule || {};
  const legs = dn.legs || {};
  const metrics = dn.metrics || { h_ltp: 0, l_ltp: 0, higher_side: null, lower_side: null, delta_diff_pct: 0, trigger_pct: 90 };
  const pnl = dn.pnl || { realized_pnl: 0, unrealized_pnl: 0, day_net_pnl: 0 };
  const closedLegs = dn.closed_legs || [];
  const adjustmentHistory = dn.adjustment_history || [];
  const sessionHistory = dn.session_history || [];
  const builtinHolidays = dn.builtin_holidays || [];
  const customHolidays = dn.custom_holidays || [];

  const hasOpenLegs = Boolean(legs.short_ce || legs.short_pe || legs.hedge_ce || legs.hedge_pe);
  const inst = schedule.instrument || 'NIFTY';
  const lotSize = schedule.lot_size || (inst === 'SENSEX' ? 20 : 65);

  const [lotsInput, setLotsInput] = useState(dn.lots || 1);
  const [historyTab, setHistoryTab] = useState('adjustments'); // 'adjustments' | 'closed' | 'sessions'
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showHolidayModal, setShowHolidayModal] = useState(false);
  const [newHolidayDate, setNewHolidayDate] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (dn.lots !== undefined) {
      setLotsInput(dn.lots);
    }
  }, [dn.lots, dn.config_updated_at]);

  const formatInr = (val) => {
    const num = Number(val) || 0;
    const sign = num > 0 ? '+' : num < 0 ? '-' : '';
    return `${sign}₹${Math.abs(num).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const pnlColor = (val) => {
    const num = Number(val) || 0;
    if (num > 0) return 'text-emerald-600';
    if (num < 0) return 'text-rose-600';
    return 'text-slate-700';
  };

  const stateBadge = () => {
    switch (state) {
      case 'IN_TRADE':
        return { cls: 'bg-emerald-100 text-emerald-800 border-emerald-300', label: 'IN TRADE' };
      case 'ARMED_WAITING_0916':
        return { cls: 'bg-sky-100 text-sky-800 border-sky-300', label: 'ARMED · 09:16 WAIT' };
      case 'PAUSED':
        return { cls: 'bg-amber-100 text-amber-800 border-amber-300', label: 'PAUSED (OPEN LEGS)' };
      case 'PROFIT_LOCKED':
        return { cls: 'bg-emerald-100 text-emerald-800 border-emerald-300', label: '75% PROFIT LOCKED' };
      case 'EOD_SQUARED_OFF':
        return { cls: 'bg-indigo-100 text-indigo-800 border-indigo-300', label: '15:20 EOD EXIT' };
      case 'SQUARED_OFF':
        return { cls: 'bg-slate-200 text-slate-800 border-slate-300', label: 'SQUARED OFF' };
      default:
        return { cls: 'bg-slate-100 text-slate-700 border-slate-300', label: 'IDLE / STANDBY' };
    }
  };

  const badge = stateBadge();
  const diffPct = Number(metrics.delta_diff_pct || 0);
  const progressPct = Math.min(100, Math.max(0, (diffPct / 90) * 100));
  const adjCount = Number(dn.adjustment_count || 0);
  const premiumFloor = Number(metrics.premium_floor || 0);
  const floorActive = Boolean(metrics.floor_active);
  const profitLockTarget = Number(pnl.profit_lock_target || 0);
  const initialCredit = Number(pnl.initial_credit || 0);
  const profitLockProgress = Number(pnl.profit_lock_progress_pct || 0);

  const handleLotsChange = (nextVal) => {
    const clean = Math.max(1, parseInt(nextVal, 10) || 1);
    setLotsInput(clean);
    if (!hasOpenLegs && !isActive) {
      onUpdateConfig?.({ lots: clean });
    }
  };

  const handleStart = async () => {
    setSubmitting(true);
    try {
      await onStartAutomation?.({
        lots: lotsInput,
        tomorrow_is_holiday: Boolean(dn.tomorrow_is_holiday)
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStop = async () => {
    setSubmitting(true);
    try {
      await onStopAutomation?.();
    } finally {
      setSubmitting(false);
    }
  };

  const handleSquareOff = async () => {
    setSubmitting(true);
    try {
      await onSquareOffAll?.();
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleTomorrowHoliday = () => {
    const next = !dn.tomorrow_is_holiday;
    onUpdateConfig?.({ tomorrow_is_holiday: next });
    showToast?.(
      next ? 'Holiday Shift Enabled' : 'Holiday Shift Cleared',
      next ? 'Treating next trading day as holiday (prev-day shift applied where eligible).' : 'Restored standard NSE/BSE calendar.',
      'info'
    );
  };

  const handleAddCustomHoliday = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(newHolidayDate)) {
      showToast?.('Invalid Date', 'Select a valid YYYY-MM-DD holiday date.', 'error');
      return;
    }
    if (customHolidays.includes(newHolidayDate) || builtinHolidays.includes(newHolidayDate)) {
      showToast?.('Already Listed', `${newHolidayDate} is already in the holiday calendar.`, 'info');
      return;
    }
    onUpdateConfig?.({ custom_holidays: [...customHolidays, newHolidayDate].sort() });
    setNewHolidayDate('');
    showToast?.('Holiday Added', `${newHolidayDate} added to custom holiday list.`, 'success');
  };

  const handleRemoveCustomHoliday = (dateStr) => {
    onUpdateConfig?.({ custom_holidays: customHolidays.filter((d) => d !== dateStr) });
  };

  const renderLegCard = (title, leg, isHedge = false) => {
    const isHigher = !isHedge && leg && metrics.higher_side === leg.opt_type;
    const isLower = !isHedge && leg && metrics.lower_side === leg.opt_type;

    return (
      <div
        className={`rounded-xl border p-3.5 transition-all ${
          leg
            ? isHedge
              ? 'bg-sky-50/70 border-sky-200 shadow-xs'
              : isHigher
                ? 'bg-amber-50/60 border-amber-300 shadow-xs'
                : 'bg-white border-slate-200 shadow-xs'
            : 'bg-slate-50/70 border-dashed border-slate-200'
        }`}
      >
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2">
            <span
              className={`text-[10px] font-black px-2 py-0.5 rounded uppercase tracking-wide ${
                isHedge
                  ? 'bg-sky-600 text-white'
                  : 'bg-rose-600 text-white'
              }`}
            >
              {isHedge ? 'BUY HEDGE' : 'SELL SHORT'}
            </span>
            <span className="text-xs font-bold text-slate-800">{title}</span>
          </div>
          {isHedge && leg && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-sky-100 text-sky-800 px-2 py-0.5 rounded-full border border-sky-200">
              <Lock className="w-2.5 h-2.5" /> FIXED ALL DAY
            </span>
          )}
          {isHigher && (
            <span className="text-[10px] font-black bg-amber-500 text-white px-2 py-0.5 rounded-full">
              HIGHER (H)
            </span>
          )}
          {isLower && (
            <span className="text-[10px] font-black bg-indigo-600 text-white px-2 py-0.5 rounded-full">
              LOWER (L)
            </span>
          )}
        </div>

        {leg ? (
          <>
            <div className="flex items-baseline justify-between mb-2">
              <div>
                <div className="text-base font-black text-slate-900">
                  {leg.instrument} {leg.strike} {leg.opt_type}
                </div>
                <div className="text-[11px] font-mono text-slate-500 truncate max-w-[240px]">
                  {leg.symbol}
                </div>
              </div>
              <div className={`text-base font-black font-mono ${pnlColor(leg.pnl)}`}>
                {formatInr(leg.pnl)}
              </div>
            </div>
            <div className="grid grid-cols-4 gap-2 pt-2 border-t border-slate-200/70 text-[11px]">
              <div>
                <div className="text-slate-400 font-semibold">Qty</div>
                <div className="font-bold text-slate-800">{leg.qty} ({leg.lots}L)</div>
              </div>
              <div>
                <div className="text-slate-400 font-semibold">Entry</div>
                <div className="font-bold font-mono text-slate-800">₹{Number(leg.entry_price || 0).toFixed(2)}</div>
              </div>
              <div>
                <div className="text-slate-400 font-semibold">Live LTP</div>
                <div className="font-bold font-mono text-slate-900">₹{Number(leg.current_ltp || 0).toFixed(2)}</div>
              </div>
              <div>
                <div className="text-slate-400 font-semibold">Time</div>
                <div className="font-semibold font-mono text-slate-600">{leg.entry_time || '--'}</div>
              </div>
            </div>
          </>
        ) : (
          <div className="py-4 text-center text-xs text-slate-400 font-medium">
            No active {title.toLowerCase()} leg
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top Hero & Controls Bar */}
      <div className="glass-panel rounded-2xl p-4 border border-slate-200/80 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <div className="p-2 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm">
                <Activity className="w-5 h-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-black text-slate-900 tracking-tight">
                    Delta Neutral Strangle
                  </h2>
                  <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-rose-600 text-white tracking-wider">
                    PURE XTS LIVE
                  </span>
                  <span className={`text-[10px] font-black px-2.5 py-0.5 rounded-full border ${badge.cls}`}>
                    {badge.label}
                  </span>
                  {!dn.xts_connected && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                      <AlertTriangle className="w-3 h-3" /> XTS DISCONNECTED
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  {dn.last_status_message || 'Weekly 4-Leg Hedged Strangle · Fixed Morning Hedges · Unlimited ±90% Adjustments'}
                </p>
              </div>
            </div>
          </div>

          {/* Primary Action Controls */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Lot Selector */}
            <div className="flex items-center gap-1.5 bg-slate-100 border border-slate-200 rounded-xl px-2.5 py-1.5">
              <span className="text-[11px] font-bold text-slate-600 uppercase">Lots:</span>
              <button
                type="button"
                disabled={hasOpenLegs || isActive || lotsInput <= 1}
                onClick={() => handleLotsChange(lotsInput - 1)}
                className="w-6 h-6 rounded-lg bg-white border border-slate-200 text-slate-700 font-black text-sm disabled:opacity-40 hover:bg-slate-50"
              >
                -
              </button>
              <input
                type="number"
                min={1}
                max={500}
                disabled={hasOpenLegs || isActive}
                value={lotsInput}
                onChange={(e) => handleLotsChange(e.target.value)}
                className="w-12 text-center bg-white border border-slate-200 rounded-lg py-0.5 text-xs font-black text-slate-900 disabled:bg-slate-100 disabled:text-slate-500"
              />
              <button
                type="button"
                disabled={hasOpenLegs || isActive}
                onClick={() => handleLotsChange(lotsInput + 1)}
                className="w-6 h-6 rounded-lg bg-white border border-slate-200 text-slate-700 font-black text-sm disabled:opacity-40 hover:bg-slate-50"
              >
                +
              </button>
              <span className="text-[10px] font-bold text-slate-500 ml-1">
                ({lotsInput * lotSize} qty)
              </span>
            </div>

            {/* Tomorrow Holiday Toggle */}
            <button
              type="button"
              onClick={handleToggleTomorrowHoliday}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-all ${
                dn.tomorrow_is_holiday
                  ? 'bg-amber-500 text-white border-amber-600 shadow-xs'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
              title="Toggle if tomorrow is an exchange holiday (shifts Mon->Tue or Wed->Thu or Fri->Mon)"
            >
              <Calendar className="w-3.5 h-3.5" />
              {dn.tomorrow_is_holiday ? 'Tomorrow Holiday: ON' : 'Tomorrow Holiday'}
            </button>

            {/* Start / Stop Automation */}
            {!isActive ? (
              <button
                type="button"
                disabled={submitting}
                onClick={handleStart}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition-all disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Start Automation
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={handleStop}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-sm transition-all disabled:opacity-50"
              >
                <Pause className="w-3.5 h-3.5 fill-current" />
                Stop Automation
              </button>
            )}

            {/* Square Off All */}
            <button
              type="button"
              disabled={submitting || !hasOpenLegs}
              onClick={handleSquareOff}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-sm transition-all disabled:opacity-40"
            >
              <Power className="w-3.5 h-3.5" />
              Square Off All
            </button>

            {/* Rules & Holiday Buttons */}
            <button
              type="button"
              onClick={() => setShowHolidayModal(true)}
              className="p-2 rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              title="NSE/BSE Holiday Calendar"
            >
              <Sliders className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowRulesModal(true)}
              className="p-2 rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              title="View Strategy Rules"
            >
              <FileText className="w-4 h-4" />
            </button>
          </div>
        </div>

        {dn.last_error && (
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{dn.last_error}</span>
          </div>
        )}
      </div>

      {/* Metrics Row: Schedule | ±90% Trigger Gauge | P&L Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Card 1: Daily Schedule */}
        <div className="glass-panel rounded-2xl p-4 border border-slate-200/80">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-indigo-600" />
              <span className="text-xs font-black uppercase tracking-wider text-slate-700">
                Active Day Schedule
              </span>
            </div>
            {schedule.holiday_shifted && (
              <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                HOLIDAY SHIFTED
              </span>
            )}
          </div>
          <div className="flex items-baseline justify-between mb-2">
            <div>
              <div className="text-xl font-black text-slate-900">
                {dn.active_instrument || schedule.instrument || 'NIFTY'}
              </div>
              <div className="text-xs font-semibold text-slate-500">
                {schedule.rule_reason || '--'}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10px] font-bold uppercase text-slate-400">Live Spot</div>
              <div className="text-lg font-black font-mono text-slate-900">
                {Number(dn.current_spot || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-slate-200/70 text-xs">
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Entry Range</div>
              <div className="font-black text-slate-800">
                ₹{schedule.min_p ?? '--'} – ₹{schedule.max_p ?? '--'}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Fixed Hedge</div>
              <div className="font-black text-sky-700">±{schedule.hedge_offset ?? '--'} pts</div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Lot Size</div>
              <div className="font-black text-slate-800">{lotSize} / Lot</div>
            </div>
          </div>
        </div>

        {/* Card 2: ±90% Trigger & State Machine Gauge */}
        <div className="glass-panel rounded-2xl p-4 border border-slate-200/80">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-500" />
              <span className="text-xs font-black uppercase tracking-wider text-slate-700">
                ±90% Adjustment Trigger
              </span>
            </div>
            <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
              ADJ COUNT: {adjCount} (UNLIMITED)
            </span>
          </div>

          <div className="flex items-baseline justify-between my-2">
            <div>
              <span className="text-2xl font-black font-mono text-slate-900">
                {diffPct.toFixed(1)}%
              </span>
              <span className="text-xs font-bold text-slate-400 ml-1.5">/ 90.0%</span>
            </div>
            <div className="text-right text-xs font-mono">
              <span className="text-amber-700 font-bold">H: ₹{Number(metrics.h_ltp || 0).toFixed(2)}</span>
              <span className="text-slate-300 mx-1.5">|</span>
              <span className="text-indigo-700 font-bold">L: ₹{Number(metrics.l_ltp || 0).toFixed(2)}</span>
            </div>
          </div>

          <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden border border-slate-200/80 mb-2.5">
            <div
              className={`h-full transition-all duration-300 ${
                diffPct >= 90
                  ? 'bg-rose-600'
                  : diffPct >= 65
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-600">
            <span className="font-semibold">
              Next:{' '}
              <strong className="text-slate-900">
                {floorActive
                  ? `FLOOR PAUSED (H < ₹${premiumFloor.toFixed(2)})`
                  : adjCount === 0
                    ? '#1 AGGRESSIVE (Roll Lower)'
                    : `#${adjCount + 1} CONSERVATIVE (1-Strike + Skip Same)`}
              </strong>
            </span>
            <span className="font-bold text-emerald-700">
              Floor ₹{premiumFloor.toFixed(2)} · 0s CD
            </span>
          </div>
        </div>

        {/* Card 3: P&L Accounting & Session Clock */}
        <div className="glass-panel rounded-2xl p-4 border border-slate-200/80">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-600" />
              <span className="text-xs font-black uppercase tracking-wider text-slate-700">
                Day Net P&L
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500">
              <Clock className="w-3 h-3" /> 09:16 → 15:20 IST
            </span>
          </div>

          <div className="flex items-baseline justify-between gap-2 my-1.5">
            <div className={`text-2xl font-black font-mono ${pnlColor(pnl.day_net_pnl)}`}>
              {formatInr(pnl.day_net_pnl)}
            </div>
            {profitLockTarget > 0 && (
              <div className="text-right text-[11px] font-mono">
                <span className="font-bold text-emerald-700">75% Lock: {formatInr(profitLockTarget)}</span>
                <span className="text-slate-400 ml-1">({profitLockProgress.toFixed(0)}%)</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-4 gap-2 pt-2.5 border-t border-slate-200/70 text-xs">
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Realized</div>
              <div className={`font-black font-mono ${pnlColor(pnl.realized_pnl)}`}>
                {formatInr(pnl.realized_pnl)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Unrealized</div>
              <div className={`font-black font-mono ${pnlColor(pnl.unrealized_pnl)}`}>
                {formatInr(pnl.unrealized_pnl)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Init Credit</div>
              <div className="font-black font-mono text-slate-800">
                {initialCredit > 0 ? `₹${initialCredit.toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '--'}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Entry Spot</div>
              <div className="font-black font-mono text-slate-800">
                {dn.entry_spot ? Number(dn.entry_spot).toFixed(1) : '--'}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 4 Active Legs Grid */}
      <div className="glass-panel rounded-2xl p-4 border border-slate-200/80">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-indigo-600" />
            <h3 className="text-sm font-black text-slate-900">
              Active 4-Leg Structure
            </h3>
            <span className="text-[11px] text-slate-500 font-medium">
              (Skip same lower strike · Floor 30% min_p · 75% Profit-Lock · Fixed morning hedges)
            </span>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {renderLegCard('CE Short Leg', legs.short_ce, false)}
          {renderLegCard('PE Short Leg', legs.short_pe, false)}
          {renderLegCard(`CE Fixed Hedge (+${schedule.hedge_offset || 600})`, legs.hedge_ce, true)}
          {renderLegCard(`PE Fixed Hedge (−${schedule.hedge_offset || 600})`, legs.hedge_pe, true)}
        </div>
      </div>

      {/* History & Audit Tables */}
      <div className="glass-panel rounded-2xl p-4 border border-slate-200/80">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3 border-b border-slate-200/80 pb-2">
          <div className="flex items-center gap-1.5">
            {[
              { id: 'adjustments', label: `Adjustment Log (${adjustmentHistory.length})` },
              { id: 'closed', label: `Closed Legs (${closedLegs.length})` },
              { id: 'sessions', label: `Session History (${sessionHistory.length})` }
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setHistoryTab(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  historyTab === t.id
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {historyTab === 'adjustments' && (
          adjustmentHistory.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              No entries or adjustments recorded today yet.
            </div>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
              {adjustmentHistory.map((item, idx) => (
                <div key={idx} className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-2">
                      <span className="font-black px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px]">
                        {item.type}
                      </span>
                      <span className="font-mono font-bold text-slate-600">{item.time}</span>
                      {item.spot && (
                        <span className="text-slate-500">Spot: {item.spot}</span>
                      )}
                    </div>
                    <span className={`font-mono font-black ${pnlColor(item.realized_pnl_after)}`}>
                      Realized: {formatInr(item.realized_pnl_after)}
                    </span>
                  </div>
                  <p className="text-slate-700 leading-relaxed">{item.details}</p>
                </div>
              ))}
            </div>
          )
        )}

        {historyTab === 'closed' && (
          closedLegs.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              No closed adjustment legs yet today.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-xs text-left">
                <thead className="text-[10px] uppercase text-slate-400 border-b border-slate-200">
                  <tr>
                    <th className="py-2 pr-3">Role</th>
                    <th className="py-2 pr-3">Symbol</th>
                    <th className="py-2 pr-3">Qty</th>
                    <th className="py-2 pr-3">Entry</th>
                    <th className="py-2 pr-3">Exit</th>
                    <th className="py-2 pr-3">Time</th>
                    <th className="py-2 pr-3">Reason</th>
                    <th className="py-2 text-right">Realized P&L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {closedLegs.map((cl, idx) => (
                    <tr key={idx}>
                      <td className="py-2 pr-3 font-bold">{cl.side} ({cl.role})</td>
                      <td className="py-2 pr-3 font-mono font-semibold text-slate-800">{cl.symbol}</td>
                      <td className="py-2 pr-3">{cl.qty}</td>
                      <td className="py-2 pr-3 font-mono">₹{Number(cl.entry_price).toFixed(2)}</td>
                      <td className="py-2 pr-3 font-mono">₹{Number(cl.exit_price).toFixed(2)}</td>
                      <td className="py-2 pr-3 font-mono text-slate-500">{cl.entry_time} → {cl.exit_time}</td>
                      <td className="py-2 pr-3 text-slate-600">{cl.reason}</td>
                      <td className={`py-2 text-right font-mono font-black ${pnlColor(cl.pnl)}`}>
                        {formatInr(cl.pnl)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}

        {historyTab === 'sessions' && (
          sessionHistory.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              No completed daily sessions logged yet.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-xs text-left">
                <thead className="text-[10px] uppercase text-slate-400 border-b border-slate-200">
                  <tr>
                    <th className="py-2 pr-3">Date</th>
                    <th className="py-2 pr-3">Index</th>
                    <th className="py-2 pr-3">Qty</th>
                    <th className="py-2 pr-3">Adjustments</th>
                    <th className="py-2 pr-3">Exit Reason</th>
                    <th className="py-2 pr-3">Exit Time</th>
                    <th className="py-2 text-right">Net P&L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sessionHistory.map((s, idx) => (
                    <tr key={idx}>
                      <td className="py-2 pr-3 font-mono font-bold">{s.date}</td>
                      <td className="py-2 pr-3 font-bold">{s.instrument}</td>
                      <td className="py-2 pr-3">{s.qty} ({s.lots}L)</td>
                      <td className="py-2 pr-3">{s.adjustments}</td>
                      <td className="py-2 pr-3">{s.exit_reason}</td>
                      <td className="py-2 pr-3 font-mono">{s.exit_time}</td>
                      <td className={`py-2 text-right font-mono font-black ${pnlColor(s.net_pnl)}`}>
                        {formatInr(s.net_pnl)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </div>

      {/* Strategy Rules Modal */}
      {showRulesModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[85vh] overflow-y-auto p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-3">
              <h3 className="text-base font-black text-slate-900">
                Delta Neutral Strangle — Confirmed Rules
              </h3>
              <button
                type="button"
                onClick={() => setShowRulesModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3 text-xs text-slate-700 leading-relaxed">
              <div>
                <div className="font-black text-slate-900 mb-1">1. Weekday Schedule & Holiday Shift</div>
                <ul className="list-disc pl-5 space-y-0.5">
                  <li><strong>Monday:</strong> NIFTY ₹15–₹18 (±600) — shifts to ₹10–₹12 if Tuesday is a Holiday</li>
                  <li><strong>Tuesday:</strong> NIFTY ₹10–₹12 (±600) — compulsory NIFTY even if Wednesday is a Holiday</li>
                  <li><strong>Wednesday:</strong> SENSEX ₹30–₹36 (±1500) — shifts to ₹20–₹24 if Thursday is a Holiday</li>
                  <li><strong>Thursday:</strong> SENSEX ₹20–₹24 (±1500) — compulsory SENSEX even if Friday is a Holiday</li>
                  <li><strong>Friday:</strong> NIFTY ₹20–₹24 (±600) — shifts to ₹15–₹18 if Monday is a Holiday</li>
                </ul>
              </div>
              <div>
                <div className="font-black text-slate-900 mb-1">2. Entry, Fixed Morning Hedges &amp; Initial Credit</div>
                <p>Enters once per day at <strong>09:16:00 IST</strong> (or immediately if started after 09:16). Buys outer hedges FIRST (snapped to nearest listed strike, further OTM on tie), then sells highest-LTP OTM CE &amp; PE strikes inside range (closest to Spot on tie) and records <code>initial_credit = (Short_CE + Short_PE) × Qty</code>. <strong>Morning hedges stay fixed all day.</strong></p>
              </div>
              <div>
                <div className="font-black text-slate-900 mb-1">3. ±90% Trigger, 30% Micro-Floor &amp; Skip Same Lower Strike (0s Cooldown)</div>
                <ul className="list-disc pl-5 space-y-0.5">
                  <li><strong>Micro-Premium Floor:</strong> <code>floor = 0.30 × min_p</code> (₹3.00 Tue NIFTY, ₹4.50 Mon, ₹6.00 Fri/Thu, ₹9.00 Wed). If <code>H &lt; floor</code>, adjustments pause to avoid micro-churn and let remaining theta decay.</li>
                  <li><strong>Trigger:</strong> <code>H ≥ floor</code> and <code>((H − L) / L) × 100 ≥ 90.0%</code> evaluated continuously (0s cooldown, no strike exclusion).</li>
                  <li><strong>Adjustment #1 (AGGRESSIVE):</strong> Close lower-LTP short leg, sell fresh OTM strike on that side closest to <code>H</code> (skip if same strike).</li>
                  <li><strong>Adjustments #2, #3… (CONSERVATIVE):</strong> Step Higher side literally <strong>1 strike further OTM</strong> (<code>+50/+100</code> CE, <code>−50/−100</code> PE) → match Lower-side OTM strike to that new Higher leg's live LTP (tie-break: higher premium).</li>
                  <li><strong>Skip Same Lower Strike:</strong> If the matched Lower strike equals the existing Lower strike, keep it open (0 exit/re-entry orders on that side) and only roll the Higher leg.</li>
                  <li>If the stepped Higher short leg reaches its morning hedge strike, the engine buys a shifted hedge <strong>1 strike further OTM first</strong>, then closes the old hedge &amp; replaced shorts, and sells the new shorts.</li>
                </ul>
              </div>
              <div>
                <div className="font-black text-slate-900 mb-1">4. 75% Daily Profit-Lock &amp; 15:20:00 IST EOD Exit (Pure XTS Live)</div>
                <p><strong>75% Profit-Lock:</strong> If <code>day_net_pnl ≥ 0.75 × initial_credit</code> at any time, automatically squares off all legs (Short legs first, then Hedges) and stops for the day. <strong>15:20:00 EOD Exit:</strong> Unconditionally closes short legs first, then fixed morning hedges via XTS Interactive API.</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Holiday Calendar Modal */}
      {showHolidayModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full max-h-[85vh] overflow-y-auto p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-3">
              <h3 className="text-base font-black text-slate-900">
                NSE / BSE Holiday Calendar (2026)
              </h3>
              <button
                type="button"
                onClick={() => setShowHolidayModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={newHolidayDate}
                  onChange={(e) => setNewHolidayDate(e.target.value)}
                  className="flex-1 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={handleAddCustomHoliday}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-600 text-white font-bold hover:bg-indigo-700"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Holiday
                </button>
              </div>

              {customHolidays.length > 0 && (
                <div>
                  <div className="font-bold text-slate-700 mb-1">Custom Holidays</div>
                  <div className="flex flex-wrap gap-1.5">
                    {customHolidays.map((d) => (
                      <span key={d} className="inline-flex items-center gap-1 bg-amber-100 text-amber-900 px-2 py-1 rounded-lg font-mono font-bold">
                        {d}
                        <button type="button" onClick={() => handleRemoveCustomHoliday(d)} className="hover:text-rose-700">
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="font-bold text-slate-700 mb-1">Built-in 2026 NSE/BSE Weekday Holidays</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {builtinHolidays.map((d) => (
                    <div key={d} className="bg-slate-100 border border-slate-200 rounded-lg px-2 py-1 font-mono text-slate-700 text-center">
                      {d}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
