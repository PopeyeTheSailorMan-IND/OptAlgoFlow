import React, { useState, useEffect, useRef } from 'react';
import {
  Shield,
  ShieldAlert,
  ShieldCheck,
  Play,
  Pause,
  RotateCcw,
  Sliders,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Layers,
  Zap,
  Activity,
  TrendingDown,
  TrendingUp,
  Target,
  BarChart2,
  FileText,
  Lock,
  Unlock,
  ChevronRight,
  Sparkles,
  HelpCircle,
  XCircle,
  Eye,
  RefreshCw,
  Award,
  AlertOctagon,
  ArrowRight,
  Flame,
  Calendar,
  DollarSign
} from 'lucide-react';

export default function SupertrendApexView({
  apexData,
  isPaperMode,
  onUpdateConfig,
  onSimulationAction,
  onExitTrade,
  onStopAndSquareOff,
  showToast
}) {
  const ad = apexData || {};
  const isActive = ad.is_active || false;
  const isSim = ad.is_simulation || false;
  const state = ad.state || 'IDLE';
  const instrument = ad.instrument || 'NIFTY';
  const autoSchedule = ad.auto_schedule ?? true;
  const lots = ad.lots || 1;
  const lotSize = ad.lot_size || (instrument === 'NIFTY' ? 65 : 20);
  const totalQty = ad.total_qty || (lots * lotSize);
  const currentSpot = ad.current_spot || (instrument === 'NIFTY' ? 24150 : 84200);
  const baseMargin = ad.base_margin || (80000 * lots);
  const schedule = ad.schedule || {};
  const defense = ad.defense || {};
  const supertrend = ad.supertrend || { value: 0, trend: 1, color: 'GREEN', label: 'BULLISH (GREEN)', atr: 0 };
  const candles = ad.candles_3m || [];
  const activePos = ad.active_position;
  const pnl = ad.pnl || { realized_pnl: 0, unrealized_pnl: 0, total_pnl: 0, roi_pct: 0, pts_captured: 0 };
  const benchmarks = ad.benchmarks || {};
  const tradeHistory = ad.trade_history || [];

  // Modals & Panels
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showSimPanel, setShowSimPanel] = useState(false);

  // Local config edits
  const [localLots, setLocalLots] = useState(lots);
  const [localSlPct, setLocalSlPct] = useState(defense.micro_sl_pct || 50);
  const [localCircuitBreaker, setLocalCircuitBreaker] = useState(defense.circuit_breaker_loss_per_lot || 7500);
  const [localInstrument, setLocalInstrument] = useState(instrument);
  const [localAutoSchedule, setLocalAutoSchedule] = useState(autoSchedule);
  const [localUseHedge, setLocalUseHedge] = useState(defense.use_hedge ?? true);
  const [localHedgeDist, setLocalHedgeDist] = useState(defense.hedge_distance || 15);

  // Sync incoming updates
  useEffect(() => {
    if (ad.lots !== undefined) setLocalLots(ad.lots);
    if (ad.instrument !== undefined) setLocalInstrument(ad.instrument);
    if (ad.auto_schedule !== undefined) setLocalAutoSchedule(ad.auto_schedule);
    if (defense.micro_sl_pct !== undefined) setLocalSlPct(defense.micro_sl_pct);
    if (defense.circuit_breaker_loss_per_lot !== undefined) setLocalCircuitBreaker(defense.circuit_breaker_loss_per_lot);
    if (defense.use_hedge !== undefined) setLocalUseHedge(defense.use_hedge);
    if (defense.hedge_distance !== undefined) setLocalHedgeDist(defense.hedge_distance);
  }, [ad.config_updated_at, ad.instrument, ad.lots]);

  const handleToggleAutoMode = () => {
    const next = !isActive;
    onUpdateConfig({ is_active: next });
    showToast(
      next ? '🛡 APEX SHIELD ARMED' : 'APEX SHIELD PAUSED',
      next
        ? 'Supertrend Apex Shield auto mode running. Monitoring 3m candles & 50% SL.'
        : 'Auto mode paused by user.',
      next ? 'success' : 'info'
    );
  };

  const handleSaveConfig = () => {
    onUpdateConfig({
      lots: localLots,
      instrument: localInstrument,
      auto_schedule: localAutoSchedule,
      sl_pct: localSlPct,
      circuit_breaker_loss_per_lot: localCircuitBreaker,
      use_hedge: localUseHedge,
      hedge_distance: localHedgeDist
    });
    setShowConfigModal(false);
    showToast('Settings Saved', 'Apex Shield configuration updated successfully.', 'success');
  };

  // Helper formatting
  const formatInr = (val) => {
    const num = Number(val) || 0;
    const sign = num > 0 ? '+' : '';
    return `${sign}₹ ${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const isBullish = supertrend?.trend === 1;
  const circuitBreakerMaxLoss = defense.max_daily_loss_limit || (7500 * lots);
  const circuitBreakerPct = Math.min(100, Math.max(0, (Math.abs(Math.min(0, pnl.total_pnl)) / circuitBreakerMaxLoss) * 100));

  return (
    <div className="min-h-screen p-3 md:p-6 space-y-5 bg-gradient-to-br from-slate-50 via-sky-50/40 to-indigo-50/30 text-slate-800">
      
      {/* TOP HEADER BAR: Light Glass Card */}
      <div className="relative overflow-hidden rounded-2xl bg-white/75 backdrop-blur-xl border border-white/80 p-4 md:p-6 shadow-[0_10px_30px_-5px_rgba(31,38,135,0.07)] transition-all">
        <div className="absolute top-0 right-0 w-96 h-96 bg-gradient-to-br from-sky-400/10 via-indigo-400/10 to-transparent rounded-full blur-3xl pointer-events-none -mr-20 -mt-20" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          
          {/* Title & Core Subtitles */}
          <div className="flex items-start md:items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-sky-600 via-indigo-600 to-indigo-700 flex items-center justify-center text-white shadow-lg shadow-indigo-500/25 ring-4 ring-indigo-50">
              <Shield className="w-6 h-6 stroke-[2.2]" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl md:text-2xl font-black tracking-tight text-slate-900 flex items-center gap-2">
                  SUPERTREND APEX SHIELD
                  <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 border border-indigo-200">
                    v2.0 PRODUCTION
                  </span>
                </h1>
                <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300 flex items-center gap-1 shadow-2xs">
                  <ShieldCheck className="w-3 h-3 text-emerald-600" />
                  {defense.hedge_distance || 15}-Strike ATM Hedge (Buy First)
                </span>
                {isActive && (
                  <span className="flex items-center gap-1.5 text-xs font-extrabold px-2.5 py-0.5 rounded-full bg-emerald-500 text-white shadow-sm shadow-emerald-500/30 animate-pulse">
                    <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                    AUTO RUNNING
                  </span>
                )}
                {isPaperMode && (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                    PAPER SIMULATION
                  </span>
                )}
              </div>
              <p className="text-xs md:text-sm text-slate-500 font-medium mt-0.5 flex flex-wrap items-center gap-2">
                <span>Wilder's RMA 3-Minute Supertrend (10, 3)</span>
                <span>•</span>
                <span className="font-semibold text-slate-700">Dual-Layer Armor (Micro SL + Macro Circuit Breaker)</span>
                <span>•</span>
                <span className="font-semibold text-indigo-600">Institutional Prop Shield</span>
              </p>
            </div>
          </div>

          {/* Quick Action Controls */}
          <div className="flex flex-wrap items-center gap-2 md:gap-3">
            
            {/* Start / Pause Auto Mode Button */}
            <button
              onClick={handleToggleAutoMode}
              disabled={defense.circuit_breaker_hit}
              className={`flex items-center gap-2 px-5 py-2.5 rounded-xl font-bold text-xs md:text-sm shadow-md transition-all active:scale-95 ${
                defense.circuit_breaker_hit
                  ? 'bg-rose-100 text-rose-500 cursor-not-allowed border border-rose-300'
                  : isActive
                    ? 'bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-white shadow-amber-500/25 ring-2 ring-amber-200'
                    : 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white shadow-emerald-600/30 ring-2 ring-emerald-200'
              }`}
            >
              {defense.circuit_breaker_hit ? (
                <>
                  <Lock className="w-4 h-4" />
                  <span>CIRCUIT LOCKED</span>
                </>
              ) : isActive ? (
                <>
                  <Pause className="w-4 h-4 fill-current" />
                  <span>PAUSE AUTO MODE</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current" />
                  <span>START STRATEGY (AUTO)</span>
                </>
              )}
            </button>

            {/* Emergency Stop & Square Off */}
            {activePos && (
              <button
                onClick={onStopAndSquareOff}
                className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl font-bold text-xs bg-rose-600 hover:bg-rose-700 text-white shadow-md shadow-rose-600/25 transition-all active:scale-95"
                title="Immediately squares off open trade and stops strategy"
              >
                <XCircle className="w-4 h-4" />
                <span>EXIT & STOP</span>
              </button>
            )}

            {/* Config & Rules Buttons */}
            <div className="flex items-center gap-1.5 bg-slate-100/80 p-1 rounded-xl border border-slate-200/60">
              <button
                onClick={() => setShowConfigModal(true)}
                className="p-2 rounded-lg hover:bg-white text-slate-600 hover:text-slate-900 transition-all"
                title="Configure Strategy Parameters"
              >
                <Sliders className="w-4 h-4" />
              </button>
              <button
                onClick={() => setShowRulesModal(true)}
                className="p-2 rounded-lg hover:bg-white text-slate-600 hover:text-indigo-600 transition-all"
                title="View Official PDF Rules"
              >
                <FileText className="w-4 h-4" />
              </button>
              <button
                onClick={() => setShowSimPanel(!showSimPanel)}
                className={`p-2 rounded-lg transition-all ${
                  showSimPanel ? 'bg-indigo-600 text-white' : 'hover:bg-white text-slate-600 hover:text-slate-900'
                }`}
                title="Toggle Interactive Simulation Sandbox"
              >
                <Activity className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* STATUS RIBBON & WEEKLY SCHEDULE SUMMARY */}
        <div className="mt-4 pt-3.5 border-t border-slate-200/60 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 text-xs">
          
          {/* Target Index & Day Allocation */}
          <div className="bg-slate-50/80 rounded-xl p-2.5 border border-slate-200/60 flex flex-col">
            <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Scheduled Target</span>
            <div className="flex items-center justify-between mt-1">
              <span className="font-black text-slate-800 text-sm">{schedule.target_index || instrument}</span>
              <span className="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700">
                {schedule.dte || 'Intraday'}
              </span>
            </div>
            <span className="text-[10px] text-slate-500 mt-0.5">{schedule.lot_multiplier}</span>
          </div>

          {/* Operational Engine State */}
          <div className="bg-slate-50/80 rounded-xl p-2.5 border border-slate-200/60 flex flex-col">
            <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Engine State</span>
            <div className="flex items-center gap-1.5 mt-1">
              <span className={`w-2 h-2 rounded-full ${
                state === 'IN_TRADE'
                  ? 'bg-emerald-500 animate-pulse'
                  : state === 'CIRCUIT_BREAKER_LOCKED'
                    ? 'bg-rose-500'
                    : state === 'CASH_WAITING_REVERSAL'
                      ? 'bg-amber-500'
                      : 'bg-slate-400'
              }`} />
              <span className="font-extrabold text-slate-800 text-xs truncate">{state}</span>
            </div>
            <span className="text-[10px] text-slate-500 mt-0.5 truncate">{ad.last_status_message}</span>
          </div>

          {/* Supertrend Trend */}
          <div className="bg-slate-50/80 rounded-xl p-2.5 border border-slate-200/60 flex flex-col">
            <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Supertrend (10, 3)</span>
            <div className="flex items-center gap-1.5 mt-1">
              {isBullish ? (
                <TrendingUp className="w-4 h-4 text-emerald-600 stroke-[2.5]" />
              ) : (
                <TrendingDown className="w-4 h-4 text-rose-600 stroke-[2.5]" />
              )}
              <span className={`font-black text-xs ${isBullish ? 'text-emerald-700' : 'text-rose-700'}`}>
                {supertrend.label || 'NEUTRAL'}
              </span>
            </div>
            <span className="font-mono text-[10px] text-slate-500 mt-0.5">
              Line: {supertrend.value ? supertrend.value.toFixed(1) : '--'}
            </span>
          </div>

          {/* Current Spot Index */}
          <div className="bg-slate-50/80 rounded-xl p-2.5 border border-slate-200/60 flex flex-col">
            <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">{instrument} Spot LTP</span>
            <span className="font-mono font-black text-sm text-slate-800 mt-1">
              {Number(currentSpot).toLocaleString('en-IN', { minimumFractionDigits: 1 })}
            </span>
            <span className="text-[10px] text-slate-500 mt-0.5 font-mono">
              ATR(10): {supertrend.atr ? supertrend.atr.toFixed(1) : '--'} pts
            </span>
          </div>

          {/* Trade Lots & Margin */}
          <div className="bg-slate-50/80 rounded-xl p-2.5 border border-slate-200/60 flex flex-col">
            <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Lots / Margin</span>
            <div className="flex items-center justify-between mt-1">
              <span className="font-black text-slate-800 text-xs">{lots} Lot ({totalQty} Qty)</span>
              <span className="font-mono text-[10px] font-bold text-slate-600">₹ {(baseMargin / 1000).toFixed(0)}k</span>
            </div>
            <span className="text-[10px] text-slate-500 mt-0.5">₹ 80k Base / Lot</span>
          </div>

          {/* Intraday Net PnL */}
          <div className={`rounded-xl p-2.5 border flex flex-col ${
            pnl.total_pnl >= 0
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
              : 'bg-rose-50/70 border-rose-200 text-rose-900'
          }`}>
            <span className="text-[10px] uppercase font-bold opacity-80 tracking-wider">Today's Net PnL</span>
            <span className="font-mono font-black text-sm mt-1">
              {formatInr(pnl.total_pnl)}
            </span>
            <span className="text-[10px] font-bold opacity-80 mt-0.5">
              ROI: {pnl.roi_pct >= 0 ? '+' : ''}{pnl.roi_pct}% ({ad.day_trades_count || 0} Trades)
            </span>
          </div>
        </div>
      </div>

      {/* DUAL-LAYER DEFENSE TELEMETRY & CIRCUIT BREAKER MONITOR */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        
        {/* LAYER 1: MICRO DEFENSE (Trade-Level Stop Loss) */}
        <div className="rounded-2xl bg-white/75 backdrop-blur-xl border border-white/80 p-5 shadow-[0_8px_25px_-5px_rgba(31,38,135,0.06)] flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-sky-100 text-sky-700">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">Layer 1: Micro Defense (Trade Stop-Loss)</h3>
                  <p className="text-[11px] text-slate-500">Fixed +50% Premium Cap with Point Hard-Ceiling</p>
                </div>
              </div>
              <span className="text-xs font-mono font-bold px-2 py-0.5 rounded-lg bg-sky-50 text-sky-700 border border-sky-200">
                +{defense.micro_sl_pct || 50}% Premium SL
              </span>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2 text-center text-xs">
              <div className="bg-slate-50/80 p-2.5 rounded-xl border border-slate-200/50">
                <span className="text-[10px] text-slate-400 font-bold uppercase block">SL Formula</span>
                <span className="font-mono font-bold text-slate-800 text-xs mt-0.5 block">Entry × 1.50</span>
              </div>
              <div className="bg-slate-50/80 p-2.5 rounded-xl border border-slate-200/50">
                <span className="text-[10px] text-slate-400 font-bold uppercase block">Point Cap</span>
                <span className="font-mono font-bold text-slate-800 text-xs mt-0.5 block">
                  {instrument === 'NIFTY' ? `~${defense.nifty_max_sl_pts || 45} pts` : `~${defense.sensex_max_sl_pts || 150} pts`}
                </span>
              </div>
              <div className="bg-slate-50/80 p-2.5 rounded-xl border border-slate-200/50">
                <span className="text-[10px] text-slate-400 font-bold uppercase block">Re-entry Policy</span>
                <span className="font-mono font-bold text-indigo-700 text-xs mt-0.5 block">Reverse Signal Only</span>
              </div>
            </div>

            {/* Active Position SL Visualizer */}
            {activePos ? (
              <div className="mt-3.5 p-3 rounded-xl bg-slate-50/90 border border-slate-200/80 text-xs">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-slate-500 font-medium">SL Price Target:</span>
                  <span className="font-mono font-bold text-rose-700">₹ {activePos.sl_price.toFixed(2)} (+{activePos.sl_pts} pts)</span>
                </div>
                <div className="w-full h-2 rounded-full bg-slate-200 overflow-hidden relative">
                  <div
                    className="h-full bg-gradient-to-r from-emerald-500 to-rose-500 rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(0, ((activePos.current_ltp - activePos.entry_price) / (activePos.sl_price - activePos.entry_price)) * 100))}%`
                    }}
                  />
                </div>
                <div className="flex items-center justify-between mt-1 text-[10px] font-mono text-slate-500">
                  <span>Entry: ₹ {activePos.entry_price.toFixed(2)}</span>
                  <span>LTP: ₹ {activePos.current_ltp.toFixed(2)}</span>
                  <span>SL: ₹ {activePos.sl_price.toFixed(2)}</span>
                </div>
              </div>
            ) : (
              <div className="mt-3.5 p-3 rounded-xl bg-slate-50/70 border border-dashed border-slate-200 text-slate-500 text-xs flex items-center justify-center gap-2">
                <Shield className="w-3.5 h-3.5 text-slate-400" />
                <span>Micro Defense Armed. No active position currently exposed.</span>
              </div>
            )}
          </div>

          <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
            <span>🛡 If SL is hit, strategy sits in cash until 3m Supertrend prints formal opposite signal.</span>
          </div>
        </div>

        {/* LAYER 2: MACRO DEFENSE (Daily Circuit Breaker & 2:15 PM Filter) */}
        <div className="rounded-2xl bg-white/75 backdrop-blur-xl border border-white/80 p-5 shadow-[0_8px_25px_-5px_rgba(31,38,135,0.06)] flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-rose-100 text-rose-700">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">Layer 2: Macro Defense (Circuit Breaker)</h3>
                  <p className="text-[11px] text-slate-500">Capital Isolation & Time-Based Reversal Barrier</p>
                </div>
              </div>
              <span className={`text-xs font-mono font-bold px-2 py-0.5 rounded-lg border ${
                defense.circuit_breaker_hit
                  ? 'bg-rose-100 text-rose-800 border-rose-300 animate-pulse'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
              }`}>
                {defense.circuit_breaker_hit ? '🚨 CIRCUIT BREAKER HIT' : '🛡 CIRCUIT ACTIVE'}
              </span>
            </div>

            {/* Circuit Breaker Loss Limit Gauge */}
            <div className="mt-3.5 p-3 rounded-xl bg-slate-50/90 border border-slate-200/80 text-xs">
              <div className="flex items-center justify-between mb-1">
                <span className="text-slate-600 font-medium">Daily Loss Limit (- ₹ 7,500 / Lot):</span>
                <span className="font-mono font-black text-rose-700">- ₹ {circuitBreakerMaxLoss.toLocaleString('en-IN')}</span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-slate-200 overflow-hidden relative">
                <div
                  className={`h-full rounded-full transition-all ${
                    circuitBreakerPct > 80 ? 'bg-rose-600' : circuitBreakerPct > 50 ? 'bg-amber-500' : 'bg-emerald-500'
                  }`}
                  style={{ width: `${circuitBreakerPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between mt-1 text-[10px] font-mono text-slate-500">
                <span>0% Drawdown</span>
                <span>Consumed: {circuitBreakerPct.toFixed(1)}%</span>
                <span>Halt: -₹ {circuitBreakerMaxLoss.toLocaleString('en-IN')}</span>
              </div>
            </div>

            {/* Time Barriers: 2:15 PM Cutoff & 3:25 PM Exit */}
            <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
              <div className="bg-slate-50/80 p-2 rounded-xl border border-slate-200/50 flex items-center justify-between">
                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">02:15 PM Filter</span>
                  <span className="font-semibold text-slate-700 text-[11px]">Re-entry Freeze</span>
                </div>
                <Clock className="w-4 h-4 text-indigo-500" />
              </div>
              <div className="bg-slate-50/80 p-2 rounded-xl border border-slate-200/50 flex items-center justify-between">
                <div>
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">03:25 PM Exit</span>
                  <span className="font-semibold text-slate-700 text-[11px]">Terminal Square-Off</span>
                </div>
                <AlertOctagon className="w-4 h-4 text-rose-500" />
              </div>
            </div>
          </div>

          <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
            <span>🛑 Outlier Protection: All orders killed & session locked if cumulative loss touches -₹ 7,500/lot.</span>
          </div>
        </div>
      </div>

      {/* ACTIVE TRADE & SIGNAL DASHBOARD */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        
        {/* LEFT 2 COLUMNS: Active Trade Card & Execution Actions */}
        <div className="lg:col-span-2 space-y-4">
          
          {/* Active Trade Card */}
          <div className="rounded-2xl bg-white/75 backdrop-blur-xl border border-white/80 p-5 shadow-[0_8px_25px_-5px_rgba(31,38,135,0.06)]">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <div className={`p-2 rounded-xl ${
                  activePos
                    ? activePos.opt_type === 'CE'
                      ? 'bg-rose-100 text-rose-700'
                      : 'bg-emerald-100 text-emerald-700'
                    : 'bg-slate-100 text-slate-500'
                }`}>
                  <Zap className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">Current Strategy Trade Execution</h3>
                  <p className="text-[11px] text-slate-500">
                    {activePos ? `Active ITM 1 ${activePos.opt_type} Short Contract` : 'Waiting for next valid 3m Supertrend trigger'}
                  </p>
                </div>
              </div>

              {activePos ? (
                <div className="flex items-center gap-2">
                  <span className={`text-xs font-mono font-black px-2.5 py-1 rounded-lg border ${
                    activePos.pnl >= 0
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                      : 'bg-rose-50 text-rose-700 border-rose-300'
                  }`}>
                    {formatInr(activePos.pnl)}
                  </span>
                  <button
                    onClick={onExitTrade}
                    className="text-xs font-bold px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white shadow-xs transition-all"
                  >
                    Exit Trade
                  </button>
                </div>
              ) : (
                <span className="text-xs font-mono font-bold px-2 py-0.5 rounded-lg bg-slate-100 text-slate-600">
                  NO OPEN POSITION
                </span>
              )}
            </div>

            {/* Active Position Details */}
            {activePos ? (
              <>
                <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-2.5 rounded-xl bg-slate-50/80 border border-slate-200/60">
                    <span className="text-[10px] text-slate-400 uppercase font-bold block">Trading Contract</span>
                    <span className="font-mono font-black text-slate-900 text-sm mt-0.5 block truncate">
                      {activePos.symbol || `${activePos.strike} ${activePos.opt_type}`}
                    </span>
                    <span className="text-[10px] font-bold text-indigo-600">
                      {activePos.action} {activePos.qty} Qty ({activePos.lots} Lot)
                    </span>
                  </div>

                  <div className="p-2.5 rounded-xl bg-slate-50/80 border border-slate-200/60">
                    <span className="text-[10px] text-slate-400 uppercase font-bold block">Entry Premium</span>
                    <span className="font-mono font-black text-slate-900 text-sm mt-0.5 block">
                      ₹ {activePos.entry_price.toFixed(2)}
                    </span>
                    <span className="text-[10px] text-slate-500 font-mono">
                      Time: {activePos.entry_time}
                    </span>
                  </div>

                  <div className="p-2.5 rounded-xl bg-slate-50/80 border border-slate-200/60">
                    <span className="text-[10px] text-slate-400 uppercase font-bold block">Current Market LTP</span>
                    <span className={`font-mono font-black text-sm mt-0.5 block ${
                      activePos.current_ltp <= activePos.entry_price ? 'text-emerald-600' : 'text-rose-600'
                    }`}>
                      ₹ {activePos.current_ltp.toFixed(2)}
                    </span>
                    <span className="text-[10px] text-slate-500 font-mono">
                      {(activePos.entry_price - activePos.current_ltp) >= 0 ? '+' : ''}
                      {(activePos.entry_price - activePos.current_ltp).toFixed(1)} pts
                    </span>
                  </div>

                  <div className="p-2.5 rounded-xl bg-rose-50/60 border border-rose-200/60">
                    <span className="text-[10px] text-rose-500 uppercase font-bold block">Micro Stop-Loss (+50%)</span>
                    <span className="font-mono font-black text-rose-700 text-sm mt-0.5 block">
                      ₹ {activePos.sl_price.toFixed(2)}
                    </span>
                    <span className="text-[10px] text-rose-600 font-bold">
                      Buffer: {(activePos.sl_price - activePos.current_ltp).toFixed(1)} pts
                    </span>
                  </div>
                </div>
                
                {/* Margin Benefit Auto-Hedge Leg Display */}
                {activePos.hedge_symbol && (
                  <div className="mt-3 p-2.5 rounded-xl bg-emerald-50/75 border border-emerald-200/80 text-xs flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-emerald-600 text-white font-mono font-bold text-[10px] tracking-wide">
                        HEDGE BOUGHT FIRST
                      </span>
                      <span className="font-mono font-black text-slate-800">
                        {activePos.hedge_symbol}
                      </span>
                      <span className="text-[11px] text-emerald-800 font-bold">
                        ({activePos.hedge_distance || defense.hedge_distance || 15} Strikes Far from ATM)
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-xs font-mono">
                      <span className="text-slate-500">Execution Rule:</span>
                      <span className="font-bold text-emerald-700 bg-white px-2 py-0.5 rounded border border-emerald-300">
                        ✓ Hedge BUY Leg Fired First → RMS Margin Relieved
                      </span>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="mt-4 p-6 rounded-xl bg-slate-50/60 border border-slate-200/70 text-center text-slate-500 space-y-2">
                <ShieldCheck className="w-8 h-8 text-indigo-400 mx-auto stroke-1" />
                <p className="text-xs font-semibold text-slate-700">Strategy is in Cash / Monitoring Mode</p>
                <p className="text-[11px] text-slate-500 max-w-md mx-auto">
                  {state === 'WAITING_FOR_0921'
                    ? 'Waiting for 09:15 - 09:21 AM opening buffer candles to settle before evaluating 09:21 AM Supertrend.'
                    : state === 'CASH_WAITING_REVERSAL'
                      ? 'Micro SL hit previously. Strategy is sitting safely in cash until 3m Supertrend gives a fresh opposite reversal.'
                      : state === 'CIRCUIT_BREAKER_LOCKED'
                        ? 'Macro Defense Circuit Breaker (- ₹ 7,500/lot) triggered. All trading is stopped for today.'
                        : 'When Supertrend produces a directional signal on 3m bar close, ITM 1 option will be automatically sold.'}
                </p>
              </div>
            )}
          </div>

          {/* 3-Minute Candles & Supertrend Trackers */}
          <div className="rounded-2xl bg-white/75 backdrop-blur-xl border border-white/80 p-5 shadow-[0_8px_25px_-5px_rgba(31,38,135,0.06)]">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <BarChart2 className="w-4 h-4 text-indigo-600" />
                <h3 className="font-bold text-sm text-slate-900">Recent 3-Minute Resampled Candles</h3>
              </div>
              <span className="text-xs font-mono font-semibold text-slate-500">
                Period: 10 • Multiplier: 3.0 (Wilder RMA)
              </span>
            </div>

            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-[10px] uppercase font-bold text-slate-400 border-b border-slate-100">
                    <th className="py-2 px-2">Time Bar</th>
                    <th className="py-2 px-2 text-right">Open</th>
                    <th className="py-2 px-2 text-right">High</th>
                    <th className="py-2 px-2 text-right">Low</th>
                    <th className="py-2 px-2 text-right">Close</th>
                    <th className="py-2 px-2 text-right">Supertrend (10,3)</th>
                    <th className="py-2 px-2 text-center">Direction</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                  {candles && candles.length > 0 ? (
                    candles.slice().reverse().map((c, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                        <td className="py-1.5 px-2 font-semibold text-slate-700">{c.time_label || c.time}</td>
                        <td className="py-1.5 px-2 text-right text-slate-600">{Number(c.open).toFixed(1)}</td>
                        <td className="py-1.5 px-2 text-right text-slate-600">{Number(c.high).toFixed(1)}</td>
                        <td className="py-1.5 px-2 text-right text-slate-600">{Number(c.low).toFixed(1)}</td>
                        <td className="py-1.5 px-2 text-right font-bold text-slate-900">{Number(c.close).toFixed(1)}</td>
                        <td className="py-1.5 px-2 text-right font-bold text-indigo-600">
                          {c.st_value ? Number(c.st_value).toFixed(1) : '--'}
                        </td>
                        <td className="py-1.5 px-2 text-center">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            c.trend === 1
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-800'
                          }`}>
                            {c.trend === 1 ? 'BULL (PE)' : 'BEAR (CE)'}
                          </span>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan="7" className="py-4 text-center text-slate-400 font-sans">
                        No 3-minute candles loaded yet. Synchronizing feeds...
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN: Today's Strategy Logs */}
        <div className="space-y-4">
          <div className="rounded-2xl bg-white/75 backdrop-blur-xl border border-white/80 p-5 shadow-[0_8px_25px_-5px_rgba(31,38,135,0.06)] flex flex-col h-full">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                <Clock className="w-4 h-4 text-indigo-600" />
                <span>Today's Strategy Logs</span>
              </h3>
              <span className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                {tradeHistory.length} Trades
              </span>
            </div>

            <div className="mt-3 space-y-2.5 flex-1 overflow-y-auto pr-1 max-h-[460px]">
              {tradeHistory.length > 0 ? (
                tradeHistory.map((tr, i) => (
                  <div key={i} className="p-3 rounded-xl bg-slate-50/90 border border-slate-200/70 text-xs hover:bg-slate-100/70 transition-all">
                    <div className="flex items-center justify-between font-mono">
                      <span className="font-black text-slate-900">
                        {tr.strike} {tr.opt_type}
                      </span>
                      <span className={`font-black text-sm ${tr.pnl >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {formatInr(tr.pnl)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500 mt-1.5 font-mono">
                      <span className="text-slate-600 font-semibold">{tr.entry_time} → {tr.exit_time}</span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-200/60 font-bold text-slate-700">{tr.exit_reason}</span>
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-slate-400 mt-1 border-t border-slate-200/50 pt-1 font-mono">
                      <span>Entry: ₹{Number(tr.entry_price).toFixed(2)} | Exit: ₹{Number(tr.exit_price).toFixed(2)}</span>
                      <span className={tr.pts_captured >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                        {tr.pts_captured >= 0 ? '+' : ''}{Number(tr.pts_captured).toFixed(1)} pts
                      </span>
                    </div>
                  </div>
                ))
              ) : (
                <div className="py-16 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-2">
                  <Clock className="w-8 h-8 text-slate-300 stroke-1" />
                  <span>No trades completed in today's session yet.</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* INTERACTIVE SIMULATION SANDBOX DRAWER */}
      {showSimPanel && (
        <div className="rounded-2xl bg-gradient-to-r from-indigo-900/90 via-slate-900/90 to-sky-900/90 backdrop-blur-xl text-white p-5 border border-indigo-500/30 shadow-xl space-y-3 animate-in slide-in-from-top-3">
          <div className="flex items-center justify-between border-b border-white/10 pb-2.5">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-indigo-400" />
              <div>
                <h4 className="font-bold text-sm">Interactive Strategy Testing & Simulation Suite</h4>
                <p className="text-[11px] text-indigo-200">Test every rule, trigger, Stop-Loss, and Circuit Breaker event without waiting</p>
              </div>
            </div>
            <button
              onClick={() => onSimulationAction('reset_day')}
              className="px-3 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-bold transition-all flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Session</span>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 pt-1 text-xs font-semibold">
            <button
              onClick={() => onSimulationAction('advance_candle')}
              className="p-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/10 text-center transition-all active:scale-95"
            >
              <span className="block text-indigo-300 text-[10px]">Step +1</span>
              <span>Advance 3m Bar</span>
            </button>

            <button
              onClick={() => onSimulationAction('trigger_bullish_flip')}
              className="p-2.5 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/30 text-emerald-200 text-center transition-all active:scale-95"
            >
              <span className="block text-emerald-400 text-[10px]">Signal Flip</span>
              <span>Bullish (Sell PE)</span>
            </button>

            <button
              onClick={() => onSimulationAction('trigger_bearish_flip')}
              className="p-2.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/30 text-rose-200 text-center transition-all active:scale-95"
            >
              <span className="block text-rose-400 text-[10px]">Signal Flip</span>
              <span>Bearish (Sell CE)</span>
            </button>

            <button
              onClick={() => onSimulationAction('trigger_sl_hit')}
              className="p-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 text-amber-200 text-center transition-all active:scale-95"
            >
              <span className="block text-amber-400 text-[10px]">Micro Defense</span>
              <span>Test +50% SL Hit</span>
            </button>

            <button
              onClick={() => onSimulationAction('trigger_circuit_breaker')}
              className="p-2.5 rounded-xl bg-rose-700/30 hover:bg-rose-700/40 border border-rose-500/40 text-rose-100 text-center transition-all active:scale-95"
            >
              <span className="block text-rose-300 text-[10px]">Macro Defense</span>
              <span>Hit -₹7.5k Circuit</span>
            </button>

            <button
              onClick={() => onSimulationAction('trigger_215_cutoff')}
              className="p-2.5 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/30 text-sky-200 text-center transition-all active:scale-95"
            >
              <span className="block text-sky-400 text-[10px]">Time Barrier</span>
              <span>Test 2:15 PM Freeze</span>
            </button>

            <button
              onClick={() => onSimulationAction('trigger_eod_squareoff')}
              className="p-2.5 rounded-xl bg-purple-500/20 hover:bg-purple-500/30 border border-purple-500/30 text-purple-200 text-center transition-all active:scale-95"
            >
              <span className="block text-purple-400 text-[10px]">Mandatory Exit</span>
              <span>Test 3:25 PM EOD</span>
            </button>
          </div>
        </div>
      )}

      {/* MODAL 1: STRATEGY CONFIGURATION MODAL */}
      {showConfigModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-lg rounded-2xl bg-white/95 backdrop-blur-xl border border-white p-6 shadow-2xl space-y-4 text-slate-800">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <Sliders className="w-5 h-5 text-indigo-600" />
                <h3 className="font-bold text-base text-slate-900">Apex Shield Parameters</h3>
              </div>
              <button onClick={() => setShowConfigModal(false)} className="text-slate-400 hover:text-slate-600">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3.5 text-xs">
              
              {/* Instrument & Schedule Mode */}
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/70 space-y-2">
                <label className="font-bold text-slate-700 flex items-center justify-between">
                  <span>Weekly Schedule Mode</span>
                  <span className="text-[10px] text-indigo-600 font-semibold">Section 2 Rule</span>
                </label>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setLocalAutoSchedule(true)}
                    className={`flex-1 py-2 rounded-lg font-bold text-xs transition-all ${
                      localAutoSchedule
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'bg-white text-slate-600 border border-slate-200'
                    }`}
                  >
                    Auto Schedule (Mon/Tue/Fri NIFTY | Wed/Thu SENSEX)
                  </button>
                  <button
                    onClick={() => setLocalAutoSchedule(false)}
                    className={`py-2 px-3 rounded-lg font-bold text-xs transition-all ${
                      !localAutoSchedule
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'bg-white text-slate-600 border border-slate-200'
                    }`}
                  >
                    Manual Override
                  </button>
                </div>
                {!localAutoSchedule && (
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      onClick={() => setLocalInstrument('NIFTY')}
                      className={`flex-1 py-1.5 rounded-lg font-bold ${
                        localInstrument === 'NIFTY' ? 'bg-slate-900 text-white' : 'bg-white border text-slate-700'
                      }`}
                    >
                      NIFTY 50 (65 Qty/Lot)
                    </button>
                    <button
                      onClick={() => setLocalInstrument('SENSEX')}
                      className={`flex-1 py-1.5 rounded-lg font-bold ${
                        localInstrument === 'SENSEX' ? 'bg-slate-900 text-white' : 'bg-white border text-slate-700'
                      }`}
                    >
                      BSE SENSEX (20 Qty/Lot)
                    </button>
                  </div>
                )}
              </div>

              {/* Lot Sizing */}
              <div>
                <label className="font-bold text-slate-700 block mb-1">Trading Lots (₹ 80k Base Margin per lot)</label>
                <div className="flex items-center gap-2">
                  {[1, 2, 5, 10].map((lt) => (
                    <button
                      key={lt}
                      onClick={() => setLocalLots(lt)}
                      className={`flex-1 py-2 rounded-xl font-bold font-mono text-xs transition-all ${
                        localLots === lt
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                      }`}
                    >
                      {lt} Lot{lt > 1 ? 's' : ''} (₹ {(lt * 80).toFixed(0)}k)
                    </button>
                  ))}
                </div>
              </div>

              {/* Micro Defense: SL % */}
              <div>
                <label className="font-bold text-slate-700 block mb-1">Trade Stop Loss (+50% Default)</label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    value={localSlPct}
                    onChange={(e) => setLocalSlPct(Number(e.target.value))}
                    className="flex-1 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 font-mono font-bold text-slate-800 focus:outline-indigo-500"
                    step="5"
                    min="10"
                    max="100"
                  />
                  <span className="font-bold text-slate-500">% from Entry Premium</span>
                </div>
              </div>

              {/* Macro Defense: Circuit Breaker */}
              <div>
                <label className="font-bold text-slate-700 block mb-1">Daily Loss Limit per Lot (₹ 7,500 Default)</label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    value={localCircuitBreaker}
                    onChange={(e) => setLocalCircuitBreaker(Number(e.target.value))}
                    className="flex-1 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 font-mono font-bold text-slate-800 focus:outline-indigo-500"
                    step="500"
                    min="1000"
                  />
                  <span className="font-bold text-slate-500">₹ Max Daily Loss / Lot</span>
                </div>
              </div>

              {/* Margin Benefit Auto-Hedge Settings */}
              <div className="p-3.5 rounded-xl bg-emerald-50/80 border border-emerald-200/90 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-5 h-5 text-emerald-600" />
                    <div>
                      <span className="font-bold text-emerald-950 block text-xs">Margin Benefit Auto-Hedge</span>
                      <span className="text-[10px] text-emerald-700">Buys far OTM hedge first to secure exchange margin discount</span>
                    </div>
                  </div>
                  <button
                    onClick={() => setLocalUseHedge(!localUseHedge)}
                    className={`px-3 py-1 rounded-lg font-bold text-xs transition-all ${
                      localUseHedge
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'bg-white text-slate-600 border border-slate-300'
                    }`}
                  >
                    {localUseHedge ? 'ENABLED' : 'DISABLED'}
                  </button>
                </div>

                {localUseHedge && (
                  <div className="space-y-2 pt-2 border-t border-emerald-200/60">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold text-emerald-950">
                        How Far to Buy Hedge from ATM (Strikes)
                      </label>
                      <span className="font-mono font-bold text-[11px] text-emerald-800 bg-white px-2 py-0.5 rounded border border-emerald-300">
                        {localHedgeDist} Strikes Far ({localInstrument === 'NIFTY' ? `${localHedgeDist * 50} pts` : `${localHedgeDist * 100} pts`} OTM)
                      </span>
                    </div>

                    {/* Quick Preset Buttons */}
                    <div className="grid grid-cols-4 gap-1.5">
                      {[10, 12, 15, 20].map((dist) => (
                        <button
                          key={dist}
                          onClick={() => setLocalHedgeDist(dist)}
                          className={`py-1.5 rounded-lg font-bold text-xs font-mono transition-all ${
                            localHedgeDist === dist
                              ? 'bg-emerald-600 text-white shadow-xs'
                              : 'bg-white hover:bg-emerald-100/70 text-emerald-900 border border-emerald-200'
                          }`}
                        >
                          {dist} {dist === 15 ? '★ (Default)' : 'Strikes'}
                        </button>
                      ))}
                    </div>

                    {/* Direct Number Input */}
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="number"
                        value={localHedgeDist}
                        onChange={(e) => setLocalHedgeDist(Math.max(1, Math.min(50, Number(e.target.value))))}
                        className="w-24 px-3 py-1.5 rounded-lg bg-white border border-emerald-300 font-mono font-bold text-xs text-emerald-900 focus:outline-emerald-500"
                        min="1"
                        max="50"
                        step="1"
                      />
                      <span className="text-[11px] text-emerald-800 font-medium">
                        Custom strike offset from ATM (Default is 15 strikes)
                      </span>
                    </div>

                    <div className="pt-2 border-t border-emerald-200/60 flex items-center justify-between text-[11px]">
                      <span className="text-emerald-800 font-semibold">Execution Sequence:</span>
                      <span className="font-mono font-bold text-emerald-900 bg-white px-2 py-0.5 rounded border border-emerald-300">
                        1. BUY {localHedgeDist}S ATM Hedge FIRST → 2. SELL Strategy Strike
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                onClick={() => setShowConfigModal(false)}
                className="px-4 py-2 rounded-xl font-bold text-xs bg-slate-100 hover:bg-slate-200 text-slate-700 transition-all"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveConfig}
                className="px-5 py-2 rounded-xl font-bold text-xs bg-indigo-600 hover:bg-indigo-700 text-white shadow-md shadow-indigo-600/30 transition-all"
              >
                Save Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: OFFICIAL STRATEGY RULES MODAL */}
      {showRulesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl bg-white/95 backdrop-blur-xl border border-white p-6 shadow-2xl space-y-4 text-slate-800">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <Shield className="w-5 h-5 text-indigo-600" />
                <h3 className="font-bold text-base text-slate-900">SUPERTREND APEX SHIELD Rules Specification</h3>
              </div>
              <button onClick={() => setShowRulesModal(false)} className="text-slate-400 hover:text-slate-600">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs leading-relaxed">
              <div className="p-3.5 rounded-xl bg-indigo-50/70 border border-indigo-100">
                <h4 className="font-black text-indigo-950 uppercase tracking-wide">1. Core Philosophy</h4>
                <p className="text-indigo-900 mt-1">
                  Intraday quantitative option writing strategy engineered specifically for institutional prop firm trading accounts.
                  Combines Wilder's RMA 3-Minute Supertrend (10, 3) trend capture with an active Dual-Layer Defense Mechanism.
                </p>
              </div>

              <div className="space-y-1.5">
                <h4 className="font-black text-slate-900 uppercase">2. Weekly Trading Schedule & Instruments</h4>
                <ul className="list-disc pl-5 space-y-1 text-slate-600">
                  <li><strong>Monday:</strong> NIFTY 50 (65 Qty/Lot, 1 DTE)</li>
                  <li><strong>Tuesday:</strong> NIFTY 50 (65 Qty/Lot, 0 DTE Weekly Expiry)</li>
                  <li><strong>Wednesday:</strong> BSE SENSEX (20 Qty/Lot, 1 DTE)</li>
                  <li><strong>Thursday:</strong> BSE SENSEX (20 Qty/Lot, 0 DTE Weekly Expiry)</li>
                  <li><strong>Friday:</strong> NIFTY 50 (65 Qty/Lot, 2 DTE)</li>
                  <li><strong>Capital:</strong> Peak margin is never doubled; 1 Lot requires exactly ₹ 80,000 total across the entire week.</li>
                </ul>
              </div>

              <div className="space-y-1.5">
                <h4 className="font-black text-slate-900 uppercase">3. Dual-Layer Defense Architecture</h4>
                <div className="space-y-2">
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
                    <strong className="text-sky-800">🛡 Layer 1: Micro Defense (Trade Stop Loss)</strong>
                    <p className="text-slate-600 mt-0.5">
                      Placed at +50% of entry premium. Hard cap of ~45 pts in NIFTY and ~150 pts in SENSEX. If stopped out, sits in cash until Supertrend prints a formal reverse trend signal.
                    </p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
                    <strong className="text-rose-800">🛑 Layer 2: Macro Defense (Circuit Breaker & Time Barrier)</strong>
                    <p className="text-slate-600 mt-0.5">
                      • Daily Loss Limit (- ₹ 7,500 / Lot): If cumulative loss reaches -₹ 7,500/lot, all positions are squared off immediately at market. Trading halted for the day.<br />
                      • 2:15 PM Hard Reversal Filter: No new reversal positions or re-entries after 2:15 PM IST.<br />
                      • 3:25 PM Terminal Square-Off: All open intraday positions squared off automatically.
                    </p>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <h4 className="font-black text-slate-900 uppercase">4. Execution Timeline</h4>
                <ul className="list-disc pl-5 space-y-1 text-slate-600">
                  <li><strong>09:15 - 09:21 AM:</strong> Wait for first two 3-minute candles to form. No trade in first 6 minutes.</li>
                  <li><strong>09:21 AM Close:</strong> Signal Evaluation. If BEARISH (Red), select ITM 1 CE (ATM - 1 step). If BULLISH (Green), select ITM 1 PE (ATM + 1 step).</li>
                  <li><strong>09:24 AM Open:</strong> SELL 1 Lot at market. Register 50% SL immediately.</li>
                  <li><strong>09:24 AM - 02:15 PM:</strong> Continuous monitoring, SL checks, and flips on opposite signal.</li>
                </ul>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex justify-end">
              <button
                onClick={() => setShowRulesModal(false)}
                className="px-5 py-2 rounded-xl font-bold text-xs bg-indigo-600 text-white"
              >
                Close Rules
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
