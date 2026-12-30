import React, { useState, useEffect, useCallback } from 'react';
import {
  Compass,
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  Activity,
  RefreshCw,
  Bell,
  BellOff,
  Clock,
  Sliders,
  Wind,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Send,
  CheckCircle2,
  XCircle,
  Zap,
  Eye,
  ListFilter,
  History,
} from 'lucide-react';

function scoreTheme(score) {
  if (score >= 55) {
    return {
      text: 'text-emerald-700',
      darkBg: 'from-emerald-700 to-emerald-900',
      softBg: 'bg-emerald-50',
      border: 'border-emerald-400',
      badge: 'bg-emerald-600 text-white',
      bar: 'bg-emerald-500',
      ring: 'ring-emerald-300',
    };
  }
  if (score >= 35) {
    return {
      text: 'text-emerald-600',
      darkBg: 'from-emerald-600 to-teal-800',
      softBg: 'bg-emerald-50/70',
      border: 'border-emerald-300',
      badge: 'bg-emerald-100 text-emerald-900 border border-emerald-300',
      bar: 'bg-emerald-400',
      ring: 'ring-emerald-200',
    };
  }
  if (score <= -55) {
    return {
      text: 'text-rose-700',
      darkBg: 'from-rose-700 to-rose-950',
      softBg: 'bg-rose-50',
      border: 'border-rose-400',
      badge: 'bg-rose-600 text-white',
      bar: 'bg-rose-500',
      ring: 'ring-rose-300',
    };
  }
  if (score <= -35) {
    return {
      text: 'text-rose-600',
      darkBg: 'from-rose-600 to-red-800',
      softBg: 'bg-rose-50/70',
      border: 'border-rose-300',
      badge: 'bg-rose-100 text-rose-900 border border-rose-300',
      bar: 'bg-rose-400',
      ring: 'ring-rose-200',
    };
  }
  return {
    text: 'text-slate-700',
    darkBg: 'from-slate-700 to-slate-900',
    softBg: 'bg-slate-50',
    border: 'border-slate-300',
    badge: 'bg-slate-200 text-slate-800 border border-slate-300',
    bar: 'bg-slate-400',
    ring: 'ring-slate-200',
  };
}

function getActionGuide(regime) {
  switch (regime) {
    case 'STRONG_BULLISH':
      return {
        tone: 'emerald',
        title: 'Strong Uptrend Playbook',
        doText: 'Favor short PE / bullish spreads aligned with the trend. Keep tight SL on any existing short CE.',
        dontText: 'DO NOT blindly roll short CE closer or hold a losing naked CE hoping for a sudden drop.',
      };
    case 'MILD_BULLISH':
      return {
        tone: 'emerald',
        title: 'Mild Bullish Drift',
        doText: 'Wait for pullback confirmation near 9/21/50 EMA before selling PE. Manage short CE skew calmly.',
        dontText: 'Avoid aggressive naked CE selling against rising 50 EMA and positive Futures VWAP.',
      };
    case 'STRONG_BEARISH':
      return {
        tone: 'rose',
        title: 'Strong Downtrend Playbook',
        doText: 'Favor short CE / bearish spreads. If a ₹10 PE jumps to ₹25+, cut it or buy a protective PE hedge.',
        dontText: 'DO NOT roll CE closer into a waterfall or hold a naked losing PE expecting a reversal.',
      };
    case 'MILD_BEARISH':
      return {
        tone: 'rose',
        title: 'Mild Bearish Drift',
        doText: 'Watch 50 EMA and Futures CVD carefully. Allow at most 1 defensive adjustment if straddle stays flat.',
        dontText: 'Avoid adding fresh naked PE legs while Spot stays pinned below 50 EMA.',
      };
    case 'CHOPPY_VOLATILE':
      return {
        tone: 'amber',
        title: 'Choppy / Expanding Vol',
        doText: 'Reduce lot size, wait for clear EMA + OI alignment, or trade defined-risk spreads with hard SL.',
        dontText: 'Avoid heavy naked strangles while ATM straddle is expanding or pillars conflict.',
      };
    case 'RANGE_BOUND':
      return {
        tone: 'sky',
        title: 'Theta / Range-Bound Window',
        doText: 'Ideal environment for strangles/straddles. Max 1 roll allowed if leg skew hits ≥ 2.5× with flat straddle.',
        dontText: 'Never forget your 3:20 / 3:25 PM intraday exit rule if any leg goes red.',
      };
    default:
      return {
        tone: 'slate',
        title: 'Warming Up Signals',
        doText: 'Wait for FYERS 1-minute history warmup and live option chain ticks before taking directional bets.',
        dontText: 'Do not act on incomplete initialization scores.',
      };
  }
}

function fmtNum(v, decimals = 2) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  return Number(v).toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtSigned(v, decimals = 1) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  const n = Number(v);
  return `${n >= 0 ? '+' : ''}${n.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

function fmtCompact(v) {
  const n = Number(v || 0);
  const abs = Math.abs(n);
  if (abs >= 10000000) return `${(n / 10000000).toFixed(2)} Cr`;
  if (abs >= 100000) return `${(n / 100000).toFixed(2)} L`;
  if (abs >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return `${Math.round(n)}`;
}

function fmtCompactSigned(v) {
  const n = Number(v || 0);
  return `${n > 0 ? '+' : ''}${fmtCompact(n)}`;
}

function fmtDurationSec(sec) {
  const s = Math.max(0, Math.round(Number(sec || 0)));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return `${m}m ${String(remS).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return `${h}h ${String(remM).padStart(2, '0')}m ${String(remS).padStart(2, '0')}s`;
}

function signalBadgeClass(cmdCode, cmdLabel, regime) {
  const lbl = String(cmdLabel || '').toUpperCase();
  if (regime === 'STRONG_BULLISH' || lbl === 'GO BULLISH') {
    return 'bg-emerald-600 text-white border border-emerald-700';
  }
  if (regime === 'MILD_BULLISH' || lbl === 'LEAN BULLISH') {
    return 'bg-emerald-100 text-emerald-900 border border-emerald-300';
  }
  if (regime === 'STRONG_BEARISH' || lbl === 'GO BEARISH') {
    return 'bg-rose-600 text-white border border-rose-700';
  }
  if (regime === 'MILD_BEARISH' || lbl === 'LEAN BEARISH') {
    return 'bg-rose-100 text-rose-900 border border-rose-300';
  }
  if (cmdCode === 'WAIT_HEDGE' || regime === 'CHOPPY_VOLATILE') {
    return 'bg-amber-500 text-white border border-amber-600';
  }
  if (cmdCode === 'KEEP_BALANCE' || regime === 'RANGE_BOUND') {
    return 'bg-sky-100 text-sky-900 border border-sky-300';
  }
  return 'bg-slate-200 text-slate-800 border border-slate-300';
}

function ScoreGauge({ score = 0, mildThr = 35, strongThr = 55 }) {
  const clamped = Math.max(-100, Math.min(100, Number(score) || 0));
  const pct = ((clamped + 100) / 200) * 100;
  const strongL = ((100 - strongThr) / 200) * 100;
  const mildL = ((100 - mildThr) / 200) * 100;
  const mildR = ((100 + mildThr) / 200) * 100;
  const strongR = ((100 + strongThr) / 200) * 100;

  return (
    <div className="space-y-1.5">
      <div className="relative h-5 rounded-full bg-gradient-to-r from-rose-600 via-slate-200 to-emerald-600 overflow-hidden border border-slate-300 shadow-inner">
        <div className="absolute top-0 bottom-0 w-0.5 bg-white/80" style={{ left: `${strongL}%` }} />
        <div className="absolute top-0 bottom-0 w-px bg-slate-700/40" style={{ left: `${mildL}%` }} />
        <div className="absolute top-0 bottom-0 w-0.5 bg-slate-800/50" style={{ left: '50%' }} />
        <div className="absolute top-0 bottom-0 w-px bg-slate-700/40" style={{ left: `${mildR}%` }} />
        <div className="absolute top-0 bottom-0 w-0.5 bg-white/80" style={{ left: `${strongR}%` }} />
        {/* Needle */}
        <div
          className="absolute -top-0.5 -bottom-0.5 w-3 -ml-1.5 rounded-full bg-slate-950 ring-2 ring-white shadow-lg transition-all duration-300"
          style={{ left: `${pct}%` }}
        />
      </div>
      <div className="flex justify-between text-xs font-bold tabular-nums text-slate-500">
        <span className="text-rose-700">-100</span>
        <span className="text-rose-600">-{strongThr}</span>
        <span>-{mildThr}</span>
        <span className="text-slate-700">0</span>
        <span>+{mildThr}</span>
        <span className="text-emerald-600">+{strongThr}</span>
        <span className="text-emerald-700">+100</span>
      </div>
    </div>
  );
}

