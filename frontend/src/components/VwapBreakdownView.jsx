import React, { useState, useEffect, useRef } from 'react';
import {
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
  ShieldAlert,
  Flame,
  ArrowDownRight,
  TrendingDown,
  TrendingUp,
  Target,
  BarChart2,
  FileText,
  Lock,
  Unlock,
  Percent,
  Compass,
  ChevronRight,
  Sparkles,
  HelpCircle,
  XCircle,
  Eye,
  RefreshCw
} from 'lucide-react';

export default function VwapBreakdownView({
  vwapData,
  isPaperMode,
  apiBase = '',
  onUpdateConfig,
  onSimulationAction,
  onExitTrade,
  onStopAndSquareOff,
  onSyncVwap,
  onResetVwap,
  showToast
}) {
  const [localLots, setLocalLots] = useState(String(vwapData?.lots ?? 10));
  const [localSlPts, setLocalSlPts] = useState(String(vwapData?.fixed_sl_pts ?? 60));
  const [localTgtPts, setLocalTgtPts] = useState(String(vwapData?.fixed_target_pts ?? 328));
  const [localSmartTarget, setLocalSmartTarget] = useState(vwapData?.smart_target ?? true);
  const [localMaxTrades, setLocalMaxTrades] = useState(String(vwapData?.max_daily_trades ?? 4));
  const [localReentryFilter, setLocalReentryFilter] = useState(vwapData?.reentry_filter ?? true);
  const [localUseHedge, setLocalUseHedge] = useState(vwapData?.use_hedge ?? false);
  const [localHedgeDist, setLocalHedgeDist] = useState(String(vwapData?.hedge_distance ?? 10));

  const [activeCandleLeg, setActiveCandleLeg] = useState('CE');
  const [backtestResult, setBacktestResult] = useState(null);
  const [isRunningBacktest, setIsRunningBacktest] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [showConfigModal, setShowConfigModal] = useState(false);
  const [showBacktestModal, setShowBacktestModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const lastSyncedVersionRef = useRef(null);

  // Sync when data updates
  useEffect(() => {
    if (vwapData) {
      const serverVersion = vwapData.config_updated_at || vwapData.updated_at;
      if (serverVersion && serverVersion !== lastSyncedVersionRef.current) {
        lastSyncedVersionRef.current = serverVersion;
        if (vwapData.lots !== undefined) setLocalLots(String(vwapData.lots));
        if (vwapData.fixed_sl_pts !== undefined) setLocalSlPts(String(vwapData.fixed_sl_pts));
        if (vwapData.fixed_target_pts !== undefined) setLocalTgtPts(String(vwapData.fixed_target_pts));
        if (vwapData.smart_target !== undefined) setLocalSmartTarget(vwapData.smart_target);
        if (vwapData.max_daily_trades !== undefined) setLocalMaxTrades(String(vwapData.max_daily_trades));
        if (vwapData.reentry_filter !== undefined) setLocalReentryFilter(vwapData.reentry_filter);
        if (vwapData.use_hedge !== undefined) setLocalUseHedge(vwapData.use_hedge);
        if (vwapData.hedge_distance !== undefined) setLocalHedgeDist(String(vwapData.hedge_distance));
      }
    }
  }, [vwapData?.config_updated_at, vwapData?.updated_at]);

  const vd = vwapData || {};
  const isActive = vd.is_active || false;
  const isSim = vd.is_simulation || false;
  const state = vd.state || 'IDLE';
  const atmStrike = vd.atm_strike || null;
  const atmLocked = Boolean(vd.atm_locked_today);
  const atmDetails = vd.atm_selection_details || {};
  const dayTrades = vd.day_trades || 0;
  const maxTrades = vd.max_daily_trades || 4;
  const waitingAbove = vd.waiting_above_vwap || { CE: false, PE: false };
  const positions = vd.positions || { CE: null, PE: null };
  const pnl = vd.pnl || { unrealized_pnl: 0, realized_pnl: 0, net_pnl: 0, pts_captured: 0 };
  const timing = vd.timing || {};
  const candles = (vd.candles_10m && vd.candles_10m[activeCandleLeg]) || [];

  const handleToggleActive = () => {
    const next = !isActive;
    onUpdateConfig({ is_active: next });
    showToast(
      next ? 'VWAP Breakdown ARMED' : 'VWAP Breakdown PAUSED',
      next ? 'Monitoring SENSEX 10m VWAP for option breakdown.' : 'Strategy engine placed on standby.',
      next ? 'success' : 'info'
    );
  };

  const handleToggleSimulation = () => {
    const next = !isSim;
    onUpdateConfig({ is_simulation: next });
    showToast(
      next ? 'Simulation Mode Activated' : 'Live Feed Mode Activated',
      next ? 'You can now manually trigger breakdown and SL test cases.' : 'Connected to live exchange feeds (Standby).',
      'info'
    );
  };

  const handleSyncNow = async () => {
    if (!onSyncVwap || isSyncing) return;
    setIsSyncing(true);
    try {
      await onSyncVwap();
    } finally {
      setIsSyncing(false);
    }
  };

  const runSimGuarded = (action) => {
    if (action === 'reset_day' && !isSim) {
      if ((positions.CE || positions.PE) && !window.confirm('Open positions exist. Reset daily VWAP state?')) {
        return;
      }
      if (onResetVwap) {
        onResetVwap();
      }
      return;
    }
    if (!isSim) {
      if (isActive) {
        showToast('Live Automation Armed', 'Switch to Sim Mode before running manual simulator triggers.', 'warning');
        return;
      }
      if (!window.confirm(`Switch to Simulation Mode and trigger "${action}"?`)) {
        return;
      }
    }
    onSimulationAction(action);
  };

  const handleSaveSettings = () => {
    const lotsVal = Math.max(1, parseInt(localLots, 10) || 10);
    const slVal = Math.max(5, parseFloat(localSlPts) || 60);
    const tgtVal = Math.max(10, parseFloat(localTgtPts) || 328);
    const maxTradesVal = Math.max(1, parseInt(localMaxTrades, 10) || 4);
    const hedgeDistVal = Math.max(1, parseInt(localHedgeDist, 10) || 10);
    onUpdateConfig({
      lots: lotsVal,
      fixed_sl_pts: slVal,
      fixed_target_pts: tgtVal,
      smart_target: localSmartTarget,
      max_daily_trades: maxTradesVal,
      reentry_filter: localReentryFilter,
      use_hedge: localUseHedge,
      hedge_distance: hedgeDistVal
    });
    setShowConfigModal(false);
    showToast('Settings Saved', 'SENSEX VWAP parameters updated.', 'success');
  };

  const handleRunBacktest = async () => {
    setIsRunningBacktest(true);
    try {
      const payload = {
        strategy_type: 'sensex_vwap',
        vwap_timeframe: '10m',
        vwap_window_start: '09:25:00',
        vwap_window_end: '12:05:00',
        vwap_exit_time: '15:28:00',
        vwap_sl_pts: parseFloat(localSlPts) || 60,
        vwap_target_pts: parseFloat(localTgtPts) || 328,
        vwap_smart_target: localSmartTarget,
        vwap_max_trades: parseInt(localMaxTrades, 10) || 4,
        vwap_reentry_filter: localReentryFilter,
        vwap_half_sizing: false,
        lot_size_sensex: 20,
        num_lots: parseInt(localLots, 10) || 10,
        slippage_pts: 1.0,
        brokerage_per_order: 20.0
      };

      const res = await fetch(`${apiBase}/api/backtest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      setBacktestResult(data);
      setShowBacktestModal(true);
      showToast('Backtest Complete', '248-day pure baseline performance report generated.', 'success');
    } catch (e) {
      console.error('Error running backtest:', e);
      showToast('Backtest Failed', 'Could not reach backend backtest API.', 'error');
    } finally {
      setIsRunningBacktest(false);
    }
  };

  const renderLegCard = (leg, pos, isLockedOut) => {
    const isCe = leg === 'CE';
    const inTrade = Boolean(pos);
    const legCandles = (vd.candles_10m && vd.candles_10m[leg]) || [];
    const currentCandle = (Array.isArray(legCandles) && legCandles.length > 0) ? legCandles[legCandles.length - 1] : {};
    
    // Read live quote from live market stream or current candle
    const liveQuote = vd.live_quotes?.[leg];
    const vwapVal = liveQuote?.vwap ?? currentCandle.vwap ?? (isCe ? 505.0 : 520.0);
    const ltpVal = inTrade
      ? (pos?.current_ltp ?? pos?.entry_price ?? (isCe ? 480.0 : 538.0))
      : (liveQuote?.ltp ?? currentCandle.close ?? (isCe ? 480.0 : 538.0));
    const isBelowVwap = ltpVal < vwapVal;

    return (
      <div className={`bg-white border rounded-2xl p-5 shadow-xs transition-all relative overflow-hidden ${
        inTrade ? 'border-indigo-400 ring-2 ring-indigo-500/10 bg-indigo-50/20' : 'border-slate-200/90'
      }`}>
        <div className="flex items-center justify-between mb-3.5">
          <div className="flex items-center gap-2">
            <span className={`px-3 py-1 rounded-xl text-xs font-black tracking-wide ${
              isCe ? 'bg-indigo-50 text-indigo-700 border border-indigo-200' : 'bg-purple-50 text-purple-700 border border-purple-200'
            }`}>
              {atmStrike || '--'} {leg}
            </span>
            <span className="text-xs text-slate-500 font-medium">
              {isCe ? 'Call Option Breakdown' : 'Put Option Breakdown'}
            </span>
          </div>

          {/* Status Badge */}
          {inTrade ? (
            <span className="px-2.5 py-1 rounded-lg text-xs font-black bg-emerald-100 text-emerald-800 border border-emerald-300 animate-pulse">
              ● SHORT POSITION ACTIVE
            </span>
          ) : isLockedOut ? (
            <span className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-50 text-amber-800 border border-amber-300">
              <Lock className="w-3.5 h-3.5 text-amber-600" /> Rule 10 Lockout
            </span>
          ) : (
            <span className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
              <Unlock className="w-3.5 h-3.5 text-slate-500" /> Ready for Signal
            </span>
          )}
        </div>

        {/* Price & Indicator Metrics */}
        <div className="grid grid-cols-2 gap-3 mb-4">
          <div className="bg-slate-50/90 p-3 rounded-xl border border-slate-200">
            <div className="text-[11px] font-medium text-slate-500 mb-0.5">Current LTP</div>
            <div className="text-xl font-black text-slate-900 font-mono">₹{Number(ltpVal).toFixed(2)}</div>
            <div className={`text-[11px] font-bold mt-1 ${isBelowVwap ? 'text-rose-600' : 'text-emerald-600'}`}>
              {isBelowVwap ? '▼ Below VWAP (Sell Signal)' : '▲ Above VWAP (Hold)'}
            </div>
          </div>

          <div className="bg-slate-50/90 p-3 rounded-xl border border-slate-200">
            <div className="text-[11px] font-medium text-slate-500 mb-0.5">Session Cumulative VWAP</div>
            <div className="text-xl font-black text-indigo-700 font-mono">₹{Number(vwapVal).toFixed(2)}</div>
            <div className="text-[11px] text-slate-500 mt-1 font-mono">
              Diff: {(Number(ltpVal) - Number(vwapVal)).toFixed(2)} pts
            </div>
          </div>
        </div>

        {/* Active Position Details or Reclaim Rule Info */}
        {inTrade ? (
          <div className="bg-indigo-50/60 border border-indigo-200 rounded-xl p-3 mb-3 text-xs space-y-2">
            <div className="flex items-center justify-between text-slate-700 font-mono">
              <span>Entry: <strong className="text-slate-900">₹{Number(pos.entry_price || 0).toFixed(2)}</strong></span>
              <span>Qty: <strong className="text-slate-900">{pos.qty} ({pos.lots}L)</strong></span>
              <span>MTM: <strong className={(pos.pnl || 0) >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-600 font-bold'}>₹{(pos.pnl || 0) >= 0 ? '+' : ''}{Number(pos.pnl || 0).toFixed(2)}</strong></span>
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono border-t border-indigo-200/80 pt-2">
              <span className="text-rose-600 font-semibold">Strict SL: ₹{Number(pos.sl_price || 0).toFixed(2)} (+{pos.sl_pts || 60} pts)</span>
              <span className="text-emerald-700 font-semibold">Target: ₹{Number(pos.tgt_price || 0).toFixed(2)} (-{pos.tgt_pts || 328} pts)</span>
            </div>
            <div className="flex justify-end pt-1">
              <button
                onClick={() => onExitTrade(leg)}
                className="px-3 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold shadow-xs transition-all"
              >
                Exit {leg} Position
              </button>
            </div>
          </div>
        ) : isLockedOut ? (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 mb-3 text-xs text-amber-900">
            <div className="flex items-center gap-1.5 font-bold mb-1 text-amber-800">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              Rule 10 Reclaim Filter Lockout Active
            </div>
            <p className="text-[11px] text-amber-800/90 leading-relaxed">
              After a stop-loss hit, the option candle must close <strong>strictly ABOVE VWAP</strong> before any fresh short entry can be taken.
            </p>
          </div>
        ) : (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 mb-3 text-xs text-slate-600">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-500">Entry Condition:</span>
              <strong className="text-slate-800">10m Bar Close &lt; VWAP</strong>
            </div>
            <div className="flex items-center justify-between text-[11px] mt-1">
              <span className="text-slate-500">Trading Window:</span>
              <strong className="text-slate-800">09:25:00 to 12:05:00 IST</strong>
            </div>
          </div>
        )}

        {/* Quick Action Trigger Button */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => runSimGuarded(isCe ? 'ce_breakdown' : 'pe_breakdown')}
            className="w-full py-2 bg-slate-100 hover:bg-slate-200/80 border border-slate-300 text-slate-800 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 shadow-2xs transition-all cursor-pointer"
          >
            <TrendingDown className="w-4 h-4 text-indigo-600" />
            Trigger {leg} Breakdown (Sim)
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-4 p-3 sm:p-5 max-w-7xl mx-auto text-slate-800">
      {/* 1. Header Banner & Global Controls */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs relative overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 relative z-10">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span className="px-2.5 py-0.5 rounded-full text-xs font-black tracking-wider uppercase bg-indigo-50 text-indigo-700 border border-indigo-200">
                Official Baseline Specification
              </span>
              <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                isActive
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}>
                {isActive ? '● SYSTEM ARMED' : '○ SYSTEM STANDBY'}
              </span>
              <span className="px-2 py-0.5 rounded-md text-xs font-mono bg-slate-100 text-slate-700 border border-slate-200">
                State: <strong className="text-slate-900">{state}</strong>
              </span>
              <span className={`px-2 py-0.5 rounded-md text-xs font-bold ${
                isPaperMode ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
              }`}>
                {isPaperMode ? '📝 PAPER MODE' : '⚡ LIVE BROKER'}
              </span>
              {isSim && (
                <span className="px-2 py-0.5 rounded-md text-xs font-bold bg-purple-50 text-purple-700 border border-purple-200">
                  🧪 SIMULATION
                </span>
              )}
            </div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
              <TrendingDown className="w-6 h-6 text-indigo-600" />
              SENSEX 10m VWAP Option Breakdown System
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-0.5 font-medium">
              Pure Mechanical Option Shorting (CE/PE) • Zero Discretion & No Trailing SL • 60 pts SL / 328 pts Target (1:5.47 R:R)
            </p>
          </div>

          {/* Action Button Row */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleToggleActive}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold shadow-xs transition-all ${
                isActive
                  ? 'bg-amber-500 hover:bg-amber-600 text-white'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white'
              }`}
            >
              {isActive ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {isActive ? 'Pause Automation' : 'Arm Automation'}
            </button>

            <button
              onClick={handleToggleSimulation}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition-all ${
                isSim
                  ? 'bg-purple-50 border-purple-300 text-purple-800'
                  : 'bg-slate-100 hover:bg-slate-200/80 border-slate-300 text-slate-700'
              }`}
            >
              <Activity className="w-4 h-4 text-purple-600" />
              {isSim ? 'Live Mode' : 'Sim Mode'}
            </button>

            <button
              onClick={handleSyncNow}
              disabled={isSyncing}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200/80 border border-slate-300 text-slate-700 transition-all cursor-pointer"
              title="Re-fetch 09:25 Synthetic ATM & 10m VWAP Candles from FYERS"
            >
              <RefreshCw className={`w-4 h-4 text-indigo-600 ${isSyncing ? 'animate-spin' : ''}`} />
              Sync ATM
            </button>

            <button
              onClick={handleRunBacktest}
              disabled={isRunningBacktest}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 shadow-2xs transition-all"
            >
              <BarChart2 className={`w-4 h-4 text-indigo-600 ${isRunningBacktest ? 'animate-spin' : ''}`} />
              {isRunningBacktest ? 'Running...' : 'Run Backtest'}
            </button>

            <button
              onClick={() => setShowConfigModal(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200/80 border border-slate-300 text-slate-700 transition-all"
            >
              <Sliders className="w-4 h-4 text-slate-600" />
              Rules Config
            </button>

            <button
              onClick={() => setShowRulesModal(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200/80 border border-slate-300 text-slate-700 transition-all"
            >
              <FileText className="w-4 h-4 text-slate-600" />
              12 Rules
            </button>

            <button
              onClick={onStopAndSquareOff}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-rose-50 hover:bg-rose-100 border border-rose-300 text-rose-700 transition-all"
            >
              <ShieldAlert className="w-4 h-4 text-rose-600" />
              Stop & Exit All
            </button>
          </div>
        </div>

        {/* Status Message Line */}
        <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
          <div className="flex items-center gap-2 truncate">
            <span className="w-2 h-2 rounded-full bg-indigo-600 animate-ping" />
            <span className="truncate font-medium">{vd.last_status_message}</span>
          </div>
          <div className="hidden sm:flex items-center gap-4 text-slate-500 font-mono text-[11px]">
            <span>Trading Window: <strong className="text-slate-800">09:25:00 - 12:05:00</strong></span>
            <span>EOD Exit: <strong className="text-slate-800">15:28:00</strong></span>
          </div>
        </div>
      </div>

      {/* 2. Top KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {/* Synthetic ATM Card */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
            <span className="font-semibold">Synthetic ATM Strike</span>
            <span className={`text-[10px] px-1.5 py-0.5 rounded font-mono font-bold ${
              atmLocked ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
            }`}>
              {atmLocked ? '09:25 Locked' : 'Provisional'}
            </span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-900 font-mono">{atmStrike || '--'}</span>
            <span className="text-xs text-slate-500 font-mono">
              Diff: {atmDetails?.min_diff !== undefined ? `₹${Number(atmDetails.min_diff).toFixed(2)}` : '--'}
            </span>
          </div>
          <div className="text-[11px] text-emerald-700 font-medium mt-1 flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            {atmDetails?.persistence || (atmLocked ? 'Day-Long Strike Persistence' : 'Locks at 09:25:00 IST')}
          </div>
        </div>

        {/* Daily Trades Limit Card */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
            <span className="font-semibold">Daily Trades Taken</span>
            <span className="text-[10px] bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded font-mono font-bold">Max {maxTrades}</span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-900 font-mono">{dayTrades}</span>
            <span className="text-xs text-slate-500 font-mono">/ {maxTrades} trades</span>
          </div>
          {/* Progress bar */}
          <div className="w-full bg-slate-100 h-2 rounded-full mt-2 overflow-hidden border border-slate-200">
            <div
              className={`h-full rounded-full transition-all ${
                dayTrades >= maxTrades ? 'bg-rose-500' : 'bg-indigo-600'
              }`}
              style={{ width: `${Math.min(100, (dayTrades / maxTrades) * 100)}%` }}
            />
          </div>
        </div>

        {/* Points & Realized PnL Card */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
            <span className="font-semibold">Today's Net P&L</span>
            <span className="text-[10px] bg-slate-100 text-slate-700 px-1.5 py-0.5 rounded font-mono font-bold">
              {pnl.pts_captured >= 0 ? '+' : ''}{pnl.pts_captured} pts
            </span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className={`text-2xl font-black font-mono ${
              pnl.net_pnl >= 0 ? 'text-emerald-700' : 'text-rose-600'
            }`}>
              ₹{pnl.net_pnl >= 0 ? '+' : ''}{pnl.net_pnl.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 mt-1 flex items-center justify-between font-mono">
            <span>Unreal: ₹{pnl.unrealized_pnl >= 0 ? '+' : ''}{pnl.unrealized_pnl.toFixed(2)}</span>
            <span>Real: ₹{pnl.realized_pnl >= 0 ? '+' : ''}{pnl.realized_pnl.toFixed(2)}</span>
          </div>
        </div>

        {/* System Edge Metrics */}
        <div className="bg-white border border-slate-200/90 rounded-xl p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-1">
            <span className="font-semibold">Risk / Reward (Pure)</span>
            <span className="text-[10px] bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded font-bold">1:5.47 R:R</span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-bold text-rose-600 font-mono">SL: {vd.fixed_sl_pts ?? 60} pts</span>
            <span className="text-slate-300 font-mono">|</span>
            <span className="text-sm font-bold text-emerald-700 font-mono">Tgt: {vd.fixed_target_pts ?? 328} pts</span>
          </div>
          <div className="text-[11px] text-slate-600 mt-1 truncate">
            Trailing SL: <strong className="text-slate-900">NONE</strong> (Protects runners)
          </div>
        </div>
      </div>

      {/* 3. Dual Breakdown Operational Cards (CE & PE) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {renderLegCard('CE', positions.CE, waitingAbove.CE)}
        {renderLegCard('PE', positions.PE, waitingAbove.PE)}
      </div>

      {/* 4. Interactive Simulation Sandbox */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Zap className="w-5 h-5 text-amber-500 fill-amber-500" />
            <h2 className="text-base font-bold text-slate-900">Interactive Strategy Simulator & Rule Verification</h2>
          </div>
          <span className="text-xs text-slate-500 font-medium">
            Test all 12 Golden Rules interactively in real-time
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
          <button
            onClick={() => runSimGuarded('select_atm')}
            className="flex flex-col items-center justify-center p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 hover:border-slate-300 text-slate-700 hover:text-slate-900 text-xs font-semibold text-center transition-all shadow-2xs group cursor-pointer"
          >
            <Compass className="w-4 h-4 text-indigo-600 mb-1 group-hover:scale-110 transition-transform" />
            09:25 ATM
          </button>

          <button
            onClick={() => runSimGuarded('ce_breakdown')}
            className="flex flex-col items-center justify-center p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 hover:border-slate-300 text-slate-700 hover:text-slate-900 text-xs font-semibold text-center transition-all shadow-2xs group cursor-pointer"
          >
            <TrendingDown className="w-4 h-4 text-rose-600 mb-1 group-hover:scale-110 transition-transform" />
            CE Breakdown
          </button>

          <button
            onClick={() => runSimGuarded('pe_breakdown')}
            className="flex flex-col items-center justify-center p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 hover:border-slate-300 text-slate-700 hover:text-slate-900 text-xs font-semibold text-center transition-all shadow-2xs group cursor-pointer"
          >
            <TrendingDown className="w-4 h-4 text-emerald-600 mb-1 group-hover:scale-110 transition-transform" />
            PE Breakdown
          </button>

          <button
            onClick={() => runSimGuarded('hit_sl')}
            className="flex flex-col items-center justify-center p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 hover:border-slate-300 text-rose-700 hover:text-rose-800 text-xs font-semibold text-center transition-all shadow-2xs group cursor-pointer"
          >
            <XCircle className="w-4 h-4 text-rose-600 mb-1 group-hover:scale-110 transition-transform" />
            SL Hit (+{vd.fixed_sl_pts ?? 60})
          </button>

          <button
            onClick={() => runSimGuarded('reclaim_vwap')}
            className="flex flex-col items-center justify-center p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 hover:border-slate-300 text-emerald-700 hover:text-emerald-800 text-xs font-semibold text-center transition-all shadow-2xs group cursor-pointer"
          >
            <Sparkles className="w-4 h-4 text-emerald-600 mb-1 group-hover:scale-110 transition-transform" />
            Reclaim VWAP
          </button>

          <button
            onClick={() => runSimGuarded('hit_target')}
            className="flex flex-col items-center justify-center p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 hover:border-slate-300 text-indigo-700 hover:text-indigo-800 text-xs font-semibold text-center transition-all shadow-2xs group cursor-pointer"
          >
            <Target className="w-4 h-4 text-indigo-600 mb-1 group-hover:scale-110 transition-transform" />
            Target Hit ({vd.fixed_target_pts ?? 328})
          </button>

          <button
            onClick={() => runSimGuarded('eod_exit')}
            className="flex flex-col items-center justify-center p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 hover:border-slate-300 text-amber-700 hover:text-amber-800 text-xs font-semibold text-center transition-all shadow-2xs group cursor-pointer"
          >
            <Clock className="w-4 h-4 text-amber-600 mb-1 group-hover:scale-110 transition-transform" />
            15:28 EOD Exit
          </button>

          <button
            onClick={() => runSimGuarded('reset_day')}
            className="flex flex-col items-center justify-center p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 hover:border-slate-300 text-slate-700 hover:text-slate-900 text-xs font-semibold text-center transition-all shadow-2xs group cursor-pointer"
          >
            <RotateCcw className="w-4 h-4 text-slate-600 mb-1 group-hover:scale-110 transition-transform" />
            Reset Day
          </button>
        </div>
      </div>

      {/* 5. 10-Minute Resampled Candles & Cumulative VWAP Table */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <BarChart2 className="w-5 h-5 text-indigo-600" />
            <h2 className="text-base font-bold text-slate-900">10-Minute Resampled Candles & Cumulative VWAP</h2>
          </div>

          <div className="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl text-xs font-bold border border-slate-200">
            <button
              onClick={() => setActiveCandleLeg('CE')}
              className={`px-3 py-1 rounded-lg transition-all ${
                activeCandleLeg === 'CE' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {atmStrike || '--'} CE Candles
            </button>
            <button
              onClick={() => setActiveCandleLeg('PE')}
              className={`px-3 py-1 rounded-lg transition-all ${
                activeCandleLeg === 'PE' ? 'bg-indigo-600 text-white shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {atmStrike || '--'} PE Candles
            </button>
          </div>
        </div>

        {/* Candles Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-600 font-bold">
                <th className="py-2.5 px-3">Timeframe Bin</th>
                <th className="py-2.5 px-3">Close Time</th>
                <th className="py-2.5 px-3">Open</th>
                <th className="py-2.5 px-3">High</th>
                <th className="py-2.5 px-3">Low</th>
                <th className="py-2.5 px-3">Close</th>
                <th className="py-2.5 px-3">Volume</th>
                <th className="py-2.5 px-3 text-indigo-700 font-bold">Session VWAP</th>
                <th className="py-2.5 px-3">Diff to VWAP</th>
                <th className="py-2.5 px-3 font-sans">Signal State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {candles.map((c, idx) => {
                const isBelow = (c.close || 0) < (c.vwap || 0);
                return (
                  <tr key={idx} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-3 font-sans text-slate-800 font-medium">{c.time}</td>
                    <td className="py-2.5 px-3 text-slate-500">{c.time_label || '-'}</td>
                    <td className="py-2.5 px-3 text-slate-700">₹{c.open?.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-slate-700">₹{c.high?.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-slate-700">₹{c.low?.toFixed(2)}</td>
                    <td className="py-2.5 px-3 font-bold text-slate-900">₹{c.close?.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-slate-500">{c.volume?.toLocaleString()}</td>
                    <td className="py-2.5 px-3 font-bold text-indigo-700">₹{c.vwap?.toFixed(2)}</td>
                    <td className={`py-2.5 px-3 font-bold ${
                      isBelow ? 'text-rose-600' : 'text-emerald-600'
                    }`}>
                      {c.diff_vwap >= 0 ? '+' : ''}{c.diff_vwap?.toFixed(2)} pts
                    </td>
                    <td className="py-2.5 px-3 font-sans">
                      {isBelow ? (
                        <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                          Breakdown (Close &lt; VWAP)
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Above VWAP (Reclaim)
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 6. Configuration Modal */}
      {showConfigModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-lg w-full shadow-2xl text-slate-900">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Sliders className="w-5 h-5 text-indigo-600" />
                SENSEX 10m VWAP Rules Configuration
              </h3>
              <button onClick={() => setShowConfigModal(false)} className="text-slate-400 hover:text-slate-700 font-bold">✕</button>
            </div>

            <div className="space-y-4 py-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-semibold mb-1">Position Size (Lots - 20 Qty/lot)</label>
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={localLots}
                    onChange={(e) => setLocalLots(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-lg p-2 font-mono text-slate-900 focus:bg-white focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <span className="text-[11px] text-slate-500">Default: 10 Lots (200 Qty)</span>
                </div>
                <div>
                  <label className="block text-slate-700 font-semibold mb-1">Max Daily Trades</label>
                  <input
                    type="number"
                    min="1"
                    max="20"
                    value={localMaxTrades}
                    onChange={(e) => setLocalMaxTrades(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-lg p-2 font-mono text-slate-900 focus:bg-white focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <span className="text-[11px] text-slate-500">Rule 9: Max 4 combined</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-700 font-semibold mb-1">Fixed SL (Points)</label>
                  <input
                    type="number"
                    min="5"
                    max="300"
                    value={localSlPts}
                    onChange={(e) => setLocalSlPts(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-lg p-2 font-mono text-slate-900 focus:bg-white focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <span className="text-[11px] text-slate-500">Strict 60.0 pts (Rule 7)</span>
                </div>

                <div>
                  <label className="block text-slate-700 font-semibold mb-1">Target (Points)</label>
                  <input
                    type="number"
                    min="10"
                    max="1000"
                    value={localTgtPts}
                    onChange={(e) => setLocalTgtPts(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-lg p-2 font-mono text-slate-900 focus:bg-white focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <span className="text-[11px] text-slate-500">328.0 pts (Rule 8)</span>
                </div>
              </div>

              <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                <div>
                  <div className="font-semibold text-slate-900">Smart Target Cap (80% Entry)</div>
                  <div className="text-[11px] text-slate-500">Caps target at 80% entry on low-IV days</div>
                </div>
                <input
                  type="checkbox"
                  checked={localSmartTarget}
                  onChange={(e) => setLocalSmartTarget(e.target.checked)}
                  className="w-4 h-4 text-indigo-600 rounded bg-slate-100 border-slate-300"
                />
              </div>

              <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                <div>
                  <div className="font-semibold text-slate-900">Rule 10 Reclaim Filter</div>
                  <div className="text-[11px] text-slate-500">Requires candle close &gt; VWAP after SL before re-entry</div>
                </div>
                <input
                  type="checkbox"
                  checked={localReentryFilter}
                  onChange={(e) => setLocalReentryFilter(e.target.checked)}
                  className="w-4 h-4 text-indigo-600 rounded bg-slate-100 border-slate-300"
                />
              </div>

              <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl border border-slate-200 gap-3">
                <div>
                  <div className="font-semibold text-slate-900">Auto-Hedge Option Buying</div>
                  <div className="text-[11px] text-slate-500">Buys OTM option for margin benefit (Baseline is unhedged)</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {localUseHedge && (
                    <input
                      type="number"
                      min="1"
                      max="30"
                      value={localHedgeDist}
                      onChange={(e) => setLocalHedgeDist(e.target.value)}
                      title="Hedge distance in strikes"
                      className="w-14 bg-white border border-slate-300 rounded-lg p-1 text-center font-mono text-slate-900"
                    />
                  )}
                  <input
                    type="checkbox"
                    checked={localUseHedge}
                    onChange={(e) => setLocalUseHedge(e.target.checked)}
                    className="w-4 h-4 text-indigo-600 rounded bg-slate-100 border-slate-300"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                onClick={() => setShowConfigModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveSettings}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold shadow-xs"
              >
                Save Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 7. Backtest Result Modal */}
      {showBacktestModal && backtestResult && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-2xl w-full shadow-2xl text-slate-900 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <BarChart2 className="w-5 h-5 text-indigo-600" />
                Pure Baseline Strategy Backtest Report (248 Days)
              </h3>
              <button onClick={() => setShowBacktestModal(false)} className="text-slate-400 hover:text-slate-700 font-bold">✕</button>
            </div>

            <div className="py-4 space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <div className="text-[11px] font-semibold text-slate-500">Total Net Profit</div>
                  <div className="text-lg font-black text-emerald-700 font-mono">
                    {backtestResult.summary?.total_net_profit_str}
                  </div>
                </div>
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <div className="text-[11px] font-semibold text-slate-500">Profit Factor</div>
                  <div className="text-lg font-black text-slate-900 font-mono">
                    {backtestResult.summary?.profit_factor}
                  </div>
                </div>
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <div className="text-[11px] font-semibold text-slate-500">Win Rate %</div>
                  <div className="text-lg font-black text-emerald-700 font-mono">
                    {backtestResult.summary?.win_rate_pct}%
                  </div>
                </div>
                <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                  <div className="text-[11px] font-semibold text-slate-500">Max Drawdown</div>
                  <div className="text-lg font-black text-rose-600 font-mono">
                    ₹{backtestResult.summary?.max_drawdown?.toLocaleString()}
                  </div>
                </div>
              </div>

              {/* Sample Trades */}
              <div>
                <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Sample Baseline Trades
                </h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-bold">
                        <th className="py-2 px-2">Date</th>
                        <th className="py-2 px-2">Contract</th>
                        <th className="py-2 px-2">Entry</th>
                        <th className="py-2 px-2">Exit</th>
                        <th className="py-2 px-2">Points</th>
                        <th className="py-2 px-2">PnL</th>
                        <th className="py-2 px-2">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-700">
                      {backtestResult.sample_trades?.map((t, idx) => (
                        <tr key={idx} className="hover:bg-slate-50/80">
                          <td className="py-2 px-2 text-slate-600">{t.date}</td>
                          <td className="py-2 px-2 font-bold text-slate-900">{t.strike} {t.leg}</td>
                          <td className="py-2 px-2 text-slate-700">₹{t.entry_price}</td>
                          <td className="py-2 px-2 text-slate-700">₹{t.exit_price}</td>
                          <td className={`py-2 px-2 font-bold ${t.points >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                            {t.points >= 0 ? '+' : ''}{t.points}
                          </td>
                          <td className={`py-2 px-2 font-bold ${t.pnl >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                            ₹{t.pnl >= 0 ? '+' : ''}{t.pnl?.toLocaleString()}
                          </td>
                          <td className="py-2 px-2">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              t.reason === 'TARGET' ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : (
                                t.reason === 'SL_HIT' ? 'bg-rose-50 text-rose-800 border border-rose-200' : 'bg-amber-50 text-amber-800 border border-amber-200'
                              )
                            }`}>
                              {t.reason}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-3 border-t border-slate-100">
              <button
                onClick={() => setShowBacktestModal(false)}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-xs"
              >
                Close Report
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 8. 12 Golden Rules Modal */}
      {showRulesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white border border-slate-200 rounded-2xl p-5 max-w-xl w-full shadow-2xl text-slate-900 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <FileText className="w-5 h-5 text-indigo-600" />
                The 12 Golden Rules of the Pure Baseline System
              </h3>
              <button onClick={() => setShowRulesModal(false)} className="text-slate-400 hover:text-slate-700 font-bold">✕</button>
            </div>

            <div className="py-3 space-y-2.5 text-xs">
              {[
                { r: 1, title: 'Instrument', desc: 'SENSEX Weekly Options (BSE). Fixed 20 shares per lot.' },
                { r: 2, title: 'Timeframe', desc: '10-Minute Resampled Candles.' },
                { r: 3, title: 'Indicator', desc: 'Session Cumulative Volume-Weighted Average Price (VWAP).' },
                { r: 4, title: 'Entry Signal', desc: 'Sell Call or Put whenever its 10-minute candle closes below VWAP (Close < VWAP).' },
                { r: 5, title: 'Strike Selection', desc: 'Select synthetic ATM strike at 09:25 AM using Straddle Minimum Difference. Keep identical strike throughout the day.' },
                { r: 6, title: 'Trading Window', desc: '09:25 AM to 12:05 PM IST. No fresh trade entries permitted after 12:05 PM.' },
                { r: 7, title: 'Stop-Loss', desc: 'Fixed 60 points per trade (SL = Entry + 60.0). Monitored continuously on 1-minute High.' },
                { r: 8, title: 'Target', desc: 'Hold winning trades until 328 points profit (Target = max(0.05, Entry - 328.0)), with adaptive Smart Target cap at 80% entry premium on low-IV days.' },
                { r: 9, title: 'Max Daily Trades', desc: 'Maximum 4 trades per day, combined across both Calls and Puts.' },
                { r: 10, title: 'Re-Entry Protocol', desc: 'After a stop-loss, the option candle must close strictly ABOVE VWAP before taking any fresh short entry below VWAP.' },
                { r: 11, title: 'No Trailing SL', desc: 'STRICTLY NO TRAILING STOP-LOSS. Backtests prove trailing SL cuts Net P&L by 40% to 65%. Let full winners run.' },
                { r: 12, title: 'EOD Exit', desc: 'Unconditionally exit all open positions at 15:28:00 IST (2 minutes before close) at market price.' },
              ].map((rule) => (
                <div key={rule.r} className="p-2.5 bg-slate-50 rounded-xl border border-slate-200">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="w-5 h-5 rounded-full bg-indigo-100 text-indigo-700 font-bold flex items-center justify-center text-[10px]">
                      {rule.r}
                    </span>
                    <strong className="text-slate-900 text-xs">{rule.title}</strong>
                  </div>
                  <p className="text-slate-600 text-[11px] pl-7 leading-relaxed">{rule.desc}</p>
                </div>
              ))}
            </div>

            <div className="flex justify-end pt-3 border-t border-slate-100">
              <button
                onClick={() => setShowRulesModal(false)}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-xs"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
