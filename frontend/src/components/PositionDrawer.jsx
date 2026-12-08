import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronUp,
  ChevronDown,
  AlertCircle,
  XCircle,
  Eye,
  EyeOff,
  ArrowRight,
  Target,
  ShieldAlert,
  Check,
  X,
  Edit2,
  Trash2,
  TrendingUp,
  Layers,
  Activity
} from 'lucide-react';

const parsePositionStrike = (pos) => {
  if (pos?.strike && !isNaN(Number(pos.strike))) return Number(pos.strike);
  const sym = String(pos?.symbol || '').trim().toUpperCase();
  const xtsMatch = sym.match(/(?:CE|PE)\s+(\d{4,6})/i);
  if (xtsMatch) return parseInt(xtsMatch[1], 10);
  const stripped = sym.replace(/^(?:NSE:|BSE:)?(?:NIFTY|SENSEX)\d{2}(?:[A-Z]{3}|[1-9OND]\d{2})/, '');
  const fyersMatch = stripped.match(/(\d{4,6})\s*(?:CE|PE)/i) || sym.match(/(\d{4,6})\s*(?:CE|PE)/i);
  if (fyersMatch) return parseInt(fyersMatch[1], 10);
  const nums = (stripped || sym).match(/\d{4,5}/g) || [];
  const nonYear = nums.filter((n) => !['2024', '2025', '2026', '2027', '2028'].includes(n));
  return nonYear.length ? parseInt(nonYear[nonYear.length - 1], 10) : 0;
};