function PillarAccordion({ id, label, subtitle, pillar, isExpanded, onToggle, badge, children }) {
  const s = Number(pillar?.score || 0);
  const avail = Boolean(pillar?.available);
  const weight = Number(pillar?.weight || 0);
  const halfWidth = Math.min(50, Math.abs(s) / 2);
  const isPos = s >= 0;

  return (
    <div className={`rounded-xl border transition-all ${isExpanded ? 'border-indigo-300 bg-indigo-50/30 shadow-xs' : 'border-slate-200 bg-slate-50/70 hover:border-slate-300 hover:bg-slate-50'}`}>
      <button
        type="button"
        onClick={() => onToggle(id)}
        className="w-full px-3.5 py-2.5 text-left cursor-pointer focus:outline-none"
      >
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-extrabold text-slate-800 truncate">{label}</span>
            <span className="text-xs font-bold tabular-nums text-slate-500 bg-white border border-slate-200 px-1.5 py-0.5 rounded-md">
              {weight.toFixed(0)}% wt
            </span>
            {badge}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className={`text-sm font-black tabular-nums ${!avail ? 'text-slate-400' : isPos ? 'text-emerald-700' : 'text-rose-700'}`}>
              {avail ? `${s >= 0 ? '+' : ''}${s.toFixed(1)}` : 'N/A'}
            </span>
            {isExpanded ? <ChevronUp className="w-4 h-4 text-indigo-600" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
          </div>
        </div>
        <div className="relative h-2.5 rounded-full bg-slate-200/80 overflow-hidden">
          <div className="absolute left-1/2 top-0 bottom-0 w-0.5 bg-slate-400 z-10" />
          {avail && (
            <div
              className={`absolute top-0 bottom-0 transition-all duration-300 rounded-full ${isPos ? 'bg-emerald-500 left-1/2' : 'bg-rose-500'}`}
              style={
                isPos
                  ? { width: `${halfWidth}%` }
                  : { left: `${50 - halfWidth}%`, width: `${halfWidth}%` }
              }
            />
          )}
        </div>
        {subtitle && !isExpanded && (
          <div className="text-xs text-slate-500 font-medium mt-1 truncate">{subtitle}</div>
        )}
      </button>

      {isExpanded && (
        <div className="px-3.5 pb-3 pt-1 border-t border-indigo-200/60">
          {children}
        </div>
      )}
    </div>
  );
}

function MetricTile({ label, value, sub, tone = 'slate' }) {
  const toneCls =
    tone === 'emerald'
      ? 'text-emerald-700'
      : tone === 'rose'
        ? 'text-rose-700'
        : tone === 'amber'
          ? 'text-amber-700'
          : tone === 'indigo'
            ? 'text-indigo-700'
            : 'text-slate-900';
  return (
    <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-2">
      <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`text-sm font-black tabular-nums mt-0.5 ${toneCls}`}>{value}</div>
      {sub && <div className="text-xs font-medium text-slate-500 mt-0.5">{sub}</div>}
    </div>
  );
}

function buildSimpleSignal(verdict, orderflow) {
  const inst = verdict?.instrument || 'NIFTY';
  const score = Number(verdict?.score || 0);
  const regime = verdict?.regime || 'INITIALIZING';
  const pillars = verdict?.pillars || {};
  const strState = pillars?.straddle?.details?.state || 'FLAT';
  const conflicts = Array.isArray(verdict?.conflicts) ? verdict.conflicts : [];

  // Build simple 1-word directional votes for instant eye scan (no mental math!)
  const vote = (pScore, avail) => {
    if (!avail) return 'NA';
    if (pScore >= 15) return 'UP';
    if (pScore <= -15) return 'DOWN';
    return 'FLAT';
  };

  const checks = [
    { key: 'EMA', label: 'EMA', vote: vote(Number(pillars?.ema?.score || 0), Boolean(pillars?.ema?.available)) },
    {
      key: 'ANCHOR',
      label: inst === 'NIFTY' ? 'VWAP' : 'Mid/ORB',
      vote: vote(Number(pillars?.anchor?.score || 0), Boolean(pillars?.anchor?.available)),
    },
    { key: 'OI', label: 'OI/PCR', vote: vote(Number(pillars?.oi_pcr?.score || 0), Boolean(pillars?.oi_pcr?.available)) },
  ];
  if (inst === 'NIFTY') {
    checks.push({
      key: 'CVD',
      label: 'Orderflow',
      vote: vote(Number(orderflow?.cvd_score || 0), Boolean(orderflow?.available)),
    });
  }

  const activeChecks = checks.filter((c) => c.vote !== 'NA');
  const upCount = activeChecks.filter((c) => c.vote === 'UP').length;
  const downCount = activeChecks.filter((c) => c.vote === 'DOWN').length;
  const total = activeChecks.length || 1;

  // Strangle Safety badge
  let strangleSafe = { text: 'CAUTION', cls: 'bg-amber-100 text-amber-900 border-amber-400', icon: '⚠️' };
  if (regime === 'RANGE_BOUND' && strState !== 'EXPANDING' && conflicts.length === 0) {
    strangleSafe = { text: 'STRANGLE SAFE', cls: 'bg-emerald-100 text-emerald-900 border-emerald-400', icon: '✅' };
  } else if (Math.abs(score) >= 55 || strState === 'EXPANDING') {
    strangleSafe = { text: 'STRANGLE DANGER', cls: 'bg-rose-600 text-white border-rose-700', icon: '🛑' };
  }

  // Strength word
  const abs = Math.abs(score);
  const strengthWord = abs >= 55 ? 'STRONG' : abs >= 35 ? 'MODERATE' : 'WEAK';

  // Big 1-Glance Master Command (uses backend Hysteresis + Fast Spike Override + VIX!)
  const mc = verdict?.master_command || null;
  let traffic = {
    color: 'slate',
    cardCls: 'bg-slate-100 border-slate-300 text-slate-900',
    emoji: mc?.emoji || '⚪',
    action: mc?.label || 'WAIT — INIT',
    sub: mc?.sub || 'Waiting for complete market signals.',
  };

  if (mc?.code === 'GO_BULLISH') {
    traffic = {
      color: 'emerald',
      cardCls: regime === 'STRONG_BULLISH'
        ? 'bg-emerald-600 border-emerald-700 text-white shadow-md'
        : 'bg-emerald-50 border-emerald-400 text-emerald-950',
      emoji: mc.emoji,
      action: mc.label,
      sub: `${mc.sub} · ${upCount}/${total} signals UP (${strengthWord})`,
    };
  } else if (mc?.code === 'GO_BEARISH') {
    traffic = {
      color: 'rose',
      cardCls: regime === 'STRONG_BEARISH'
        ? 'bg-rose-600 border-rose-700 text-white shadow-md'
        : 'bg-rose-50 border-rose-400 text-rose-950',
      emoji: mc.emoji,
      action: mc.label,
      sub: `${mc.sub} · ${downCount}/${total} signals DOWN (${strengthWord})`,
    };
  } else if (mc?.code === 'KEEP_BALANCE') {
    traffic = {
      color: 'sky',
      cardCls: 'bg-sky-50 border-sky-400 text-sky-950',
      emoji: mc.emoji,
      action: mc.label,
      sub: `${mc.sub} · ${upCount} UP · ${downCount} DOWN · ${total - upCount - downCount} FLAT`,
    };
  } else if (mc?.code === 'WAIT_HEDGE') {
    traffic = {
      color: 'amber',
      cardCls: 'bg-amber-500 border-amber-600 text-white shadow-sm',
      emoji: mc.emoji,
      action: mc.label,
      sub: `${mc.sub} (${upCount} UP · ${downCount} DOWN)`,
    };
  }

  return { traffic, checks, strangleSafe, strengthWord, upCount, downCount, total };
}

