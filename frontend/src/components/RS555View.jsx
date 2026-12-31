import React, { useState, useEffect } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  Lock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  Sliders,
  Square,
  TrendingDown,
  TrendingUp,
  X,
  XCircle,
  Zap,
} from 'lucide-react';

const fmtMoney = (v) => {
  const n = Number(v || 0);
  const abs = Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 0 });
  return `${n < 0 ? '-' : n > 0 ? '+' : ''}₹${abs}`;
};

const fmtNum = (v, d = 2) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0.00';
  return n.toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d });
};

const pnlColor = (v) => {
  const n = Number(v || 0);
  if (n > 0) return 'text-emerald-600';
  if (n < 0) return 'text-rose-600';
  return 'text-slate-600';
};

export default function RS555View({
  rs555Data,
  apiBase = '',
  onRefresh,
  showToast,
}) {
  const data = rs555Data || {};
  const cfg = data.config || {};
  const sched = data.schedule || { day: '-', instrument: 'NIFTY', step: 50, lot_size: 65 };
  const mkt = data.market || {};
  const triggers = data.triggers || {};
  const pnl = data.pnl || {};
  const activeStraddles = data.active_straddles || [];
  const activeHedges = data.active_hedges || [];
  const pending = data.pending_action || null;
  const rollHistory = data.roll_history || [];
  const closedStraddles = data.closed_straddles || [];
  const tradeLogs = data.trade_logs || [];
  const sessionHistory = data.session_history || [];
  const recentCandles = data.recent_candles || [];

  const isActive = Boolean(data.is_active);
  const isPaper = cfg.is_paper !== false;
  const autoMode = cfg.auto_mode || 'SEMI_AUTO';
  const hasPositions = activeStraddles.length > 0 || activeHedges.length > 0;
  const hardSlEnabled = cfg.kill_switch_enabled !== false;
  const hardSlAmount = cfg.kill_switch_sl_mtm ? Math.abs(Number(cfg.kill_switch_sl_mtm)) : 0;
  const autoHedgeEnabled = cfg.auto_hedge_enabled !== false;
  const hedgeDistPts = cfg.hedge_distance_pts ?? 1500;
  const state = data.state || 'IDLE';
  const emaRel = mkt.ema_relation || 'FLAT';

  const [busy, setBusy] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [historyTab, setHistoryTab] = useState('rolls'); // rolls | closed | trades | sessions | candles

  const [lotInput, setLotInput] = useState(cfg.lots_per_straddle ?? 5);
  const [form, setForm] = useState({
    lots_per_straddle: cfg.lots_per_straddle ?? 5,
    instrument_override: cfg.instrument_override ?? 'AUTO',
    ema_buffer_pts: cfg.ema_buffer_pts ?? 0,
    entry_time: cfg.entry_time ?? '09:15:20',
    bias_time: cfg.bias_time ?? '09:20:00',
    eod_exit_time: cfg.eod_exit_time ?? '15:15:00',
    max_rolls_per_day: cfg.max_rolls_per_day ?? 0,
    cooldown_seconds: cfg.cooldown_seconds ?? 0,
    roll_sequence: cfg.roll_sequence ?? 'ADD_FIRST',
    kill_switch_enabled: cfg.kill_switch_enabled !== false,
    kill_switch_sl_mtm: cfg.kill_switch_sl_mtm ? Math.abs(cfg.kill_switch_sl_mtm) : '',
    auto_hedge_enabled: cfg.auto_hedge_enabled !== false,
    hedge_distance_pts: cfg.hedge_distance_pts ?? 1500,
    expense_rate_pct: cfg.expense_rate_pct ?? 0.13935,
  });

  useEffect(() => {
    setLotInput(cfg.lots_per_straddle ?? 5);
  }, [cfg.lots_per_straddle]);

  useEffect(() => {
    if (!showSettings) {
      setForm({
        lots_per_straddle: cfg.lots_per_straddle ?? 5,
        instrument_override: cfg.instrument_override ?? 'AUTO',
        ema_buffer_pts: cfg.ema_buffer_pts ?? 0,
        entry_time: cfg.entry_time ?? '09:15:20',
        bias_time: cfg.bias_time ?? '09:20:00',
        eod_exit_time: cfg.eod_exit_time ?? '15:15:00',
        max_rolls_per_day: cfg.max_rolls_per_day ?? 0,
        cooldown_seconds: cfg.cooldown_seconds ?? 0,
        roll_sequence: cfg.roll_sequence ?? 'ADD_FIRST',
        kill_switch_enabled: cfg.kill_switch_enabled !== false,
        kill_switch_sl_mtm: cfg.kill_switch_sl_mtm ? Math.abs(cfg.kill_switch_sl_mtm) : '',
        auto_hedge_enabled: cfg.auto_hedge_enabled !== false,
        hedge_distance_pts: cfg.hedge_distance_pts ?? 1500,
        expense_rate_pct: cfg.expense_rate_pct ?? 0.13935,
      });
    }
  }, [
    showSettings,
    cfg.lots_per_straddle,
    cfg.instrument_override,
    cfg.ema_buffer_pts,
    cfg.entry_time,
    cfg.bias_time,
    cfg.eod_exit_time,
    cfg.max_rolls_per_day,
    cfg.cooldown_seconds,
    cfg.roll_sequence,
    cfg.kill_switch_enabled,
    cfg.kill_switch_sl_mtm,
    cfg.auto_hedge_enabled,
    cfg.hedge_distance_pts,
    cfg.expense_rate_pct,
  ]);

  const callApi = async (path, method = 'POST', body = null, confirmMsg = null) => {
    if (confirmMsg && !window.confirm(confirmMsg)) return null;
    setBusy(true);
    try {
      const res = await fetch(`${apiBase}${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = res.status === 404
          ? 'RS555 API not loaded yet (404) — please restart the OptAlgoFlow backend.'
          : (json.detail || json.message || `HTTP ${res.status}`);
        showToast?.(errMsg, 'error');
        return null;
      }
      if (json.success === false) {
        showToast?.(json.message || 'Action failed', 'error');
      } else if (json.message) {
        showToast?.(json.message, 'success');
      }
      if (json.status) {
        onRefresh?.(json.status);
      } else {
        onRefresh?.();
      }
      return json;
    } catch (e) {
      showToast?.(`RS555 error: ${e.message}`, 'error');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleSaveConfig = async () => {
    const payload = {
      lots_per_straddle: Number(form.lots_per_straddle) || 5,
      instrument_override: form.instrument_override,
      ema_buffer_pts: Number(form.ema_buffer_pts) || 0,
      entry_time: form.entry_time,
      bias_time: form.bias_time,
      eod_exit_time: form.eod_exit_time,
      max_rolls_per_day: Number(form.max_rolls_per_day) || 0,
      cooldown_seconds: Number(form.cooldown_seconds) || 0,
      roll_sequence: form.roll_sequence,
      kill_switch_enabled: Boolean(form.kill_switch_enabled),
      kill_switch_sl_mtm: form.kill_switch_sl_mtm === '' ? null : Number(form.kill_switch_sl_mtm),
      auto_hedge_enabled: Boolean(form.auto_hedge_enabled),
      hedge_distance_pts: Number(form.hedge_distance_pts) || 1500,
      expense_rate_pct: Number(form.expense_rate_pct) || 0,
    };
    const res = await callApi('/api/rs555/config', 'POST', payload);
    if (res?.success) setShowSettings(false);
  };

  const handleModeSwitch = (field, value) => {
    if (field === 'is_paper' && value === false) {
      if (!window.confirm('Switch RS555 to LIVE XTS orders? Real orders will be placed when you approve (or automatically in FULL AUTO).')) return;
    }
    if (field === 'auto_mode' && value === 'FULL_AUTO') {
      if (!window.confirm('Switch RS555 to FULL AUTO? Signals will execute without clicking Approve.')) return;
    }
    callApi('/api/rs555/config', 'POST', { [field]: value });
  };

  const handleQuickLotChange = (nextVal) => {
    const n = Math.max(1, Math.min(100, Math.round(Number(nextVal) || 1)));
    setLotInput(n);
    callApi('/api/rs555/config', 'POST', { lots_per_straddle: n });
  };

  const stateBadgeStyle = {
    IDLE: 'bg-slate-100 text-slate-600 border-slate-200',
    WAITING_ENTRY: 'bg-amber-50 text-amber-700 border-amber-200',
    OPENING_BASKET_ACTIVE: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    ACTIVE_BULLISH: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    ACTIVE_BEARISH: 'bg-rose-50 text-rose-700 border-rose-200',
    EOD_SQUARED_OFF: 'bg-slate-200 text-slate-700 border-slate-300',
  }[state] || 'bg-slate-100 text-slate-600 border-slate-200';

  return (
    <div className="space-y-4 pb-8">
      {/* Top Control Header */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-teal-600 to-cyan-600 text-white flex items-center justify-center shadow-sm font-black text-xs">
                RS5
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-black text-slate-900 tracking-tight">RS555</h2>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-900 text-white">
                    {sched.instrument} · Step {sched.step}
                  </span>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${stateBadgeStyle}`}>
                    {state.replace(/_/g, ' ')}
                  </span>
                  {isActive && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-black text-emerald-600">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                      RUNNING
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 font-medium">
                  Rolling Straddle 5-5-5 · {sched.day} · 1m 50 EMA Candle Close · EOD {cfg.eod_exit_time || '15:15:00'}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* PAPER / LIVE toggle */}
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                disabled={busy || hasPositions}
                onClick={() => handleModeSwitch('is_paper', true)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-all ${
                  isPaper ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-500 hover:text-slate-800'
                } disabled:opacity-50`}
              >
                PAPER
              </button>
              <button
                type="button"
                disabled={busy || hasPositions}
                onClick={() => handleModeSwitch('is_paper', false)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-all ${
                  !isPaper ? 'bg-rose-600 text-white shadow-xs' : 'text-slate-500 hover:text-slate-800'
                } disabled:opacity-50`}
              >
                LIVE
              </button>
            </div>

            {/* SEMI-AUTO / FULL-AUTO toggle */}
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleModeSwitch('auto_mode', 'SEMI_AUTO')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-all ${
                  autoMode === 'SEMI_AUTO' ? 'bg-amber-500 text-slate-950 shadow-xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                SEMI-AUTO
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleModeSwitch('auto_mode', 'FULL_AUTO')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-all ${
                  autoMode === 'FULL_AUTO' ? 'bg-emerald-600 text-white shadow-xs' : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                FULL AUTO
              </button>
            </div>

            {/* Quick Lots / Straddle control (default 5) */}
            <div
              className={`inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 px-1.5 py-0.5 ${hasPositions ? 'opacity-60' : ''}`}
              title={hasPositions ? 'Close open positions to change lots per straddle' : 'Lots per straddle (default 5)'}
            >
              <span className="text-[10px] font-black uppercase text-slate-500 pl-1">Lots</span>
              <button
                type="button"
                disabled={busy || hasPositions || (cfg.lots_per_straddle ?? 5) <= 1}
                onClick={() => handleQuickLotChange((cfg.lots_per_straddle ?? 5) - 1)}
                className="w-5 h-5 rounded-md bg-white border border-slate-200 text-slate-700 font-black text-xs leading-none hover:bg-slate-100 disabled:opacity-40"
              >
                −
              </button>
              <input
                type="number"
                min="1"
                max="100"
                disabled={busy || hasPositions}
                value={lotInput}
                onChange={(e) => setLotInput(e.target.value)}
                onBlur={() => {
                  const n = Math.max(1, Math.min(100, Math.round(Number(lotInput) || 5)));
                  if (n !== (cfg.lots_per_straddle ?? 5)) {
                    handleQuickLotChange(n);
                  } else {
                    setLotInput(n);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                className="w-10 text-center bg-transparent text-xs font-black text-slate-900 focus:outline-none disabled:cursor-not-allowed"
              />
              <button
                type="button"
                disabled={busy || hasPositions || (cfg.lots_per_straddle ?? 5) >= 100}
                onClick={() => handleQuickLotChange((cfg.lots_per_straddle ?? 5) + 1)}
                className="w-5 h-5 rounded-md bg-white border border-slate-200 text-slate-700 font-black text-xs leading-none hover:bg-slate-100 disabled:opacity-40"
              >
                +
              </button>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() => callApi('/api/rs555/config', 'POST', { kill_switch_enabled: !hardSlEnabled })}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-xs font-black transition-all disabled:opacity-50 ${
                hardSlEnabled && hardSlAmount > 0
                  ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100'
                  : 'border-slate-300 bg-slate-100 text-slate-500 hover:bg-slate-200'
              }`}
              title={hardSlEnabled
                ? (hardSlAmount > 0 ? `Hard SL is ON (-₹${hardSlAmount.toLocaleString('en-IN')}). Click to turn OFF.` : 'Hard SL is ON (set ₹ amount in Settings). Click to turn OFF.')
                : 'Hard SL is OFF. Click to turn ON.'}
            >
              <Shield className="w-3.5 h-3.5" />
              {hardSlEnabled
                ? (hardSlAmount > 0 ? `Hard SL: ON (-₹${Math.round(hardSlAmount / 1000)}k)` : 'Hard SL: ON (No ₹)')
                : 'Hard SL: OFF'}
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => callApi('/api/rs555/sync-ema', 'POST')}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-bold hover:bg-slate-50"
              title="Re-sync 1-min candles & 50 EMA from FYERS"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              EMA
            </button>

            <button
              type="button"
              onClick={() => setShowRules(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-bold hover:bg-slate-50"
            >
              <BookOpen className="w-3.5 h-3.5" />
              Rules
            </button>

            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-xs font-bold ${
                showSettings ? 'border-indigo-400 bg-indigo-50 text-indigo-700' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              Settings
            </button>

            {!isActive ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => callApi('/api/rs555/start', 'POST')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-xs disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" />
                Start RS555
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => callApi('/api/rs555/stop', 'POST')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-black shadow-xs disabled:opacity-50"
              >
                <Pause className="w-3.5 h-3.5" />
                Pause
              </button>
            )}

            {hasPositions && (
              <button
                type="button"
                disabled={busy}
                onClick={() => callApi('/api/rs555/square-off', 'POST', null, 'Square off ALL open RS555 straddles now?')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-xs disabled:opacity-50"
              >
                <Square className="w-3.5 h-3.5" />
                Exit All
              </button>
            )}

            {!hasPositions && (
              <button
                type="button"
                disabled={busy}
                onClick={() => callApi('/api/rs555/reset-day', 'POST', null, 'Reset RS555 day state (archives current session logs)?')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-600 text-xs font-bold hover:bg-slate-50"
                title="Reset day"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Status Message Line */}
        {data.last_status_message && (
          <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
            <span className="flex items-center gap-1.5 font-medium">
              <Activity className="w-3.5 h-3.5 text-teal-600" />
              {data.last_status_message}
            </span>
            <span className="text-[11px] font-bold text-slate-400">
              Lot size: {sched.lot_size} · Per straddle: {cfg.lots_per_straddle || 5}L · Target basket: {(cfg.lots_per_straddle || 5) * 4}L
            </span>
          </div>
        )}
      </div>

      {/* Semi-Auto Pending Action Approval Banner */}
      {pending && (
        <div className="rounded-2xl border-2 border-amber-400 bg-gradient-to-r from-amber-50 via-yellow-50 to-orange-50 shadow-md p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Zap className="w-5 h-5 text-amber-600 animate-pulse" />
                <span className="text-xs font-black uppercase tracking-wider text-amber-800">
                  SEMI-AUTO APPROVAL REQUIRED · {pending.type}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-white border border-amber-300 text-amber-800">
                  {pending.time}
                </span>
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${isPaper ? 'bg-blue-600 text-white' : 'bg-rose-600 text-white'}`}>
                  {isPaper ? 'PAPER' : 'LIVE XTS'}
                </span>
              </div>
              <div className="text-sm font-black text-slate-900">{pending.summary}</div>
              <div className="text-xs text-slate-600 font-medium">
                Spot: <b>{fmtNum(pending.spot)}</b> · 1m 50 EMA: <b>{fmtNum(pending.ema_50)}</b>
                {pending.anchor_after !== undefined && (
                  <> · New Anchor: <b>{fmtNum(pending.anchor_after, 0)}</b></>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => callApi('/api/rs555/skip', 'POST')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-black"
              >
                <XCircle className="w-4 h-4" />
                Skip
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => callApi('/api/rs555/approve', 'POST')}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm"
              >
                <CheckCircle2 className="w-4 h-4" />
                Approve &amp; Execute
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Settings Drawer */}
      {showSettings && (
        <div className="bg-white rounded-2xl border border-indigo-200 shadow-sm p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-black text-slate-900 flex items-center gap-1.5">
              <Sliders className="w-4 h-4 text-indigo-600" />
              RS555 Configuration
            </h3>
            <button type="button" onClick={() => setShowSettings(false)} className="text-slate-400 hover:text-slate-700">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 text-xs">
            <label className="space-y-1">
              <span className="font-bold text-slate-500">Lots / Straddle</span>
              <input type="number" min="1" value={form.lots_per_straddle} onChange={(e) => setForm({ ...form, lots_per_straddle: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-500">Index</span>
              <select value={form.instrument_override} disabled={hasPositions} onChange={(e) => setForm({ ...form, instrument_override: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold disabled:bg-slate-100">
                <option value="AUTO">AUTO (Day Rule)</option>
                <option value="NIFTY">NIFTY (50 pt)</option>
                <option value="SENSEX">SENSEX (100 pt)</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-500">Entry Time</span>
              <input type="text" value={form.entry_time} onChange={(e) => setForm({ ...form, entry_time: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold" placeholder="09:15:20" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-500">Bias Add Time</span>
              <input type="text" value={form.bias_time} onChange={(e) => setForm({ ...form, bias_time: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold" placeholder="09:20:00" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-500">EOD Exit Time</span>
              <input type="text" value={form.eod_exit_time} onChange={(e) => setForm({ ...form, eod_exit_time: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold" placeholder="15:15:00" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-500">EMA Buffer (pts)</span>
              <input type="number" step="0.5" min="0" value={form.ema_buffer_pts} onChange={(e) => setForm({ ...form, ema_buffer_pts: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold" />
            </label>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-500">Max Rolls / Day</span>
                <button
                  type="button"
                  onClick={() => setForm({ ...form, max_rolls_per_day: String(form.max_rolls_per_day) === '0' ? 8 : 0 })}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-black border transition-colors ${
                    String(form.max_rolls_per_day) === '0'
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 text-slate-500 border-slate-300 hover:bg-slate-100'
                  }`}
                  title="Toggle Unlimited Rolls (0 = ∞)"
                >
                  ∞ Unlimited
                </button>
              </div>
              {String(form.max_rolls_per_day) === '0' ? (
                <div className="w-full rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 font-bold text-indigo-700">
                  ∞ Unlimited (0)
                </div>
              ) : (
                <input type="number" min="0" value={form.max_rolls_per_day} onChange={(e) => setForm({ ...form, max_rolls_per_day: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold" placeholder="0 = Unlimited" />
              )}
            </div>
            <label className="space-y-1">
              <span className="font-bold text-slate-500">Cooldown (sec)</span>
              <input type="number" min="0" value={form.cooldown_seconds} onChange={(e) => setForm({ ...form, cooldown_seconds: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold" />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-500">Roll Sequence</span>
              <select value={form.roll_sequence} onChange={(e) => setForm({ ...form, roll_sequence: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold">
                <option value="ADD_FIRST">Sell New → Book Old (25L peak)</option>
                <option value="BOOK_ITM_FIRST">Close ITM → Sell New → Close OTM</option>
              </select>
            </label>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-500">Hard SL / Kill-Switch (₹)</span>
                <button
                  type="button"
                  onClick={() => setForm({ ...form, kill_switch_enabled: !form.kill_switch_enabled })}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-black border ${
                    form.kill_switch_enabled
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-slate-100 text-slate-500 border-slate-300'
                  }`}
                >
                  {form.kill_switch_enabled ? 'ON' : 'OFF'}
                </button>
              </div>
              <input type="number" min="0" placeholder="e.g. 60000" value={form.kill_switch_sl_mtm} onChange={(e) => setForm({ ...form, kill_switch_sl_mtm: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold" />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-500">EOD Hedge Dist (pts)</span>
                <span className={`px-1.5 py-0.5 rounded text-[10px] font-black border ${
                  form.auto_hedge_enabled ? 'bg-teal-600 text-white border-teal-600' : 'bg-slate-100 text-slate-500 border-slate-300'
                }`}>
                  {form.auto_hedge_enabled ? 'AUTO ON' : 'OFF'}
                </span>
              </div>
              <input type="number" min="100" step="100" value={form.hedge_distance_pts} onChange={(e) => setForm({ ...form, hedge_distance_pts: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold" />
            </div>
            <label className="space-y-1">
              <span className="font-bold text-slate-500">Expense Rate (%)</span>
              <input type="number" step="0.001" min="0" value={form.expense_rate_pct} onChange={(e) => setForm({ ...form, expense_rate_pct: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-bold" />
            </label>
            <div className="flex items-end">
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveConfig}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black"
              >
                <Save className="w-3.5 h-3.5" />
                Save Config
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Decision Strip (4 KPI Cards) */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
        {/* Card 1: Spot & 1m 50 EMA */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm p-4 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-black uppercase tracking-wider text-slate-400">
            <span>{sched.instrument} Spot &amp; 1m 50 EMA</span>
            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[9px]">
              {mkt.ema_source || 'NONE'} · {mkt.candle_count || 0} bars
            </span>
          </div>
          <div className="flex items-baseline justify-between">
            <div>
              <div className="text-xl font-black text-slate-900">{fmtNum(mkt.spot)}</div>
              <div className="text-[11px] font-bold text-slate-500">
                1m 50 EMA: <span className="text-indigo-700">{fmtNum(mkt.ema_50)}</span>
              </div>
            </div>
            <div className={`text-right text-xs font-black ${mkt.ema_dist > 0 ? 'text-emerald-600' : mkt.ema_dist < 0 ? 'text-rose-600' : 'text-slate-500'}`}>
              <div>{mkt.ema_dist > 0 ? '+' : ''}{fmtNum(mkt.ema_dist)} pts</div>
              <div className="text-[10px] font-bold text-slate-400">
                {mkt.last_closed_candle ? `Last 1m ${mkt.last_closed_candle.time}: ${fmtNum(mkt.last_closed_candle.close)}` : 'No closed bar'}
              </div>
            </div>
          </div>
        </div>

        {/* Card 2: Bias & Lock */}
        <div className={`rounded-2xl border shadow-sm p-4 space-y-2 ${
          emaRel === 'ABOVE'
            ? 'bg-emerald-50/70 border-emerald-200'
            : emaRel === 'BELOW'
              ? 'bg-rose-50/70 border-rose-200'
              : 'bg-white border-slate-200/90'
        }`}>
          <div className="flex items-center justify-between text-[11px] font-black uppercase tracking-wider text-slate-500">
            <span>EMA Filter &amp; Anchor</span>
            <Lock className="w-3.5 h-3.5" />
          </div>
          <div className="flex items-center gap-2">
            {emaRel === 'ABOVE' ? (
              <TrendingUp className="w-5 h-5 text-emerald-600" />
            ) : emaRel === 'BELOW' ? (
              <TrendingDown className="w-5 h-5 text-rose-600" />
            ) : (
              <Activity className="w-5 h-5 text-slate-500" />
            )}
            <div>
              <div className={`text-sm font-black ${emaRel === 'ABOVE' ? 'text-emerald-800' : emaRel === 'BELOW' ? 'text-rose-800' : 'text-slate-700'}`}>
                {emaRel === 'ABOVE' ? 'BULLISH (No Roll Down)' : emaRel === 'BELOW' ? 'BEARISH (No Roll Up)' : 'FLAT / NEUTRAL'}
              </div>
              <div className="text-[11px] font-bold text-slate-600">
                Anchor: <b>{data.anchor_spot ? fmtNum(data.anchor_spot, 0) : '—'}</b> · Initial ATM: <b>{data.initial_atm || '—'}</b>
              </div>
            </div>
          </div>
        </div>

        {/* Card 3: Next Triggers (Option 3) */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm p-4 space-y-2">
          <div className="text-[11px] font-black uppercase tracking-wider text-slate-400">Next Triggers (1m Close)</div>
          <div className="space-y-1.5 text-xs">
            <div className={`flex items-center justify-between px-2 py-1 rounded-lg border ${
              triggers.up_allowed ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-slate-100 bg-slate-50 text-slate-400'
            }`}>
              <span className="font-black inline-flex items-center gap-1">
                <ArrowUpCircle className="w-3.5 h-3.5" />
                UP ≥ {triggers.next_up_level ? fmtNum(triggers.next_up_level, 0) : '—'}
              </span>
              <span className="font-bold text-[11px]">
                {triggers.next_up_add ? `+${triggers.next_up_add} / -${triggers.next_up_book}` : '—'}
              </span>
            </div>
            <div className={`flex items-center justify-between px-2 py-1 rounded-lg border ${
              triggers.down_allowed ? 'border-rose-200 bg-rose-50 text-rose-900' : 'border-slate-100 bg-slate-50 text-slate-400'
            }`}>
              <span className="font-black inline-flex items-center gap-1">
                <ArrowDownCircle className="w-3.5 h-3.5" />
                DN ≤ {triggers.next_down_level ? fmtNum(triggers.next_down_level, 0) : '—'}
              </span>
              <span className="font-bold text-[11px]">
                {triggers.next_down_add ? `+${triggers.next_down_add} / -${triggers.next_down_book}` : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Card 4: Net MTM & Rolls */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm p-4 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-black uppercase tracking-wider text-slate-400">
            <span>Net Day P&amp;L</span>
            <span>Rolls: <b className="text-slate-700">{data.rolls_today || 0}/{cfg.max_rolls_per_day || '∞'}</b></span>
          </div>
          <div className={`text-2xl font-black ${pnlColor(pnl.net_after_expenses)}`}>
            {fmtMoney(pnl.net_after_expenses)}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-bold text-slate-500">
            <span>Real: <span className={pnlColor(pnl.realized_pnl)}>{fmtMoney(pnl.realized_pnl)}</span></span>
            <span>Open: <span className={pnlColor(pnl.unrealized_pnl)}>{fmtMoney(pnl.unrealized_pnl)}</span></span>
            <span>Exp: <span className="text-slate-700">₹{Math.round(pnl.total_expenses || 0).toLocaleString('en-IN')}</span></span>
          </div>
        </div>
      </div>

      {/* Active Straddle Ladder */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-teal-600" />
            <h3 className="text-sm font-black text-slate-900">Active Straddle Ladder</h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-teal-50 text-teal-700 border border-teal-200">
                  {activeStraddles.length} Strikes · {data.open_lots || 0} Lots
                </span>
                {autoHedgeEnabled && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-indigo-50 text-indigo-700 border border-indigo-200">
                    Hedges: ±{hedgeDistPts}pt ({data.hedge_lots || 0}L open · EOD)
                  </span>
                )}
          </div>
          {hasPositions && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => callApi('/api/rs555/manual-roll', 'POST', { direction: 'UP' }, 'Manually roll UP (+1 higher strike, book lowest)?')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-black"
              >
                <ArrowUpCircle className="w-3.5 h-3.5" />
                Manual Roll UP
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => callApi('/api/rs555/manual-roll', 'POST', { direction: 'DOWN' }, 'Manually roll DOWN (+1 lower strike, book highest)?')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-800 text-[11px] font-black"
              >
                <ArrowDownCircle className="w-3.5 h-3.5" />
                Manual Roll DOWN
              </button>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-[10px] font-black uppercase tracking-wider text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-2.5 text-left">Strike</th>
                <th className="px-3 py-2.5 text-right">Dist</th>
                <th className="px-3 py-2.5 text-right">Lots</th>
                <th className="px-3 py-2.5 text-right">CE (Entry → LTP)</th>
                <th className="px-3 py-2.5 text-right">PE (Entry → LTP)</th>
                <th className="px-3 py-2.5 text-right">Combined</th>
                <th className="px-3 py-2.5 text-right">CE P&amp;L</th>
                <th className="px-3 py-2.5 text-right">PE P&amp;L</th>
                <th className="px-3 py-2.5 text-right">Total P&amp;L</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {activeStraddles.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-slate-400 font-medium">
                    No open RS555 straddles right now. Arm the strategy with <b>Start RS555</b> — it will trigger opening basket at <b>{cfg.entry_time || '09:15:20'}</b>.
                  </td>
                </tr>
              ) : (
                activeStraddles.map((row) => (
                  <tr key={row.strike} className={row.is_next_to_book ? 'bg-amber-50/60' : 'hover:bg-slate-50/80'}>
                    <td className="px-4 py-2.5 font-black text-slate-900">
                      <div className="flex items-center gap-2">
                        <span>{row.strike}</span>
                        {row.is_next_to_book && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-200 text-amber-900 text-[9px] font-black">
                            NEXT BOOK
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] font-medium text-slate-400">{row.entry_reason} · {row.entry_time}</div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-bold text-slate-500">
                      {row.distance_from_spot > 0 ? `+${row.distance_from_spot}` : row.distance_from_spot}
                    </td>
                    <td className="px-3 py-2.5 text-right font-black text-slate-700">{row.lots}L</td>
                    <td className="px-3 py-2.5 text-right font-medium text-slate-700">
                      {fmtNum(row.ce_entry)} → <b>{fmtNum(row.ce_ltp)}</b>
                    </td>
                    <td className="px-3 py-2.5 text-right font-medium text-slate-700">
                      {fmtNum(row.pe_entry)} → <b>{fmtNum(row.pe_ltp)}</b>
                    </td>
                    <td className="px-3 py-2.5 text-right font-bold text-slate-800">
                      {fmtNum(row.entry_combined)} → {fmtNum(row.current_combined)}
                    </td>
                    <td className={`px-3 py-2.5 text-right font-bold ${pnlColor(row.ce_pnl)}`}>{fmtMoney(row.ce_pnl)}</td>
                    <td className={`px-3 py-2.5 text-right font-bold ${pnlColor(row.pe_pnl)}`}>{fmtMoney(row.pe_pnl)}</td>
                    <td className={`px-3 py-2.5 text-right font-black ${pnlColor(row.total_pnl)}`}>{fmtMoney(row.total_pnl)}</td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => callApi('/api/rs555/book-strike', 'POST', { strike: row.strike }, `Book ${row.strike} straddle (${row.lots}L)?`)}
                        className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-rose-50 hover:border-rose-300 hover:text-rose-700 text-[10px] font-black"
                      >
                        Book
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Auto-Bought Far OTM Margin Hedges (Hold Till EOD) */}
        {activeHedges.length > 0 && (
          <div className="border-t border-indigo-100 bg-indigo-50/40 px-4 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 font-black text-indigo-900">
                <Shield className="w-3.5 h-3.5 text-indigo-600" />
                <span>EOD Margin Hedges (±{hedgeDistPts} pts · Hold Till {cfg.eod_exit_time || '15:15:00'})</span>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {activeHedges.map((h) => (
                  <span key={h.opt_type} className="inline-flex items-center gap-1.5 rounded-lg bg-white border border-indigo-200 px-2.5 py-1 font-bold text-slate-700">
                    <span className="text-indigo-700 font-black">{h.strike} {h.opt_type}</span>
                    <span className="text-slate-400">({h.lots}L BUY)</span>
                    <span>{fmtNum(h.entry_price)} → <b>{fmtNum(h.ltp)}</b></span>
                    <span className={`font-black ${pnlColor(h.pnl)}`}>{fmtMoney(h.pnl)}</span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* History & Diagnostics Tabs */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1">
            {[
              { id: 'rolls', label: `Roll History (${rollHistory.length})` },
              { id: 'closed', label: `Closed Straddles (${closedStraddles.length})` },
              { id: 'trades', label: `Trade Logs (${tradeLogs.length})` },
              { id: 'sessions', label: `Sessions (${sessionHistory.length})` },
              { id: 'candles', label: `1m Candles (${recentCandles.length})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setHistoryTab(t.id)}
                className={`px-3 py-1 rounded-lg text-[11px] font-black transition-all ${
                  historyTab === t.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <a
            href={`${apiBase}/api/rs555/export-csv`}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-bold"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </a>
        </div>

        <div className="overflow-x-auto max-h-72">
          {historyTab === 'rolls' && (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-[10px] font-black uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2 text-left">Time</th>
                  <th className="px-3 py-2 text-left">Action</th>
                  <th className="px-3 py-2 text-right">Added</th>
                  <th className="px-3 py-2 text-right">Booked</th>
                  <th className="px-3 py-2 text-right">Spot / EMA</th>
                  <th className="px-3 py-2 text-right">New Anchor</th>
                  <th className="px-3 py-2 text-right">Booked P&amp;L</th>
                  <th className="px-4 py-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rollHistory.length === 0 ? (
                  <tr><td colSpan={8} className="px-4 py-6 text-center text-slate-400">No rolls yet today.</td></tr>
                ) : rollHistory.map((r, i) => (
                  <tr key={i} className="hover:bg-slate-50">
                    <td className="px-4 py-2 font-bold text-slate-700">{r.time}</td>
                    <td className="px-3 py-2 font-black text-slate-900">{r.type}</td>
                    <td className="px-3 py-2 text-right font-bold text-emerald-700">{r.added_strike || '—'}</td>
                    <td className="px-3 py-2 text-right font-bold text-rose-700">{r.booked_strike || '—'}</td>
                    <td className="px-3 py-2 text-right text-slate-600">{fmtNum(r.spot)} / {fmtNum(r.ema_50)}</td>
                    <td className="px-3 py-2 text-right font-bold text-slate-700">{r.anchor_after ? fmtNum(r.anchor_after, 0) : '—'}</td>
                    <td className={`px-3 py-2 text-right font-black ${pnlColor(r.booked_pnl)}`}>{fmtMoney(r.booked_pnl)}</td>
                    <td className="px-4 py-2 text-right">
                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-black ${r.status === 'SKIPPED' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>
                        {r.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {historyTab === 'closed' && (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-[10px] font-black uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2 text-left">Strike</th>
                  <th className="px-3 py-2 text-left">Entry → Exit</th>
                  <th className="px-3 py-2 text-right">Combined</th>
                  <th className="px-3 py-2 text-left">Reason</th>
                  <th className="px-4 py-2 text-right">Booked P&amp;L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {closedStraddles.length === 0 ? (
                  <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">No closed straddles yet.</td></tr>
                ) : closedStraddles.map((c, i) => (
                  <tr key={i} className="hover:bg-slate-50">
                    <td className="px-4 py-2 font-black text-slate-900">{c.strike} ({c.lots}L)</td>
                    <td className="px-3 py-2 text-slate-600">{c.entry_time} → {c.exit_time}</td>
                    <td className="px-3 py-2 text-right font-bold">{fmtNum(c.entry_combined)} → {fmtNum(c.exit_combined)}</td>
                    <td className="px-3 py-2 text-slate-600">{c.exit_reason}</td>
                    <td className={`px-4 py-2 text-right font-black ${pnlColor(c.booked_pnl)}`}>{fmtMoney(c.booked_pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {historyTab === 'trades' && (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-[10px] font-black uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2 text-left">Time</th>
                  <th className="px-3 py-2 text-left">Side / Symbol</th>
                  <th className="px-3 py-2 text-right">Lots</th>
                  <th className="px-3 py-2 text-right">Price</th>
                  <th className="px-3 py-2 text-right">Exp</th>
                  <th className="px-4 py-2 text-right">Net P&amp;L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tradeLogs.length === 0 ? (
                  <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No trades recorded today.</td></tr>
                ) : tradeLogs.map((t) => (
                  <tr key={t.trade_id} className="hover:bg-slate-50">
                    <td className="px-4 py-2 text-slate-600 font-bold">{t.time}</td>
                    <td className="px-3 py-2">
                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-black mr-1.5 ${t.side === 'SELL' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'}`}>
                        {t.side}
                      </span>
                      <span className="font-bold text-slate-800">{t.strike} {t.opt_type}</span>
                      <span className="text-[10px] text-slate-400 ml-1">{t.action_type}</span>
                    </td>
                    <td className="px-3 py-2 text-right font-bold">{t.lots}L ({t.qty})</td>
                    <td className="px-3 py-2 text-right font-bold">₹{fmtNum(t.price)}</td>
                    <td className="px-3 py-2 text-right text-slate-500">₹{fmtNum(t.expense)}</td>
                    <td className={`px-4 py-2 text-right font-black ${pnlColor(t.net_pnl)}`}>{fmtMoney(t.net_pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {historyTab === 'sessions' && (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-[10px] font-black uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2 text-left">Date</th>
                  <th className="px-3 py-2 text-left">Index</th>
                  <th className="px-3 py-2 text-right">Rolls</th>
                  <th className="px-3 py-2 text-right">Gross P&amp;L</th>
                  <th className="px-3 py-2 text-right">Expenses</th>
                  <th className="px-4 py-2 text-right">Net P&amp;L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sessionHistory.length === 0 ? (
                  <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">No archived sessions yet.</td></tr>
                ) : sessionHistory.map((s, i) => (
                  <tr key={i} className="hover:bg-slate-50">
                    <td className="px-4 py-2 font-bold">{s.date}</td>
                    <td className="px-3 py-2">{s.instrument} ({s.is_paper ? 'PAPER' : 'LIVE'})</td>
                    <td className="px-3 py-2 text-right">{s.rolls}</td>
                    <td className={`px-3 py-2 text-right font-bold ${pnlColor(s.gross_pnl)}`}>{fmtMoney(s.gross_pnl)}</td>
                    <td className="px-3 py-2 text-right text-slate-500">₹{Math.round(s.expenses || 0).toLocaleString('en-IN')}</td>
                    <td className={`px-4 py-2 text-right font-black ${pnlColor(s.net_pnl)}`}>{fmtMoney(s.net_pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {historyTab === 'candles' && (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-[10px] font-black uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2 text-left">Time</th>
                  <th className="px-3 py-2 text-right">Open</th>
                  <th className="px-3 py-2 text-right">High</th>
                  <th className="px-3 py-2 text-right">Low</th>
                  <th className="px-3 py-2 text-right">Close</th>
                  <th className="px-3 py-2 text-right">1m 50 EMA</th>
                  <th className="px-4 py-2 text-right">Position</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recentCandles.length === 0 ? (
                  <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">No 1m candles loaded yet. Connect FYERS or click EMA sync.</td></tr>
                ) : [...recentCandles].reverse().map((c, i) => {
                  const above = c.ema_50 ? c.close > c.ema_50 : false;
                  return (
                    <tr key={i} className="hover:bg-slate-50">
                      <td className="px-4 py-1.5 font-bold text-slate-700">{c.date} {c.time}</td>
                      <td className="px-3 py-1.5 text-right">{fmtNum(c.open)}</td>
                      <td className="px-3 py-1.5 text-right">{fmtNum(c.high)}</td>
                      <td className="px-3 py-1.5 text-right">{fmtNum(c.low)}</td>
                      <td className="px-3 py-1.5 text-right font-black">{fmtNum(c.close)}</td>
                      <td className="px-3 py-1.5 text-right font-bold text-indigo-700">{fmtNum(c.ema_50)}</td>
                      <td className={`px-4 py-1.5 text-right text-[10px] font-black ${above ? 'text-emerald-600' : 'text-rose-600'}`}>
                        {above ? 'ABOVE' : 'BELOW'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Rules Modal */}
      {showRules && (
        <div className="fixed inset-0 z-[9999] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4" onClick={() => setShowRules(false)}>
          <div className="bg-white rounded-2xl max-w-xl w-full shadow-2xl border border-slate-200 p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-slate-900">RS555 — Strategy Rules</h3>
              <button type="button" onClick={() => setShowRules(false)} className="text-slate-400 hover:text-slate-700"><X className="w-5 h-5" /></button>
            </div>
            <div className="space-y-2 text-xs text-slate-700 leading-relaxed">
              <p><b>1. Schedule:</b> Mon/Tue/Fri → <b>NIFTY</b> (50-pt step) | Wed/Thu → <b>SENSEX</b> (100-pt step).</p>
              <p><b>2. Opening Entry (09:15:20):</b> Auto-buys <b>±{hedgeDistPts}-pt far OTM CE &amp; PE hedges</b> (<code>4× lots</code> each, no prompt, held untouched till EOD for margin relief), then sells 3 straddles: <code>ATM - step</code>, <code>ATM</code>, <code>ATM + step</code>.</p>
              <p><b>3. Bias Add (09:20:00):</b> Compare latest 1m close vs <b>1-min 50 EMA</b>. If above → sell <code>ATM + 2×step</code> (Bullish). If below → sell <code>ATM - 2×step</code> (Bearish). Total = <b>4 straddles</b>. Anchor updates to the <b>True Center Midpoint</b> (mean of active strikes).</p>
              <p><b>4. Rolling Rule (Option 3 — 1-min Candle Close, ∞ Unlimited Rolls default):</b><br />
                • Always uses <code>anchor = mean(active strikes)</code> (symmetric midpoint).<br />
                • <b>Roll UP</b> only when <i>close &gt; 1m 50 EMA</i> <b>AND</b> <i>close ≥ anchor + step</i> → sell next higher straddle, book lowest straddle.<br />
                • <b>Roll DOWN</b> only when <i>close &lt; 1m 50 EMA</i> <b>AND</b> <i>close ≤ anchor - step</i> → sell next lower straddle, book highest straddle.<br />
                • Never roll down above EMA; never roll up below EMA.</p>
              <p><b>5. Mode:</b> <b>SEMI-AUTO</b> shows Approve/Skip popup + Telegram alert before executing. Switch to FULL AUTO only after verifying.</p>
              <p><b>6. Exit:</b> Automatic EOD square-off at <b>15:15:00</b> (plus optional kill-switch MTM SL in Settings).</p>
            </div>
            <div className="pt-2 flex items-center gap-2 text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              Keep 25-lot margin buffer when using &ldquo;Sell New → Book Old&rdquo; roll sequence.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