const StrikeLtpDropdown = ({
  candidates = [],
  selectedCandidate,
  onChange,
  variant = 'closer',
  formatCurrency,
  title
}) => {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0, openUp: false });
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  const isCloser = variant === 'closer';
  const triggerClasses = isCloser
    ? 'text-emerald-700 bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/50'
    : 'text-orange-600 bg-orange-500/15 hover:bg-orange-500/25 border-orange-300/80';

  const activeItemClasses = isCloser
    ? 'bg-emerald-50 text-emerald-800 font-bold'
    : 'bg-orange-50 text-orange-700 font-bold';

  const priceClasses = isCloser ? 'text-emerald-700' : 'text-orange-600';

  const updatePosition = () => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const menuHeight = Math.min(240, Math.max(48, candidates.length * 32 + 10));
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < menuHeight + 12 && rect.top > spaceBelow;
    const menuWidth = 196;
    const left = Math.min(rect.left, window.innerWidth - menuWidth - 12);

    setMenuPos({
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      left: Math.max(8, left),
      openUp
    });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();

    const handleOutside = (e) => {
      if (
        triggerRef.current?.contains(e.target) ||
        menuRef.current?.contains(e.target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleEscape = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const handleScrollOrResize = (e) => {
      if (menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [open, candidates.length]);

  const ltpLabel = selectedCandidate ? formatCurrency(selectedCandidate.ltp) : '--';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={candidates.length === 0}
        onClick={() => setOpen((prev) => !prev)}
        title={title}
        className={`inline-flex items-center justify-between gap-2 px-2 h-7 min-w-[68px] rounded-md border text-xs font-semibold tabular-nums transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${triggerClasses}`}
      >
        <span>{ltpLabel}</span>
        <ChevronDown className={`w-3 h-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open &&
        candidates.length > 0 &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              left: `${menuPos.left}px`,
              top: `${menuPos.top}px`,
              transform: menuPos.openUp ? 'translateY(-100%)' : 'none',
              zIndex: 9999
            }}
            className="w-[196px] max-h-60 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-xl"
          >
            {candidates.map((c) => {
              const isSelected = c.symbol === selectedCandidate?.symbol;
              return (
                <button
                  key={c.symbol}
                  type="button"
                  onClick={() => {
                    onChange(c.symbol);
                    setOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 text-left text-[11px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    isSelected ? activeItemClasses : 'text-slate-700 hover:bg-slate-50 font-medium'
                  }`}
                >
                  <span className="truncate">
                    {c.strike.toLocaleString('en-IN')} {c.optType}
                    {c.inPos ? ' ★' : ''}
                  </span>
                  <span className={`tabular-nums font-semibold shrink-0 ${priceClasses}`}>
                    {c.isEst ? '~' : ''}₹{formatCurrency(c.ltp)}
                  </span>
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
};

export default function PositionDrawer({
  positions = [],
  bookedPositions = [],
  mtm,
  onExitPosition,
  onSquareOffAll,
  onQuickBook,
  onSquareOffStrategy,
  isPaperMode,
  strikesCache = { NIFTY: [], SENSEX: [] },
  niftyOverview,
  sensexOverview,
  onRollPosition,
  onSetTargetSL,
  onUpdatePaperMargin,
  globalTarget = null,
  globalSL = null,
  globalTargetPct = 100,
  globalSlPct = 100,
  onSetGlobalTargetSL,
  onOpenMtmChart,
  onOpenPayoff
}) {
  const [isOpen, setIsOpen] = useState(false); // Default hidden on open; user clicks to open
  const [selectedStrategy, setSelectedStrategy] = useState('ALL'); // 'ALL' | 'RANGEFLOW' | 'STRADDLE' | 'MANUAL'
  const [bookingPct, setBookingPct] = useState(null);
  const [showPaperMarginModal, setShowPaperMarginModal] = useState(false);
  const [customPaperMargin, setCustomPaperMargin] = useState('1000000');
  const [showTargetModal, setShowTargetModal] = useState(false);
  const [targetInput, setTargetInput] = useState('');
  const [targetPct, setTargetPct] = useState(100);
  const [showSlModal, setShowSlModal] = useState(false);
  const [slInput, setSlInput] = useState('');
  const [slPct, setSlPct] = useState(100);
  const [isMtmHidden, setIsMtmHidden] = useState(() => {
    try {
      return localStorage.getItem('optalgoflow_hide_mtm') === 'true';
    } catch {
      return false;
    }
  });

  // Number comma formatter with Indian numbering system (e.g. 24,074.20)
  const formatCurrency = (val) => {
    if (val === undefined || val === null || isNaN(val)) return '0.00';
    const num = Number(val);
    return Math.abs(num).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  };

  // Universal Action state per position: { [symbol]: { actionLots, actionPct, closerStrikeSymbol, awayStrikeSymbol, targetVal, editingTarget, slVal, editingSL } }
  const [posActionState, setPosActionState] = useState({});

  const toggleHideMtm = () => {
    setIsMtmHidden((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('optalgoflow_hide_mtm', String(next));
      } catch {}
      return next;
    });
  };

  const handleQuickBook = async (pct) => {
    if (!onQuickBook || positions.length === 0 || bookingPct !== null) return;
    setBookingPct(pct);
    try {
      await onQuickBook(pct);
    } finally {
      setBookingPct(null);
    }
  };

  const totalPnl = mtm?.total_pnl || 0;
  const isPnlPositive = totalPnl >= 0;

  // Strategy Isolation counts & filtered positions
  const rangeflowCount = positions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'RANGEFLOW').length;
  const straddleCount = positions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'STRADDLE').length;
  const vwapCount = positions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'VWAP').length;
  const deltaNeutralCount = positions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'DELTA_NEUTRAL').length;
  const martingaleCount = positions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'MARTINGALE').length;
  const manualCount = positions.filter((p) => !(p.strategy_tag) || (p.strategy_tag || '').toUpperCase() === 'MANUAL').length;

  useEffect(() => {
    if (selectedStrategy !== 'ALL' && positions.length > 0) {
      const hasMatch = positions.some((p) => (p.strategy_tag || 'MANUAL').toUpperCase() === selectedStrategy);
      if (!hasMatch) {
        setSelectedStrategy('ALL');
      }
    }
  }, [positions, selectedStrategy]);

  const filteredPositions = positions.filter((p) => {
    if (selectedStrategy === 'ALL') return true;
    const tag = (p.strategy_tag || 'MANUAL').toUpperCase();
    return tag === selectedStrategy;
  });

  const filteredBookedPositions = React.useMemo(() => {
    const list = bookedPositions.filter((b) => {
      if (selectedStrategy === 'ALL') return true;
      const tag = (b.strategy_tag || 'MANUAL').toUpperCase();
      return tag === selectedStrategy;
    });
    return [...list].sort((a, b) => {
      // Closed positions sorted by most realized P&L magnitude / strike descending
      if ((a.status === 'PARTIAL') !== (b.status === 'PARTIAL')) {
        return a.status === 'PARTIAL' ? -1 : 1;
      }
      return parsePositionStrike(b) - parsePositionStrike(a);
    });
  }, [bookedPositions, selectedStrategy]);

  const totalBookedRealized = filteredBookedPositions.reduce((acc, b) => acc + (Number(b.realized_pnl) || 0), 0);

  const strategyPnl = filteredPositions.reduce((acc, p) => acc + (p.pnl || 0), 0);

  // Ranked positions sorting:
  // 1. SHORT First, then LONG
  // 2. In SHORT: CEs (Biggest Strike first -> descending), then PEs (Biggest Strike first -> descending)
  // 3. In LONG: CEs (Biggest Strike first -> descending), then PEs (Biggest Strike first -> descending)
  const sortedPositions = React.useMemo(() => {
    const getOptType = (p) => {
      return (p.option_type || (p.symbol?.toUpperCase().includes('CE') ? 'CE' : 'PE')).toUpperCase();
    };

    return [...filteredPositions].sort((a, b) => {
      const isShortA = a.action === 'SELL' || a.qty < 0;
      const isShortB = b.action === 'SELL' || b.qty < 0;

      // 1. SHORT first, then LONG
      if (isShortA !== isShortB) {
        return isShortA ? -1 : 1;
      }

      // 2. CEs first, then PEs
      const optA = getOptType(a);
      const optB = getOptType(b);
      if (optA !== optB) {
        return optA === 'CE' ? -1 : 1;
      }

      // 3. Biggest strike first -> descending order (e.g. 25750, 25700, 25550)
      const strikeA = parsePositionStrike(a);
      const strikeB = parsePositionStrike(b);
      return strikeB - strikeA;
    });
  }, [filteredPositions]);

  // Helper: extract strike and build Closer / Away strike candidates with LTP
  const getStrikeCandidates = (pos) => {
    const inst = pos.instrument || (pos.symbol.includes('SENSEX') ? 'SENSEX' : 'NIFTY');
    const overview = inst === 'SENSEX' ? sensexOverview : niftyOverview;
    const atm = overview?.atm_strike || (inst === 'SENSEX' ? 83900 : 25800);
    const step = inst === 'SENSEX' ? 100 : 50;

    let strike = parsePositionStrike(pos);
    if (!strike) strike = atm;

    const optType = pos.option_type || (pos.symbol.toUpperCase().includes('CE') ? 'CE' : 'PE');
    const cacheList = strikesCache && strikesCache[inst] ? strikesCache[inst] : [];

    // Derive exact FYERS prefix (including expiry code) from cached strikes when available
    let fyersPrefix = inst === 'SENSEX' ? 'BSE:SENSEX' : 'NSE:NIFTY';
    if (cacheList.length > 0) {
      const sample = cacheList.find((r) => r.ce_symbol && r.strike);
      if (sample) {
        const idx = sample.ce_symbol.indexOf(`${sample.strike}CE`);
        if (idx > 0) fyersPrefix = sample.ce_symbol.slice(0, idx);
      }
    }

    // Build comprehensive strike map including:
    // 1. All cached option chain strikes (ATM +- 20+)
    // 2. All strikes currently present in positions table for this instrument & option type
    // 3. Contiguous +-20 steps around current strike & ATM so no strike is ever skipped
    const byStrike = new Map();
    const posStrikeSet = new Set();

    positions.forEach((p) => {
      const pInst = p.instrument || (String(p.symbol || '').toUpperCase().includes('SENSEX') ? 'SENSEX' : 'NIFTY');
      const pOpt = (p.option_type || (String(p.symbol || '').toUpperCase().includes('CE') ? 'CE' : 'PE')).toUpperCase();
      if (pInst !== inst || pOpt !== optType) return;
      const pStrike = parsePositionStrike(p);
      if (!pStrike) return;
      posStrikeSet.add(pStrike);
      if (pStrike === strike) return;
      byStrike.set(pStrike, {
        strike: pStrike,
        ltp: Number(p.ltp) || 0.5,
        symbol: p.symbol,
        optType,
        inPos: true
      });
    });

    cacheList.forEach((r) => {
      if (!r.strike || r.strike === strike) return;
      const ltp = optType === 'CE' ? r.ce_ltp : r.pe_ltp;
      const targetSymbol = optType === 'CE' ? r.ce_symbol : r.pe_symbol;
      byStrike.set(r.strike, {
        strike: r.strike,
        ltp,
        symbol: targetSymbol,
        optType,
        inPos: posStrikeSet.has(r.strike)
      });
    });

    const minBound = Math.min(atm, strike) - 15 * step;
    const maxBound = Math.max(atm, strike) + 15 * step;
    for (let s = minBound; s <= maxBound; s += step) {
      if (s <= 0 || s === strike || byStrike.has(s)) continue;
      const stepsDiff = (s - strike) / step;
      const isCloserDir = optType === 'PE' ? s > strike : s < strike;
      const estLtp = isCloserDir
        ? Math.max(1.0, Math.round((Number(pos.ltp || 20) * (1 + Math.abs(stepsDiff) * 0.15)) * 100) / 100)
        : Math.max(0.5, Math.round((Number(pos.ltp || 20) * Math.max(0.1, 1 - Math.abs(stepsDiff) * 0.10)) * 100) / 100);
      byStrike.set(s, {
        strike: s,
        ltp: estLtp,
        symbol: `${fyersPrefix}${s}${optType}`,
        optType,
        inPos: posStrikeSet.has(s),
        isEst: true
      });
    }

    const closerStrikes = [];
    const awayStrikes = [];
    byStrike.forEach((item) => {
      if (optType === 'PE') {
        if (item.strike > strike) closerStrikes.push(item);
        else awayStrikes.push(item);
      } else {
        if (item.strike < strike) closerStrikes.push(item);
        else awayStrikes.push(item);
      }
    });

    // Sort: closest to current strike first
    closerStrikes.sort((a, b) => Math.abs(a.strike - strike) - Math.abs(b.strike - strike));
    awayStrikes.sort((a, b) => Math.abs(a.strike - strike) - Math.abs(b.strike - strike));

    return { strike, optType, closerStrikes, awayStrikes, inst };
  };

  // Universal Position Action State helpers (Universal Lots for Move, Target, SL, Exit)
  const getPosActionState = (pos) => {
    const absLots = Math.max(1, Math.abs(pos.lots) || 1);
    const existing = posActionState[pos.symbol] || {};
    return {
      actionLots: existing.actionLots !== undefined ? Math.min(absLots, existing.actionLots) : absLots,
      actionPct: existing.actionPct !== undefined ? existing.actionPct : 100,
      closerStrikeSymbol: existing.closerStrikeSymbol || '',
      awayStrikeSymbol: existing.awayStrikeSymbol || '',
      editingTarget: !!existing.editingTarget,
      editingSL: !!existing.editingSL,
      targetVal: existing.targetVal !== undefined ? existing.targetVal : (pos.target !== undefined && pos.target !== null ? String(pos.target) : ''),
      slVal: existing.slVal !== undefined ? existing.slVal : (pos.sl !== undefined && pos.sl !== null ? String(pos.sl) : '')
    };
  };

  const updatePosActionState = (symbol, updates) => {
    setPosActionState((prev) => ({
      ...prev,
      [symbol]: { ...(prev[symbol] || {}), ...updates }
    }));
  };

  const executeRoll = (pos, type, targetCandidate, lots) => {
    if (!targetCandidate || !targetCandidate.symbol) {
      alert(`Please select a ${type === 'closer' ? 'closer' : 'farther'} strike from the dropdown.`);
      return;
    }

    const lotCount = Math.max(1, parseInt(lots, 10) || 1);
    const inst = pos.instrument || ((pos.symbol || '').toUpperCase().includes('SENSEX') ? 'SENSEX' : 'NIFTY');
    const lotSize = inst === 'SENSEX' ? 20 : 65;
    const qty = lotCount * lotSize;

    console.log(`[PositionDrawer] executeRoll: ${type}`, { pos, targetCandidate, lots: lotCount, qty, inst });

    if (onRollPosition) {
      onRollPosition({
        symbol: pos.symbol,
        target_symbol: targetCandidate.symbol,
        action: pos.action || (pos.qty > 0 ? 'BUY' : 'SELL'),
        lots: lotCount,
        qty: qty,
        current_ltp: Number(pos.ltp) || 0.5,
        target_ltp: Number(targetCandidate.ltp) || 0.5,
        instrument: inst
      });
    }
  };

  const clearTarget = (pos) => {
    updatePosActionState(pos.symbol, { editingTarget: false, targetVal: '' });
    if (onSetTargetSL) {
      onSetTargetSL(pos.symbol, null, pos.sl ?? null, null, pos.sl_lots ?? null);
    }
  };

  const clearSL = (pos) => {
    updatePosActionState(pos.symbol, { editingSL: false, slVal: '' });
    if (onSetTargetSL) {
      onSetTargetSL(pos.symbol, pos.target ?? null, null, pos.target_lots ?? null, null);
    }
  };

  const saveTarget = (pos, pAction) => {
    const curState = posActionState[pos.symbol] || {};
    const rawVal = String(curState.targetVal !== undefined ? curState.targetVal : (pAction?.targetVal ?? '')).trim();
    if (rawVal === '' && pos.target) {
      clearTarget(pos);
      return;
    }
    const val = parseFloat(rawVal);
    if (isNaN(val) || val <= 0) {
      alert(`Please enter a valid positive Target price for ${pos.symbol}`);
      return;
    }
    const lotsToUse = curState.actionLots !== undefined ? curState.actionLots : pAction?.actionLots;
    if (onSetTargetSL) {
      onSetTargetSL(pos.symbol, val, pos.sl ?? null, lotsToUse, pos.sl_lots ?? null);
    }
    updatePosActionState(pos.symbol, { editingTarget: false, targetVal: String(val) });
  };

  const saveSL = (pos, pAction) => {
    const curState = posActionState[pos.symbol] || {};
    const rawVal = String(curState.slVal !== undefined ? curState.slVal : (pAction?.slVal ?? '')).trim();
    if (rawVal === '' && pos.sl) {
      clearSL(pos);
      return;
    }
    const val = parseFloat(rawVal);
    if (isNaN(val) || val <= 0) {
      alert(`Please enter a valid positive Stop Loss price for ${pos.symbol}`);
      return;
    }
    const lotsToUse = curState.actionLots !== undefined ? curState.actionLots : pAction?.actionLots;
    if (onSetTargetSL) {
      onSetTargetSL(pos.symbol, pos.target ?? null, val, pos.target_lots ?? null, lotsToUse);
    }
    updatePosActionState(pos.symbol, { editingSL: false, slVal: String(val) });
  };

  return (
    <div className="fixed bottom-0 left-0 right-0 z-30 transition-all duration-300">
      {/* Docked Summary Bar */}
      <div className="glass-panel border-t border-slate-300/80 px-4 py-2.5 flex items-center justify-between gap-2 flex-nowrap overflow-x-auto whitespace-nowrap shadow-2xl bg-white/95 backdrop-blur-md">
        {/* Left: Open Drawer Toggle & Position Count */}
        <div className="flex items-center gap-3">
          <button
            onClick={() => setIsOpen(!isOpen)}
            className="flex items-center gap-1.5 px-3 py-1 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg border border-slate-300 transition-all cursor-pointer shadow-xs active:scale-95"
          >
            {isOpen ? <ChevronDown className="w-4 h-4 text-blue-600" /> : <ChevronUp className="w-4 h-4 text-blue-600" />}
            <span>Net Positions ({positions.length}) {isPaperMode ? '(Paper)' : '(Live)'}</span>
          </button>

          <button
            onClick={() => {
              if (onOpenPayoff) onOpenPayoff();
            }}
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold rounded-lg border transition-all cursor-pointer shadow-xs active:scale-95 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border-indigo-200"
            title="Open Full-Screen Payoff Graph, Breakevens, Matrix Table & Greeks"
          >
            <TrendingUp className="w-3.5 h-3.5 text-indigo-500" />
            <span>Payoff & Breakeven</span>
          </button>
        </div>

        {/* Center: Total MTM with Eye Toggle Button, Target, SL & MTM Chart Buttons */}
        <div className="flex items-center gap-1.5 flex-nowrap shrink-0">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-tight whitespace-nowrap">Total Net MTM:</span>
          <span
            className={`tabular-nums text-sm font-extrabold px-2.5 py-0.5 rounded-lg border shadow-xs min-w-[85px] text-center whitespace-nowrap ${
              isPnlPositive
                ? 'text-emerald-800 bg-emerald-50 border-emerald-300'
                : 'text-rose-800 bg-rose-50 border-rose-300'
            }`}
          >
            {isMtmHidden ? '••••••' : `${isPnlPositive ? '+' : '-'}₹${formatCurrency(totalPnl)}`}
          </span>

          {/* Eye Button to Hide/Show MTM */}
          <button
            onClick={toggleHideMtm}
            className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md border border-slate-200 transition-colors cursor-pointer"
            title={isMtmHidden ? 'Click to Show MTM' : 'Click to Hide MTM'}
          >
            {isMtmHidden ? <EyeOff className="w-3.5 h-3.5 text-slate-600" /> : <Eye className="w-3.5 h-3.5 text-slate-500" />}
          </button>

          {/* Instant 1-Click Partial / Full Booking Buttons (25%, 50%, 100%) beside Total Net MTM */}
          <div className="flex items-center gap-1 bg-slate-100/90 border border-slate-200 rounded-lg px-1.5 py-0.5 whitespace-nowrap shadow-2xs">
            <span className="text-[10px] font-extrabold text-slate-500 uppercase tracking-tight">Book:</span>
            {[25, 50, 100].map((pct) => (
              <button
                key={pct}
                type="button"
                disabled={positions.length === 0 || bookingPct !== null}
                onClick={() => handleQuickBook(pct)}
                className={`px-1.5 py-0.5 text-[10px] font-extrabold rounded transition-all cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed ${
                  pct === 100
                    ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-2xs'
                    : pct === 50
                    ? 'bg-amber-500 hover:bg-amber-600 text-white shadow-2xs'
                    : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-2xs'
                }`}
                title={
                  positions.length === 0
                    ? 'No open positions to book'
                    : `Instantly book ${pct}% of all open positions (no confirmation)`
                }
              >
                {bookingPct === pct ? '...' : `${pct}%`}
              </button>
            ))}
          </div>

          {/* Target Button Beside Total MTM */}
          <div className="flex items-center whitespace-nowrap">
            {globalTarget !== null && globalTarget !== undefined ? (
              <div className="flex items-center bg-emerald-50 text-emerald-800 border border-emerald-300 rounded-lg px-2 py-0.5 text-xs font-bold shadow-xs">
                <button
                  onClick={() => {
                    setTargetInput(String(globalTarget));
                    setTargetPct(globalTargetPct || 100);
                    setShowTargetModal(true);
                  }}
                  className="flex items-center gap-1 hover:underline cursor-pointer"
                  title="Click to adjust Target MTM"
                >
                  <Target className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Target: +₹{formatCurrency(globalTarget)}{globalTargetPct && globalTargetPct < 100 ? ` (${globalTargetPct}%)` : ''}</span>
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onSetGlobalTargetSL) onSetGlobalTargetSL(null, globalSL, globalTargetPct || 100, globalSlPct || 100);
                  }}
                  className="ml-1.5 p-0.5 hover:bg-emerald-200/60 rounded text-emerald-700 cursor-pointer"
                  title="Cancel Target MTM"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => {
                  setTargetInput(totalPnl > 0 ? String(Math.round(totalPnl + 10000)) : '25000');
                  setTargetPct(globalTargetPct || 100);
                  setShowTargetModal(true);
                }}
                className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded-lg transition-all cursor-pointer shadow-xs active:scale-95"
                title="Set Target MTM - Auto square off position when hit"
              >
                <Target className="w-3.5 h-3.5 text-emerald-600" />
                <span>🎯 Target</span>
              </button>
            )}
          </div>

          {/* Stop Loss (SL) Button Beside Total MTM */}
          <div className="flex items-center whitespace-nowrap">
            {globalSL !== null && globalSL !== undefined ? (
              <div className={`flex items-center rounded-lg px-2 py-0.5 text-xs font-bold shadow-xs border ${
                globalSL > 0
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                  : 'bg-rose-50 text-rose-800 border-rose-300'
              }`}>
                <button
                  onClick={() => {
                    setSlInput(String(globalSL));
                    setSlPct(globalSlPct || 100);
                    setShowSlModal(true);
                  }}
                  className="flex items-center gap-1 hover:underline cursor-pointer"
                  title="Click to adjust Stop Loss / Profit Lock MTM"
                >
                  <ShieldAlert className={`w-3.5 h-3.5 ${globalSL > 0 ? 'text-emerald-600' : 'text-rose-600'}`} />
                  <span>
                    {globalSL > 0
                      ? `SL (Lock): +₹${formatCurrency(globalSL)}`
                      : `SL: -₹${formatCurrency(Math.abs(globalSL))}`}
                    {globalSlPct && globalSlPct < 100 ? ` (${globalSlPct}%)` : ''}
                  </span>
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onSetGlobalTargetSL) onSetGlobalTargetSL(globalTarget, null, globalTargetPct || 100, globalSlPct || 100);
                  }}
                  className="ml-1.5 p-0.5 hover:bg-black/10 rounded cursor-pointer"
                  title="Cancel Stop Loss MTM"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => {
                  setSlInput(totalPnl > 20000 ? String(Math.round(totalPnl * 0.8)) : (totalPnl < 0 ? String(Math.round(totalPnl - 10000)) : '-25000'));
                  setSlPct(globalSlPct || 100);
                  setShowSlModal(true);
                }}
                className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-300 rounded-lg transition-all cursor-pointer shadow-xs active:scale-95"
                title="Set Stop Loss MTM - Auto square off position when hit"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
                <span>🛑 SL</span>
              </button>
            )}
          </div>

          <span
            className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded leading-none border whitespace-nowrap tracking-wide ${
              isPaperMode
                ? 'bg-amber-50 text-amber-800 border-amber-300 shadow-xs'
                : 'bg-emerald-50 text-emerald-800 border-emerald-300 shadow-xs'
            }`}
          >
            {isPaperMode ? '📝 Paper' : '⚡ Live Broker'}
          </span>
        </div>

        {/* Right: Quick Square Off All */}
        <div className="flex items-center gap-2">
          {positions.length > 0 && (
            <button
              onClick={onSquareOffAll}
              className="px-2.5 py-1 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition-all flex items-center gap-1 cursor-pointer active:scale-95 shadow-xs"
            >
              <XCircle className="w-3.5 h-3.5 text-rose-600" />
              <span>Square Off All</span>
            </button>
          )}
        </div>
      </div>

      {/* Expandable Table Drawer */}
      {isOpen && (
        <div className="glass-dropdown border-t border-slate-200 overflow-y-auto overflow-x-auto bg-white/98 p-3 shadow-2xl transition-all max-h-[60vh]">
          {/* Top Switcher Tabs between Positions and Full-Screen Charts */}
          <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-200/80">
            <div className="flex items-center gap-1.5">
              <div className="px-3 py-1 text-xs font-bold rounded-lg flex items-center gap-1.5 shadow-xs bg-slate-900 text-white">
                <Layers className="w-3.5 h-3.5" />
                <span>
                  Net Positions ({positions.length})
                  {bookedPositions.length > 0 ? ` · ${bookedPositions.length} Booked` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (onOpenPayoff) onOpenPayoff();
                }}
                className="px-3 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer shadow-xs bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200"
              >
                <TrendingUp className="w-3.5 h-3.5" />
                <span>📈 Payoff Graph & Breakeven Analytics</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (onOpenMtmChart) onOpenMtmChart();
                }}
                className="px-3 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer shadow-xs bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200"
                title="View Intraday MTM Line Chart"
              >
                <Activity className="w-3.5 h-3.5 text-indigo-600" />
                <span>📈 MTM Line Chart</span>
              </button>
            </div>

            {/* MTM Breakdown Badge inside Drawer */}
            <div className="hidden sm:flex items-center gap-3 text-xs bg-slate-50 px-3 py-1 rounded-lg border border-slate-200/90 shadow-2xs">
              <span className="text-slate-500 font-semibold">
                Unrealized:{' '}
                <b className={`tabular-nums ${(mtm?.unrealized_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {isMtmHidden ? '••••••' : `${(mtm?.unrealized_pnl || 0) >= 0 ? '+' : '-'}₹${formatCurrency(mtm?.unrealized_pnl || 0)}`}
                </b>
              </span>
              <span className="text-slate-300">|</span>
              <span className="text-slate-500 font-semibold">
                Realized:{' '}
                <b className={`tabular-nums ${(mtm?.realized_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {isMtmHidden ? '••••••' : `${(mtm?.realized_pnl || 0) >= 0 ? '+' : '-'}₹${formatCurrency(mtm?.realized_pnl || 0)}`}
                </b>
              </span>
              <span className="text-slate-300">|</span>
              <span className="text-slate-700 font-bold">
                Total Net MTM:{' '}
                <b className={`tabular-nums ${(mtm?.total_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {isMtmHidden ? '••••••' : `${(mtm?.total_pnl || 0) >= 0 ? '+' : '-'}₹${formatCurrency(mtm?.total_pnl || 0)}`}
                </b>
              </span>
            </div>
          </div>

          {positions.length === 0 && filteredBookedPositions.length === 0 ? (
            <div className="text-center py-8 text-slate-400 text-xs flex flex-col items-center gap-1.5">
              <AlertCircle className="w-6 h-6 text-slate-300" />
              <span className="font-semibold text-slate-600">No active positions currently open.</span>
              <span className="text-[11px] text-slate-400">Execute single legs or 1-Click Straddles above to open positions.</span>
            </div>
          ) : (
            <div>
              {/* Strategy Isolation & Filter Ribbon */}
              {positions.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-100/90 rounded-lg border border-slate-200 mb-2 text-xs">
                <div className="flex items-center gap-1 font-semibold">
                  <span className="text-slate-500 mr-1">Filter Strategy:</span>
                  <button
                    type="button"
                    onClick={() => setSelectedStrategy('ALL')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                      selectedStrategy === 'ALL'
                        ? 'bg-slate-900 text-white shadow-2xs'
                        : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-300'
                    }`}
                  >
                    All ({positions.length})
                  </button>
                  {straddleCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedStrategy('STRADDLE')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                        selectedStrategy === 'STRADDLE'
                          ? 'bg-amber-600 text-white shadow-2xs'
                          : 'bg-white text-amber-800 hover:bg-amber-50 border border-amber-300'
                      }`}
                    >
                      Straddle ({straddleCount})
                    </button>
                  )}
                  {rangeflowCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedStrategy('RANGEFLOW')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                        selectedStrategy === 'RANGEFLOW'
                          ? 'bg-indigo-600 text-white shadow-2xs'
                          : 'bg-white text-indigo-800 hover:bg-indigo-50 border border-indigo-300'
                      }`}
                    >
                      RangeFlow ({rangeflowCount})
                    </button>
                  )}
                  {vwapCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedStrategy('VWAP')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                        selectedStrategy === 'VWAP'
                          ? 'bg-indigo-600 text-white shadow-2xs'
                          : 'bg-white text-indigo-800 hover:bg-indigo-50 border border-indigo-300'
                      }`}
                    >
                      VWAP ({vwapCount})
                    </button>
                  )}
                  {deltaNeutralCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedStrategy('DELTA_NEUTRAL')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                        selectedStrategy === 'DELTA_NEUTRAL'
                          ? 'bg-violet-600 text-white shadow-2xs'
                          : 'bg-white text-violet-800 hover:bg-violet-50 border border-violet-300'
                      }`}
                    >
                      Delta Neutral ({deltaNeutralCount})
                    </button>
                  )}
                  {martingaleCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedStrategy('MARTINGALE')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                        selectedStrategy === 'MARTINGALE'
                          ? 'bg-amber-600 text-white shadow-2xs'
                          : 'bg-white text-amber-800 hover:bg-amber-50 border border-amber-300'
                      }`}
                    >
                      Martingale ({martingaleCount})
                    </button>
                  )}
                  {manualCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedStrategy('MANUAL')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                        selectedStrategy === 'MANUAL'
                          ? 'bg-slate-700 text-white shadow-2xs'
                          : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-300'
                      }`}
                    >
                      Manual ({manualCount})
                    </button>
                  )}
                </div>

                {selectedStrategy !== 'ALL' && (
                  <div className="flex items-center gap-3">
                    <span className="text-slate-600 font-semibold">
                      {selectedStrategy} PnL:{' '}
                      <b className={`font-mono font-bold ${strategyPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {strategyPnl >= 0 ? '+' : ''}₹{formatCurrency(strategyPnl)}
                      </b>
                    </span>
                    <button
                      type="button"
                      onClick={() => onSquareOffStrategy && onSquareOffStrategy(selectedStrategy)}
                      className="px-2.5 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-300 rounded-md transition flex items-center gap-1 shadow-2xs cursor-pointer"
                    >
                      <XCircle className="w-3 h-3 text-rose-600" />
                      Square Off {selectedStrategy}
                    </button>
                  </div>
                )}
              </div>
              )}

              <table className="w-full text-center border-collapse text-xs">
              {positions.length > 0 && (
              <thead>
                <tr className="border-b border-slate-200 text-slate-600 font-bold bg-slate-100/80 text-[11px] uppercase tracking-wider whitespace-nowrap">
                  {/* 1. Symbol */}
                  <th className="py-2.5 px-3 text-left">Symbol</th>
                  {/* 2. Qnty */}
                  <th className="py-2.5 px-2">Qnty</th>
                  {/* 3. Avg Price */}
                  <th className="py-2.5 px-2">Avg Price</th>
                  {/* 4. LTP */}
                  <th className="py-2.5 px-2">LTP</th>
                  {/* 5. Pnl Rs. */}
                  <th className="py-2.5 px-3">Pnl Rs.</th>
                  {/* 6. Universal Action Lots (25% | 50% | 100%) */}
                  <th className="py-2.5 px-3 bg-indigo-50/60 border-x border-indigo-100 text-indigo-900 font-extrabold">
                    Lots: (25% | 50% | 100%)
                  </th>
                  {/* 7. Move Closer */}
                  <th className="py-2.5 px-2 bg-emerald-50/50 border-r border-emerald-100 text-emerald-800">
                    Move Closer
                  </th>
                  {/* 8. Move Away */}
                  <th className="py-2.5 px-2 bg-orange-50/50 border-r border-orange-100 text-orange-800">
                    Move Away
                  </th>
                  {/* 9. Target */}
                  <th className="py-2.5 px-3 bg-emerald-50/50 border-r border-emerald-100 text-emerald-900">
                    Target
                  </th>
                  {/* 10. SL */}
                  <th className="py-2.5 px-3 bg-rose-50/50 border-r border-rose-100 text-rose-900">
                    SL
                  </th>
                  {/* 11. Exit */}
                  <th className="py-2.5 px-3 bg-red-50/50 text-red-900">
                    Exit
                  </th>
                </tr>
              </thead>
              )}
              <tbody className="divide-y divide-slate-100">
                {sortedPositions.map((pos, idx) => {
                  const isShort = pos.action === 'SELL' || pos.qty < 0;
                  const absQty = Math.abs(pos.qty);
                  const absLots = Math.max(1, Math.abs(pos.lots) || 1);
                  const posPositive = pos.pnl >= 0;

                  // Get strike candidates for closer/away dropdowns
                  const { strike, optType, closerStrikes, awayStrikes, inst } = getStrikeCandidates(pos);
                  const pAction = getPosActionState(pos);

                  const selectedCloserCandidate =
                    closerStrikes.find((c) => c.symbol === pAction.closerStrikeSymbol) || closerStrikes[0];
                  const selectedAwayCandidate =
                    awayStrikes.find((c) => c.symbol === pAction.awayStrikeSymbol) || awayStrikes[0];

                  // Section Group Header detection:
                  // SHORT CE -> SHORT PE -> LONG CE -> LONG PE
                  const currentGroupKey = `${isShort ? 'SHORT' : 'LONG'}_${optType}`;
                  const prevPos = idx > 0 ? sortedPositions[idx - 1] : null;
                  const prevGroupKey = prevPos
                    ? `${(prevPos.action === 'SELL' || prevPos.qty < 0) ? 'SHORT' : 'LONG'}_${(prevPos.option_type || (prevPos.symbol?.toUpperCase().includes('CE') ? 'CE' : 'PE')).toUpperCase()}`
                    : null;
                  const showGroupHeader = idx === 0 || currentGroupKey !== prevGroupKey;

                  return (
                    <React.Fragment key={pos.id || pos.symbol}>
                      {showGroupHeader && (
                        <tr className="bg-slate-100/95 border-y border-slate-200 text-slate-700 font-extrabold select-none">
                          <td colSpan="11" className="py-1 px-3 text-left">
                            <div className="flex items-center gap-2">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-black tracking-wider uppercase ${
                                  isShort
                                    ? optType === 'CE'
                                      ? 'bg-blue-600 text-white shadow-2xs'
                                      : 'bg-rose-600 text-white shadow-2xs'
                                    : optType === 'CE'
                                    ? 'bg-emerald-600 text-white shadow-2xs'
                                    : 'bg-amber-600 text-white shadow-2xs'
                                }`}
                              >
                                <span>{isShort ? 'SHORT' : 'LONG'}</span>
                                <span>{optType}s</span>
                              </span>
                              <span className="text-[10px] text-slate-500 font-semibold">
                                {isShort
                                  ? `(Ranked: Highest Strike ➔ Lowest Strike)`
                                  : `(Hedges / Protection Buys)`}
                              </span>
                            </div>
                          </td>
                        </tr>
                      )}
                      <tr className="hover:bg-slate-50/90 transition-colors">
                        {/* 1. Symbol */}
                        <td className="py-2 px-3 text-left font-bold text-slate-800 tabular-nums whitespace-nowrap">
                          <div className="flex flex-col gap-0.5">
                            <div className="flex items-center gap-1.5 flex-nowrap">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-black tracking-wider ${
                                  optType === 'CE' ? 'bg-blue-600 text-white shadow-2xs' : 'bg-rose-600 text-white shadow-2xs'
                                }`}
                              >
                                {optType}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase ${
                                  isShort ? 'bg-rose-100 text-rose-800 border border-rose-200' : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                }`}
                              >
                                {isShort ? 'SHORT' : 'LONG'}
                              </span>
                              <span className="font-extrabold text-slate-900 text-xs">
                                {strike ? strike.toLocaleString('en-IN') : ''} {optType}
                              </span>
                              {pos.strategy_tag && pos.strategy_tag !== 'MANUAL' && (
                                <span
                                  className={`px-1.5 py-0.2 rounded text-[9px] font-extrabold tracking-wide ${
                                    pos.strategy_tag === 'RANGEFLOW'
                                      ? 'bg-indigo-100 text-indigo-800 border border-indigo-200'
                                      : pos.strategy_tag === 'STRADDLE'
                                      ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                      : 'bg-slate-100 text-slate-700'
                                  }`}
                                >
                                  {pos.strategy_tag}
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] text-slate-400 font-medium pl-0.5 font-mono">
                              {pos.symbol}
                            </span>
                          </div>
                        </td>

                      {/* 2. Qnty (Negative if sold in Red, Positive if Long in Green) */}
                      <td className="py-2.5 px-2 tabular-nums font-extrabold text-sm">
                        {isShort ? (
                          <span className="text-rose-600 font-extrabold">
                            -{absQty.toLocaleString('en-IN')}
                            <span className="text-[10px] ml-1 font-semibold opacity-80">(-{absLots}L)</span>
                          </span>
                        ) : (
                          <span className="text-emerald-600 font-extrabold">
                            +{absQty.toLocaleString('en-IN')}
                            <span className="text-[10px] ml-1 font-semibold opacity-80">(+{absLots}L)</span>
                          </span>
                        )}
                      </td>

                      {/* 3. Avg Price (Green if Long, Red if Short) */}
                      <td
                        className={`py-2.5 px-2 tabular-nums font-bold ${
                          isShort ? 'text-rose-600' : 'text-emerald-600'
                        }`}
                      >
                        ₹{formatCurrency(pos.avg_price)}
                      </td>

                      {/* 4. LTP (Green if Long, Red if Short) */}
                      <td
                        className={`py-2.5 px-2 tabular-nums font-extrabold ${
                          isShort ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        ₹{formatCurrency(pos.ltp)}
                      </td>

                      {/* 5. Pnl Rs. */}
                      <td
                        className={`py-2.5 px-3 tabular-nums font-extrabold text-sm whitespace-nowrap ${
                          posPositive ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {isMtmHidden ? '••••••' : `${posPositive ? '+' : '-'}₹${formatCurrency(pos.pnl)}`}
                      </td>

                      {/* 6. Universal Action Lots (25% | 50% | 100%) */}
                      <td className="py-2 px-3 bg-indigo-50/30 border-x border-indigo-100 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5 justify-center">
                          <span className="text-[10px] font-bold text-indigo-900">Lots:</span>
                          <input
                            type="number"
                            min="1"
                            max={absLots}
                            value={pAction.actionLots}
                            onChange={(e) => {
                              const val = Math.min(absLots, Math.max(1, parseInt(e.target.value, 10) || 1));
                              updatePosActionState(pos.symbol, { actionLots: val, actionPct: null });
                            }}
                            className="w-12 text-center font-extrabold text-xs bg-white border border-indigo-300 rounded px-1 py-0.5 focus:outline-none focus:ring-1 focus:ring-indigo-500 shadow-xs"
                            title="Universal lots for Move Closer, Move Away, Target, SL, and Exit"
                          />
                          <div className="flex gap-0.5">
                            {[25, 50, 100].map((pct) => {
                              const calculatedLots = Math.max(1, Math.round((absLots * pct) / 100));
                              const isSelected = pAction.actionPct === pct || pAction.actionLots === calculatedLots;
                              return (
                                <button
                                  key={pct}
                                  type="button"
                                  onClick={() => {
                                    updatePosActionState(pos.symbol, { actionLots: calculatedLots, actionPct: pct });
                                  }}
                                  className={`px-1.5 py-0.5 text-[9px] font-bold rounded cursor-pointer transition-all ${
                                    isSelected
                                      ? 'bg-indigo-600 text-white shadow-xs'
                                      : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                                  }`}
                                  title={`Set action lots to ${pct}% (${calculatedLots} Lots) for all actions`}
                                >
                                  {pct}%
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </td>

                      {/* 7 & 8. Move Closer & Move Away */}
                      <td colSpan="2" className="py-2 px-2 bg-emerald-50/15 border-r border-slate-200 whitespace-nowrap">
                        <div className="inline-flex items-center justify-center gap-1.5">
                          <StrikeLtpDropdown
                            candidates={closerStrikes}
                            selectedCandidate={selectedCloserCandidate}
                            onChange={(sym) => updatePosActionState(pos.symbol, { closerStrikeSymbol: sym })}
                            variant="closer"
                            formatCurrency={formatCurrency}
                            title={
                              selectedCloserCandidate
                                ? `Closer strike: ${selectedCloserCandidate.strike.toLocaleString('en-IN')} ${selectedCloserCandidate.optType} (${selectedCloserCandidate.isEst ? '~' : ''}₹${formatCurrency(selectedCloserCandidate.ltp)})`
                                : 'Select closer strike to roll into'
                            }
                          />
                          <button
                            type="button"
                            disabled={!selectedCloserCandidate}
                            onClick={() => executeRoll(pos, 'closer', selectedCloserCandidate, pAction.actionLots)}
                            className="inline-flex items-center justify-center gap-1 px-2.5 h-7 text-[11px] font-bold tracking-wide uppercase text-emerald-700 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/50 rounded-md cursor-pointer active:scale-95 transition-all whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                            title={
                              selectedCloserCandidate
                                ? `Roll ${pAction.actionLots}L closer to ${selectedCloserCandidate.strike.toLocaleString('en-IN')} ${selectedCloserCandidate.optType} (₹${formatCurrency(selectedCloserCandidate.ltp)})`
                                : 'No closer strike available'
                            }
                          >
                            <ArrowRight className="w-3 h-3 stroke-[2.25]" />
                            <span>CLOSE</span>
                          </button>

                          <StrikeLtpDropdown
                            candidates={awayStrikes}
                            selectedCandidate={selectedAwayCandidate}
                            onChange={(sym) => updatePosActionState(pos.symbol, { awayStrikeSymbol: sym })}
                            variant="away"
                            formatCurrency={formatCurrency}
                            title={
                              selectedAwayCandidate
                                ? `Away strike: ${selectedAwayCandidate.strike.toLocaleString('en-IN')} ${selectedAwayCandidate.optType} (${selectedAwayCandidate.isEst ? '~' : ''}₹${formatCurrency(selectedAwayCandidate.ltp)})`
                                : 'Select farther OTM strike to roll into'
                            }
                          />
                          <button
                            type="button"
                            disabled={!selectedAwayCandidate}
                            onClick={() => executeRoll(pos, 'away', selectedAwayCandidate, pAction.actionLots)}
                            className="inline-flex items-center justify-center gap-1 px-2.5 h-7 text-[11px] font-bold tracking-wide uppercase text-orange-600 bg-orange-500/15 hover:bg-orange-500/25 border border-orange-300/80 rounded-md cursor-pointer active:scale-95 transition-all whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                            title={
                              selectedAwayCandidate
                                ? `Roll ${pAction.actionLots}L away to ${selectedAwayCandidate.strike.toLocaleString('en-IN')} ${selectedAwayCandidate.optType} (₹${formatCurrency(selectedAwayCandidate.ltp)})`
                                : 'No away strike available'
                            }
                          >
                            <ArrowRight className="w-3 h-3 stroke-[2.25]" />
                            <span>AWAY</span>
                          </button>
                        </div>
                      </td>

                      {/* 9. Target */}
                      <td className="py-2 px-2 bg-emerald-50/20 border-r border-emerald-100 whitespace-nowrap">
                        {pos.target && !pAction.editingTarget ? (
                          <div className="flex items-center justify-center gap-1">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-300 rounded shadow-xs">
                              <span
                                onClick={() => updatePosActionState(pos.symbol, { editingTarget: true, targetVal: String(pos.target) })}
                                className="cursor-pointer hover:underline flex items-center gap-1"
                                title="Click to edit target price"
                              >
                                <Target className="w-3 h-3 text-emerald-600" />
                                <span>₹{formatCurrency(pos.target)}</span>
                                <span className="text-[10px] text-emerald-600 font-semibold">({pos.target_lots || pAction.actionLots}L)</span>
                                <Edit2 className="w-2.5 h-2.5 text-slate-400 hover:text-slate-700" />
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  clearTarget(pos);
                                }}
                                className="text-slate-400 hover:text-rose-600 ml-0.5 cursor-pointer"
                                title="Delete Target"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </span>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1 justify-center">
                            <input
                              type="number"
                              step="0.05"
                              placeholder="Price"
                              value={pAction.targetVal}
                              onChange={(e) => updatePosActionState(pos.symbol, { targetVal: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  saveTarget(pos, pAction);
                                } else if (e.key === 'Escape') {
                                  updatePosActionState(pos.symbol, { editingTarget: false, targetVal: pos.target ? String(pos.target) : '' });
                                }
                              }}
                              className="w-14 px-1 py-0.5 text-[11px] font-bold text-center bg-white border border-emerald-400 rounded focus:outline-none focus:ring-1 focus:ring-emerald-500 shadow-xs"
                            />
                            <button
                              type="button"
                              onClick={() => saveTarget(pos, pAction)}
                              className="px-2 py-1 text-[10px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded shadow-xs cursor-pointer active:scale-95 transition-all flex items-center gap-1 whitespace-nowrap"
                              title={`Set Target Price for ${pAction.actionLots} Lots`}
                            >
                              <Target className="w-2.5 h-2.5" />
                              <span>Target ({pAction.actionLots}L)</span>
                            </button>
                            {pos.target && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => clearTarget(pos)}
                                  className="p-1 bg-rose-100 text-rose-600 rounded hover:bg-rose-200 cursor-pointer"
                                  title="Delete Target"
                                >
                                  <Trash2 className="w-2.5 h-2.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => updatePosActionState(pos.symbol, { editingTarget: false, targetVal: String(pos.target) })}
                                  className="p-1 bg-slate-200 text-slate-600 rounded hover:bg-slate-300 cursor-pointer"
                                  title="Cancel"
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </td>

                      {/* 10. SL */}
                      <td className="py-2 px-2 bg-rose-50/20 border-r border-rose-100 whitespace-nowrap">
                        {pos.sl && !pAction.editingSL ? (
                          <div className="flex items-center justify-center gap-1">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-rose-800 bg-rose-50 border border-rose-300 rounded shadow-xs">
                              <span
                                onClick={() => updatePosActionState(pos.symbol, { editingSL: true, slVal: String(pos.sl) })}
                                className="cursor-pointer hover:underline flex items-center gap-1"
                                title="Click to edit SL price"
                              >
                                <ShieldAlert className="w-3 h-3 text-rose-600" />
                                <span>₹{formatCurrency(pos.sl)}</span>
                                <span className="text-[10px] text-rose-600 font-semibold">({pos.sl_lots || pAction.actionLots}L)</span>
                                <Edit2 className="w-2.5 h-2.5 text-slate-400 hover:text-slate-700" />
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  clearSL(pos);
                                }}
                                className="text-slate-400 hover:text-rose-600 ml-0.5 cursor-pointer"
                                title="Delete Stop Loss"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </span>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1 justify-center">
                            <input
                              type="number"
                              step="0.05"
                              placeholder="Price"
                              value={pAction.slVal}
                              onChange={(e) => updatePosActionState(pos.symbol, { slVal: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  saveSL(pos, pAction);
                                } else if (e.key === 'Escape') {
                                  updatePosActionState(pos.symbol, { editingSL: false, slVal: pos.sl ? String(pos.sl) : '' });
                                }
                              }}
                              className="w-14 px-1 py-0.5 text-[11px] font-bold text-center bg-white border border-rose-400 rounded focus:outline-none focus:ring-1 focus:ring-rose-500 shadow-xs"
                            />
                            <button
                              type="button"
                              onClick={() => saveSL(pos, pAction)}
                              className="px-2 py-1 text-[10px] font-bold text-white bg-rose-600 hover:bg-rose-700 rounded shadow-xs cursor-pointer active:scale-95 transition-all flex items-center gap-1 whitespace-nowrap"
                              title={`Set Stop Loss Price for ${pAction.actionLots} Lots`}
                            >
                              <ShieldAlert className="w-2.5 h-2.5" />
                              <span>SL ({pAction.actionLots}L)</span>
                            </button>
                            {pos.sl && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => clearSL(pos)}
                                  className="p-1 bg-rose-100 text-rose-600 rounded hover:bg-rose-200 cursor-pointer"
                                  title="Delete Stop Loss"
                                >
                                  <Trash2 className="w-2.5 h-2.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => updatePosActionState(pos.symbol, { editingSL: false, slVal: String(pos.sl) })}
                                  className="p-1 bg-slate-200 text-slate-600 rounded hover:bg-slate-300 cursor-pointer"
                                  title="Cancel"
                                >
                                  <X className="w-2.5 h-2.5" />
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </td>

                      {/* 11. Exit */}
                      <td className="py-2 px-2.5 bg-red-50/20 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            if (onExitPosition) {
                              onExitPosition(pos, pAction.actionLots);
                            }
                          }}
                          className="px-3 py-1 text-[11px] font-extrabold text-white bg-rose-600 hover:bg-rose-700 rounded shadow-xs cursor-pointer active:scale-95 transition-all"
                          title={`Square off ${pAction.actionLots} lot(s) with MPO`}
                        >
                          Exit ({pAction.actionLots}L)
                        </button>
                      </td>
                    </tr>
                  </React.Fragment>
                  );
                })}

                {/* Booked / Realized Positions Section at Bottom of Net Position Table */}
                {filteredBookedPositions.length > 0 && (
                  <>
                    <tr className="bg-slate-200/80 border-y border-slate-300 text-slate-800 font-extrabold select-none">
                      <td colSpan="11" className="py-1.5 px-3 text-left">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-black tracking-wider uppercase bg-slate-800 text-white shadow-2xs">
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span>BOOKED POSITIONS ({filteredBookedPositions.length})</span>
                            </span>
                            <span className="text-[10px] text-slate-600 font-semibold">
                              Closed / Partially Booked Today
                            </span>
                          </div>
                          <span className="text-[11px] font-bold text-slate-700">
                            Booked Realized P&amp;L:{' '}
                            <b className={`tabular-nums ${totalBookedRealized >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              {isMtmHidden ? '••••••' : `${totalBookedRealized >= 0 ? '+' : '-'}₹${formatCurrency(totalBookedRealized)}`}
                            </b>
                          </span>
                        </div>
                      </td>
                    </tr>
                    <tr className="bg-slate-100/90 border-b border-slate-200 text-slate-500 font-bold text-[10px] uppercase tracking-wider whitespace-nowrap">
                      <th className="py-1.5 px-3 text-left">Booked Symbol</th>
                      <th className="py-1.5 px-2">Booked Qty</th>
                      <th className="py-1.5 px-2">Buy Avg</th>
                      <th className="py-1.5 px-2">Sell Avg</th>
                      <th className="py-1.5 px-3">Realized P&amp;L</th>
                      <th colSpan="6" className="py-1.5 px-3 text-left">Status &amp; Details</th>
                    </tr>
                    {filteredBookedPositions.map((bp) => {
                      const bOpt = (bp.option_type || (bp.symbol?.toUpperCase().includes('CE') ? 'CE' : 'PE')).toUpperCase();
                      const bStrike = parsePositionStrike(bp);
                      const bPos = (bp.realized_pnl || 0) >= 0;
                      const isPartial = bp.status === 'PARTIAL';
                      return (
                        <tr key={bp.id || `booked_${bp.symbol}`} className="bg-slate-50/70 hover:bg-slate-100/80 transition-colors text-slate-700">
                          <td className="py-2 px-3 text-left font-bold tabular-nums whitespace-nowrap">
                            <div className="flex flex-col gap-0.5">
                              <div className="flex items-center gap-1.5 flex-nowrap">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-black tracking-wider ${
                                    bOpt === 'CE' ? 'bg-blue-500/85 text-white' : 'bg-rose-500/85 text-white'
                                  }`}
                                >
                                  {bOpt}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase ${
                                    isPartial
                                      ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                      : 'bg-slate-200 text-slate-700 border border-slate-300'
                                  }`}
                                >
                                  {isPartial ? 'PARTIAL' : 'BOOKED'}
                                </span>
                                <span className="font-extrabold text-slate-800 text-xs">
                                  {bStrike ? bStrike.toLocaleString('en-IN') : ''} {bOpt}
                                </span>
                                {bp.strategy_tag && bp.strategy_tag !== 'MANUAL' && (
                                  <span className="px-1.5 py-0.2 rounded text-[9px] font-extrabold bg-slate-200 text-slate-700">
                                    {bp.strategy_tag}
                                  </span>
                                )}
                              </div>
                              <span className="text-[10px] text-slate-400 font-medium pl-0.5 font-mono">
                                {bp.symbol}
                              </span>
                            </div>
                          </td>
                          <td className="py-2 px-2 tabular-nums font-bold text-slate-700">
                            {Number(bp.booked_qty || 0).toLocaleString('en-IN')}
                            <span className="text-[10px] ml-1 font-semibold text-slate-500">
                              ({bp.booked_lots || 1}L)
                            </span>
                          </td>
                          <td className="py-2 px-2 tabular-nums font-semibold text-emerald-700">
                            ₹{formatCurrency(bp.buy_avg)}
                          </td>
                          <td className="py-2 px-2 tabular-nums font-semibold text-rose-700">
                            ₹{formatCurrency(bp.sell_avg)}
                          </td>
                          <td
                            className={`py-2 px-3 tabular-nums font-extrabold text-sm whitespace-nowrap ${
                              bPos ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {isMtmHidden ? '••••••' : `${bPos ? '+' : '-'}₹${formatCurrency(bp.realized_pnl)}`}
                          </td>
                          <td colSpan="6" className="py-2 px-3 text-left whitespace-nowrap">
                            <div className="inline-flex items-center gap-2 text-[11px]">
                              <span
                                className={`px-2 py-0.5 rounded-full font-bold border ${
                                  isPartial
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                }`}
                              >
                                {isPartial ? 'Partially Booked' : '100% Closed'}
                              </span>
                              {bp.side && bp.side !== 'BOOKED' && (
                                <span className="text-slate-500 font-semibold">
                                  ({bp.side === 'SELL' ? 'Short Covered' : 'Long Exited'})
                                </span>
                              )}
                              {bp.ltp > 0 && (
                                <span className="text-slate-500 font-mono">
                                  LTP: ₹{formatCurrency(bp.ltp)}
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </>
                )}
              </tbody>
              <tfoot className="bg-slate-50/95 font-bold border-t-2 border-slate-300 text-xs shadow-inner">
                <tr>
                  <td className="py-2.5 px-3 text-left font-extrabold text-slate-800">
                    Total ({positions.length} Open {positions.length === 1 ? 'Leg' : 'Legs'})
                  </td>
                  <td className="py-2.5 px-2 tabular-nums font-extrabold">
                    {positions.reduce((acc, p) => acc + (p.qty || 0), 0) >= 0 ? '+' : ''}
                    {positions.reduce((acc, p) => acc + (p.qty || 0), 0).toLocaleString('en-IN')}
                    <span className="text-[10px] ml-1 font-semibold opacity-80">
                      ({positions.reduce((acc, p) => acc + (p.lots || 0), 0) >= 0 ? '+' : ''}{positions.reduce((acc, p) => acc + (p.lots || 0), 0)}L)
                    </span>
                  </td>
                  <td colSpan="2" className="py-2.5 px-2 text-right text-slate-500 font-semibold text-[11px]">
                    Open Unrealized:
                  </td>
                  <td className={`py-2.5 px-3 tabular-nums font-extrabold text-sm whitespace-nowrap ${(mtm?.unrealized_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {isMtmHidden ? '••••••' : `${(mtm?.unrealized_pnl || 0) >= 0 ? '+' : '-'}₹${formatCurrency(mtm?.unrealized_pnl || 0)}`}
                  </td>
                  <td colSpan="6" className="py-2 px-3 text-right">
                    <div className="inline-flex items-center gap-3">
                      <span className="text-slate-500 text-[11px]">
                        Booked / Realized:{' '}
                        <b className={`tabular-nums ${(mtm?.realized_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {isMtmHidden ? '••••••' : `${(mtm?.realized_pnl || 0) >= 0 ? '+' : '-'}₹${formatCurrency(mtm?.realized_pnl || 0)}`}
                        </b>
                      </span>
                      <span className="text-slate-300">|</span>
                      <span className="text-slate-800 text-xs font-black">
                        Total Net MTM:{' '}
                        <b className={`tabular-nums ${(mtm?.total_pnl || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {isMtmHidden ? '••••••' : `${(mtm?.total_pnl || 0) >= 0 ? '+' : '-'}₹${formatCurrency(mtm?.total_pnl || 0)}`}
                        </b>
                      </span>
                    </div>
                  </td>
                </tr>
              </tfoot>
            </table>
            </div>
          )}
        </div>
      )}

      {/* Paper Margin Update Modal */}
      {showPaperMarginModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-sm w-full p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-amber-100 text-amber-800">
                  <Edit2 className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="font-extrabold text-sm text-slate-900">Set Paper Trading Margin</h3>
                  <p className="text-[11px] text-slate-500">Custom starting capital for sandbox trades</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPaperMarginModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer p-1 rounded-md hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 mb-1.5 block">
                Virtual Capital Amount (₹)
              </label>
              <div className="relative">
                <span className="absolute left-3 top-2.5 text-slate-400 font-bold text-sm">₹</span>
                <input
                  type="number"
                  step="50000"
                  min="10000"
                  value={customPaperMargin}
                  onChange={(e) => setCustomPaperMargin(e.target.value)}
                  className="w-full pl-7 pr-3 py-2 text-sm font-bold border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 tabular-nums"
                  placeholder="e.g. 1000000"
                  autoFocus
                />
              </div>
              <span className="text-[11px] text-amber-700 font-semibold mt-1.5 block">
                = ₹{(Number(customPaperMargin || 0) / 100000).toFixed(2)} Lakhs
              </span>
            </div>

            {/* Quick Preset Buttons */}
            <div className="space-y-1.5">
              <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Quick Presets:</span>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { label: '₹5L', val: 500000 },
                  { label: '₹10L', val: 1000000 },
                  { label: '₹25L', val: 2500000 },
                  { label: '₹50L', val: 5000000 }
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => setCustomPaperMargin(String(item.val))}
                    className={`py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      Number(customPaperMargin) === item.val
                        ? 'bg-amber-600 text-white border-amber-700 shadow-xs'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-amber-50 hover:border-amber-300'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowPaperMarginModal(false)}
                className="flex-1 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const val = parseFloat(customPaperMargin);
                  if (val && val > 0 && onUpdatePaperMargin) {
                    onUpdatePaperMargin(val);
                    setShowPaperMarginModal(false);
                  }
                }}
                className="flex-1 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl shadow-sm cursor-pointer transition-all active:scale-95"
              >
                Save Capital
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Target MTM Configuration Modal */}
      {showTargetModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-emerald-200 w-full max-w-sm p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-emerald-100">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-emerald-100 text-emerald-700 rounded-xl">
                  <Target className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Set Total MTM Target</h3>
                  <p className="text-[11px] text-slate-500">Auto square-off whole position on profit</p>
                </div>
              </div>
              <button
                onClick={() => setShowTargetModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl p-3 text-xs text-emerald-900">
              <span className="font-semibold">Current Net MTM: </span>
              <span className={`tabular-nums font-bold ${isPnlPositive ? 'text-emerald-700' : 'text-rose-700'}`}>
                {isPnlPositive ? '+' : '-'}₹{formatCurrency(totalPnl)}
              </span>
              <p className="text-[10px] text-emerald-700 mt-1">
                When Total MTM reaches this target, <b>{targetPct === 100 ? 'all open legs (100%)' : `${targetPct}% lots of each open position`} will be squared off immediately</b> with zero delay.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider block">
                Target Profit Amount (₹)
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-emerald-600 font-bold text-sm">+₹</span>
                <input
                  type="number"
                  step="1000"
                  min="0"
                  placeholder="e.g. 25000"
                  value={targetInput}
                  onChange={(e) => setTargetInput(e.target.value)}
                  className="w-full pl-10 pr-3 py-2 bg-slate-50 border border-slate-300 focus:border-emerald-500 focus:bg-white rounded-xl text-sm font-bold tabular-nums text-slate-900 outline-none transition-all"
                />
              </div>
              {targetInput && Number(targetInput) > 0 && (
                <span className="text-[11px] text-emerald-700 font-semibold mt-1 block">
                  = +₹{formatCurrency(Number(targetInput))}
                </span>
              )}
            </div>

            {/* Quick Presets */}
            <div className="space-y-1.5">
              <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Quick Presets:</span>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { label: '+10K', val: 10000 },
                  { label: '+25K', val: 25000 },
                  { label: '+50K', val: 50000 },
                  { label: '+1L', val: 100000 }
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => setTargetInput(String(item.val))}
                    className={`py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      Number(targetInput) === item.val
                        ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-emerald-50 hover:border-emerald-300'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Position Percentage Booking Selector */}
            <div className="space-y-1.5 pt-1 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  Position To Book:
                </span>
                <span className="text-xs font-black text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                  {targetPct}% of Position
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[25, 50, 75, 100].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setTargetPct(pct)}
                    className={`py-2 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      targetPct === pct
                        ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs scale-100'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-emerald-50 hover:border-emerald-300'
                    }`}
                  >
                    {pct === 100 ? '100% (All)' : `${pct}%`}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-slate-500 italic">
                {targetPct === 100
                  ? '⚡ 100% of open positions will be squared off when target is reached.'
                  : `⚡ Partial booking: ${targetPct}% lots of each position will be squared off.`}
              </p>
            </div>

            <div className="flex gap-2 pt-2 border-t border-slate-100">
              {globalTarget !== null && (
                <button
                  type="button"
                  onClick={() => {
                    if (onSetGlobalTargetSL) onSetGlobalTargetSL(null, globalSL, targetPct, globalSlPct);
                    setShowTargetModal(false);
                  }}
                  className="py-2 px-3 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl cursor-pointer transition-colors"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowTargetModal(false)}
                className="flex-1 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const val = parseFloat(targetInput);
                  if (isNaN(val) || val <= 0) {
                    alert('Please enter a valid positive Target MTM amount (e.g. 25000).');
                    return;
                  }
                  if (onSetGlobalTargetSL) {
                    onSetGlobalTargetSL(val, globalSL, targetPct, globalSlPct);
                    setShowTargetModal(false);
                  }
                }}
                className="flex-1 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-sm cursor-pointer transition-all active:scale-95"
              >
                Save Target ({targetPct}%)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stop Loss (SL) MTM Configuration Modal */}
      {showSlModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-rose-200 w-full max-w-sm p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-rose-100">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-rose-100 text-rose-700 rounded-xl">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Set Total MTM Stop Loss</h3>
                  <p className="text-[11px] text-slate-500">Auto square-off whole position on loss</p>
                </div>
              </div>
              <button
                onClick={() => setShowSlModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-rose-50/70 border border-rose-200/80 rounded-xl p-3 text-xs text-rose-900">
              <span className="font-semibold">Current Net MTM: </span>
              <span className={`tabular-nums font-bold ${isPnlPositive ? 'text-emerald-700' : 'text-rose-700'}`}>
                {isPnlPositive ? '+' : '-'}₹{formatCurrency(totalPnl)}
              </span>
              <p className="text-[10px] text-rose-700 mt-1">
                When Total MTM drops to or below this level, <b>{slPct === 100 ? 'all open legs (100%)' : `${slPct}% lots of each open position`} will be squared off immediately</b> with zero delay.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider block">
                Stop Loss / Profit Lock Amount (₹)
              </label>
              <div className="relative">
                <span className={`absolute left-3 top-1/2 -translate-y-1/2 font-bold text-sm ${parseFloat(slInput) >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {parseFloat(slInput) >= 0 ? '+₹' : '-₹'}
                </span>
                <input
                  type="number"
                  step="1000"
                  placeholder="e.g. 125000 (Lock Profit) or -25000"
                  value={slInput}
                  onChange={(e) => setSlInput(e.target.value)}
                  className="w-full pl-10 pr-3 py-2 bg-slate-50 border border-slate-300 focus:border-rose-500 focus:bg-white rounded-xl text-sm font-bold tabular-nums text-slate-900 outline-none transition-all"
                />
              </div>
              {slInput && !isNaN(parseFloat(slInput)) && (
                <div className="text-[11px] font-semibold mt-1">
                  {parseFloat(slInput) > 0 ? (
                    <span className="text-emerald-700 flex items-center gap-1">
                      🔒 Profit Lock: Will auto square-off if MTM drops down to +₹{formatCurrency(Math.abs(parseFloat(slInput)))}
                    </span>
                  ) : (
                    <span className="text-rose-700 flex items-center gap-1">
                      🛑 Capital Protection: Will auto square-off if MTM drops down to -₹{formatCurrency(Math.abs(parseFloat(slInput)))}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Quick Presets */}
            <div className="space-y-1.5">
              <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Quick Presets:</span>
              <div className="grid grid-cols-4 gap-1.5">
                {totalPnl > 20000 ? (
                  [
                    { label: `Lock 80% (+₹${Math.round(totalPnl * 0.8 / 1000)}K)`, val: Math.round(totalPnl * 0.8) },
                    { label: `Lock 70% (+₹${Math.round(totalPnl * 0.7 / 1000)}K)`, val: Math.round(totalPnl * 0.7) },
                    { label: `Lock 50% (+₹${Math.round(totalPnl * 0.5 / 1000)}K)`, val: Math.round(totalPnl * 0.5) },
                    { label: '-25K', val: -25000 }
                  ].map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => setSlInput(String(item.val))}
                      className={`py-1.5 px-1 text-[10px] font-bold rounded-lg border transition-all cursor-pointer text-center truncate ${
                        parseFloat(slInput) === item.val
                          ? (item.val > 0 ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs' : 'bg-rose-600 text-white border-rose-700 shadow-xs')
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                      title={String(item.val)}
                    >
                      {item.label}
                    </button>
                  ))
                ) : (
                  [
                    { label: '-10K', val: -10000 },
                    { label: '-25K', val: -25000 },
                    { label: '-50K', val: -50000 },
                    { label: '-1L', val: -100000 }
                  ].map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => setSlInput(String(item.val))}
                      className={`py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                        parseFloat(slInput) === item.val
                          ? 'bg-rose-600 text-white border-rose-700 shadow-xs'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-rose-50 hover:border-rose-300'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))
                )}
              </div>
            </div>

            {/* Position Percentage Booking / Cut Selector */}
            <div className="space-y-1.5 pt-1 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  Position To Cut:
                </span>
                <span className="text-xs font-black text-rose-700 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                  {slPct}% of Position
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[25, 50, 75, 100].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setSlPct(pct)}
                    className={`py-2 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      slPct === pct
                        ? 'bg-rose-600 text-white border-rose-700 shadow-xs scale-100'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-rose-50 hover:border-rose-300'
                    }`}
                  >
                    {pct === 100 ? '100% (All)' : `${pct}%`}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-slate-500 italic">
                {slPct === 100
                  ? '🛑 100% of open positions will be squared off immediately to cut risk.'
                  : `🛑 Partial de-risk: ${slPct}% lots of each position will be squared off.`}
              </p>
            </div>

            <div className="flex gap-2 pt-2 border-t border-slate-100">
              {globalSL !== null && (
                <button
                  type="button"
                  onClick={() => {
                    if (onSetGlobalTargetSL) onSetGlobalTargetSL(globalTarget, null, globalTargetPct, slPct);
                    setShowSlModal(false);
                  }}
                  className="py-2 px-3 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl cursor-pointer transition-colors"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowSlModal(false)}
                className="flex-1 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const val = parseFloat(slInput);
                  if (isNaN(val)) {
                    alert('Please enter a valid Stop Loss / Profit Lock MTM amount (e.g. -25000 or 10000).');
                    return;
                  }
                  if (onSetGlobalTargetSL) {
                    onSetGlobalTargetSL(globalTarget, val, globalTargetPct, slPct);
                    setShowSlModal(false);
                  }
                }}
                className={`flex-1 py-2 text-xs font-bold text-white rounded-xl shadow-sm cursor-pointer transition-all active:scale-95 ${
                  parseFloat(slInput) > 0 ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {parseFloat(slInput) > 0 ? `Save Profit Lock (${slPct}%)` : `Save Stop Loss (${slPct}%)`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}