function KeyLevelsStrip({ levels, spot }) {
  if (!levels || !spot) return null;
  const items = [
    { label: 'PDL', val: levels.pdl, color: 'text-rose-700', dot: 'bg-rose-500' },
    { label: 'PE Wall', val: levels.pe_wall, color: 'text-emerald-700', dot: 'bg-emerald-600' },
    { label: 'Max Pain', val: levels.max_pain, color: 'text-indigo-700', dot: 'bg-indigo-500' },
    { label: 'PDC', val: levels.pdc, color: 'text-slate-600', dot: 'bg-slate-400' },
    { label: 'CE Wall', val: levels.ce_wall, color: 'text-rose-700', dot: 'bg-rose-600' },
    { label: 'PDH', val: levels.pdh, color: 'text-emerald-700', dot: 'bg-emerald-500' },
  ].filter((x) => Number(x.val) > 0);

  if (items.length === 0) return null;
  const allVals = [...items.map((x) => Number(x.val)), Number(spot)];
  const minV = Math.min(...allVals);
  const maxV = Math.max(...allVals);
  const span = Math.max(maxV - minV, spot * 0.004);
  const toPct = (v) => Math.max(2, Math.min(98, ((Number(v) - minV) / span) * 100));

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-black uppercase tracking-wider text-slate-700">
          Key Levels Map (PDH / PDL / OI Walls)
        </span>
        {levels.exp_low > 0 && levels.exp_high > 0 && (
          <span className="text-xs font-bold tabular-nums text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-full">
            Exp Range: {fmtNum(levels.exp_low, 0)} – {fmtNum(levels.exp_high, 0)}
          </span>
        )}
      </div>

      {/* Horizontal visual track */}
      <div className="relative h-6 flex items-center">
        <div className="absolute left-0 right-0 h-1.5 rounded-full bg-slate-200" />
        {items.map((it) => (
          <div
            key={it.label}
            title={`${it.label}: ${fmtNum(it.val, 0)}`}
            className={`absolute top-1/2 -translate-y-1/2 -ml-1.5 w-3 h-3 rounded-full ${it.dot} ring-2 ring-white shadow-xs`}
            style={{ left: `${toPct(it.val)}%` }}
          />
        ))}
        {/* Spot Marker */}
        <div
          title={`SPOT: ${fmtNum(spot, 1)}`}
          className="absolute top-1/2 -translate-y-1/2 -ml-2 w-4 h-4 rounded-full bg-slate-950 ring-2 ring-amber-400 shadow-md z-10"
          style={{ left: `${toPct(spot)}%` }}
        />
      </div>

      {/* Clean Value Grid */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 text-center">
        {items.map((it) => {
          const dist = Number(it.val) - spot;
          return (
            <div key={it.label} className="rounded-lg bg-white border border-slate-200 px-1.5 py-1.5">
              <div className="text-[11px] font-bold text-slate-500">{it.label}</div>
              <div className={`text-xs font-black tabular-nums ${it.color}`}>{fmtNum(it.val, 0)}</div>
              <div className="text-[10px] font-semibold tabular-nums text-slate-500">{fmtSigned(dist, 0)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function VerdictCard({ verdict, orderflow, alignment, mildThr, strongThr, expandAllSignal, isFocused }) {
  const inst = verdict?.instrument || 'NIFTY';
  const score = Number(verdict?.score || 0);
  const t = scoreTheme(score);
  const spot = Number(verdict?.spot_ltp || 0);
  const emas = verdict?.emas || {};
  const pillars = verdict?.pillars || {};
  const conflicts = Array.isArray(verdict?.conflicts) ? verdict.conflicts : [];
  const emaDet = pillars?.ema?.details || {};
  const ancDet = pillars?.anchor?.details || {};
  const oiDet = pillars?.oi_pcr?.details || {};
  const strDet = pillars?.straddle?.details || {};
  const guide = getActionGuide(verdict?.regime);
  const simple = buildSimpleSignal(verdict, orderflow);

  const [openPillars, setOpenPillars] = useState({ ema: false, anchor: false, oi_pcr: false, straddle: false, orderflow: false });

  useEffect(() => {
    if (expandAllSignal === null) return;
    setOpenPillars({
      ema: expandAllSignal,
      anchor: expandAllSignal,
      oi_pcr: expandAllSignal,
      straddle: expandAllSignal,
      orderflow: expandAllSignal,
    });
  }, [expandAllSignal]);

  const togglePillar = (key) => setOpenPillars((p) => ({ ...p, [key]: !p[key] }));

  const alignStatus = alignment?.status || 'FLAT';
  const alignMeta = (() => {
    if (alignStatus === 'AGAINST_WIND_HIGH') {
      return {
        wrap: 'bg-rose-50 border-rose-500 ring-2 ring-rose-200',
        pill: 'bg-rose-600 text-white animate-pulse',
        icon: <ShieldAlert className="w-4 h-4" />,
        label: 'AGAINST THE WIND — HIGH',
      };
    }
    if (alignStatus === 'AGAINST_WIND_MILD') {
      return {
        wrap: 'bg-amber-50 border-amber-400',
        pill: 'bg-amber-500 text-white',
        icon: <AlertTriangle className="w-4 h-4" />,
        label: 'AGAINST WIND — MILD',
      };
    }
    if (alignStatus === 'WITH_WIND') {
      return {
        wrap: 'bg-emerald-50 border-emerald-400',
        pill: 'bg-emerald-600 text-white',
        icon: <ShieldCheck className="w-4 h-4" />,
        label: 'WITH THE WIND',
      };
    }
    return {
      wrap: 'bg-slate-50 border-slate-200',
      pill: 'bg-slate-200 text-slate-700',
      icon: <Wind className="w-4 h-4" />,
      label: alignment?.has_positions ? 'DELTA-NEUTRAL POSITION' : 'NO OPEN POSITION',
    };
  })();

  const emaCards = [
    { label: '9 EMA', val: emas.ema9, tag: 'Fast' },
    { label: '21 EMA', val: emas.ema21, tag: 'Swing' },
    { label: '50 EMA', val: emas.ema50, tag: 'Anchor ★', anchor: true },
    { label: '200 EMA', val: emas.ema200, tag: 'Major Wall' },
  ];

  const guideCls =
    guide.tone === 'emerald'
      ? 'bg-emerald-50/80 border-emerald-300 text-emerald-950'
      : guide.tone === 'rose'
        ? 'bg-rose-50/80 border-rose-300 text-rose-950'
        : guide.tone === 'amber'
          ? 'bg-amber-50/80 border-amber-300 text-amber-950'
          : guide.tone === 'sky'
            ? 'bg-sky-50/80 border-sky-300 text-sky-950'
            : 'bg-slate-50 border-slate-200 text-slate-800';

  return (
    <div className={`rounded-2xl border-2 ${t.border} bg-white shadow-md overflow-hidden flex flex-col`}>
      {/* Hero Banner */}
      <div className={`px-5 py-4 bg-gradient-to-r ${t.darkBg} text-white flex flex-wrap items-center justify-between gap-3`}>
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="text-2xl font-black tracking-tight">{inst}</span>
            <span className="text-lg font-bold tabular-nums text-white/90">₹{fmtNum(spot, 2)}</span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-black uppercase tracking-wide bg-white/20 backdrop-blur-sm border border-white/30">
              {score > 0 ? <TrendingUp className="w-3.5 h-3.5" /> : score < 0 ? <TrendingDown className="w-3.5 h-3.5" /> : null}
              {verdict?.regime_label || 'Initializing'}
            </span>
            <span className="text-xs font-semibold text-white/75">
              {verdict?.candles_count || 0} bars · 5m: {emas.tf5m_trend || 'FLAT'}
            </span>
          </div>
        </div>
        <div className="text-right">
          <div className="text-4xl font-black tabular-nums leading-none tracking-tight">
            {score >= 0 ? '+' : ''}{score.toFixed(0)}
          </div>
          <div className="text-xs font-bold text-white/75 mt-1">out of ±100</div>
        </div>
      </div>

      <div className="p-5 space-y-5 flex-1">
        {/* 3-SECOND TRAFFIC LIGHT VERDICT (No number decoding needed!) */}
        <div className={`rounded-2xl border-2 px-4 py-3.5 space-y-3 ${simple.traffic.cardCls}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-lg sm:text-xl font-black tracking-tight flex items-center gap-2 flex-wrap">
                <span>{simple.traffic.emoji}</span>
                <span>{simple.traffic.action}</span>
                {verdict?.fast_reversal && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-black bg-amber-300 text-slate-950 animate-pulse shadow-sm">
                    ⚡ FAST MOVE
                  </span>
                )}
              </div>
              <div className="text-xs font-bold opacity-90">
                {simple.traffic.sub}
                {verdict?.fast_reversal && verdict?.fast_reason ? ` · ${verdict.fast_reason}` : ''}
              </div>
            </div>
            <span className={`px-3 py-1 rounded-full text-xs font-black border shadow-xs ${simple.strangleSafe.cls}`}>
              {simple.strangleSafe.icon} {simple.strangleSafe.text}
            </span>
          </div>

          {/* Instant Signal Agreement Strip */}
          <div className={`grid gap-2 ${simple.checks.length === 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
            {simple.checks.map((chk) => {
              const isUp = chk.vote === 'UP';
              const isDown = chk.vote === 'DOWN';
              const isNa = chk.vote === 'NA';
              return (
                <div
                  key={chk.key}
                  className={`rounded-xl px-2.5 py-2 text-center border font-black text-xs shadow-2xs ${
                    isUp
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                      : isDown
                        ? 'bg-rose-50 text-rose-800 border-rose-300'
                        : isNa
                          ? 'bg-white/70 text-slate-400 border-slate-300'
                          : 'bg-white/90 text-slate-700 border-slate-300'
                  }`}
                >
                  <div className="text-[11px] opacity-75 uppercase">{chk.label}</div>
                  <div className="text-sm font-black mt-0.5">
                    {isUp ? '▲ UP' : isDown ? '▼ DOWN' : isNa ? '—' : '▬ FLAT'}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Gauge */}
        <ScoreGauge score={score} mildThr={mildThr} strongThr={strongThr} />

        {/* Key Levels Horizontal Map (PDH / PDL / PDC + OI Walls + Max Pain + Expected Range) */}
        <KeyLevelsStrip levels={verdict?.key_levels} spot={spot} />

        {/* Plain-English Headline */}
        <div className={`rounded-xl border px-4 py-3 text-sm font-semibold ${t.softBg} ${t.border} text-slate-900`}>
          {verdict?.headline || 'Waiting for live market signals...'}
        </div>

        {/* 1-Min EMA Stack Strip */}
        <div className="space-y-2">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span className="text-xs font-black uppercase tracking-wider text-slate-600">
              1-Min EMA Stack (Matches TradingView 09:15–15:29)
            </span>
            <span className={`text-xs font-black px-2.5 py-0.5 rounded-full border ${
              emas.tf5m_trend === 'UP'
                ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                : emas.tf5m_trend === 'DOWN'
                  ? 'bg-rose-100 text-rose-800 border-rose-300'
                  : 'bg-slate-100 text-slate-600 border-slate-300'
            }`}>
              5m Trend Filter: {emas.tf5m_trend || 'FLAT'}
            </span>
          </div>
          <div className={`grid ${isFocused ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2 sm:grid-cols-4'} gap-2.5`}>
            {emaCards.map((it) => {
              const v = it.val;
              const hasVal = v !== null && v !== undefined;
              const above = hasVal && spot >= v;
              const diff = hasVal ? spot - v : null;
              const pct = hasVal && v > 0 ? (diff / v) * 100 : null;
              return (
                <div
                  key={it.label}
                  className={`rounded-xl border-2 px-3 py-2.5 transition-all ${
                    it.anchor
                      ? 'border-indigo-400 bg-indigo-50/50 shadow-xs'
                      : 'border-slate-200 bg-slate-50/80'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-slate-700">{it.label}</span>
                    <span className={`text-[11px] font-bold ${it.anchor ? 'text-indigo-700' : 'text-slate-400'}`}>
                      {it.tag}
                    </span>
                  </div>
                  <div className="text-base font-black tabular-nums text-slate-900 mt-1">
                    {hasVal ? fmtNum(v, 2) : '--'}
                  </div>
                  {diff !== null && (
                    <div className={`text-xs font-bold tabular-nums mt-0.5 ${above ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {above ? '▲' : '▼'} {fmtSigned(diff, 1)} ({fmtSigned(pct, 2)}%)
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Action Guide Box */}
        <div className={`rounded-xl border px-4 py-3 space-y-1.5 ${guideCls}`}>
          <div className="text-xs font-black uppercase tracking-wider flex items-center gap-1.5">
            <Zap className="w-4 h-4" />
            <span>{guide.title}</span>
          </div>
          <div className="text-xs font-semibold leading-relaxed">
            <span className="font-black text-emerald-800">DO: </span>{guide.doText}
          </div>
          <div className="text-xs font-semibold leading-relaxed">
            <span className="font-black text-rose-800">DON&apos;T: </span>{guide.dontText}
          </div>
        </div>

        {/* Interactive Expandable Pillars */}
        <div className="space-y-2">
          <div className="text-xs font-black uppercase tracking-wider text-slate-600 flex items-center justify-between">
            <span>Signal Pillars (Click any pillar for raw details)</span>
          </div>

          {/* 1. EMA Pillar */}
          <PillarAccordion
            id="ema"
            label="1-Min EMA Stack"
            pillar={pillars.ema}
            isExpanded={openPillars.ema}
            onToggle={togglePillar}
            subtitle={`vs 50 EMA: ${fmtSigned(emaDet.vs_50ema, 1)} · 9-21 Spread: ${fmtSigned(emaDet.spread_9_21, 1)} · 50 Slope: ${fmtSigned(emas.ema50_slope, 2)}`}
          >
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-1.5">
              <MetricTile label="Spot vs 50 EMA" value={fmtSigned(emaDet.vs_50ema, 2)} tone={(emaDet.vs_50ema || 0) >= 0 ? 'emerald' : 'rose'} />
              <MetricTile label="Spot vs 200 EMA" value={fmtSigned(emaDet.vs_200ema, 2)} tone={(emaDet.vs_200ema || 0) >= 0 ? 'emerald' : 'rose'} />
              <MetricTile label="9–21 Spread" value={fmtSigned(emaDet.spread_9_21, 2)} tone={(emaDet.spread_9_21 || 0) >= 0 ? 'emerald' : 'rose'} />
              <MetricTile label="50 EMA Slope (5m)" value={fmtSigned(emas.ema50_slope, 2)} tone={(emas.ema50_slope || 0) >= 0 ? 'emerald' : 'rose'} />
              <MetricTile label="Avg 1m Range" value={`${fmtNum(emaDet.avg_1m_range, 2)} pts`} />
              <MetricTile label="5m Micro Trend" value={emaDet.tf5m_trend || 'FLAT'} tone={emaDet.tf5m_trend === 'UP' ? 'emerald' : emaDet.tf5m_trend === 'DOWN' ? 'rose' : 'slate'} />
            </div>
          </PillarAccordion>

          {/* 2. Anchor / VWAP Pillar */}
          <PillarAccordion
            id="anchor"
            label={ancDet.type === 'FUTURES_VWAP' ? 'NIFTY Futures VWAP' : 'Day Midpoint & ORB'}
            pillar={pillars.anchor}
            isExpanded={openPillars.anchor}
            onToggle={togglePillar}
            badge={
              ancDet.orb_state && ancDet.orb_state !== 'INSIDE_RANGE' ? (
                <span className={`text-[11px] font-black px-2 py-0.5 rounded-full ${
                  ancDet.orb_state === 'BREAKOUT_UP' || ancDet.orb_state === 'TESTING_HIGH'
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-rose-100 text-rose-800'
                }`}>
                  {ancDet.orb_state.replace('_', ' ')}
                </span>
              ) : null
            }
            subtitle={
              ancDet.type === 'FUTURES_VWAP'
                ? `FUT LTP ₹${fmtNum(ancDet.fut_ltp, 1)} vs VWAP ₹${fmtNum(ancDet.vwap, 1)} (${fmtSigned(ancDet.diff_pts, 1)} pts)`
                : `Day Mid ₹${fmtNum(ancDet.day_mid, 1)} (${fmtSigned(ancDet.vs_mid_pts, 1)}) · ORB ${fmtNum(ancDet.orb_low, 0)}–${fmtNum(ancDet.orb_high, 0)}`
            }
          >
            {ancDet.type === 'FUTURES_VWAP' ? (
              <div className="grid grid-cols-3 gap-2 mt-1.5">
                <MetricTile label="Futures LTP" value={`₹${fmtNum(ancDet.fut_ltp, 2)}`} />
                <MetricTile label="Session VWAP" value={`₹${fmtNum(ancDet.vwap, 2)}`} />
                <MetricTile label="Distance" value={`${fmtSigned(ancDet.diff_pts, 2)} pts`} tone={(ancDet.diff_pts || 0) >= 0 ? 'emerald' : 'rose'} />
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-1.5">
                <MetricTile label="Day Midpoint" value={fmtNum(ancDet.day_mid, 1)} sub={fmtSigned(ancDet.vs_mid_pts, 1)} />
                <MetricTile label="ORB Low" value={fmtNum(ancDet.orb_low, 1)} />
                <MetricTile label="ORB High" value={fmtNum(ancDet.orb_high, 1)} />
                <MetricTile label="ORB State" value={(ancDet.orb_state || 'PENDING').replace('_', ' ')} tone={ancDet.orb_state === 'BREAKOUT_UP' ? 'emerald' : ancDet.orb_state === 'BREAKDOWN_DOWN' ? 'rose' : 'slate'} />
              </div>
            )}
          </PillarAccordion>

          {/* 3. OI & PCR Velocity Pillar */}
          <PillarAccordion
            id="oi_pcr"
            label="OI & PCR Velocity (ATM ± 5)"
            pillar={pillars.oi_pcr}
            isExpanded={openPillars.oi_pcr}
            onToggle={togglePillar}
            badge={
              oiDet.pcr ? (
                <span className="text-[11px] font-black tabular-nums px-2 py-0.5 rounded-full bg-slate-200 text-slate-800">
                  PCR {Number(oiDet.pcr).toFixed(3)}
                </span>
              ) : null
            }
            subtitle={`CE OI: ${fmtCompact(oiDet.ce_oi)} · PE OI: ${fmtCompact(oiDet.pe_oi)} · ΔCE: ${fmtCompactSigned(oiDet.d_ce_oi)} · ΔPE: ${fmtCompactSigned(oiDet.d_pe_oi)}`}
          >
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-1.5">
              <MetricTile label="ATM±5 PCR" value={oiDet.pcr ? Number(oiDet.pcr).toFixed(3) : '--'} sub={`5m Δ: ${fmtSigned(oiDet.pcr_5m_delta, 4)}`} tone={(oiDet.pcr || 1) >= 1 ? 'emerald' : 'rose'} />
              <MetricTile label="Total CE OI" value={fmtCompact(oiDet.ce_oi)} sub={`Day Δ: ${fmtCompactSigned(oiDet.d_ce_oi)}`} tone="rose" />
              <MetricTile label="Total PE OI" value={fmtCompact(oiDet.pe_oi)} sub={`Day Δ: ${fmtCompactSigned(oiDet.d_pe_oi)}`} tone="emerald" />
              <MetricTile label="3m CE OI Chg" value={fmtCompactSigned(oiDet.ce_3m_chg)} />
              <MetricTile label="3m PE OI Chg" value={fmtCompactSigned(oiDet.pe_3m_chg)} />
              <MetricTile label="Strikes Used" value={String(oiDet.strikes_used || 0)} sub="ATM ± 5 window" />
            </div>
            {(oiDet.d_ce_oi === 0 && oiDet.d_pe_oi === 0) && (
              <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 mt-2 font-medium">
                Intraday ΔOI baseline was captured at this session start/restart. Live ΔOI accumulates continuously from 09:15 IST and persists across restarts.
              </div>
            )}
          </PillarAccordion>

          {/* 4. Orderflow (NIFTY only) */}
          {inst === 'NIFTY' ? (
            <PillarAccordion
              id="orderflow"
              label="NIFTY Futures Orderflow (CVD)"
              pillar={pillars.orderflow}
              isExpanded={openPillars.orderflow}
              onToggle={togglePillar}
              badge={
                orderflow?.institutional_burst ? (
                  <span className="text-[11px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 animate-pulse">
                    VOL BURST {orderflow.vol_ratio_1m}×
                  </span>
                ) : null
              }
              subtitle={`3m CVD: ${fmtCompactSigned(orderflow?.cvd_3m)} · 5m CVD: ${fmtCompactSigned(orderflow?.cvd_5m)} · Basis: ${fmtSigned(orderflow?.basis, 1)}`}
            >
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-1.5">
                <MetricTile label="3m CVD" value={fmtCompactSigned(orderflow?.cvd_3m)} tone={(orderflow?.cvd_3m || 0) >= 0 ? 'emerald' : 'rose'} />
                <MetricTile label="5m CVD" value={fmtCompactSigned(orderflow?.cvd_5m)} tone={(orderflow?.cvd_5m || 0) >= 0 ? 'emerald' : 'rose'} />
                <MetricTile label="Session CVD" value={fmtCompactSigned(orderflow?.session_cvd)} tone={(orderflow?.session_cvd || 0) >= 0 ? 'emerald' : 'rose'} />
                <MetricTile label="FUT–Spot Basis" value={`${fmtSigned(orderflow?.basis, 1)} pts`} sub={`3m shift: ${fmtSigned(orderflow?.basis_shift_3m, 1)}`} />
                <MetricTile label="1m Vol Ratio" value={`${Number(orderflow?.vol_ratio_1m || 1).toFixed(2)}×`} tone={orderflow?.institutional_burst ? 'amber' : 'slate'} />
                <MetricTile label="Divergence" value={orderflow?.divergence ? orderflow.divergence.replace('_', ' ') : 'None'} tone={orderflow?.divergence ? 'amber' : 'slate'} />
              </div>
            </PillarAccordion>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs px-3.5 py-2.5 rounded-xl bg-slate-50 border border-dashed border-slate-300 text-slate-600">
              <span className="font-bold">Orderflow Pillar (SENSEX Futures Excluded)</span>
              <span className="font-extrabold tabular-nums text-slate-800">{verdict?.proxy_orderflow_note || 'Proxy offline'}</span>
            </div>
          )}

          {/* 5. Straddle Modifier */}
          <PillarAccordion
            id="straddle"
            label="ATM Straddle Volatility (3m)"
            pillar={{ ...pillars.straddle, score: strDet.chg_3m_pct ? Math.max(-100, Math.min(100, strDet.chg_3m_pct * 15)) : 0 }}
            isExpanded={openPillars.straddle}
            onToggle={togglePillar}
            badge={
              <span className={`text-[11px] font-black px-2 py-0.5 rounded-full ${
                strDet.state === 'EXPANDING'
                  ? 'bg-rose-100 text-rose-800'
                  : strDet.state === 'DECAYING'
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-slate-200 text-slate-700'
              }`}>
                {strDet.state || 'FLAT'}
              </span>
            }
            subtitle={`ATM ${strDet.atm_strike || '--'} · ₹${fmtNum(strDet.straddle_ltp, 2)} · 3m: ${fmtSigned(strDet.chg_3m_pct, 2)}% · Day decay: ${fmtNum(strDet.day_decay_pct, 1)}%`}
          >
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-1.5">
              <MetricTile label="ATM Strike" value={String(strDet.atm_strike || '--')} />
              <MetricTile label="Straddle LTP" value={`₹${fmtNum(strDet.straddle_ltp, 2)}`} />
              <MetricTile label="3m Change" value={`${fmtSigned(strDet.chg_3m_pts, 2)} pts`} sub={`${fmtSigned(strDet.chg_3m_pct, 2)}%`} tone={(strDet.chg_3m_pct || 0) > 0 ? 'rose' : 'emerald'} />
              <MetricTile label="Day Decay" value={`${fmtNum(strDet.day_decay_pct, 2)}%`} tone={(strDet.day_decay_pct || 0) >= 0 ? 'emerald' : 'rose'} />
            </div>
          </PillarAccordion>
        </div>

        {/* Signal Conflicts */}
        {conflicts.length > 0 && (
          <div className="rounded-xl bg-amber-50 border-2 border-amber-300 px-4 py-3 space-y-1.5">
            <div className="text-xs font-black uppercase tracking-wider text-amber-900 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-amber-600" />
              <span>Signal Conflict Detected ({conflicts.length})</span>
            </div>
            {conflicts.map((txt, idx) => (
              <div key={idx} className="text-xs font-semibold text-amber-950">• {txt}</div>
            ))}
          </div>
        )}

        {/* Live Position Guard Box */}
        <div className={`rounded-xl border-2 px-4 py-3 ${alignMeta.wrap}`}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black ${alignMeta.pill}`}>
              {alignMeta.icon}
              {alignMeta.label}
            </span>
            {alignment?.has_positions && (
              <span className="text-sm font-black tabular-nums text-slate-900">
                Net Δ {fmtSigned(alignment.net_delta, 2)}
                {alignment.skew_ratio > 1.2 ? ` · ${Number(alignment.skew_ratio).toFixed(1)}× Skew` : ''}
                {` · MTM ₹${Number(alignment.total_mtm || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}
              </span>
            )}
          </div>
          <div className="text-xs font-semibold text-slate-800 leading-relaxed">
            {alignment?.message || 'No open positions for this index.'}
          </div>
          {alignment?.tested_leg && (
            <div className="mt-2 rounded-lg bg-white/80 border border-slate-300 px-3 py-1.5 text-xs font-bold tabular-nums text-slate-800">
              Tested Leg: {alignment.tested_leg.symbol} · Avg ₹{fmtNum(alignment.tested_leg.avg_price, 2)} → LTP ₹{fmtNum(alignment.tested_leg.ltp, 2)} (P&amp;L ₹{Number(alignment.tested_leg.pnl || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })})
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function MarketBiasView({ marketBiasData, apiBase, showToast }) {
  const [focusView, setFocusView] = useState('BOTH'); // BOTH | NIFTY | SENSEX
  const [showSettings, setShowSettings] = useState(false);
  const [expandAllSignal, setExpandAllSignal] = useState(null);
  const [allExpanded, setAllExpanded] = useState(false);
  const [bottomTab, setBottomTab] = useState('signals'); // signals | scorecard | alerts | flips | positions
  const [alertFilter, setAlertFilter] = useState('ALL');
  const [signalInstFilter, setSignalInstFilter] = useState('ALL'); // ALL | NIFTY | SENSEX
  const [signalDateFilter, setSignalDateFilter] = useState('TODAY'); // TODAY | ALL | YYYY-MM-DD
  const [signalApiData, setSignalApiData] = useState(null);
  const [loadingSignals, setLoadingSignals] = useState(false);
  const [journalData, setJournalData] = useState(null);
  const [loadingJournal, setLoadingJournal] = useState(false);
  const [warmingUp, setWarmingUp] = useState(false);
  const [testingTg, setTestingTg] = useState(false);
  const [saving, setSaving] = useState(false);

  const instruments = marketBiasData?.instruments || {};
  const niftyVerdict = instruments.NIFTY || {};
  const sensexVerdict = instruments.SENSEX || {};
  const orderflow = marketBiasData?.orderflow || {};
  const indiaVix = marketBiasData?.india_vix || {};
  const recentFlips = marketBiasData?.recent_flips || [];
  const wsSignalHistory = Array.isArray(marketBiasData?.signal_history) ? marketBiasData.signal_history : [];
  const wsSignalCounts = marketBiasData?.signal_counts || {};
  const sessionDate = marketBiasData?.session_date || signalApiData?.session_date || '';
  const coach = marketBiasData?.coach || {};
  const alignment = coach.alignment || {};
  const config = coach.config || {};
  const scorecard = journalData?.scorecard || coach.scorecard || {};
  const recentAlerts = coach.recent_alerts || [];
  const eodAlert = coach.eod_alert || null;
  const closedEpisodes = journalData?.closed_episodes || [];

  const [draftCfg, setDraftCfg] = useState({
    mild_threshold: 35,
    strong_threshold: 55,
    cooldown_seconds: 300,
    eod_warn_time: '15:20',
    eod_urgent_time: '15:25',
    telegram_alerts_enabled: true,
    notify_regime_flips: false,
    sensex_use_nifty_proxy: false,
    monitor_paper: false,
    nifty_fut_override: '',
  });

  useEffect(() => {
    if (coach?.config && !showSettings) {
      setDraftCfg((prev) => ({ ...prev, ...coach.config }));
    }
  }, [coach?.config, showSettings]);

  const fetchJournal = useCallback(async () => {
    setLoadingJournal(true);
    try {
      const res = await fetch(`${apiBase}/api/bias/journal`);
      const data = await res.json();
      setJournalData(data);
    } catch (e) {
      // silent
    } finally {
      setLoadingJournal(false);
    }
  }, [apiBase]);

  const fetchSignals = useCallback(async (dateOverride = null) => {
    setLoadingSignals(true);
    try {
      const targetDate = dateOverride || signalDateFilter;
      const params = new URLSearchParams();
      if (targetDate === 'TODAY' && sessionDate) {
        params.set('date', sessionDate);
      } else if (targetDate && targetDate !== 'TODAY') {
        params.set('date', targetDate);
      }
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await fetch(`${apiBase}/api/bias/signals${qs}`);
      if (!res.ok) return;
      const data = await res.json();
      setSignalApiData(data);
    } catch (e) {
      // silent
    } finally {
      setLoadingSignals(false);
    }
  }, [apiBase, signalDateFilter, sessionDate]);

  const lastSignalTotalRef = React.useRef(null);
  useEffect(() => {
    const curTotal = Number(wsSignalCounts?.today_total ?? 0);
    if (bottomTab === 'signals' && lastSignalTotalRef.current !== null && curTotal !== lastSignalTotalRef.current) {
      fetchSignals();
    }
    lastSignalTotalRef.current = curTotal;
  }, [bottomTab, wsSignalCounts?.today_total, fetchSignals]);

  useEffect(() => {
    if (bottomTab === 'scorecard') {
      fetchJournal();
    } else if (bottomTab === 'signals') {
      fetchSignals();
    }
  }, [bottomTab, fetchJournal, fetchSignals]);

  const handleSaveConfig = async (overrides = null) => {
    setSaving(true);
    try {
      const payload = overrides ? { ...config, ...overrides } : draftCfg;
      const res = await fetch(`${apiBase}/api/bias/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.success) {
        setDraftCfg((prev) => ({ ...prev, ...data.config }));
        showToast?.('Bias Coach settings saved.', 'success');
      } else {
        showToast?.('Failed to save settings.', 'error');
      }
    } catch (e) {
      showToast?.('Network error saving Bias Coach settings.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleWarmup = async () => {
    setWarmingUp(true);
    try {
      const res = await fetch(`${apiBase}/api/bias/warmup`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast?.(`1m EMA warmup synced (${data.futures_symbol || 'NIFTY FUT'}).`, 'success');
      } else {
        showToast?.(data.error || 'Warmup failed — check FYERS connection.', 'error');
      }
    } catch (e) {
      showToast?.('Error running warmup.', 'error');
    } finally {
      setWarmingUp(false);
    }
  };

  const handleTestTelegram = async () => {
    setTestingTg(true);
    try {
      const res = await fetch(`${apiBase}/api/bias/test-telegram`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast?.('Test alert sent to Telegram!', 'success');
      } else {
        showToast?.(data.error || 'Telegram test failed.', 'error');
      }
    } catch (e) {
      showToast?.('Network error testing Telegram.', 'error');
    } finally {
      setTestingTg(false);
    }
  };

  const toggleExpandAll = () => {
    const next = !allExpanded;
    setAllExpanded(next);
    setExpandAllSignal(next);
  };

  const mildThr = Number(config.mild_threshold ?? 35);
  const strongThr = Number(config.strong_threshold ?? 55);
  const ww = scorecard.with_wind || {};
  const aw = scorecard.against_wind || {};
  const c325 = scorecard.carried_past_325 || {};

  const filteredAlerts = recentAlerts.filter((a) => {
    if (alertFilter === 'ALL') return true;
    if (alertFilter === 'HIGH') return a.severity === 'HIGH';
    if (alertFilter === 'MILD') return a.severity === 'MILD';
    if (alertFilter === 'EOD') return String(a.kind || '').startsWith('EOD');
    if (alertFilter === 'FLIPS') return a.kind === 'REGIME_FLIP';
    return true;
  });

  // Merge live WS signal rows (real-time ticking durations/spot) with persisted API history
  const availableSignalDates = Array.isArray(signalApiData?.available_dates) && signalApiData.available_dates.length > 0
    ? signalApiData.available_dates
    : (sessionDate ? [sessionDate] : []);

  const displayedSignals = (() => {
    const useLiveWs = signalDateFilter === 'TODAY';
    const baseMap = new Map();
    const apiRows = Array.isArray(signalApiData?.signals) ? signalApiData.signals : [];

    // Seed with API rows first (full history beyond WS cap)
    for (const r of apiRows) {
      if (r && r.id) baseMap.set(r.id, r);
    }
    // Overlay live WS rows for today so active signal duration/spot ticks live
    if (useLiveWs || signalDateFilter === 'ALL' || signalDateFilter === sessionDate) {
      for (const r of wsSignalHistory) {
        if (!r || !r.id) continue;
        if (useLiveWs && sessionDate && r.date !== sessionDate) continue;
        if (signalDateFilter !== 'ALL' && !useLiveWs && r.date !== signalDateFilter) continue;
        baseMap.set(r.id, r);
      }
    }

    let list = Array.from(baseMap.values());
    if (useLiveWs && sessionDate) {
      list = list.filter((r) => r.date === sessionDate);
    } else if (signalDateFilter !== 'ALL' && !useLiveWs) {
      list = list.filter((r) => r.date === signalDateFilter);
    }
    if (signalInstFilter !== 'ALL') {
      list = list.filter((r) => r.instrument === signalInstFilter);
    }
    list.sort((a, b) => Number(b.start_ts || 0) - Number(a.start_ts || 0));
    return list;
  })();

  const todaySignalCount = Number(wsSignalCounts.today_total ?? signalApiData?.counts?.today_total ?? 0);
  const todayNiftyCount = Number(wsSignalCounts.today_nifty ?? signalApiData?.counts?.today_nifty ?? 0);
  const todaySensexCount = Number(wsSignalCounts.today_sensex ?? signalApiData?.counts?.today_sensex ?? 0);
  const activeNiftySig = displayedSignals.find((r) => r.instrument === 'NIFTY' && r.is_active)
    || wsSignalHistory.find((r) => r.instrument === 'NIFTY' && r.is_active)
    || null;
  const activeSensexSig = displayedSignals.find((r) => r.instrument === 'SENSEX' && r.is_active)
    || wsSignalHistory.find((r) => r.instrument === 'SENSEX' && r.is_active)
    || null;

  return (
    <div className="space-y-5 pb-6">
      {/* Executive Header Bar */}
      <div className="rounded-2xl bg-gradient-to-r from-slate-950 via-slate-900 to-indigo-950 text-white px-5 py-4 flex flex-wrap items-center justify-between gap-3 shadow-lg border border-slate-800">
        <div className="flex items-center gap-3.5">
          <div className="p-2.5 rounded-xl bg-indigo-500/20 border border-indigo-400/40">
            <Compass className="w-6 h-6 text-indigo-300" />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-lg font-black tracking-tight">Market Bias &amp; Discipline Coach</h2>
              <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/40">
                ₹0 Deterministic
              </span>
              {marketBiasData?.is_market_live === false ? (
                <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-400/40">
                  MARKET CLOSED · EOD SNAPSHOT
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/25 text-emerald-200 border border-emerald-400/50">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  LIVE
                </span>
              )}
              {indiaVix?.available && (
                <span
                  title={`India VIX (${indiaVix.state}) — Prev Close: ${indiaVix.prev_close}`}
                  className={`text-xs font-black tabular-nums px-2.5 py-0.5 rounded-full border ${
                    indiaVix.state === 'SURGING'
                      ? 'bg-rose-500/30 text-rose-200 border-rose-400/60 animate-pulse'
                      : indiaVix.state === 'ELEVATED'
                        ? 'bg-amber-500/25 text-amber-200 border-amber-400/50'
                        : 'bg-sky-500/20 text-sky-200 border-sky-400/40'
                  }`}
                >
                  VIX {fmtNum(indiaVix.ltp, 2)} ({fmtSigned(indiaVix.change_pct, 2)}% · {indiaVix.state})
                </span>
              )}
            </div>
            <div className="text-xs font-medium text-slate-300 mt-0.5">
              1-min 9/21/50/200 EMA · Futures VWAP / ORB · ATM±5 OI/PCR · NIFTY Fut CVD ({marketBiasData?.nifty_fut_symbol || '--'})
              {marketBiasData?.updated_time ? ` · Updated ${marketBiasData.updated_time}` : ''}
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Focus Toggle */}
          <div className="inline-flex rounded-xl bg-slate-800/90 p-1 border border-slate-700 text-xs font-bold">
            {['BOTH', 'NIFTY', 'SENSEX'].map((v) => (
              <button
                key={v}
                onClick={() => setFocusView(v)}
                className={`px-3 py-1 rounded-lg transition-all cursor-pointer ${
                  focusView === v ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-300 hover:text-white'
                }`}
              >
                {v === 'BOTH' ? 'Both' : v}
              </button>
            ))}
          </div>

          <button
            onClick={toggleExpandAll}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 cursor-pointer"
          >
            <Eye className="w-3.5 h-3.5" />
            <span>{allExpanded ? 'Collapse Details' : 'Expand All'}</span>
          </button>

          <button
            onClick={() => handleSaveConfig({ telegram_alerts_enabled: !config.telegram_alerts_enabled })}
            disabled={saving}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
              config.telegram_alerts_enabled
                ? 'bg-emerald-600/30 text-emerald-200 border-emerald-400/50 hover:bg-emerald-600/40'
                : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
            }`}
          >
            {config.telegram_alerts_enabled ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
            <span>TG: {config.telegram_alerts_enabled ? 'ON' : 'OFF'}</span>
          </button>

          <button
            onClick={handleTestTelegram}
            disabled={testingTg}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 text-sky-300 border border-sky-500/40 hover:bg-slate-700 cursor-pointer disabled:opacity-60"
            title="Send a 1-click test alert to Telegram"
          >
            <Send className={`w-3.5 h-3.5 ${testingTg ? 'animate-pulse' : ''}`} />
            <span>{testingTg ? 'Sending...' : 'Test TG'}</span>
          </button>

          <button
            onClick={handleWarmup}
            disabled={warmingUp}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${warmingUp ? 'animate-spin' : ''}`} />
            <span>{warmingUp ? 'Syncing...' : 'Warmup 1m EMA'}</span>
          </button>

          <button
            onClick={() => setShowSettings((s) => !s)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
              showSettings ? 'bg-white text-slate-900 border-white' : 'bg-slate-800 text-slate-200 border-slate-700 hover:bg-slate-700'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Rules</span>
          </button>
        </div>
      </div>

      {/* EOD Anti-Overnight Banner */}
      {eodAlert && (
        <div className={`rounded-2xl border-2 px-5 py-3.5 flex items-center gap-3 shadow-sm ${
          eodAlert.severity === 'URGENT'
            ? 'bg-rose-600 text-white border-rose-700 animate-pulse'
            : 'bg-amber-100 text-amber-950 border-amber-400'
        }`}>
          <Clock className="w-6 h-6 shrink-0" />
          <div className="text-sm font-black">{eodAlert.message}</div>
        </div>
      )}

      {/* Interactive Rules Drawer */}
      {showSettings && (
        <div className="rounded-2xl bg-white border-2 border-indigo-200 p-5 shadow-md space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm font-black uppercase tracking-wider text-slate-800">Coach Alert Rules &amp; Thresholds</span>
            <span className="text-xs font-semibold text-slate-500">Per-order TG spam remains OFF automatically</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 text-xs">
            <label className="space-y-1.5">
              <div className="flex justify-between font-bold text-slate-700">
                <span>Mild Badge (±)</span>
                <span className="text-amber-700 tabular-nums">{draftCfg.mild_threshold}</span>
              </div>
              <input
                type="range" min="15" max="60" step="5"
                value={draftCfg.mild_threshold}
                onChange={(e) => setDraftCfg({ ...draftCfg, mild_threshold: Number(e.target.value) })}
                className="w-full accent-amber-500 cursor-pointer"
              />
            </label>
            <label className="space-y-1.5">
              <div className="flex justify-between font-bold text-slate-700">
                <span>Loud / TG Alert (±)</span>
                <span className="text-rose-700 tabular-nums">{draftCfg.strong_threshold}</span>
              </div>
              <input
                type="range" min="35" max="85" step="5"
                value={draftCfg.strong_threshold}
                onChange={(e) => setDraftCfg({ ...draftCfg, strong_threshold: Number(e.target.value) })}
                className="w-full accent-rose-600 cursor-pointer"
              />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-700">Cooldown (seconds)</span>
              <input
                type="number"
                value={draftCfg.cooldown_seconds}
                onChange={(e) => setDraftCfg({ ...draftCfg, cooldown_seconds: Number(e.target.value) })}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-bold tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-700">EOD Warning (IST)</span>
              <input
                type="text"
                value={draftCfg.eod_warn_time}
                onChange={(e) => setDraftCfg({ ...draftCfg, eod_warn_time: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-bold tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-700">EOD Urgent (IST)</span>
              <input
                type="text"
                value={draftCfg.eod_urgent_time}
                onChange={(e) => setDraftCfg({ ...draftCfg, eod_urgent_time: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-bold tabular-nums"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-5 text-xs pt-2 border-t border-slate-200">
            <label className="inline-flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={!!draftCfg.notify_regime_flips}
                onChange={(e) => setDraftCfg({ ...draftCfg, notify_regime_flips: e.target.checked })}
              />
              <span>Telegram on ±{draftCfg.strong_threshold} Regime Flip</span>
            </label>
            <label className="inline-flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={!!draftCfg.sensex_use_nifty_proxy}
                onChange={(e) => setDraftCfg({ ...draftCfg, sensex_use_nifty_proxy: e.target.checked })}
              />
              <span>Give SENSEX 10% NIFTY Fut Proxy Weight</span>
            </label>
            <label className="inline-flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={!!draftCfg.monitor_paper}
                onChange={(e) => setDraftCfg({ ...draftCfg, monitor_paper: e.target.checked })}
              />
              <span>Also monitor Paper trades</span>
            </label>
            <label className="inline-flex items-center gap-2 font-bold text-slate-700">
              <span>FUT Symbol Override:</span>
              <input
                type="text"
                placeholder="Auto"
                value={draftCfg.nifty_fut_override || ''}
                onChange={(e) => setDraftCfg({ ...draftCfg, nifty_fut_override: e.target.value })}
                className="w-44 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-bold"
              />
            </label>
            <button
              onClick={() => handleSaveConfig()}
              disabled={saving}
              className="ml-auto px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black cursor-pointer shadow-sm"
            >
              {saving ? 'Saving...' : 'Save Rules'}
            </button>
          </div>
        </div>
      )}

      {/* Main Verdict Cards */}
      <div className={`grid gap-5 ${focusView === 'BOTH' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'}`}>
        {(focusView === 'BOTH' || focusView === 'NIFTY') && (
          <VerdictCard
            verdict={niftyVerdict}
            orderflow={orderflow}
            alignment={alignment.NIFTY}
            mildThr={mildThr}
            strongThr={strongThr}
            expandAllSignal={expandAllSignal}
            isFocused={focusView === 'NIFTY'}
          />
        )}
        {(focusView === 'BOTH' || focusView === 'SENSEX') && (
          <VerdictCard
            verdict={sensexVerdict}
            orderflow={orderflow}
            alignment={alignment.SENSEX}
            mildThr={mildThr}
            strongThr={strongThr}
            expandAllSignal={expandAllSignal}
            isFocused={focusView === 'SENSEX'}
          />
        )}
      </div>

      {/* NIFTY Futures Smart Proxy Orderflow Telemetry Strip */}
      <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3.5">
          <div className="flex items-center gap-2.5 flex-wrap">
            <Activity className="w-5 h-5 text-indigo-600" />
            <span className="text-sm font-black uppercase tracking-wider text-slate-900">
              NIFTY Futures Proxy Orderflow — {orderflow.symbol || 'Pending'}
            </span>
            <span className={`px-2.5 py-0.5 rounded-full text-xs font-black ${
              orderflow.is_live_tick ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-amber-100 text-amber-800 border border-amber-300'
            }`}>
              {orderflow.is_live_tick ? 'LIVE WS EST.' : 'EOD / SEEDED'}
            </span>
            {orderflow.is_live_tick && (
              <span
                title="Percentage of live Futures ticks classified using Ask/Bid quote-rule (remainder used tick-rule fallback)."
                className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-300 tabular-nums"
              >
                Quote-Rule: {Number(orderflow.quote_rule_pct || 0).toFixed(0)}%
              </span>
            )}
            {orderflow.divergence && (
              <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-amber-100 text-amber-900 border border-amber-400">
                ⚡ {orderflow.divergence.replace('_', ' ')}
              </span>
            )}
          </div>
          <span className="text-xs font-semibold text-slate-500 tabular-nums">
            Volume Today: <strong className="text-slate-800">{fmtCompact(orderflow.vol_today)}</strong>
            {orderflow.seconds_since_tick !== null && orderflow.seconds_since_tick !== undefined
              ? ` · Last FUT tick: ${orderflow.seconds_since_tick}s ago`
              : ''}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <MetricTile
            label="FUT LTP"
            value={orderflow.ltp ? `₹${fmtNum(orderflow.ltp, 2)}` : '--'}
            sub={`VWAP: ₹${orderflow.vwap ? fmtNum(orderflow.vwap, 2) : '--'}`}
            tone={(orderflow.ltp || 0) >= (orderflow.vwap || 0) ? 'emerald' : 'rose'}
          />
          <MetricTile
            label="Rolling 3m (180s)"
            value={fmtCompactSigned(orderflow.cvd_3m)}
            sub={orderflow.bar_3m_label ? `Bar ${orderflow.bar_3m_label}: ${fmtCompactSigned(orderflow.bar_3m_delta)}` : 'Sliding window'}
            tone={(orderflow.cvd_3m || 0) >= 0 ? 'emerald' : 'rose'}
          />
          <MetricTile
            label="Rolling 5m (300s)"
            value={fmtCompactSigned(orderflow.cvd_5m)}
            sub={orderflow.bar_5m_label ? `Bar ${orderflow.bar_5m_label}: ${fmtCompactSigned(orderflow.bar_5m_delta)}` : 'Sliding window'}
            tone={(orderflow.cvd_5m || 0) >= 0 ? 'emerald' : 'rose'}
          />
          <MetricTile
            label="Proxy Session CVD"
            value={fmtCompactSigned(orderflow.session_cvd)}
            sub={orderflow.is_live_tick ? 'WS est. (≠ TBT)' : 'Bar-seeded est.'}
            tone={(orderflow.session_cvd || 0) >= 0 ? 'emerald' : 'rose'}
          />
          <MetricTile
            label={orderflow.prev_bar_3m_label ? `Closed 3m (${orderflow.prev_bar_3m_label})` : 'FUT–Spot Basis'}
            value={orderflow.prev_bar_3m_label ? fmtCompactSigned(orderflow.prev_bar_3m_delta) : `${fmtSigned(orderflow.basis, 1)} pts`}
            sub={`Basis: ${fmtSigned(orderflow.basis, 1)} (${fmtSigned(orderflow.basis_shift_3m, 1)})`}
            tone={(orderflow.prev_bar_3m_label ? (orderflow.prev_bar_3m_delta || 0) : (orderflow.basis_shift_3m || 0)) >= 0 ? 'emerald' : 'rose'}
          />
          <MetricTile
            label="1m Vol Ratio"
            value={`${Number(orderflow.vol_ratio_1m || 1).toFixed(2)}×`}
            sub={orderflow.institutional_burst ? 'INSTITUTIONAL BURST' : 'vs 15m avg'}
            tone={orderflow.institutional_burst ? 'amber' : 'slate'}
          />
        </div>
      </div>

      {/* Interactive Bottom Hub */}
      <div className="rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
        {/* Hub Tab Strip */}
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'signals', label: `Signal Log (${todaySignalCount || displayedSignals.length})`, icon: <History className="w-4 h-4" /> },
              { id: 'scorecard', label: 'Scorecard & Episodes', icon: <BarChart3 className="w-4 h-4" /> },
              { id: 'alerts', label: `Alert Log (${recentAlerts.length})`, icon: <ShieldAlert className="w-4 h-4" /> },
              { id: 'flips', label: `Strong Flips (${recentFlips.length})`, icon: <Zap className="w-4 h-4" /> },
              { id: 'positions', label: 'Position Guard', icon: <Wind className="w-4 h-4" /> },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setBottomTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                  bottomTab === tab.id
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
          </div>

          {bottomTab === 'signals' && (
            <button
              onClick={() => fetchSignals()}
              disabled={loadingSignals}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingSignals ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          )}
          {bottomTab === 'scorecard' && (
            <button
              onClick={fetchJournal}
              disabled={loadingJournal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingJournal ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          )}
        </div>

        <div className="p-5">
          {/* Tab 0: Full-Timing Signal Change Log (Bias Coach tab only) */}
          {bottomTab === 'signals' && (
            <div className="space-y-4">
              {/* Active Signal Timing Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {[
                  { label: 'NIFTY Active Signal', sig: activeNiftySig, count: todayNiftyCount },
                  { label: 'SENSEX Active Signal', sig: activeSensexSig, count: todaySensexCount },
                ].map((item) => (
                  <div key={item.label} className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-black uppercase tracking-wide text-slate-500">{item.label}</span>
                      <span className="text-[10px] font-bold text-slate-500 tabular-nums">{item.count} chg today</span>
                    </div>
                    {item.sig ? (
                      <>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`px-2 py-0.5 rounded-full text-[11px] font-black ${signalBadgeClass(item.sig.command_code, item.sig.command_label, item.sig.regime)}`}>
                            {item.sig.command_emoji} {item.sig.command_label}
                          </span>
                          <span className="inline-flex items-center gap-1 text-[10px] font-black text-emerald-700 bg-emerald-100 border border-emerald-300 px-1.5 py-0.5 rounded-full">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            LIVE
                          </span>
                        </div>
                        <div className="text-[11px] font-semibold text-slate-600 tabular-nums">
                          Since {item.sig.start_time} · Running <strong className="text-slate-900">{item.sig.duration_label || fmtDurationSec(item.sig.duration_sec)}</strong>
                        </div>
                      </>
                    ) : (
                      <div className="text-xs font-semibold text-slate-400">Waiting for live market signal...</div>
                    )}
                  </div>
                ))}
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 flex flex-col justify-center">
                  <div className="text-[11px] font-black uppercase tracking-wide text-slate-500">Changes Today</div>
                  <div className="text-2xl font-black tabular-nums text-slate-900 mt-0.5">{todaySignalCount}</div>
                  <div className="text-[11px] font-semibold text-slate-500">NIFTY: {todayNiftyCount} · SENSEX: {todaySensexCount}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 flex flex-col justify-center">
                  <div className="text-[11px] font-black uppercase tracking-wide text-slate-500">Recorded History</div>
                  <div className="text-2xl font-black tabular-nums text-indigo-700 mt-0.5">{displayedSignals.length}</div>
                  <div className="text-[11px] font-semibold text-slate-500">Saved automatically on disk</div>
                </div>
              </div>

              {/* Filter Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <ListFilter className="w-4 h-4 text-slate-500 mr-1" />
                  {['ALL', 'NIFTY', 'SENSEX'].map((inst) => (
                    <button
                      key={inst}
                      onClick={() => setSignalInstFilter(inst)}
                      className={`px-3 py-1 rounded-lg text-xs font-black cursor-pointer transition-all ${
                        signalInstFilter === inst ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {inst}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <Clock className="w-3.5 h-3.5 text-slate-500" />
                  <select
                    value={signalDateFilter}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSignalDateFilter(val);
                      fetchSignals(val);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-bold text-slate-800 cursor-pointer"
                  >
                    <option value="TODAY">Today ({sessionDate || 'Live'})</option>
                    <option value="ALL">All Recorded Days</option>
                    {availableSignalDates
                      .filter((d) => d && d !== sessionDate)
                      .map((d) => (
                        <option key={d} value={d}>{d}</option>
                      ))}
                  </select>
                </div>
              </div>

              {/* Signal Change Timeline Table */}
              {displayedSignals.length === 0 ? (
                <div className="text-sm font-medium text-slate-500 py-10 text-center bg-slate-50 rounded-xl border border-dashed border-slate-300 space-y-1">
                  <div className="font-bold text-slate-700">No signal changes recorded yet for this filter.</div>
                  <div className="text-xs text-slate-500">
                    Every time NIFTY or SENSEX changes signal during live market hours (09:15–15:29 IST), it is recorded here with full start time, end time, duration, score, and spot move.
                  </div>
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200 max-h-[28rem] overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-100 text-slate-700 font-black uppercase sticky top-0 z-10 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2.5 text-left whitespace-nowrap">Date &amp; Timing (IST)</th>
                        <th className="px-3 py-2.5 text-right whitespace-nowrap">Duration</th>
                        <th className="px-3 py-2.5 text-left whitespace-nowrap">Index</th>
                        <th className="px-3 py-2.5 text-left whitespace-nowrap">Signal Change</th>
                        <th className="px-3 py-2.5 text-right whitespace-nowrap">Score</th>
                        <th className="px-3 py-2.5 text-right whitespace-nowrap">Spot (Move)</th>
                        <th className="px-3 py-2.5 text-left">Reason / Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 bg-white">
                      {displayedSignals.map((rec) => {
                        const spotMove = Number(rec.spot_change || 0);
                        const hasEnd = Boolean(rec.end_time);
                        const isLive = Boolean(rec.is_active) && !hasEnd;
                        return (
                          <tr
                            key={rec.id}
                            className={`hover:bg-slate-50 transition-colors ${isLive ? 'bg-indigo-50/35' : ''}`}
                          >
                            <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                              <div className="font-black text-slate-900 flex items-center gap-1.5">
                                <span>{rec.start_time || '--:--:--'}</span>
                                <span className="text-slate-400">→</span>
                                {isLive ? (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-black text-emerald-700 bg-emerald-100 border border-emerald-300 px-1.5 py-0.5 rounded-full">
                                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                    LIVE
                                  </span>
                                ) : (
                                  <span className="text-slate-700">{rec.end_time || 'EOD'}</span>
                                )}
                              </div>
                              <div className="text-[10px] font-semibold text-slate-500 mt-0.5">{rec.date}</div>
                            </td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap font-mono font-bold tabular-nums text-slate-800">
                              {rec.duration_label || fmtDurationSec(rec.duration_sec)}
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <span className={`px-2 py-0.5 rounded-md text-[10px] font-black ${
                                rec.instrument === 'NIFTY'
                                  ? 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                                  : 'bg-purple-100 text-purple-800 border border-purple-200'
                              }`}>
                                {rec.instrument}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {rec.from_label && rec.from_label !== 'START' && (
                                  <>
                                    <span className="text-[10px] font-bold text-slate-500">{rec.from_label}</span>
                                    <span className="text-slate-400 text-[10px]">→</span>
                                  </>
                                )}
                                <span className={`px-2 py-0.5 rounded-full text-[11px] font-black ${signalBadgeClass(rec.command_code, rec.command_label, rec.regime)}`}>
                                  {rec.command_emoji} {rec.command_label}
                                </span>
                                {rec.fast_move && (
                                  <span className="px-1.5 py-0.5 rounded-full text-[9px] font-black bg-amber-300 text-slate-950">
                                    ⚡ FAST
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] font-semibold text-slate-500 mt-0.5">
                                {rec.regime_label || String(rec.regime || '').replace(/_/g, ' ')}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap font-bold tabular-nums text-slate-800">
                              <span>{fmtSigned(rec.entry_score, 0)}</span>
                              {rec.exit_score !== undefined && Number(rec.exit_score) !== Number(rec.entry_score) && (
                                <span className="text-slate-400 font-semibold"> → {fmtSigned(rec.exit_score, 0)}</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
                              <div className="font-bold text-slate-800">
                                {fmtNum(rec.entry_spot, 0)}
                                {rec.exit_spot && Number(rec.exit_spot) !== Number(rec.entry_spot) ? ` → ${fmtNum(rec.exit_spot, 0)}` : ''}
                              </div>
                              {spotMove !== 0 && (
                                <div className={`text-[10px] font-black ${spotMove > 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                                  {fmtSigned(spotMove, 1)} pts
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-slate-600 font-medium max-w-xs truncate" title={rec.headline || ''}>
                              {rec.headline || '--'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Tab 1: Scorecard & Episodes */}
          {bottomTab === 'scorecard' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  { title: 'With the Wind', icon: <CheckCircle2 className="w-5 h-5 text-emerald-600" />, data: ww, box: 'bg-emerald-50/80 border-emerald-300', titleCls: 'text-emerald-900' },
                  { title: 'Against the Wind', icon: <XCircle className="w-5 h-5 text-rose-600" />, data: aw, box: 'bg-rose-50/80 border-rose-300', titleCls: 'text-rose-900' },
                  { title: 'Carried Past 3:25 PM', icon: <Clock className="w-5 h-5 text-amber-600" />, data: c325, box: 'bg-amber-50/80 border-amber-300', titleCls: 'text-amber-900' },
                ].map((c) => (
                  <div key={c.title} className={`rounded-xl border-2 p-4 ${c.box}`}>
                    <div className="flex items-center justify-between mb-2">
                      <span className={`text-sm font-black uppercase ${c.titleCls}`}>{c.title}</span>
                      {c.icon}
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <div className="text-slate-500 font-bold">Trades</div>
                        <div className="text-2xl font-black tabular-nums text-slate-900">{c.data.count || 0}</div>
                      </div>
                      <div>
                        <div className="text-slate-500 font-bold">Win Rate</div>
                        <div className="text-2xl font-black tabular-nums text-slate-900">{Number(c.data.win_rate_pct || 0).toFixed(0)}%</div>
                      </div>
                      <div>
                        <div className="text-slate-500 font-bold">Total P&amp;L</div>
                        <div className={`text-sm font-black tabular-nums ${(c.data.total_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          ₹{Number(c.data.total_pnl || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500 font-bold">Max Loss</div>
                        <div className="text-sm font-black tabular-nums text-rose-700">
                          ₹{Number(c.data.max_loss || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Closed Episodes Table */}
              <div>
                <div className="text-xs font-black uppercase tracking-wider text-slate-600 mb-2">
                  Recent Logged Episodes ({closedEpisodes.length})
                </div>
                {closedEpisodes.length === 0 ? (
                  <div className="text-sm font-medium text-slate-500 py-8 text-center bg-slate-50 rounded-xl border border-dashed border-slate-300">
                    Closed trade episodes will appear here automatically to prove With-the-Wind vs Against-the-Wind performance.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-100 text-slate-700 font-black uppercase">
                        <tr>
                          <th className="px-3 py-2 text-left">Date / Time</th>
                          <th className="px-3 py-2 text-left">Index</th>
                          <th className="px-3 py-2 text-left">Entry Score</th>
                          <th className="px-3 py-2 text-left">Alignment</th>
                          <th className="px-3 py-2 text-right">Alerts</th>
                          <th className="px-3 py-2 text-right">Final P&amp;L</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {closedEpisodes.slice(0, 20).map((ep) => (
                          <tr key={ep.trade_id} className="hover:bg-slate-50 font-semibold">
                            <td className="px-3 py-2 tabular-nums">{ep.date} {ep.entry_time}</td>
                            <td className="px-3 py-2 font-black">{ep.instrument} ({ep.mode})</td>
                            <td className="px-3 py-2 tabular-nums">{fmtSigned(ep.entry_score, 0)} · {(ep.entry_regime || '').replace('_', ' ')}</td>
                            <td className="px-3 py-2">
                              <span className={`px-2 py-0.5 rounded-full text-[11px] font-black ${
                                ep.ever_against_wind || ep.alignment_at_entry === 'AGAINST_WIND'
                                  ? 'bg-rose-100 text-rose-800'
                                  : ep.alignment_at_entry === 'WITH_WIND'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-slate-200 text-slate-700'
                              }`}>
                                {ep.ever_against_wind ? 'AGAINST WIND' : ep.alignment_at_entry}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums">{ep.alerts_fired || 0}</td>
                            <td className={`px-3 py-2 text-right font-black tabular-nums ${(ep.final_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              ₹{Number(ep.final_pnl || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tab 2: Alert Log */}
          {bottomTab === 'alerts' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <ListFilter className="w-4 h-4 text-slate-500 mr-1" />
                {['ALL', 'HIGH', 'MILD', 'EOD', 'FLIPS'].map((f) => (
                  <button
                    key={f}
                    onClick={() => setAlertFilter(f)}
                    className={`px-3 py-1 rounded-lg text-xs font-black cursor-pointer transition-all ${
                      alertFilter === f ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
              {filteredAlerts.length === 0 ? (
                <div className="text-sm font-medium text-slate-500 py-8 text-center bg-slate-50 rounded-xl border border-dashed border-slate-300">
                  No matching alerts yet. Good discipline!
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {filteredAlerts.map((a) => (
                    <div
                      key={a.id}
                      className={`rounded-xl border-2 px-4 py-3 text-xs ${
                        a.severity === 'HIGH'
                          ? 'bg-rose-50 border-rose-300 text-rose-950'
                          : a.severity === 'MILD'
                            ? 'bg-amber-50 border-amber-300 text-amber-950'
                            : 'bg-slate-50 border-slate-200 text-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between font-black text-sm">
                        <span>{a.title}</span>
                        <span className="text-xs tabular-nums opacity-75">{a.time}</span>
                      </div>
                      <div className="mt-1 font-medium leading-relaxed">{a.message}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Tab 3: Regime Flips */}
          {bottomTab === 'flips' && (
            <div className="space-y-2">
              {recentFlips.length === 0 ? (
                <div className="text-sm font-medium text-slate-500 py-8 text-center bg-slate-50 rounded-xl border border-dashed border-slate-300">
                  No major ±{strongThr} regime flips recorded yet in this session.
                </div>
              ) : (
                recentFlips.map((fl, idx) => (
                  <div key={idx} className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className={`text-xs font-black px-2 py-0.5 rounded-full mr-2 ${
                        fl.to_band === 'STRONG_BULL' ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'
                      }`}>
                        {fl.instrument} → {fl.regime.replace('_', ' ')} ({fmtSigned(fl.score, 0)})
                      </span>
                      <span className="text-xs font-semibold text-slate-700">{fl.headline}</span>
                    </div>
                    <span className="text-xs font-bold tabular-nums text-slate-500">{fl.time}</span>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Tab 4: Position Guard Summary */}
          {bottomTab === 'positions' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {['NIFTY', 'SENSEX'].map((inst) => {
                const al = alignment[inst] || {};
                return (
                  <div key={inst} className="rounded-xl border-2 border-slate-200 bg-slate-50 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-lg font-black text-slate-900">{inst} Live Exposure</span>
                      <span className="text-xs font-black px-2.5 py-1 rounded-full bg-white border border-slate-300 text-slate-800">
                        {al.has_positions ? `${al.open_legs} Leg(s) · ${al.mode || 'LIVE'}` : 'FLAT'}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <MetricTile label="Net Delta" value={fmtSigned(al.net_delta, 2)} tone={(al.net_delta || 0) >= 0 ? 'emerald' : 'rose'} />
                      <MetricTile label="Skew Ratio" value={`${Number(al.skew_ratio || 1).toFixed(1)}×`} tone={(al.skew_ratio || 1) >= 2.5 ? 'rose' : 'slate'} />
                      <MetricTile label="Open MTM" value={`₹${Number(al.total_mtm || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`} tone={(al.total_mtm || 0) >= 0 ? 'emerald' : 'rose'} />
                    </div>
                    <div className="text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg px-3 py-2">
                      {al.message || 'No open positions.'}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
