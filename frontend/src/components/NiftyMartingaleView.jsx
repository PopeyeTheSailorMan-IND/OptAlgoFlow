import React, { useState, useEffect } from 'react';
import {
  Layers,
  Shield,
  ShieldCheck,
  ShieldAlert,
  Play,
  Pause,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  Clock,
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
  Sliders,
  Percent,
  Check
} from 'lucide-react';

export default function NiftyMartingaleView({
  martingaleData,
  isPaperMode,
  onUpdateConfig,
  onSimulationAction,
  onExitLeg,
  onStopAndSquareOff,
  showToast
}) {
  const md = martingaleData || {};
  const isActive = md.is_active || false;
  const state = md.state || 'IDLE';
  const tranches = md.tranches || 1;
  const lotSize = md.lot_size || 65;
  const useHedge = md.use_hedge ?? true;
  const skipThursday = md.skip_thursday ?? true;
  const isThursday = md.is_thursday || false;
  const lockedAtm = md.locked_atm_strike;
  const entrySpot = md.entry_spot;
  const currentSpot = md.current_spot || 24000;
  const stepPts = md.step_pts || 15.0;
  const slPts = md.sl_pts || 60.0;
  const targetReversionPts = md.target_reversion_pts || 15.0;
  
  const ceLeg = md.ce_leg || {};
  const peLeg = md.pe_leg || {};
  const pnl = md.pnl || { realized: 0, unrealized: 0, total: 0, peak: 0, max_drawdown: 0 };
  const completedCycles = md.completed_cycles || 0;
  const stopLossesHit = md.stop_losses_hit || 0;
  const tradeHistory = md.trade_history || [];

  // Modals & Panels
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showSimPanel, setShowSimPanel] = useState(false);
  const [showConfigModal, setShowConfigModal] = useState(false);

  // Local configs
  const [localTranches, setLocalTranches] = useState(tranches);
  const [localUseHedge, setLocalUseHedge] = useState(useHedge);
  const [localSkipThursday, setLocalSkipThursday] = useState(skipThursday);

  useEffect(() => {
    if (md.tranches !== undefined) setLocalTranches(md.tranches);
    if (md.use_hedge !== undefined) setLocalUseHedge(md.use_hedge);
    if (md.skip_thursday !== undefined) setLocalSkipThursday(md.skip_thursday);
  }, [md.tranches, md.use_hedge, md.skip_thursday]);

  const handleToggleActive = () => {
    const next = !isActive;
    onUpdateConfig({ is_active: next });
    showToast(
      next ? '🪜 MARTINGALE LADDER ARMED' : 'MARTINGALE LADDER PAUSED',
      next
        ? 'Automation running. Awaiting 09:20 or managing active legs.'
        : 'Automation paused by user.',
      next ? 'success' : 'info'
    );
  };

  const handleSaveConfig = () => {
    onUpdateConfig({
      tranches: localTranches,
      use_hedge: localUseHedge,
      skip_thursday: localSkipThursday
    });
    setShowConfigModal(false);
    showToast('Settings Saved', `Tranches: ${localTranches}x, Auto-Hedge: ${localUseHedge ? 'ON' : 'OFF'}, Skip Thursday: ${localSkipThursday ? 'YES' : 'NO'}`, 'success');
  };

  // Render Ladder Level Progress (Light Glass)
  const renderLadderBars = (leg) => {
    const lvl = leg.current_level || 0;
    const isStopped = leg.state === 'STOPPED_OUT';
    const isProfit = leg.state === 'COMPLETED_PROFIT';

    return (
      <div className="space-y-2 mt-4 bg-white/70 backdrop-blur-md p-3.5 rounded-2xl border border-slate-200/80 shadow-xs">
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-600 font-semibold flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-indigo-600" />
            Martingale Depth Ladder:
          </span>
          <span className={`font-mono font-bold text-[11px] px-2 py-0.5 rounded-md ${
            isStopped ? 'bg-rose-100 text-rose-700 border border-rose-200' :
            isProfit ? 'bg-emerald-100 text-emerald-700 border border-emerald-200' :
            lvl > 0 ? 'bg-amber-100 text-amber-800 border border-amber-200' :
            'bg-slate-100 text-slate-500'
          }`}>
            {isStopped ? 'STOPPED OUT (Depth 4 Breached)' : isProfit ? 'PROFIT EXIT COMPLETED' : lvl > 0 ? `Level ${lvl} of 4 Active` : 'Standby'}
          </span>
        </div>

        <div className="grid grid-cols-5 gap-2 pt-1">
          {[
            { l: 1, name: 'L1', lots: 1 * tranches, pts: 'P₀' },
            { l: 2, name: 'L2', lots: 1 * tranches, pts: '+15' },
            { l: 3, name: 'L3', lots: 2 * tranches, pts: '+30' },
            { l: 4, name: 'L4', lots: 4 * tranches, pts: '+45' },
            { l: 5, name: 'HARD SL', lots: 0, pts: '+60' }
          ].map((step, idx) => {
            const isFilled = lvl >= step.l;
            const isCurrent = lvl === step.l;
            const isSlStep = step.l === 5;
            let stepClasses = 'bg-slate-50/80 text-slate-400 border-slate-200/80';

            if (isSlStep) {
              stepClasses = isStopped 
                ? 'bg-rose-600 text-white border-rose-500 shadow-md animate-pulse font-bold' 
                : 'bg-rose-50 text-rose-400 border-rose-200/60';
            } else if (isFilled) {
              stepClasses = isCurrent 
                ? 'bg-amber-500 text-slate-950 font-black border-amber-400 shadow-md ring-2 ring-amber-400/30' 
                : 'bg-indigo-600 text-white font-bold border-indigo-500 shadow-xs';
            }

            return (
              <div
                key={idx}
                className={`flex flex-col items-center justify-center py-2 px-1 rounded-xl border text-center transition-all ${stepClasses}`}
              >
                <span className="text-[10px] font-bold uppercase tracking-wider">{step.name}</span>
                <span className="text-xs font-mono font-bold mt-0.5">{step.pts}</span>
                {step.lots > 0 && (
                  <span className="text-[9px] opacity-90 mt-0.5">{step.lots} lot{step.lots > 1 ? 's' : ''}</span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // Render Individual Leg Card (Light Glass)
  const renderLegCard = (side) => {
    const leg = side === 'CE' ? ceLeg : peLeg;
    const isCE = side === 'CE';
    const isTrade = leg.state === 'IN_TRADE';
    const isStopped = leg.state === 'STOPPED_OUT';
    const isProfit = leg.state === 'COMPLETED_PROFIT';
    const netPnl = leg.total_leg_pnl || 0;

    return (
      <div className={`p-5 rounded-3xl border transition-all backdrop-blur-xl ${
        isTrade
          ? isCE 
            ? 'bg-gradient-to-b from-blue-50/80 via-white/90 to-blue-50/40 border-blue-300 shadow-lg shadow-blue-500/10 ring-1 ring-blue-400/20' 
            : 'bg-gradient-to-b from-purple-50/80 via-white/90 to-purple-50/40 border-purple-300 shadow-lg shadow-purple-500/10 ring-1 ring-purple-400/20'
          : isStopped
          ? 'bg-rose-50/60 border-rose-300 shadow-xs'
          : isProfit
          ? 'bg-emerald-50/60 border-emerald-300 shadow-xs'
          : 'bg-white/80 border-slate-200/90 shadow-xs'
      }`}>
        {/* Card Header */}
        <div className="flex items-center justify-between pb-3.5 border-b border-slate-200/80">
          <div className="flex items-center gap-3">
            <span className={`px-3 py-1 rounded-xl text-xs font-black tracking-wider shadow-xs ${
              isCE ? 'bg-blue-600 text-white' : 'bg-purple-600 text-white'
            }`}>
              {side} LEG
            </span>
            <div>
              <h3 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
                {leg.strike ? `NIFTY ${leg.strike} ${side}` : `${side} ATM Contract`}
                {leg.strike && <span className="text-[10px] text-slate-500 font-mono font-medium">#{leg.strike}</span>}
              </h3>
              {leg.hedge_strike && useHedge && (
                <div className="text-[11px] text-emerald-700 flex items-center gap-1 font-mono font-semibold">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  Peak Hedge: NIFTY {leg.hedge_strike} {side} ({8 * tranches} Lots / {520 * tranches} Qty · Single 1-Time Buy)
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider shadow-2xs ${
              isTrade ? 'bg-amber-100 text-amber-800 border border-amber-300 animate-pulse' :
              isStopped ? 'bg-rose-100 text-rose-700 border border-rose-300' :
              isProfit ? 'bg-emerald-100 text-emerald-700 border border-emerald-300' :
              'bg-slate-100 text-slate-600 border border-slate-200'
            }`}>
              {leg.state || 'IDLE'}
            </span>

            {isTrade && (
              <button
                onClick={() => onExitLeg(side)}
                className="px-3 py-1 text-xs font-bold text-rose-700 bg-rose-100/90 hover:bg-rose-200 border border-rose-300 rounded-xl transition-all shadow-xs"
                title={`Manually exit ${side} leg now`}
              >
                Exit {side}
              </button>
            )}
          </div>
        </div>

        {/* Pricing & Target Grid (Glass tiles) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-4 text-xs">
          <div className="bg-white/80 backdrop-blur-md p-3 rounded-2xl border border-slate-200/80 shadow-2xs">
            <span className="text-slate-500 block text-[10px] uppercase tracking-wide font-bold">Base Entry (P₀)</span>
            <span className="text-base font-mono font-black text-slate-900 mt-0.5 block">
              {leg.p0 ? `₹${leg.p0.toFixed(2)}` : '—'}
            </span>
            <span className="text-[10px] text-slate-500 block mt-0.5">L1 Reference</span>
          </div>

          <div className="bg-white/80 backdrop-blur-md p-3 rounded-2xl border border-slate-200/80 shadow-2xs">
            <span className="text-slate-500 block text-[10px] uppercase tracking-wide font-bold">Current LTP</span>
            <span className="text-base font-mono font-black text-indigo-700 mt-0.5 block">
              {leg.current_ltp ? `₹${leg.current_ltp.toFixed(2)}` : '—'}
            </span>
            <span className="text-[10px] text-slate-500 block mt-0.5">
              {leg.weighted_avg_price ? `Avg: ₹${leg.weighted_avg_price.toFixed(2)}` : 'No open lots'}
            </span>
          </div>

          <div className="bg-emerald-50/70 backdrop-blur-md p-3 rounded-2xl border border-emerald-200/80 shadow-2xs">
            <span className="text-emerald-800 block text-[10px] uppercase tracking-wide font-bold flex items-center gap-1">
              <Target className="w-3 h-3 text-emerald-600" /> Target Price
            </span>
            <span className="text-base font-mono font-black text-emerald-700 mt-0.5 block">
              {leg.dynamic_target_price ? `₹${leg.dynamic_target_price.toFixed(2)}` : '—'}
            </span>
            <span className="text-[10px] text-emerald-600 font-semibold block mt-0.5">Avg − 15.0 pts</span>
          </div>

          <div className="bg-rose-50/70 backdrop-blur-md p-3 rounded-2xl border border-rose-200/80 shadow-2xs">
            <span className="text-rose-800 block text-[10px] uppercase tracking-wide font-bold flex items-center gap-1">
              <AlertTriangle className="w-3 h-3 text-rose-600" /> Hard SL
            </span>
            <span className="text-base font-mono font-black text-rose-700 mt-0.5 block">
              {leg.sl_price ? `₹${leg.sl_price.toFixed(2)}` : '—'}
            </span>
            <span className="text-[10px] text-rose-600 font-semibold block mt-0.5">P₀ + 60.0 pts</span>
          </div>
        </div>

        {/* Position Details & Sizing Banner */}
        {isTrade && (
          <div className="grid grid-cols-3 gap-2 mt-3 text-xs bg-white/90 backdrop-blur-md p-3 rounded-2xl border border-slate-200/80 shadow-xs">
            <div>
              <span className="text-slate-500 block text-[10px] font-semibold">Open Position Size</span>
              <span className="font-mono font-black text-slate-900">
                {leg.total_lots} Lot{leg.total_lots > 1 ? 's' : ''} ({leg.total_qty} Qty)
              </span>
            </div>
            <div>
              <span className="text-slate-500 block text-[10px] font-semibold">Next Adverse Scale</span>
              <span className="font-mono font-bold text-indigo-700">
                {leg.current_level < 4 ? `L${leg.current_level + 1} @ ₹${leg.next_trigger_price}` : `SL @ ₹${leg.sl_price}`}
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

        {/* Ladder Progress Visualizer */}
        {renderLadderBars(leg)}
      </div>
    );
  };

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6 animate-in fade-in duration-200 text-slate-900">
      
      {/* 1. Header Bar & Controls (Light Glassmorphism) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 bg-white/80 backdrop-blur-xl border border-slate-200/90 p-5 rounded-3xl shadow-sm ring-1 ring-slate-900/5">
        <div className="flex items-center gap-3.5">
          <div className="p-3 bg-gradient-to-tr from-amber-500 to-indigo-600 rounded-2xl shadow-md shadow-amber-500/20 text-white">
            <Layers className="w-6 h-6" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg sm:text-xl font-black tracking-tight text-slate-900 flex items-center gap-2">
                NIFTY STRANGLE MARTINGALE LADDER
                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
                  Step 15 · Depth 4
                </span>
              </h1>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md uppercase tracking-wider ${
                isPaperMode ? 'bg-amber-100 text-amber-800 border border-amber-200' : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
              }`}>
                {isPaperMode ? 'PAPER' : 'LIVE BROKER'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5 font-medium">
              Dual-Independent ATM Weekly Options Selling with Bounded 4-Level Averaging Ladder
            </p>
          </div>
        </div>

        {/* Quick Action Buttons */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={() => setShowRulesModal(true)}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold bg-slate-100/90 hover:bg-slate-200/80 border border-slate-200 text-slate-700 rounded-xl transition-all shadow-2xs"
            title="View Official Strategy Rulebook"
          >
            <FileText className="w-4 h-4 text-amber-600" />
            <span className="hidden sm:inline">Rulebook</span>
          </button>

          <button
            onClick={() => setShowSimPanel(!showSimPanel)}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-bold border rounded-xl transition-all shadow-2xs ${
              showSimPanel 
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-md shadow-indigo-600/20' 
                : 'bg-indigo-50/80 hover:bg-indigo-100 border-indigo-200 text-indigo-700'
            }`}
            title="Interactive Testing & Simulation Controls"
          >
            <Sparkles className="w-4 h-4 text-indigo-600" />
            <span>Simulate / Test</span>
          </button>

          <button
            onClick={() => setShowConfigModal(true)}
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-bold bg-slate-100/90 hover:bg-slate-200/80 border border-slate-200 text-slate-700 rounded-xl transition-all shadow-2xs"
            title="Configure Tranches & Risk"
          >
            <Sliders className="w-4 h-4 text-slate-600" />
            <span>Settings</span>
          </button>

          <button
            onClick={handleToggleActive}
            className={`flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-extrabold uppercase tracking-wider transition-all shadow-md ${
              isActive
                ? 'bg-amber-500 hover:bg-amber-600 text-slate-950 shadow-amber-500/20 ring-2 ring-amber-400/30'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-600/20'
            }`}
          >
            {isActive ? (
              <>
                <Pause className="w-4 h-4" />
                <span>PAUSE ALGO</span>
              </>
            ) : (
              <>
                <Play className="w-4 h-4" />
                <span>ARM ALGO</span>
              </>
            )}
          </button>

          <button
            onClick={onStopAndSquareOff}
            className="flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 rounded-xl transition-all shadow-2xs"
            title="Stop algorithm and immediately square off all open legs at market"
          >
            <AlertOctagon className="w-4 h-4 text-rose-600" />
            <span>Panic Square-Off</span>
          </button>
        </div>
      </div>

      {/* Thursday Warning Filter (if today is Thursday) */}
      {isThursday && skipThursday && (
        <div className="bg-amber-50/90 backdrop-blur-md border border-amber-200 p-4 rounded-3xl flex items-start gap-3 shadow-xs">
          <Calendar className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-xs">
            <span className="font-bold text-amber-900 uppercase tracking-wider">
              No-Trade Thursday Filter Active (Rulebook Section 6)
            </span>
            <p className="text-amber-800/90 mt-0.5 leading-relaxed">
              Today is Thursday (5-DTE Mid-Cycle). Prop audits show Thursdays experience minimal theta decay and persistent directional trend drag. The system is automatically holding 100% in cash.
            </p>
          </div>
        </div>
      )}

      {/* 2. Interactive Testing & Simulation Panel (Collapsible Light Glass) */}
      {showSimPanel && (
        <div className="bg-gradient-to-r from-indigo-50/90 via-white/95 to-purple-50/90 border border-indigo-200/80 p-5 rounded-3xl shadow-lg backdrop-blur-xl animate-in slide-in-from-top-3">
          <div className="flex items-center justify-between pb-3 border-b border-indigo-200/60">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-600" />
              <h3 className="text-xs font-black uppercase tracking-wider text-indigo-900">
                Interactive Strategy Simulation & Live Verification Console
              </h3>
            </div>
            <span className="text-[11px] text-slate-500 font-medium">Safe testing of all ladder scaling and exit triggers</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-4 text-xs">
            <button
              onClick={() => onSimulationAction('deploy_0920_strangle', { ce_ltp: 145.0, pe_ltp: 152.0 })}
              className="p-3 bg-white/90 hover:bg-white border border-slate-200 rounded-2xl text-left transition-all shadow-2xs hover:shadow-xs"
            >
              <div className="flex items-center justify-between font-bold text-slate-900">
                <span>09:20 Initial Strangle</span>
                <Clock className="w-3.5 h-3.5 text-amber-600" />
              </div>
              <p className="text-[11px] text-slate-500 mt-1">Concurrently sell ATM CE & PE Level 1 base strangle</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_ce_level_up')}
              className="p-3 bg-blue-50/80 hover:bg-blue-100/80 border border-blue-200 rounded-2xl text-left transition-all shadow-2xs hover:shadow-xs"
            >
              <div className="flex items-center justify-between font-bold text-blue-900">
                <span>CE Ladder +15 Pts</span>
                <TrendingUp className="w-3.5 h-3.5 text-blue-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">Simulate CE adverse spike to trigger next ladder scale</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_ce_profit_exit')}
              className="p-3 bg-emerald-50/80 hover:bg-emerald-100/80 border border-emerald-200 rounded-2xl text-left transition-all shadow-2xs hover:shadow-xs"
            >
              <div className="flex items-center justify-between font-bold text-emerald-900">
                <span>CE Profit Exit & Re-Entry</span>
                <Target className="w-3.5 h-3.5 text-emerald-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">Simulate -15 pt decay to exit in profit & re-enter Level 1</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_ce_sl_hit')}
              className="p-3 bg-rose-50/80 hover:bg-rose-100/80 border border-rose-200 rounded-2xl text-left transition-all shadow-2xs hover:shadow-xs"
            >
              <div className="flex items-center justify-between font-bold text-rose-900">
                <span>CE Hard SL Breach</span>
                <AlertOctagon className="w-3.5 h-3.5 text-rose-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">Simulate P₀+60 surge: Immediate market exit & halt leg</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_pe_level_up')}
              className="p-3 bg-purple-50/80 hover:bg-purple-100/80 border border-purple-200 rounded-2xl text-left transition-all shadow-2xs hover:shadow-xs"
            >
              <div className="flex items-center justify-between font-bold text-purple-900">
                <span>PE Ladder +15 Pts</span>
                <TrendingUp className="w-3.5 h-3.5 text-purple-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">Simulate PE adverse spike to trigger next ladder scale</p>
            </button>

            <button
              onClick={() => onSimulationAction('simulate_pe_profit_exit')}
              className="p-3 bg-emerald-50/80 hover:bg-emerald-100/80 border border-emerald-200 rounded-2xl text-left transition-all shadow-2xs hover:shadow-xs"
            >
              <div className="flex items-center justify-between font-bold text-emerald-900">
                <span>PE Profit Exit & Re-Entry</span>
                <Target className="w-3.5 h-3.5 text-emerald-600" />
              </div>
              <p className="text-[11px] text-slate-600 mt-1">Simulate -15 pt decay to exit in profit & re-enter Level 1</p>
            </button>

            <button
              onClick={() => onSimulationAction('trigger_eod_squareoff')}
              className="p-3 bg-white/90 hover:bg-white border border-slate-200 rounded-2xl text-left transition-all shadow-2xs hover:shadow-xs"
            >
              <div className="flex items-center justify-between font-bold text-slate-900">
                <span>15:15 EOD Square-Off</span>
                <Clock className="w-3.5 h-3.5 text-rose-600" />
              </div>
              <p className="text-[11px] text-slate-500 mt-1">Simulate 15:15 IST mandatory market closure of all legs</p>
            </button>

            <button
              onClick={() => onSimulationAction('reset_session')}
              className="p-3 bg-white/90 hover:bg-white border border-slate-200 rounded-2xl text-left transition-all shadow-2xs hover:shadow-xs"
            >
              <div className="flex items-center justify-between font-bold text-slate-900">
                <span>Reset Day Session</span>
                <RotateCcw className="w-3.5 h-3.5 text-indigo-600" />
              </div>
              <p className="text-[11px] text-slate-500 mt-1">Clear history, leg state and return to idle standby</p>
            </button>
          </div>
        </div>
      )}

      {/* 3. Real-Time Telemetry & Metric Cards (Light Glass) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white/80 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Net Daily P&L</span>
          <span className={`text-xl font-black font-mono mt-1 block ${
            pnl.total >= 0 ? 'text-emerald-600' : 'text-rose-600'
          }`}>
            {pnl.total >= 0 ? '+' : ''}₹{pnl.total.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">Realized: ₹{pnl.realized.toLocaleString('en-IN')}</span>
        </div>

        <div className="bg-white/80 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Completed Cycles</span>
          <span className="text-xl font-black font-mono text-emerald-600 mt-1 block">
            {completedCycles} <span className="text-xs font-semibold text-slate-400">Wins</span>
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">+15 pt Waves captured</span>
        </div>

        <div className="bg-white/80 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Hard SL Hits</span>
          <span className={`text-xl font-black font-mono mt-1 block ${
            stopLossesHit > 0 ? 'text-rose-600' : 'text-slate-700'
          }`}>
            {stopLossesHit} <span className="text-xs font-semibold text-slate-400">SL</span>
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">Max loss containment</span>
        </div>

        <div className="bg-white/80 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Locked ATM Strike</span>
          <span className="text-xl font-black font-mono text-indigo-700 mt-1 block">
            {lockedAtm || 'Pending'}
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">
            {entrySpot ? `09:20 Spot: ${entrySpot.toFixed(1)}` : `Spot: ${currentSpot.toFixed(1)}`}
          </span>
        </div>

        <div className="bg-white/80 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Sizing Tranches</span>
          <span className="text-xl font-black font-mono text-slate-900 mt-1 block">
            {tranches}x <span className="text-xs font-semibold text-slate-400">({8 * tranches} Lots Peak)</span>
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">
            Qty: {520 * tranches} per leg
          </span>
        </div>

        <div className="bg-white/80 backdrop-blur-md p-4 rounded-3xl border border-slate-200/90 shadow-xs">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Max Drawdown</span>
          <span className="text-xl font-black font-mono text-slate-900 mt-1 block">
            ₹{pnl.max_drawdown.toLocaleString('en-IN', { minimumFractionDigits: 0 })}
          </span>
          <span className="text-[10px] text-slate-500 mt-1 block font-medium">
            Peak: ₹{pnl.peak.toLocaleString('en-IN')}
          </span>
        </div>
      </div>

      {/* 4. Dual Independence Leg Cards (CE & PE Side-by-Side) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {renderLegCard('CE')}
        {renderLegCard('PE')}
      </div>

      {/* 5. Strategy Averaging Matrix Reference Table (Light Glass) */}
      <div className="bg-white/80 backdrop-blur-xl border border-slate-200/90 rounded-3xl p-5 shadow-xs">
        <div className="flex items-center justify-between pb-3.5 border-b border-slate-200/80">
          <div className="flex items-center gap-2">
            <BarChart2 className="w-4 h-4 text-amber-600" />
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
              Martingale Ladder Scaling & Averaging Schedule (1 Tranche Base)
            </h3>
          </div>
          <span className="text-[11px] text-slate-500 font-mono font-medium">Lot Schedule: [1, 1, 2, 4] · Step 15.0 pts</span>
        </div>

        <div className="overflow-x-auto mt-3">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[10px] uppercase tracking-wider font-bold">
                <th className="py-2.5 px-3">Level</th>
                <th className="py-2.5 px-3">Trigger Price</th>
                <th className="py-2.5 px-3">Lots Added</th>
                <th className="py-2.5 px-3">Accumulated Lots</th>
                <th className="py-2.5 px-3">Total Qty</th>
                <th className="py-2.5 px-3">Dynamic Target</th>
                <th className="py-2.5 px-3">Exit Condition & Expected Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              <tr className="hover:bg-slate-50/60 transition-colors">
                <td className="py-2.5 px-3 font-bold text-slate-900">Level 1</td>
                <td className="py-2.5 px-3 text-slate-700">P₀ (09:20 Entry)</td>
                <td className="py-2.5 px-3 text-slate-700">1 Lot</td>
                <td className="py-2.5 px-3 text-slate-700">1 Lot</td>
                <td className="py-2.5 px-3 text-slate-700">65 Qty</td>
                <td className="py-2.5 px-3 text-emerald-700 font-bold">P₀ − 15.0 pts</td>
                <td className="py-2.5 px-3 text-emerald-700 font-bold">Price ≤ Target ➔ Profit (+₹975)</td>
              </tr>
              <tr className="hover:bg-slate-50/60 transition-colors">
                <td className="py-2.5 px-3 font-bold text-slate-900">Level 2</td>
                <td className="py-2.5 px-3 text-slate-700">P₀ + 15.0 pts</td>
                <td className="py-2.5 px-3 text-slate-700">+1 Lot</td>
                <td className="py-2.5 px-3 text-slate-700">2 Lots</td>
                <td className="py-2.5 px-3 text-slate-700">130 Qty</td>
                <td className="py-2.5 px-3 text-emerald-700 font-bold">AvgPrice − 15.0 pts</td>
                <td className="py-2.5 px-3 text-emerald-700 font-bold">Price ≤ Target ➔ Profit (+₹1,950)</td>
              </tr>
              <tr className="hover:bg-slate-50/60 transition-colors">
                <td className="py-2.5 px-3 font-bold text-slate-900">Level 3</td>
                <td className="py-2.5 px-3 text-slate-700">P₀ + 30.0 pts</td>
                <td className="py-2.5 px-3 text-slate-700">+2 Lots</td>
                <td className="py-2.5 px-3 text-slate-700">4 Lots</td>
                <td className="py-2.5 px-3 text-slate-700">260 Qty</td>
                <td className="py-2.5 px-3 text-emerald-700 font-bold">AvgPrice − 15.0 pts</td>
                <td className="py-2.5 px-3 text-emerald-700 font-bold">Price ≤ Target ➔ Profit (+₹3,900)</td>
              </tr>
              <tr className="hover:bg-slate-50/60 transition-colors">
                <td className="py-2.5 px-3 font-bold text-slate-900">Level 4</td>
                <td className="py-2.5 px-3 text-slate-700">P₀ + 45.0 pts</td>
                <td className="py-2.5 px-3 text-slate-700">+4 Lots</td>
                <td className="py-2.5 px-3 text-slate-700">8 Lots</td>
                <td className="py-2.5 px-3 text-slate-700">520 Qty</td>
                <td className="py-2.5 px-3 text-emerald-700 font-bold">AvgPrice − 15.0 pts</td>
                <td className="py-2.5 px-3 text-emerald-700 font-bold">Price ≤ Target ➔ Profit (+₹7,800)</td>
              </tr>
              <tr className="bg-rose-50/80 text-rose-800 font-bold">
                <td className="py-2.5 px-3">STOP LOSS</td>
                <td className="py-2.5 px-3">P₀ + 60.0 pts</td>
                <td className="py-2.5 px-3 text-rose-600">NO MORE LOTS</td>
                <td className="py-2.5 px-3">8 Lots</td>
                <td className="py-2.5 px-3">520 Qty</td>
                <td className="py-2.5 px-3 text-rose-700 uppercase">Immediate Market Exit</td>
                <td className="py-2.5 px-3 text-rose-700">Price ≥ P₀ + 60 ➔ SL (-₹14,625 / tranche)</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 6. Today's Completed Cycles & Trade Log (Light Glass) */}
      <div className="bg-white/80 backdrop-blur-xl border border-slate-200/90 rounded-3xl p-5 shadow-xs">
        <div className="flex items-center justify-between pb-3.5 border-b border-slate-200/80">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-indigo-600" />
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-900">
              Completed Martingale Cycles & Trade Audit Ledger ({tradeHistory.length})
            </h3>
          </div>
          <span className="text-[11px] text-slate-500 font-medium">Intraday 100% Cash Settlement</span>
        </div>

        {tradeHistory.length === 0 ? (
          <div className="py-8 text-center text-slate-400 text-xs font-medium">
            No closed trades yet today. Initial short strangle triggers at 09:20:00 AM.
          </div>
        ) : (
          <div className="overflow-x-auto mt-3">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="bg-slate-50 text-slate-600 border-b border-slate-200 text-[10px] uppercase tracking-wider font-bold">
                  <th className="py-2.5 px-3">Time</th>
                  <th className="py-2.5 px-3">Side</th>
                  <th className="py-2.5 px-3">Contract</th>
                  <th className="py-2.5 px-3">Depth Level</th>
                  <th className="py-2.5 px-3">Lots / Qty</th>
                  <th className="py-2.5 px-3">Exit Reason</th>
                  <th className="py-2.5 px-3 text-right">Net P&L (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {tradeHistory.map((tr, idx) => (
                  <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-2.5 px-3 text-slate-500">{tr.exit_time}</td>
                    <td className="py-2.5 px-3">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        tr.side === 'CE' ? 'bg-blue-100 text-blue-700 border border-blue-200' : 'bg-purple-100 text-purple-700 border border-purple-200'
                      }`}>
                        {tr.side}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-slate-800">{tr.symbol}</td>
                    <td className="py-2.5 px-3 text-amber-700 font-bold">Level {tr.peak_level}</td>
                    <td className="py-2.5 px-3 text-slate-600">{tr.total_lots} Lots ({tr.total_qty} Qty)</td>
                    <td className="py-2.5 px-3">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        tr.reason === 'TARGET_PROFIT' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' :
                        tr.reason === 'SL_HIT' ? 'bg-rose-100 text-rose-800 border border-rose-300' :
                        'bg-slate-100 text-slate-700'
                      }`}>
                        {tr.reason}
                      </span>
                    </td>
                    <td className={`py-2.5 px-3 text-right font-black ${
                      tr.net_pnl >= 0 ? 'text-emerald-600' : 'text-rose-600'
                    }`}>
                      {tr.net_pnl >= 0 ? '+' : ''}₹{tr.net_pnl.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 7. Settings Modal (Light Glassmorphism Theme) */}
      {showConfigModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white/95 backdrop-blur-2xl border border-slate-200/90 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-5 text-slate-900 ring-1 ring-slate-900/10">
            <div className="flex items-center justify-between pb-3.5 border-b border-slate-200/80">
              <h3 className="font-black text-base text-slate-900 flex items-center gap-2">
                <Sliders className="w-5 h-5 text-amber-500" />
                Strategy Parameters & Risk Settings
              </h3>
              <button onClick={() => setShowConfigModal(false)} className="text-slate-400 hover:text-slate-700 p-1 rounded-lg transition-colors">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-600 font-bold mb-1.5">
                  Tranche Multiplier (Schedule: [1, 1, 2, 4] × Tranches)
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {[1, 2, 3, 5].map((t) => (
                    <button
                      key={t}
                      onClick={() => setLocalTranches(t)}
                      className={`py-2.5 rounded-2xl border font-mono font-black text-xs transition-all shadow-2xs ${
                        localTranches === t
                          ? 'bg-amber-500 text-slate-950 border-amber-500 ring-2 ring-amber-400/30'
                          : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                      }`}
                    >
                      {t}x ({8 * t} Lots)
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between p-3.5 bg-slate-50/90 backdrop-blur-sm rounded-2xl border border-slate-200/80">
                <div>
                  <span className="font-bold text-slate-900 block">Single 1-Time Peak Hedge (+/- 15 Strikes)</span>
                  <span className="text-[11px] text-slate-500 font-medium">Buys max peak quantity (8 lots / 520 qty in one go); never booked/re-bought during profit cycles</span>
                </div>
                <input
                  type="checkbox"
                  checked={localUseHedge}
                  onChange={(e) => setLocalUseHedge(e.target.checked)}
                  className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
                />
              </div>

              <div className="flex items-center justify-between p-3.5 bg-slate-50/90 backdrop-blur-sm rounded-2xl border border-slate-200/80">
                <div>
                  <span className="font-bold text-slate-900 block">Skip Thursday (Rulebook Section 6)</span>
                  <span className="text-[11px] text-slate-500 font-medium">Automatic calendar filter against mid-cycle 5-DTE drift</span>
                </div>
                <input
                  type="checkbox"
                  checked={localSkipThursday}
                  onChange={(e) => setLocalSkipThursday(e.target.checked)}
                  className="w-4 h-4 accent-indigo-600 rounded cursor-pointer"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3.5 border-t border-slate-200/80">
              <button
                onClick={() => setShowConfigModal(false)}
                className="px-4 py-2 text-xs font-bold bg-slate-100 hover:bg-slate-200/80 text-slate-700 rounded-xl transition-all shadow-2xs"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveConfig}
                className="px-5 py-2 text-xs font-bold bg-amber-500 hover:bg-amber-600 text-slate-950 rounded-xl transition-all shadow-md shadow-amber-500/20"
              >
                Apply & Save Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 8. Rulebook Modal (Light Glassmorphism Theme) */}
      {showRulesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in">
          <div className="bg-white/95 backdrop-blur-2xl border border-slate-200/90 rounded-3xl p-6 max-w-2xl w-full max-h-[85vh] overflow-y-auto shadow-2xl space-y-4 text-slate-800 text-xs ring-1 ring-slate-900/10">
            <div className="flex items-center justify-between pb-3.5 border-b border-slate-200/80">
              <h3 className="font-black text-base text-slate-900 flex items-center gap-2">
                <FileText className="w-5 h-5 text-amber-500" />
                NIFTY Strangle Martingale Ladder — Official Rulebook
              </h3>
              <button onClick={() => setShowRulesModal(false)} className="text-slate-400 hover:text-slate-700 p-1 rounded-lg transition-colors">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3.5 leading-relaxed">
              <div className="bg-slate-50/90 p-4 rounded-2xl border border-slate-200/80">
                <h4 className="font-black text-amber-800 text-sm mb-1.5">1. Executive Summary & Core Pillars</h4>
                <p className="text-slate-700">The strategy deploys an ATM Short Strangle at 09:20 AM and uses a structured 4-level averaging ladder (Step = 15.0 pts) on each leg independently. Whenever market noise moves against a leg, it scales in additional lots to lower its break-even price, exiting the entire leg in profit upon a 15-point retracement.</p>
                <ul className="list-disc pl-4 mt-2.5 space-y-1 text-slate-700 font-medium">
                  <li><strong>Dual Independence:</strong> CE and PE operate as completely decoupled state machines.</li>
                  <li><strong>Bounded Martingale:</strong> Lots scale [1, 1, 2, 4], rigidly capped at Depth 4 (8 lots max).</li>
                  <li><strong>Strict Hard SL:</strong> Price reaching P₀ + 60.0 pts triggers immediate market buy of all 8 lots (-₹14,625 per tranche). Stopped out leg halts for the day.</li>
                  <li><strong>Continuous Re-entry:</strong> Profitable leg resets to Level 1 and enters fresh trade on same strike before 15:10 IST.</li>
                </ul>
              </div>

              <div className="bg-slate-50/90 p-4 rounded-2xl border border-slate-200/80">
                <h4 className="font-black text-indigo-900 text-sm mb-1.5">2. Critical Mathematical Formulas</h4>
                <div className="space-y-1 font-mono text-[11px] text-slate-800 font-semibold">
                  <p>• ATM Strike = round(NIFTY_Spot_0920 / 50.0) * 50</p>
                  <p>• Weighted Avg Price = SUM(Lots_k * Price_k) / Total_Lots</p>
                  <p>• Dynamic Target = Avg_Price − 15.0 pts</p>
                  <p>• Hard Stop Loss = P₀ + 60.0 pts</p>
                  <p>• SL Loss = (1×60 + 1×45 + 2×30 + 4×15) × 65 = 225 pts × 65 = -₹14,625</p>
                </div>
              </div>

              <div className="bg-slate-50/90 p-4 rounded-2xl border border-slate-200/80">
                <h4 className="font-black text-emerald-900 text-sm mb-1.5">3. Daily Operating Timeline (SOP)</h4>
                <ul className="list-disc pl-4 space-y-1 text-slate-700 font-medium">
                  <li><strong>09:20:00 AM:</strong> Sample spot, lock ATM strike, concurrently sell 1 lot CE & 1 lot PE.</li>
                  <li><strong>09:20 - 15:10:</strong> Continuous automated ladder scaling & profit re-entry.</li>
                  <li><strong>15:10:00 PM:</strong> Re-entry cutoff (no new Level 1 entries after this time).</li>
                  <li><strong>15:15:00 PM:</strong> Mandatory terminal square-off of all open positions at market.</li>
                </ul>
              </div>
            </div>

            <div className="text-right pt-2 border-t border-slate-200/80">
              <button
                onClick={() => setShowRulesModal(false)}
                className="px-5 py-2 text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl transition-all shadow-xs"
              >
                Close Rulebook
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
