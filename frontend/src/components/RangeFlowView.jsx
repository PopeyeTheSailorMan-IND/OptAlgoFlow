import React, { useState, useEffect, useRef } from 'react';
import {
  Play,
  Pause,
  Shield,
  ShieldAlert,
  Flame,
  ArrowUpRight,
  ArrowDownRight,
  Crosshair,
  RotateCcw,
  Sliders,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Layers,
  ChevronRight,
  Zap,
  Activity,
  Lock,
  Unlock,
  TrendingUp,
  TrendingDown,
  AlertOctagon,
  Target,
  ShieldCheck,
  Percent,
  Settings2
} from 'lucide-react';

export default function RangeFlowView({
  rangeflowData,
  isPaperMode,
  onUpdateConfig,
  onSimulationAction,
  onExitTrade,
  onStopAndSquareOff,
  showToast
}) {
  const [customSpotInput, setCustomSpotInput] = useState('');
  const [localLots, setLocalLots] = useState(rangeflowData?.lots || 1);
  const [localHedgeDist, setLocalHedgeDist] = useState(rangeflowData?.hedge_distance || 15);
  const [localUseHedge, setLocalUseHedge] = useState(rangeflowData?.use_hedge ?? true);
  const [localUseMidSl, setLocalUseMidSl] = useState(rangeflowData?.use_mid_sl ?? false);

  // Premium-Based Exit Rules
  const [localUseSl, setLocalUseSl] = useState(rangeflowData?.use_sl ?? true);
  const [localSlPct, setLocalSlPct] = useState(rangeflowData?.sl_pct ?? 40);

  const [localUseTarget, setLocalUseTarget] = useState(rangeflowData?.use_target ?? true);
  const [localTargetPct, setLocalTargetPct] = useState(rangeflowData?.target_pct ?? 50);

  const [localUseTrailSl, setLocalUseTrailSl] = useState(rangeflowData?.use_trail_sl ?? true);
  const [localTrailToCostPct, setLocalTrailToCostPct] = useState(rangeflowData?.trail_to_cost_pct ?? 25);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const lastSyncedVersionRef = useRef(null);

  // Sync state ONLY when new settings version is loaded from server or on initial load
  useEffect(() => {
    if (rangeflowData) {
      const serverVersion = rangeflowData.config_updated_at || rangeflowData.updated_at;
      if (serverVersion && serverVersion !== lastSyncedVersionRef.current) {
        lastSyncedVersionRef.current = serverVersion;
        if (rangeflowData.lots !== undefined) setLocalLots(rangeflowData.lots);
        if (rangeflowData.hedge_distance !== undefined) setLocalHedgeDist(rangeflowData.hedge_distance);
        if (rangeflowData.use_hedge !== undefined) setLocalUseHedge(rangeflowData.use_hedge);
        if (rangeflowData.use_mid_sl !== undefined) setLocalUseMidSl(rangeflowData.use_mid_sl);
        if (rangeflowData.use_sl !== undefined) setLocalUseSl(rangeflowData.use_sl);
        if (rangeflowData.sl_pct !== undefined) setLocalSlPct(rangeflowData.sl_pct);
        if (rangeflowData.use_target !== undefined) setLocalUseTarget(rangeflowData.use_target);
        if (rangeflowData.target_pct !== undefined) setLocalTargetPct(rangeflowData.target_pct);
        if (rangeflowData.use_trail_sl !== undefined) setLocalUseTrailSl(rangeflowData.use_trail_sl);
        if (rangeflowData.trail_to_cost_pct !== undefined) setLocalTrailToCostPct(rangeflowData.trail_to_cost_pct);
      }
    }
  }, [rangeflowData?.config_updated_at, rangeflowData?.updated_at]);

  const rf = rangeflowData || {};
  const spot = rf.current_spot || 84000.0;
  const high = rf.range_high || 84120.0;
  const low = rf.range_low || 83950.0;
  const mid = rf.range_mid || 84035.0;
  const gap = rf.range_gap || (high - low);
  const gapValid = rf.gap_valid ?? (gap >= 50);
  const isActive = rf.is_active || false;
  const isSim = rf.is_simulation || false;
  const state = rf.state || 'IDLE';
  const activeTrade = rf.active_trade;
  const candles = rf.closed_candles || [];
  const tw = rf.trading_window || {};
  const isBefore1015 = tw.is_before_1015 ?? false;
  const isAfter1445 = tw.is_after_1445 ?? false;

  // Calculate percentage of spot within or beyond [low, high]
  const channelSpan = high - low || 100;
  const spotOffsetPct = Math.min(100, Math.max(0, ((spot - low) / channelSpan) * 100));

  const handleToggleActive = () => {
    const nextState = !isActive;
    onUpdateConfig({ is_active: nextState });
    showToast(
      nextState ? 'RangeFlow Automation ARMED' : 'RangeFlow PAUSED',
      nextState ? 'Monitoring SENSEX 15m channel for breakout.' : 'Strategy engine placed on standby.',
      nextState ? 'success' : 'info'
    );
  };

  const handleToggleSimulation = () => {
    const nextSim = !isSim;
    onUpdateConfig({ is_simulation: nextSim });
    showToast(
      nextSim ? 'Simulation Mode Activated' : 'Live Feed Mode Activated',
      nextSim ? 'You can now manually test breakout triggers.' : 'Connected to live exchange feeds.',
      'info'
    );
  };

  const handleSaveSettings = () => {
    onUpdateConfig({
      lots: Number(localLots),
      use_hedge: Boolean(localUseHedge),
      hedge_distance: Number(localHedgeDist),
      use_mid_sl: Boolean(localUseMidSl),
      use_sl: Boolean(localUseSl),
      sl_pct: Number(localSlPct),
      use_target: Boolean(localUseTarget),
      target_pct: Number(localTargetPct),
      use_trail_sl: Boolean(localUseTrailSl),
      trail_to_cost_pct: Number(localTrailToCostPct)
    });
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 2500);
    showToast(
      'Settings Applied & Saved',
      `Lots: ${localLots} | Target: ${localUseTarget ? `${localTargetPct}%` : 'OFF'} | SL: ${localUseSl ? `${localSlPct}%` : 'OFF'} | Trail: ${localUseTrailSl ? `${localTrailToCostPct}% to Cost` : 'OFF'}`,
      'success'
    );
  };

  const handleCustomSpotSubmit = (e) => {
    e.preventDefault();
    const val = parseFloat(customSpotInput);
    if (isNaN(val) || val <= 0) {
      showToast('Enter Spot Price', `Please enter a SENSEX Spot number e.g. ${(high + 25).toFixed(0)}`, 'warning');
      return;
    }
    onSimulationAction('custom', val);
    showToast('Simulated Spot Updated', `SENSEX Spot set to ₹${val.toFixed(2)}`, 'info');
  };

  const formatVol = (v) => {
    if (!v) return '0';
    if (v >= 10000000) return `${(v / 10000000).toFixed(2)}Cr`;
    if (v >= 100000) return `${(v / 100000).toFixed(2)}L`;
    if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
    return v.toLocaleString('en-IN');
  };

  const roundSpread = (h, l) => {
    return Math.max(0, (h || 0) - (l || 0));
  };

  return (
    <div className="max-w-7xl mx-auto px-4 py-4 space-y-4">
      {/* 1. Header Banner & Status Ribbon (Light Theme) */}
      <div className="rounded-2xl p-5 border border-slate-200/90 shadow-md bg-white text-slate-900 relative overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="bg-indigo-50 text-indigo-700 border border-indigo-200 font-extrabold px-2.5 py-1 rounded-md text-[11px] tracking-wider shadow-xs">
                RANGEFLOW ENGINE · REV 2026.4
              </span>
              <span className="bg-amber-50 text-amber-800 border border-amber-300 font-extrabold px-2.5 py-1 rounded-md text-[11px] shadow-xs">
                SENSEX ONLY
              </span>
              <span className="bg-blue-50 text-blue-700 border border-blue-200 font-extrabold px-2.5 py-1 rounded-md text-[11px] shadow-xs">
                15M · 4 CLOSED BARS
              </span>
              <span className={`font-extrabold px-2.5 py-1 rounded-md text-[11px] border shadow-xs flex items-center gap-1.5 ${
                isAfter1445 && !isSim
                  ? 'bg-rose-50 text-rose-700 border-rose-300'
                  : isBefore1015 && !isSim
                  ? 'bg-amber-50 text-amber-800 border-amber-300'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-300'
              }`}>
                <Clock className="w-3.5 h-3.5" />
                WINDOW: 10:15 AM - 02:45 PM
              </span>
              {isAfter1445 && !isSim && (
                <span className="bg-rose-100 text-rose-800 font-extrabold px-2.5 py-1 rounded-md text-[11px] border border-rose-300 flex items-center gap-1.5 shadow-xs">
                  <Lock className="w-3.5 h-3.5 text-rose-600" /> 2:45 PM CUTOFF (NEW ENTRIES BLOCKED)
                </span>
              )}
              {isBefore1015 && !isSim && (
                <span className="bg-amber-100 text-amber-800 font-extrabold px-2.5 py-1 rounded-md text-[11px] border border-amber-300 flex items-center gap-1.5 shadow-xs">
                  <Clock className="w-3.5 h-3.5 text-amber-600" /> 4 CANDLES FORMING (STARTS @ 10:15 AM)
                </span>
              )}
              {isSim && (
                <span className="bg-purple-100 text-purple-800 font-extrabold px-2.5 py-1 rounded-md text-[11px] border border-purple-300 animate-pulse flex items-center gap-1.5 shadow-xs">
                  <Zap className="w-3.5 h-3.5 text-purple-600" /> SIMULATION MODE
                </span>
              )}
            </div>
            <h1 className="text-xl font-black tracking-tight text-slate-900 flex flex-wrap items-center gap-2">
              Multi-Bar Rolling Range Breakout
              <span className="text-xs font-semibold text-slate-500">
                (Bullish: Sell ATM PE + Hedge | Bearish: Sell ATM CE + Hedge)
              </span>
            </h1>
            <p className="text-xs text-slate-600 flex items-center gap-1.5 font-medium">
              <Activity className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span>{rf.status_message || 'Strategy engine initialized.'}</span>
            </p>
          </div>

          {/* Action Buttons: Automation Master Controls */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* 1. Simulation Toggle */}
            <button
              onClick={handleToggleSimulation}
              className={`px-3.5 py-2.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 shadow-sm cursor-pointer ${
                isSim
                  ? 'bg-purple-100 text-purple-800 border-purple-300 hover:bg-purple-200'
                  : 'bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200'
              }`}
            >
              <Zap className="w-3.5 h-3.5 text-purple-600" />
              {isSim ? 'Simulation Active' : 'Enable Simulation'}
            </button>

            {/* 2. Start / Pause Automation */}
            <button
              onClick={handleToggleActive}
              className={`px-4 py-2.5 rounded-xl text-xs font-extrabold transition-all shadow-md flex items-center gap-2 cursor-pointer ${
                isActive
                  ? 'bg-amber-600 hover:bg-amber-700 text-white ring-2 ring-amber-400/50'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white ring-2 ring-emerald-400/50'
              }`}
            >
              {isActive ? (
                <>
                  <Pause className="w-4 h-4 fill-current" />
                  PAUSE AUTOMATION
                </>
              ) : (
                <>
                  <Play className="w-4 h-4 fill-current" />
                  START AUTOMATION
                </>
              )}
            </button>

            {/* 3. Master Square Off Position & Stop Automation Button */}
            <button
              onClick={() => {
                if (window.confirm('Confirm: Square off all open RangeFlow positions AND stop automation? No new trades will be initiated.')) {
                  onStopAndSquareOff && onStopAndSquareOff();
                }
              }}
              className="px-4 py-2.5 rounded-xl text-xs font-black bg-rose-600 hover:bg-rose-700 text-white transition-all shadow-md flex items-center gap-1.5 border border-rose-500 cursor-pointer active:scale-95 ring-2 ring-rose-500/30"
              title="Immediately closes open RangeFlow positions and stops automation completely so no new trades can trigger."
            >
              <AlertOctagon className="w-4 h-4 text-white" />
              SQUARE OFF & STOP AUTOMATION
            </button>
          </div>
        </div>
      </div>

      {/* 2. Interactive Simulation Control Toolbar (Visible when Simulation Mode is active) */}
      {isSim && (
        <div className="glass-card rounded-xl p-4 border border-purple-200 bg-purple-50/70 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="font-bold text-xs text-purple-900 flex items-center gap-1.5">
                <Flame className="w-4 h-4 text-purple-600" />
                SIMULATION TRIGGER TOOLBAR:
              </span>
              <span className="text-xs text-purple-700">Test signals instantly without waiting for real ticks.</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Trigger 1: Bullish Breakout */}
              <button
                onClick={() => {
                  onSimulationAction('bullish_breakout');
                  showToast('Simulating Bullish Breakout', `Pushed spot above Range High (₹${high.toFixed(2)})`, 'success');
                }}
                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 shadow-xs transition"
              >
                <ArrowUpRight className="w-3.5 h-3.5" />
                Trigger Bullish Breakout
              </button>

              {/* Trigger 2: Bearish Breakdown */}
              <button
                onClick={() => {
                  onSimulationAction('bearish_breakdown');
                  showToast('Simulating Bearish Breakdown', `Pushed spot below Range Low (₹${low.toFixed(2)})`, 'error');
                }}
                className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 shadow-xs transition"
              >
                <ArrowDownRight className="w-3.5 h-3.5" />
                Trigger Bearish Breakdown
              </button>

              {/* Trigger 3: Target Hit */}
              <button
                onClick={() => {
                  onSimulationAction('target_hit');
                  showToast('Simulating Target Exit', 'Pushed option premium to target decay level', 'success');
                }}
                className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 shadow-xs transition"
                title="Tests Target profit booking on open trade"
              >
                <Target className="w-3.5 h-3.5" />
                Trigger Target Hit
              </button>

              {/* Trigger 4: Stop Loss Hit */}
              <button
                onClick={() => {
                  onSimulationAction('sl_hit');
                  showToast('Simulating SL Exit', 'Pushed option premium to stop loss level', 'error');
                }}
                className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 shadow-xs transition"
                title="Tests Stop Loss booking on open trade"
              >
                <AlertOctagon className="w-3.5 h-3.5" />
                Trigger SL Hit
              </button>

              {/* Trigger 5: Trailing SL to Cost */}
              <button
                onClick={() => {
                  onSimulationAction('trail_sl');
                  showToast('Simulating Trailing SL', 'Simulates premium decay to trigger trail to Cost-to-Cost', 'info');
                }}
                className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 shadow-xs transition"
                title="Tests trailing SL to cost-to-cost, and second click tests cost-to-cost reversal exit"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                Trigger Trail to Cost
              </button>

              {/* Trigger 6: Mid SL */}
              <button
                onClick={() => {
                  onSimulationAction('mid_sl');
                  showToast('Simulating Mid SL', `Spot placed at Midpoint (₹${mid.toFixed(2)})`, 'warning');
                }}
                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold flex items-center gap-1 shadow-xs transition"
              >
                <Crosshair className="w-3.5 h-3.5" />
                Trigger Mid SL Hit
              </button>

              {/* Trigger 7: Reset to Channel */}
              <button
                onClick={() => {
                  onSimulationAction('reset');
                  showToast('Simulation Reset', 'Cleared trade and returned spot to Midpoint', 'info');
                }}
                className="px-3 py-1.5 bg-slate-700 hover:bg-slate-800 text-white rounded-lg text-xs font-bold flex items-center gap-1 shadow-xs transition"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Channel
              </button>
            </div>
          </div>

          {/* Custom Spot Input */}
          <form onSubmit={handleCustomSpotSubmit} className="mt-3 pt-3 border-t border-purple-200/60 flex items-center gap-3 text-xs">
            <span className="text-purple-800 font-semibold">Custom SENSEX Spot:</span>
            <input
              type="number"
              step="1"
              placeholder={`e.g. ${high + 20}`}
              value={customSpotInput}
              onChange={(e) => setCustomSpotInput(e.target.value)}
              className="bg-white border border-purple-300 rounded px-2.5 py-1 text-xs w-36 font-mono focus:outline-none focus:ring-1 focus:ring-purple-500"
            />
            <button
              type="submit"
              className="bg-purple-700 hover:bg-purple-800 text-white px-3 py-1 rounded font-semibold text-xs transition"
            >
              Push Custom Tick
            </button>
            <span className="text-slate-500 text-[11px] ml-auto">
              Simulated Spot: <b className="text-purple-900 font-mono">₹{spot.toFixed(2)}</b>
            </span>
          </form>
        </div>
      )}

      {/* 3. Range Channel Gauge & Core Metrics */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        {/* Metric 1: Range High */}
        <div className="glass-card rounded-xl p-4 border border-emerald-200 bg-emerald-50/50">
          <div className="flex items-center justify-between text-xs font-semibold text-emerald-800 mb-1">
            <span className="flex items-center gap-1">
              <ArrowUpRight className="w-3.5 h-3.5 text-emerald-600" />
              RANGE HIGH (BARRIER)
            </span>
            <span className="bg-emerald-200/80 text-emerald-900 px-1.5 py-0.5 rounded text-[10px] font-bold">
              BULLISH
            </span>
          </div>
          <div className="text-2xl font-black text-emerald-950 font-mono tracking-tight">
            ₹{high.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="text-[11px] text-emerald-700 mt-1 flex items-center justify-between">
            <span>Breach Action:</span>
            <span className="font-bold">SELL ATM PE + HEDGE</span>
          </div>
        </div>

        {/* Metric 2: Midpoint */}
        <div className="glass-card rounded-xl p-4 border border-blue-200 bg-blue-50/50">
          <div className="flex items-center justify-between text-xs font-semibold text-blue-800 mb-1">
            <span className="flex items-center gap-1">
              <Crosshair className="w-3.5 h-3.5 text-blue-600" />
              RANGE MIDPOINT
            </span>
            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${localUseMidSl ? 'bg-amber-200 text-amber-900' : 'bg-slate-200 text-slate-700'}`}>
              {localUseMidSl ? 'MID SL ACTIVE' : 'MID SL OFF'}
            </span>
          </div>
          <div className="text-2xl font-black text-blue-950 font-mono tracking-tight">
            ₹{mid.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="text-[11px] text-blue-700 mt-1 flex items-center justify-between">
            <span>Mean Reversion Axis:</span>
            <span className="font-semibold">{localUseMidSl ? 'Square-off level' : 'Informational'}</span>
          </div>
        </div>

        {/* Metric 3: Range Low */}
        <div className="glass-card rounded-xl p-4 border border-rose-200 bg-rose-50/50">
          <div className="flex items-center justify-between text-xs font-semibold text-rose-800 mb-1">
            <span className="flex items-center gap-1">
              <ArrowDownRight className="w-3.5 h-3.5 text-rose-600" />
              RANGE LOW (BARRIER)
            </span>
            <span className="bg-rose-200/80 text-rose-900 px-1.5 py-0.5 rounded text-[10px] font-bold">
              BEARISH
            </span>
          </div>
          <div className="text-2xl font-black text-rose-950 font-mono tracking-tight">
            ₹{low.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="text-[11px] text-rose-700 mt-1 flex items-center justify-between">
            <span>Breach Action:</span>
            <span className="font-bold">SELL ATM CE + HEDGE</span>
          </div>
        </div>

        {/* Metric 4: Range Gap & Filter */}
        <div className={`glass-card rounded-xl p-4 border ${gapValid ? 'border-indigo-200 bg-indigo-50/50' : 'border-amber-300 bg-amber-50/80'}`}>
          <div className="flex items-center justify-between text-xs font-semibold text-slate-800 mb-1">
            <span>RANGE GAP FILTER</span>
            <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${gapValid ? 'bg-emerald-200 text-emerald-900' : 'bg-amber-300 text-amber-900'}`}>
              {gapValid ? '≥ 50 PTS VALID' : '< 50 PTS CHOP'}
            </span>
          </div>
          <div className="text-2xl font-black text-slate-900 font-mono tracking-tight">
            {gap.toFixed(1)} <span className="text-sm font-normal text-slate-500">pts</span>
          </div>
          <div className="text-[11px] mt-1 flex items-center justify-between">
            <span className="text-slate-600">Entry Eligibility:</span>
            <span className={`font-bold flex items-center gap-1 ${gapValid ? 'text-emerald-700' : 'text-amber-700'}`}>
              {gapValid ? (
                <>
                  <CheckCircle2 className="w-3 h-3" /> Qualified
                </>
              ) : (
                <>
                  <AlertTriangle className="w-3 h-3" /> Chop Protected
                </>
              )}
            </span>
          </div>
        </div>
      </div>

      {/* 4. Live Visual Range Channel Meter */}
      <div className="glass-card rounded-xl p-4 border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center justify-between text-xs font-semibold text-slate-700 mb-2">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-indigo-600" />
            <span>SENSEX LIVE SPOT POSITION IN 15M CHANNEL</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-slate-500 font-normal">Live Spot:</span>
            <span className="font-mono font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded border border-slate-300">
              ₹{spot.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
        </div>

        {/* Visual Channel Bar */}
        <div className="relative pt-6 pb-2">
          {/* Track Bar */}
          <div className="h-4 bg-gradient-to-r from-rose-200 via-blue-100 to-emerald-200 rounded-full border border-slate-300 relative overflow-visible">
            {/* Midpoint Marker */}
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-blue-600 z-10"
              style={{ left: '50%' }}
              title={`Midpoint: ₹${mid.toFixed(2)}`}
            />

            {/* Live Spot Cursor */}
            <div
              className="absolute -top-3.5 transform -translate-x-1/2 flex flex-col items-center z-20 transition-all duration-300"
              style={{ left: `${Math.min(98, Math.max(2, spotOffsetPct))}%` }}
            >
              <div className="bg-slate-900 text-white font-mono font-bold text-[10px] px-2 py-0.5 rounded shadow-md whitespace-nowrap">
                ₹{spot.toFixed(1)}
              </div>
              <div className="w-2.5 h-2.5 bg-slate-900 rotate-45 -mt-1" />
            </div>
          </div>

          {/* Channel Boundaries Labels */}
          <div className="flex justify-between items-center text-[11px] font-mono font-semibold text-slate-600 mt-2">
            <span className="text-rose-700">Low: ₹{low.toFixed(1)}</span>
            <span className="text-blue-700">Mid: ₹{mid.toFixed(1)}</span>
            <span className="text-emerald-700">High: ₹{high.toFixed(1)}</span>
          </div>
        </div>
      </div>

      {/* 5. Active Position or Standby Card */}
      {activeTrade ? (
        <div className="glass-card rounded-xl p-5 border border-indigo-300 bg-gradient-to-br from-indigo-50/90 to-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-indigo-200 pb-3 mb-4">
            <div className="flex items-center gap-2">
              <span className={`px-2.5 py-1 rounded-md text-xs font-black tracking-wide text-white ${
                activeTrade.type === 'BULLISH' ? 'bg-emerald-600' : 'bg-rose-600'
              }`}>
                {activeTrade.type === 'BULLISH' ? 'BULLISH BREAKOUT POSITION' : 'BEARISH BREAKDOWN POSITION'}
              </span>
              <span className="text-xs text-slate-500 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" />
                Entered: <b className="text-slate-800">{activeTrade.entry_time}</b> @ Spot ₹{activeTrade.entry_spot?.toFixed(2)}
              </span>
            </div>

            <div className="flex items-center gap-3">
              <div className="text-right">
                <div className="text-[10px] text-slate-500 uppercase font-semibold">Live Trade PnL</div>
                <div className={`text-base font-black font-mono ${
                  (activeTrade.unrealized_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}>
                  {(activeTrade.unrealized_pnl || 0) >= 0 ? '+' : ''}₹{(activeTrade.unrealized_pnl || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              </div>

              <button
                onClick={() => {
                  onExitTrade();
                  showToast('Square-Off Triggered', 'Exiting active RangeFlow trade positions...', 'warning');
                }}
                className="bg-rose-600 hover:bg-rose-700 text-white px-4 py-2 rounded-xl text-xs font-bold transition shadow-sm"
              >
                SQUARE OFF TRADE
              </button>
            </div>
          </div>

          {/* Legs Details */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Main Short Leg */}
            <div className="bg-white p-3.5 rounded-lg border border-slate-200 shadow-xs">
              <div className="flex items-center justify-between mb-1.5">
                <span className="font-bold text-xs text-rose-700 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                  SELL {activeTrade.main_leg?.opt_type} (ATM)
                </span>
                <span className="text-xs font-semibold text-slate-500 font-mono">
                  {activeTrade.main_leg?.qty} Qty ({rf.lots} Lot)
                </span>
              </div>
              <div className="font-mono font-bold text-sm text-slate-900">
                {activeTrade.main_leg?.symbol}
              </div>
              <div className="mt-2 flex items-center justify-between text-xs text-slate-600 font-mono">
                <span>Entry: ₹{activeTrade.main_leg?.entry_price?.toFixed(2)}</span>
                <span>LTP: ₹{activeTrade.main_leg?.current_ltp?.toFixed(2) || '---'}</span>
                <span className={`font-bold ${
                  (activeTrade.main_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}>
                  {(activeTrade.main_pnl || 0) >= 0 ? '+' : ''}₹{(activeTrade.main_pnl || 0).toFixed(2)}
                </span>
              </div>
            </div>

            {/* Hedge Long Leg */}
            {activeTrade.hedge_leg ? (
              <div className="bg-white p-3.5 rounded-lg border border-slate-200 shadow-xs">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-bold text-xs text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                    BUY {activeTrade.hedge_leg?.opt_type} ({rf.hedge_distance} OTM HEDGE)
                  </span>
                  <span className="text-xs font-semibold text-slate-500 font-mono">
                    {activeTrade.hedge_leg?.qty} Qty
                  </span>
                </div>
                <div className="font-mono font-bold text-sm text-slate-900">
                  {activeTrade.hedge_leg?.symbol}
                </div>
                <div className="mt-2 flex items-center justify-between text-xs text-slate-600 font-mono">
                  <span>Entry: ₹{activeTrade.hedge_leg?.entry_price?.toFixed(2)}</span>
                  <span>LTP: ₹{activeTrade.hedge_leg?.current_ltp?.toFixed(2) || '---'}</span>
                  <span className={`font-bold ${
                    (activeTrade.hedge_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                  }`}>
                    {(activeTrade.hedge_pnl || 0) >= 0 ? '+' : ''}₹{(activeTrade.hedge_pnl || 0).toFixed(2)}
                  </span>
                </div>
              </div>
            ) : (
              <div className="bg-slate-50 p-3.5 rounded-lg border border-dashed border-slate-300 flex items-center justify-center text-xs text-slate-500">
                Hedge Wing Disabled (Naked Sell Position)
              </div>
            )}
          </div>

          {/* Active Risk & Exit Monitoring Ribbon */}
          <div className="mt-3 pt-3 border-t border-indigo-200/70 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {/* Target Price */}
            <div className="bg-emerald-50/80 rounded-lg p-2.5 border border-emerald-200 flex items-center justify-between">
              <div>
                <span className="text-[10px] uppercase font-bold text-emerald-800 flex items-center gap-1">
                  <Target className="w-3 h-3 text-emerald-600" />
                  Target Level
                </span>
                <span className="text-sm font-black font-mono text-emerald-950">
                  {activeTrade.target_price ? `₹${activeTrade.target_price.toFixed(2)}` : 'Off'}
                </span>
              </div>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-200/80 text-emerald-900 font-mono">
                {activeTrade.target_pct ? `-${activeTrade.target_pct}% decay` : 'Off'}
              </span>
            </div>

            {/* Current SL Price */}
            <div className={`rounded-lg p-2.5 border flex items-center justify-between ${
              activeTrade.is_trailed_to_cost
                ? 'bg-indigo-50/90 border-indigo-300 text-indigo-900'
                : 'bg-rose-50/80 border-rose-200 text-rose-900'
            }`}>
              <div>
                <span className="text-[10px] uppercase font-bold flex items-center gap-1">
                  {activeTrade.is_trailed_to_cost ? <ShieldCheck className="w-3 h-3 text-indigo-600" /> : <AlertOctagon className="w-3 h-3 text-rose-600" />}
                  {activeTrade.is_trailed_to_cost ? 'Trailed SL (Cost-to-Cost)' : 'Stop Loss Level'}
                </span>
                <span className="text-sm font-black font-mono">
                  {activeTrade.current_sl_price ? `₹${activeTrade.current_sl_price.toFixed(2)}` : 'Off'}
                </span>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded font-mono ${
                activeTrade.is_trailed_to_cost
                  ? 'bg-indigo-200 text-indigo-950 ring-1 ring-indigo-400'
                  : 'bg-rose-200/80 text-rose-900'
              }`}>
                {activeTrade.is_trailed_to_cost ? '🛡️ COST-TO-COST' : (activeTrade.sl_pct ? `+${activeTrade.sl_pct}% rise` : 'Off')}
              </span>
            </div>

            {/* Trailing Trigger */}
            <div className="bg-blue-50/80 rounded-lg p-2.5 border border-blue-200 flex items-center justify-between">
              <div>
                <span className="text-[10px] uppercase font-bold text-blue-800 flex items-center gap-1">
                  <Activity className="w-3 h-3 text-blue-600" />
                  Trail to Cost Trigger
                </span>
                <span className="text-sm font-black font-mono text-blue-950">
                  {activeTrade.trail_trigger_price ? `₹${activeTrade.trail_trigger_price.toFixed(2)}` : 'Off'}
                </span>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded font-mono ${
                activeTrade.is_trailed_to_cost
                  ? 'bg-emerald-200 text-emerald-900'
                  : 'bg-blue-200/80 text-blue-900'
              }`}>
                {activeTrade.is_trailed_to_cost ? 'TRAILED ✅' : (activeTrade.trail_to_cost_pct ? `-${activeTrade.trail_to_cost_pct}% decay` : 'Off')}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="glass-card rounded-xl p-4 border border-slate-200 bg-slate-50/70 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className={`w-3 h-3 rounded-full ${isActive ? 'bg-emerald-500 animate-ping' : 'bg-slate-400'}`} />
            <div>
              <div className="text-xs font-bold text-slate-800">
                {isActive ? 'AUTOMATION ACTIVE · AWAITING BREAKOUT' : 'AUTOMATION STANDBY'}
              </div>
              <div className="text-[11px] text-slate-500">
                {isActive
                  ? `Monitoring SENSEX Spot (₹${spot.toFixed(1)}) vs Range [₹${low.toFixed(1)} – ₹${high.toFixed(1)}]. Will trigger instantly on breach.`
                  : 'Click "START AUTOMATION" above to begin monitoring and automated trade execution.'}
              </div>
            </div>
          </div>
          <span className="text-xs font-semibold px-2.5 py-1 rounded bg-white border border-slate-200 text-slate-700">
            Current State: <b className="font-mono text-indigo-700">{state}</b>
          </span>
        </div>
      )}

      {/* 6. Settings & 4-Candle History Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Left Column: Parameter Configuration & Exit Engine */}
        <div className="glass-card rounded-2xl p-5 border border-slate-200/90 bg-white shadow-md space-y-5">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <div className="p-2 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600">
                <Settings2 className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-extrabold text-base text-slate-900 tracking-tight">
                  STRATEGY CONFIGURATION
                </h2>
                <p className="text-xs text-slate-500 font-medium">
                  Position Sizing & Premium Exit Rules
                </p>
              </div>
            </div>
            <span className="text-xs font-bold font-mono px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 border border-slate-200">
              SENSEX · 20/Lot
            </span>
          </div>

          <div className="space-y-4">
            {/* Section 1: Execution Sizing */}
            <div className="p-3.5 rounded-xl border border-slate-200/80 bg-slate-50/60 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <label className="text-sm font-bold text-slate-800 block">
                    Trading Lots
                  </label>
                  <span className="text-xs font-semibold text-indigo-700">
                    Total Order Qty: {localLots * 20} shares
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min="1"
                    max="50"
                    value={localLots}
                    onChange={(e) => setLocalLots(Math.max(1, parseInt(e.target.value) || 1))}
                    className="w-20 px-3 py-1.5 text-base font-extrabold font-mono text-slate-900 bg-white border-2 border-slate-300 rounded-lg text-right focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 shadow-inner"
                  />
                  <span className="text-xs font-bold text-slate-600">Lots</span>
                </div>
              </div>
            </div>

            {/* Section 2: OTM Hedge Wing Protection */}
            <div className="p-3.5 rounded-xl border border-slate-200/80 bg-slate-50/60 space-y-3">
              <div className="flex items-center justify-between">
                <div className="space-y-0.5">
                  <div className="text-sm font-bold text-slate-800 flex items-center gap-1.5">
                    <Shield className="w-4 h-4 text-emerald-600" />
                    OTM Hedge Protection
                  </div>
                  <div className="text-xs text-slate-500">
                    Reduces margin requirements & caps catastrophic tail risk
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setLocalUseHedge(!localUseHedge)}
                  className={`w-12 h-6.5 flex items-center rounded-full p-1 transition-colors duration-200 cursor-pointer ${
                    localUseHedge ? 'bg-emerald-600 justify-end' : 'bg-slate-300 justify-start'
                  }`}
                >
                  <div className="bg-white w-4.5 h-4.5 rounded-full shadow-md" />
                </button>
              </div>

              {localUseHedge && (
                <div className="pt-2 border-t border-slate-200/60 flex items-center justify-between">
                  <div>
                    <span className="text-xs font-bold text-slate-700 block">Hedge Distance</span>
                    <span className="text-[11px] font-mono text-emerald-700 font-semibold">
                      {localHedgeDist * 100} pts OTM from Short ATM strike
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min="1"
                      max="30"
                      value={localHedgeDist}
                      onChange={(e) => setLocalHedgeDist(Math.max(1, parseInt(e.target.value) || 15))}
                      className="w-18 px-2.5 py-1 text-sm font-extrabold font-mono text-slate-900 bg-white border border-slate-300 rounded-md text-right focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                    <span className="text-xs font-bold text-slate-600">strikes</span>
                  </div>
                </div>
              )}
            </div>

            {/* Section 3: Premium Exit Rules (Target, SL, Trailing SL) */}
            <div className="space-y-3 pt-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500">
                  Premium Exit Engine (Short ATM Leg)
                </span>
                <span className="text-[11px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
                  All Exits Book Position + Hedge
                </span>
              </div>

              {/* 3A: Target (% of Premium) */}
              <div className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/40 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <div className="text-sm font-bold text-emerald-950 flex items-center gap-1.5">
                      <Target className="w-4 h-4 text-emerald-600" />
                      Target Profit (% of Premium)
                    </div>
                    <div className="text-xs text-emerald-800">
                      Books open position + hedge when premium decays by this %
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLocalUseTarget(!localUseTarget)}
                    className={`w-12 h-6.5 flex items-center rounded-full p-1 transition-colors duration-200 cursor-pointer ${
                      localUseTarget ? 'bg-emerald-600 justify-end' : 'bg-slate-300 justify-start'
                    }`}
                  >
                    <div className="bg-white w-4.5 h-4.5 rounded-full shadow-md" />
                  </button>
                </div>

                {localUseTarget && (
                  <div className="pt-2 border-t border-emerald-200/60 flex items-center justify-between">
                    <span className="text-xs font-medium text-emerald-900">
                      Decay Target: <b className="font-mono font-bold">-{localTargetPct}%</b> (e.g. ₹200 → ₹{(200 * (1 - localTargetPct / 100)).toFixed(0)})
                    </span>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min="1"
                        max="99"
                        value={localTargetPct}
                        onChange={(e) => setLocalTargetPct(Math.max(1, parseInt(e.target.value) || 50))}
                        className="w-20 px-2.5 py-1 text-base font-extrabold font-mono text-emerald-950 bg-white border-2 border-emerald-300 rounded-lg text-right focus:outline-none focus:ring-2 focus:ring-emerald-500 shadow-inner"
                      />
                      <span className="text-sm font-extrabold text-emerald-800">%</span>
                    </div>
                  </div>
                )}
              </div>

              {/* 3B: Stop Loss (% of Premium) */}
              <div className="p-3.5 rounded-xl border border-rose-200 bg-rose-50/40 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <div className="text-sm font-bold text-rose-950 flex items-center gap-1.5">
                      <AlertOctagon className="w-4 h-4 text-rose-600" />
                      Stop Loss (% of Premium)
                    </div>
                    <div className="text-xs text-rose-800">
                      Books open position + hedge when premium rises against you
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLocalUseSl(!localUseSl)}
                    className={`w-12 h-6.5 flex items-center rounded-full p-1 transition-colors duration-200 cursor-pointer ${
                      localUseSl ? 'bg-rose-600 justify-end' : 'bg-slate-300 justify-start'
                    }`}
                  >
                    <div className="bg-white w-4.5 h-4.5 rounded-full shadow-md" />
                  </button>
                </div>

                {localUseSl && (
                  <div className="pt-2 border-t border-rose-200/60 flex items-center justify-between">
                    <span className="text-xs font-medium text-rose-900">
                      Rise Cutoff: <b className="font-mono font-bold">+{localSlPct}%</b> (e.g. ₹200 → ₹{(200 * (1 + localSlPct / 100)).toFixed(0)})
                    </span>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min="1"
                        max="300"
                        value={localSlPct}
                        onChange={(e) => setLocalSlPct(Math.max(1, parseInt(e.target.value) || 40))}
                        className="w-20 px-2.5 py-1 text-base font-extrabold font-mono text-rose-950 bg-white border-2 border-rose-300 rounded-lg text-right focus:outline-none focus:ring-2 focus:ring-rose-500 shadow-inner"
                      />
                      <span className="text-sm font-extrabold text-rose-800">%</span>
                    </div>
                  </div>
                )}
              </div>

              {/* 3C: Trailing SL to Cost-to-Cost */}
              <div className="p-3.5 rounded-xl border border-indigo-200 bg-indigo-50/40 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <div className="text-sm font-bold text-indigo-950 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-indigo-600" />
                      Trailing SL to Cost (Trail Trigger %)
                    </div>
                    <div className="text-xs text-indigo-800">
                      When premium decays by this %, SL moves to Entry Cost-to-Cost
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLocalUseTrailSl(!localUseTrailSl)}
                    className={`w-12 h-6.5 flex items-center rounded-full p-1 transition-colors duration-200 cursor-pointer ${
                      localUseTrailSl ? 'bg-indigo-600 justify-end' : 'bg-slate-300 justify-start'
                    }`}
                  >
                    <div className="bg-white w-4.5 h-4.5 rounded-full shadow-md" />
                  </button>
                </div>

                {localUseTrailSl && (
                  <div className="space-y-2 pt-2 border-t border-indigo-200/60">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-indigo-900">
                        Trigger: Premium decays by <b className="font-mono font-bold">-{localTrailToCostPct}%</b>
                      </span>
                      <div className="flex items-center gap-1">
                        <input
                          type="number"
                          min="1"
                          max="90"
                          value={localTrailToCostPct}
                          onChange={(e) => setLocalTrailToCostPct(Math.max(1, parseInt(e.target.value) || 25))}
                          className="w-20 px-2.5 py-1 text-base font-extrabold font-mono text-indigo-950 bg-white border-2 border-indigo-300 rounded-lg text-right focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-inner"
                        />
                        <span className="text-sm font-extrabold text-indigo-800">%</span>
                      </div>
                    </div>
                    <div className="bg-white/80 rounded-lg p-2 border border-indigo-100 text-[11px] text-slate-600 leading-relaxed font-sans">
                      🛡️ <b className="text-indigo-950">Zero-Risk Protection:</b> When short option decays to ₹{(200 * (1 - localTrailToCostPct / 100)).toFixed(0)} (from ₹200), SL instantly locks at entry price ₹200.00. If price reverses, position books with zero loss.
                    </div>
                  </div>
                )}
              </div>

              {/* 3D: Midpoint SL */}
              <div className="p-3.5 rounded-xl border border-slate-200/80 bg-slate-50/60">
                <div className="flex items-center justify-between">
                  <div className="space-y-0.5">
                    <div className="text-sm font-bold text-slate-800 flex items-center gap-1.5">
                      <Crosshair className="w-4 h-4 text-amber-600" />
                      Midpoint Stop Loss (MID SL)
                    </div>
                    <div className="text-xs text-slate-500">
                      Exit immediately when SENSEX Spot touches channel Midpoint (No flip)
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLocalUseMidSl(!localUseMidSl)}
                    className={`w-12 h-6.5 flex items-center rounded-full p-1 transition-colors duration-200 cursor-pointer ${
                      localUseMidSl ? 'bg-amber-600 justify-end' : 'bg-slate-300 justify-start'
                    }`}
                  >
                    <div className="bg-white w-4.5 h-4.5 rounded-full shadow-md" />
                  </button>
                </div>
              </div>
            </div>

            {/* Apply Button */}
            <button
              type="button"
              onClick={handleSaveSettings}
              className={`w-full py-3 rounded-xl font-extrabold text-sm transition-all duration-200 shadow-md hover:shadow-xl active:scale-[0.99] flex items-center justify-center gap-2 cursor-pointer mt-4 ${
                savedSuccess
                  ? 'bg-emerald-600 text-white shadow-emerald-600/30 ring-2 ring-emerald-500'
                  : 'bg-slate-900 hover:bg-black text-white'
              }`}
            >
              {savedSuccess ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-white" />
                  SETTINGS SAVED & APPLIED
                </>
              ) : (
                <>
                  <Sliders className="w-4 h-4 text-indigo-400" />
                  APPLY STRATEGY SETTINGS
                </>
              )}
            </button>
          </div>
        </div>

        {/* Right Columns: 4 Closed 15m Candles Card */}
        <div className="lg:col-span-2 glass-card rounded-xl p-4 border border-slate-200 bg-white shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between border-b border-slate-100 pb-2.5 gap-2">
            <div>
              <span className="font-bold text-xs text-slate-800 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-indigo-600" />
                LAST 4 CLOSED 15-MINUTE CANDLES (ROLLING ARCHITECTURE)
              </span>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Session starts 09:15 AM (4 bars close by 10:15 AM) · Stop looking for new candles after 02:45 PM
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className={`px-2 py-0.5 rounded text-[11px] font-bold border flex items-center gap-1 ${
                isAfter1445 && !isSim
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : isBefore1015 && !isSim
                  ? 'bg-amber-50 text-amber-700 border-amber-200'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200'
              }`}>
                {isAfter1445 && !isSim ? (
                  <>
                    <Lock className="w-3 h-3 text-rose-600" />
                    2:45 PM CUTOFF REACHED
                  </>
                ) : isBefore1015 && !isSim ? (
                  <>
                    <Clock className="w-3 h-3 text-amber-600" />
                    Awaiting 10:15 AM Unlocking
                  </>
                ) : (
                  <>
                    <Unlock className="w-3 h-3 text-emerald-600" />
                    Live Entry Window Active
                  </>
                )}
              </span>
            </div>
          </div>

          {/* Channel Barrier Summary Ribbon */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 p-2.5 rounded-lg border border-slate-200 text-xs">
            <div>
              <span className="text-[10px] text-slate-500 font-medium block">4-BAR RANGE HIGH</span>
              <span className="font-bold text-emerald-700 font-mono">₹{high.toFixed(2)}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 font-medium block">4-BAR RANGE LOW</span>
              <span className="font-bold text-rose-700 font-mono">₹{low.toFixed(2)}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 font-medium block">CHANNEL GAP (H - L)</span>
              <span className={`font-bold font-mono ${gapValid ? 'text-indigo-700' : 'text-amber-700'}`}>
                {gap.toFixed(2)} pts {gapValid ? '✅' : '⚠️ < 50'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 font-medium block">CHANNEL MIDPOINT</span>
              <span className="font-bold text-slate-700 font-mono">₹{mid.toFixed(2)}</span>
            </div>
          </div>

          {/* Full Candles Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 font-medium bg-slate-50/50">
                  <th className="py-2 px-2.5">Bar Interval</th>
                  <th className="py-2 px-2">Open</th>
                  <th className="py-2 px-2">High</th>
                  <th className="py-2 px-2">Low</th>
                  <th className="py-2 px-2">Close</th>
                  <th className="py-2 px-2">Spread (H-L)</th>
                  <th className="py-2 px-2">Net Change</th>
                  <th className="py-2 px-2">Volume</th>
                  <th className="py-2 px-2 text-right">Role in Channel</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {candles.map((c, idx) => {
                  const isHighBarrier = c.high === high;
                  const isLowBarrier = c.low === low;
                  const isGreen = c.close >= c.open;
                  const spreadPts = c.spread ?? roundSpread(c.high, c.low);
                  const netChange = c.change ?? (c.close - c.open);
                  const netPct = c.change_pct ?? (c.open ? ((netChange / c.open) * 100) : 0);
                  const barNum = c.candle_num || (candles.length - idx);

                  return (
                    <tr key={idx} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-2.5 px-2.5 font-sans font-semibold text-slate-800">
                        <div className="flex items-center gap-1.5">
                          <span className="bg-indigo-50 text-indigo-700 px-1.5 py-0.5 rounded text-[10px] font-bold">
                            #{barNum}
                          </span>
                          <span>{c.time}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-slate-600">₹{c.open?.toFixed(2)}</td>
                      <td className={`py-2.5 px-2 font-bold ${isHighBarrier ? 'text-emerald-700 bg-emerald-50/90 rounded px-1' : 'text-slate-800'}`}>
                        ₹{c.high?.toFixed(2)}
                      </td>
                      <td className={`py-2.5 px-2 font-bold ${isLowBarrier ? 'text-rose-700 bg-rose-50/90 rounded px-1' : 'text-slate-800'}`}>
                        ₹{c.low?.toFixed(2)}
                      </td>
                      <td className={`py-2.5 px-2 font-bold ${isGreen ? 'text-emerald-700' : 'text-rose-700'}`}>
                        ₹{c.close?.toFixed(2)}
                      </td>
                      <td className="py-2.5 px-2 text-slate-600 font-medium">
                        {spreadPts.toFixed(2)} pts
                      </td>
                      <td className="py-2.5 px-2">
                        <span className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          isGreen ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                        }`}>
                          {isGreen ? <TrendingUp className="w-2.5 h-2.5" /> : <TrendingDown className="w-2.5 h-2.5" />}
                          {netChange >= 0 ? '+' : ''}{netChange.toFixed(2)} ({netPct >= 0 ? '+' : ''}{netPct.toFixed(2)}%)
                        </span>
                      </td>
                      <td className="py-2.5 px-2 text-slate-500 font-sans text-[11px]">
                        {formatVol(c.volume)}
                      </td>
                      <td className="py-2.5 px-2 text-right">
                        {isHighBarrier && (
                          <span className="bg-emerald-100 text-emerald-800 font-sans font-bold px-2 py-0.5 rounded-full text-[10px] border border-emerald-300">
                            Range High Barrier
                          </span>
                        )}
                        {isLowBarrier && (
                          <span className="bg-rose-100 text-rose-800 font-sans font-bold px-2 py-0.5 rounded-full text-[10px] border border-rose-300">
                            Range Low Barrier
                          </span>
                        )}
                        {!isHighBarrier && !isLowBarrier && (
                          <span className="text-slate-400 font-sans text-[10px] bg-slate-100 px-1.5 py-0.5 rounded">
                            Inside Channel
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Schedule Rules Footer */}
          <div className="text-[11px] text-slate-500 pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500"></span>
              <b>Trading Window:</b> 10:15 AM to 02:45 PM (Requires 4 candles from 09:15 AM)
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500"></span>
              <b>2:45 PM Cutoff:</b> Stop looking for new candles & block all new entries
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500"></span>
              <b>15:15 IST Cutoff:</b> Mandatory EOD auto square-off
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
