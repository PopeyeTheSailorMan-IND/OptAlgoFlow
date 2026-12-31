import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  TrendingUp,
  Table as TableIcon,
  ShieldCheck,
  Target,
  ArrowUpRight,
  ArrowDownRight,
  Layers,
  Activity,
  Percent,
  RotateCcw,
  Sliders,
  Calendar,
  Clock,
  Minus,
  Plus,
  X,
  Info
} from 'lucide-react';
import {
  cnd,
  bsOption,
  getImpliedVol,
  extractExpiryFromPositions
} from '../utils/greeksHelper';

// Currency formatter with Indian numbering
const formatCurrency = (val, decimals = 2) => {
  if (val === undefined || val === null || isNaN(val)) return decimals === 0 ? '0' : '0.00';
  const num = Number(val);
  return Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
};

// Compact Y-axis label formatter (Indian Lakh / Thousand)
const formatAxisPnl = (val) => {
  if (Math.abs(val) < 1) return '₹0';
  const sign = val > 0 ? '+' : '-';
  const abs = Math.abs(val);
  if (abs >= 100000) {
    const lakhs = abs / 100000;
    return `${sign}₹${Number.isInteger(lakhs) ? lakhs : lakhs.toFixed(1)}L`;
  }
  if (abs >= 1000) {
    const k = abs / 1000;
    return `${sign}₹${Number.isInteger(k) || k >= 10 ? Math.round(k) : k.toFixed(1)}k`;
  }
  return `${sign}₹${Math.round(abs)}`;
};

// Parse YYYY-MM-DD safely as local Date
function parseIsoLocal(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return new Date();
  const parts = isoStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return new Date();
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function formatDisplayDate(dateObj) {
  if (!dateObj || isNaN(dateObj.getTime())) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = String(dateObj.getDate()).padStart(2, '0');
  const mon = months[dateObj.getMonth()];
  const yr = String(dateObj.getFullYear()).slice(-2);
  return `${day} ${mon} ${yr}`;
}

function toIsoDate(dateObj) {
  if (!dateObj || isNaN(dateObj.getTime())) {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getCurrentMarketTime() {
  const d = new Date();
  const h = d.getHours();
  const m = d.getMinutes();
  const mins = h * 60 + m;
  if (mins < 9 * 60 + 15) return '09:15';
  if (mins > 15 * 60 + 45) return '15:45';
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function detectPositionInstrument(p) {
  const inst = String(p?.instrument || '').toUpperCase();
  const sym = String(p?.symbol || '').toUpperCase();
  if (inst === 'SENSEX' || sym.includes('SENSEX') || sym.startsWith('BSE:')) return 'SENSEX';
  return 'NIFTY';
}

function parsePositionStrike(pos, fallbackSpot, stepSize) {
  if (pos?.strike && !isNaN(Number(pos.strike)) && Number(pos.strike) > 0) {
    return Number(pos.strike);
  }
  const sym = String(pos?.symbol || '').trim().toUpperCase();
  const xtsMatch = sym.match(/(?:CE|PE)\s+(\d{4,6})/i);
  if (xtsMatch) return parseInt(xtsMatch[1], 10);
  const stripped = sym.replace(/^(?:NSE:|BSE:)?(?:NIFTY|SENSEX)\d{2}(?:[A-Z]{3}|[1-9OND]\d{2})/, '');
  const fyersMatch = stripped.match(/(\d{4,6})\s*(?:CE|PE)/i) || sym.match(/(\d{4,6})\s*(?:CE|PE)/i);
  if (fyersMatch) return parseInt(fyersMatch[1], 10);
  const nums = (stripped || sym).match(/\d{4,5}/g) || [];
  const nonYear = nums.filter((n) => !['2024', '2025', '2026', '2027', '2028'].includes(n));
  if (nonYear.length) return parseInt(nonYear[nonYear.length - 1], 10);
  return Math.round(fallbackSpot / stepSize) * stepSize;
}

// Generate human-friendly "nice" numeric ticks for an axis range
function computeNiceTicks(minVal, maxVal, targetCount = 5) {
  const span = maxVal - minVal;
  if (!isFinite(span) || span <= 0) return [0];
  const rawStep = span / Math.max(2, targetCount);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let niceNorm = 1;
  if (norm <= 1) niceNorm = 1;
  else if (norm <= 2) niceNorm = 2;
  else if (norm <= 2.5) niceNorm = 2.5;
  else if (norm <= 5) niceNorm = 5;
  else niceNorm = 10;
  const step = niceNorm * mag;

  const start = Math.ceil(minVal / step) * step;
  const ticks = [];
  for (let v = start; v <= maxVal + step * 0.001; v += step) {
    // Avoid floating-point drift near 0
    ticks.push(Math.abs(v) < step * 1e-6 ? 0 : v);
  }
  return ticks;
}

function bsStraddlePrice(s, k, t, r, sigma) {
  return (
    bsOption(s, k, t, r, sigma, 'CE').price +
    bsOption(s, k, t, r, sigma, 'PE').price
  );
}

function solveStraddleIv(targetPrice, s, k, t, r = 0.07) {
  const minIv = 0.01;
  const maxIv = 3.0;
  const floorPrice = bsStraddlePrice(s, k, t, r, minIv);
  if (targetPrice <= floorPrice) {
    return { iv: minIv, clamped: 'low', boundary: floorPrice };
  }
  const capPrice = bsStraddlePrice(s, k, t, r, maxIv);
  if (targetPrice >= capPrice) {
    return { iv: maxIv, clamped: 'high', boundary: capPrice };
  }
  let lo = minIv;
  let hi = maxIv;
  for (let iter = 0; iter < 30; iter++) {
    const mid = (lo + hi) / 2;
    const p = bsStraddlePrice(s, k, t, r, mid);
    if (Math.abs(p - targetPrice) < 0.05) {
      return { iv: mid, clamped: null, boundary: null };
    }
    if (p < targetPrice) lo = mid;
    else hi = mid;
  }
  return { iv: (lo + hi) / 2, clamped: null, boundary: null };
}

export default function PayoffAnalyzer({
  positions = [],
  realizedPnl = 0,
  totalMtm,
  niftyOverview,
  sensexOverview,
  activeInstrument = 'NIFTY',
  isPaperMode = false,
  snapshotMode = false,
  snapshotSavedAt = '',
  onClose
}) {
  const [viewMode, setViewMode] = useState('chart'); // 'chart' | 'table' | 'both'
  const [rangePct, setRangePct] = useState(2.0);
  const [tableStep, setTableStep] = useState(100);
  const [hoverData, setHoverData] = useState(null);
  const [includeRealized, setIncludeRealized] = useState(true);
  const [selectedStrategy, setSelectedStrategy] = useState('ALL');

  // Detect instruments present in open positions
  const instrumentCounts = useMemo(() => {
    const counts = { NIFTY: 0, SENSEX: 0 };
    positions.forEach((p) => {
      const inst = detectPositionInstrument(p);
      counts[inst] = (counts[inst] || 0) + 1;
    });
    return counts;
  }, [positions]);

  const [selectedInstrument, setSelectedInstrument] = useState(() => {
    const act = String(activeInstrument || 'NIFTY').toUpperCase() === 'SENSEX' ? 'SENSEX' : 'NIFTY';
    if (instrumentCounts[act] > 0) return act;
    if (instrumentCounts.SENSEX > 0 && instrumentCounts.NIFTY === 0) return 'SENSEX';
    if (instrumentCounts.NIFTY > 0 && instrumentCounts.SENSEX === 0) return 'NIFTY';
    return act;
  });

  // Auto-switch if currently selected instrument has 0 positions while the other has > 0
  useEffect(() => {
    if (positions.length > 0 && instrumentCounts[selectedInstrument] === 0) {
      const other = selectedInstrument === 'NIFTY' ? 'SENSEX' : 'NIFTY';
      if (instrumentCounts[other] > 0) {
        setSelectedInstrument(other);
        setTargetSpot(null);
        setTargetStraddle(null);
        setStraddleDraft(null);
      }
    }
  }, [positions.length, instrumentCounts, selectedInstrument]);

  // Target Adjustment States
  const [targetSpot, setTargetSpot] = useState(null);
  const [targetDate, setTargetDate] = useState(() => toIsoDate(new Date()));
  const [targetTime, setTargetTime] = useState(() => getCurrentMarketTime());
  const [ivAdjustment, setIvAdjustment] = useState(0);
  const [targetStraddle, setTargetStraddle] = useState(null);
  const [straddleDraft, setStraddleDraft] = useState(null);

  // Close on Escape key
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && onClose) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Dynamic SVG Canvas Sizing via ResizeObserver
  const chartContainerRef = useRef(null);
  const chartSvgRef = useRef(null);
  const [svgSize, setSvgSize] = useState({ width: 960, height: 420 });

  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(360, Math.floor(rect.width));
      const h = Math.max(260, Math.floor(rect.height));
      setSvgSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewMode]);

  // Filter positions by selected instrument and strategy
  const instrumentPositions = useMemo(() => {
    return positions.filter((p) => detectPositionInstrument(p) === selectedInstrument);
  }, [positions, selectedInstrument]);

  const availableStrategies = useMemo(() => {
    const tags = new Set();
    instrumentPositions.forEach((p) => tags.add((p.strategy_tag || 'MANUAL').toUpperCase()));
    return Array.from(tags);
  }, [instrumentPositions]);

  useEffect(() => {
    if (selectedStrategy !== 'ALL' && !availableStrategies.includes(selectedStrategy)) {
      setSelectedStrategy('ALL');
    }
  }, [availableStrategies, selectedStrategy]);

  const scopedPositions = useMemo(() => {
    if (selectedStrategy === 'ALL') return instrumentPositions;
    return instrumentPositions.filter((p) => (p.strategy_tag || 'MANUAL').toUpperCase() === selectedStrategy);
  }, [instrumentPositions, selectedStrategy]);

  const numRealizedPnl = Number(realizedPnl) || 0;
  const canApplyRealized = selectedStrategy === 'ALL' && (instrumentCounts.NIFTY === 0 || instrumentCounts.SENSEX === 0 || selectedInstrument === (instrumentCounts[selectedInstrument] > 0 ? selectedInstrument : 'NIFTY'));
  const realizedOffset = includeRealized && canApplyRealized ? numRealizedPnl : 0;

  // Spot & step size for selected instrument
  const { spotPrice, stepSize } = useMemo(() => {
    const overview = selectedInstrument === 'SENSEX' ? sensexOverview : niftyOverview;
    const spot = Number(overview?.spot_ltp) || (selectedInstrument === 'SENSEX' ? 83938.28 : 25819.25);
    const step = selectedInstrument === 'SENSEX' ? 100 : 50;
    return { spotPrice: spot, stepSize: step };
  }, [selectedInstrument, niftyOverview, sensexOverview]);

  // Live Spot-ATM Straddle reference
  const { atmStrike, liveAtmStraddle, isLiveStraddle } = useMemo(() => {
    const overview = selectedInstrument === 'SENSEX' ? sensexOverview : niftyOverview;
    const strike =
      Number(overview?.spot_atm_strike) ||
      Number(overview?.atm_strike) ||
      Math.round(spotPrice / stepSize) * stepSize;
    const rawLtp =
      Number(overview?.atm_straddle_ltp) ||
      (Number(overview?.atm_ce_ltp) || 0) + (Number(overview?.atm_pe_ltp) || 0);
    if (rawLtp > 0) {
      return { atmStrike: strike, liveAtmStraddle: Math.round(rawLtp * 100) / 100, isLiveStraddle: true };
    }
    return { atmStrike: strike, liveAtmStraddle: null, isLiveStraddle: false };
  }, [selectedInstrument, niftyOverview, sensexOverview, spotPrice, stepSize]);

  // Sync default tableStep when switching instruments
  useEffect(() => {
    setTableStep(selectedInstrument === 'SENSEX' ? 200 : 100);
  }, [selectedInstrument]);

  const activeTargetSpot = targetSpot !== null ? targetSpot : spotPrice;

  // Determine Expiry Date
  const expiryDate = useMemo(() => {
    return extractExpiryFromPositions(scopedPositions, selectedInstrument);
  }, [scopedPositions, selectedInstrument]);

  // Live Time-to-Expiry in years
  const nowTimeToExpiryYears = useMemo(() => {
    const now = new Date();
    const exp = new Date(expiryDate);
    exp.setHours(15, 45, 0, 0);
    const msRemaining = exp.getTime() - now.getTime();
    if (msRemaining <= 0) return 0.00005;
    return Math.max(0.00005, msRemaining / (1000 * 60 * 60 * 24 * 365));
  }, [expiryDate]);

  // Target Date & Time remaining time to expiry
  const { timeToExpiryYears, targetDte } = useMemo(() => {
    const [th, tm] = (targetTime || '15:45').split(':').map(Number);
    const [ty, tmo, td] = (targetDate || toIsoDate(new Date())).split('-').map(Number);
    const targetDateTime = new Date(ty, tmo - 1, td, Number.isFinite(th) ? th : 15, Number.isFinite(tm) ? tm : 45, 0, 0);

    const exp = new Date(expiryDate);
    exp.setHours(15, 45, 0, 0);

    const msRemaining = exp.getTime() - targetDateTime.getTime();
    const expMidnight = new Date(exp.getFullYear(), exp.getMonth(), exp.getDate());
    const tgtMidnight = new Date(targetDateTime.getFullYear(), targetDateTime.getMonth(), targetDateTime.getDate());
    const dte = Math.max(0, Math.round((expMidnight.getTime() - tgtMidnight.getTime()) / (1000 * 60 * 60 * 24)));
    const tYears = msRemaining <= 0 ? 0.00005 : Math.max(0.00005, msRemaining / (1000 * 60 * 60 * 24 * 365));

    return { timeToExpiryYears: tYears, targetDte: dte };
  }, [targetDate, targetTime, expiryDate]);

  // Parse legs & calibrate IV
  const parsedLegs = useMemo(() => {
    const r = 0.07;
    return scopedPositions.map((p) => {
      const symUpper = String(p.symbol || '').toUpperCase();
      const rawOptType = String(p.option_type || '').toUpperCase();
      const optType = rawOptType === 'FUT' || symUpper.includes('FUT')
        ? 'FUT'
        : rawOptType === 'CE' || rawOptType === 'PE'
          ? rawOptType
          : symUpper.includes('CE')
            ? 'CE'
            : 'PE';

      const strike = optType === 'FUT' ? Number(p.avg_price) || spotPrice : parsePositionStrike(p, spotPrice, stepSize);
      const isShort = p.action === 'SELL' || Number(p.qty) < 0;
      const absQty = Math.abs(Number(p.qty) || 0);
      const signedQty = isShort ? -absQty : absQty;
      const avgPrice = Number(p.avg_price) || Number(p.ltp) || 0;
      const ltp = Number(p.ltp) || avgPrice;
      const currentPnl = p.pnl !== undefined && p.pnl !== null ? Number(p.pnl) : (ltp - avgPrice) * signedQty;

      const iv = optType === 'FUT' ? 0 : getImpliedVol(ltp, spotPrice, strike, nowTimeToExpiryYears, r, optType);
      const baseBs = optType === 'FUT' ? ltp : bsOption(spotPrice, strike, nowTimeToExpiryYears, r, iv, optType).price;

      return {
        id: p.id || `${p.symbol}_${p.action}_${strike}`,
        symbol: p.symbol,
        strike,
        optType,
        isShort,
        signedQty,
        absQty,
        avgPrice,
        ltp,
        currentPnl,
        iv,
        baseBs
      };
    });
  }, [scopedPositions, spotPrice, stepSize, nowTimeToExpiryYears]);

  // Live MTM for the displayed scope
  const currentLiveMtm = useMemo(() => {
    if (
      totalMtm !== undefined &&
      totalMtm !== null &&
      selectedStrategy === 'ALL' &&
      scopedPositions.length === positions.length
    ) {
      return includeRealized ? Number(totalMtm) : Number(totalMtm) - numRealizedPnl;
    }
    let sum = 0;
    for (const leg of parsedLegs) {
      sum += leg.currentPnl;
    }
    return sum + realizedOffset;
  }, [totalMtm, parsedLegs, realizedOffset, includeRealized, numRealizedPnl, selectedStrategy, scopedPositions.length, positions.length]);

  // Expiry Payoff at spot S
  const calculateExpiryPnl = (spot) => {
    let totalPnl = 0;
    for (const leg of parsedLegs) {
      if (leg.optType === 'FUT') {
        totalPnl += (spot - leg.avgPrice) * leg.signedQty;
      } else {
        const intrinsic = leg.optType === 'CE' ? Math.max(0, spot - leg.strike) : Math.max(0, leg.strike - spot);
        totalPnl += leg.isShort ? (leg.avgPrice - intrinsic) * leg.absQty : (intrinsic - leg.avgPrice) * leg.absQty;
      }
    }
    return totalPnl + realizedOffset;
  };

  // Live ATM Straddle IV calibration & two-way sync with IV Shift
  const { effectiveLiveStraddle, atmBaseIv } = useMemo(() => {
    const r = 0.07;
    if (liveAtmStraddle !== null && liveAtmStraddle > 0) {
      const solved = solveStraddleIv(liveAtmStraddle, spotPrice, atmStrike, nowTimeToExpiryYears, r);
      return { effectiveLiveStraddle: liveAtmStraddle, atmBaseIv: solved.iv };
    }
    const optLegs = parsedLegs.filter((l) => l.optType !== 'FUT' && l.iv > 0.02);
    const fallbackIv = optLegs.length > 0
      ? optLegs.reduce((acc, l) => acc + l.iv, 0) / optLegs.length
      : 0.14;
    const estPrice = bsStraddlePrice(spotPrice, atmStrike, nowTimeToExpiryYears, r, fallbackIv);
    return {
      effectiveLiveStraddle: Math.round(estPrice * 100) / 100,
      atmBaseIv: fallbackIv
    };
  }, [liveAtmStraddle, spotPrice, atmStrike, nowTimeToExpiryYears, parsedLegs]);

  const isAtExpiryTarget = timeToExpiryYears <= 0.00008;
  const {
    effectiveIvAdjustment,
    displayedTargetStraddle,
    straddleClampInfo
  } = useMemo(() => {
    const r = 0.07;
    if (targetStraddle !== null && !isAtExpiryTarget) {
      const solved = solveStraddleIv(targetStraddle, activeTargetSpot, atmStrike, timeToExpiryYears, r);
      const deltaIvPct = Math.round((solved.iv - atmBaseIv) * 1000) / 10;
      const actualPrice = solved.clamped ? solved.boundary : targetStraddle;
      return {
        effectiveIvAdjustment: deltaIvPct,
        displayedTargetStraddle: Math.round(actualPrice * 100) / 100,
        straddleClampInfo: solved.clamped ? solved : null
      };
    }
    const impliedSigma = Math.max(0.01, atmBaseIv + ivAdjustment / 100.0);
    const impliedPrice = bsStraddlePrice(activeTargetSpot, atmStrike, timeToExpiryYears, r, impliedSigma);
    return {
      effectiveIvAdjustment: ivAdjustment,
      displayedTargetStraddle: Math.round(impliedPrice * 100) / 100,
      straddleClampInfo: null
    };
  }, [targetStraddle, isAtExpiryTarget, activeTargetSpot, atmStrike, timeToExpiryYears, atmBaseIv, ivAdjustment]);

  const straddleDiffPts = displayedTargetStraddle - effectiveLiveStraddle;
  const straddleDiffPct = effectiveLiveStraddle > 0 ? (straddleDiffPts / effectiveLiveStraddle) * 100 : 0;
  const isStraddleAdjusted = targetStraddle !== null && Math.abs(straddleDiffPts) >= 0.05;

  const applyStraddleStep = (delta) => {
    const base = targetStraddle !== null ? targetStraddle : displayedTargetStraddle;
    const next = Math.max(1, Math.round((base + delta) * 10) / 10);
    setTargetStraddle(next);
    setStraddleDraft(null);
  };

  // Target Date & Time (T+t) Payoff at spot S with parallel IV Shift
  const calculateTargetPnl = (spot) => {
    if (timeToExpiryYears <= 0.00008) {
      return calculateExpiryPnl(spot);
    }
    const r = 0.07;
    let totalTargetPnl = 0;
    for (const leg of parsedLegs) {
      if (leg.optType === 'FUT') {
        const estPrice = Math.max(0, leg.ltp + (spot - spotPrice));
        totalTargetPnl += (estPrice - leg.avgPrice) * leg.signedQty;
      } else {
        const legSigma = Math.max(0.01, leg.iv + effectiveIvAdjustment / 100.0);
        const targetBs = bsOption(spot, leg.strike, timeToExpiryYears, r, legSigma, leg.optType).price;
        const deltaBs = targetBs - leg.baseBs;
        const estPrice = Math.max(0, leg.ltp + deltaBs);
        totalTargetPnl += leg.isShort ? (leg.avgPrice - estPrice) * leg.absQty : (estPrice - leg.avgPrice) * leg.absQty;
      }
    }
    return totalTargetPnl + realizedOffset;
  };

  const handleResetTarget = () => {
    setTargetSpot(null);
    setTargetDate(toIsoDate(new Date()));
    setTargetTime(getCurrentMarketTime());
    setIvAdjustment(0);
    setTargetStraddle(null);
    setStraddleDraft(null);
  };

  const projectedPnl = calculateTargetPnl(activeTargetSpot);
  const pctFromSpot = spotPrice > 0 ? ((activeTargetSpot - spotPrice) / spotPrice) * 100 : 0;

  // Strategy Analytics (Breakevens, Max Profit, Max Loss, POP, Risk:Reward, Live Greeks)
  const analytics = useMemo(() => {
    if (parsedLegs.length === 0) {
      return {
        lowerBreakeven: null,
        upperBreakeven: null,
        breakevens: [],
        maxProfit: realizedOffset,
        maxLoss: realizedOffset,
        openMaxProfit: 0,
        openMaxLoss: 0,
        isMaxProfitUnlimited: false,
        isMaxLossUnlimited: false,
        pop: 0,
        rrRatio: 'N/A',
        netDelta: 0,
        netTheta: 0,
        netGamma: 0,
        netVega: 0,
        deltaNeutralSpot: null
      };
    }

    const optStrikes = parsedLegs.filter((l) => l.optType !== 'FUT').map((l) => l.strike);
    const minLegK = optStrikes.length ? Math.min(...optStrikes) : spotPrice;
    const maxLegK = optStrikes.length ? Math.max(...optStrikes) : spotPrice;

    const minSpot = Math.max(100, Math.min(spotPrice * (1 - Math.max(0.12, rangePct * 0.025)), minLegK * 0.9));
    const maxSpot = Math.max(spotPrice * (1 + Math.max(0.12, rangePct * 0.025)), maxLegK * 1.1);
    const sampleStep = Math.max(5, Math.round((maxSpot - minSpot) / 800));

    const breakevens = [];
    let prevSpot = minSpot;
    let prevPnl = calculateExpiryPnl(prevSpot);

    let maxProfit = prevPnl;
    let maxLoss = prevPnl;

    for (let s = minSpot + sampleStep; s <= maxSpot; s += sampleStep) {
      const pnl = calculateExpiryPnl(s);
      if (pnl > maxProfit) maxProfit = pnl;
      if (pnl < maxLoss) maxLoss = pnl;

      if ((prevPnl < 0 && pnl >= 0) || (prevPnl > 0 && pnl <= 0)) {
        if (Math.abs(pnl - prevPnl) > 0.0001) {
          const be = prevSpot + (0 - prevPnl) * ((s - prevSpot) / (pnl - prevPnl));
          breakevens.push(Math.round(be * 100) / 100);
        }
      }
      prevSpot = s;
      prevPnl = pnl;
    }

    // Also evaluate exact leg strikes to never miss sharp peaks/troughs
    for (const k of optStrikes) {
      const pnl = calculateExpiryPnl(k);
      if (pnl > maxProfit) maxProfit = pnl;
      if (pnl < maxLoss) maxLoss = pnl;
    }

    const slopeLow = calculateExpiryPnl(minSpot) - calculateExpiryPnl(Math.max(1, minSpot - 500));
    const slopeHigh = calculateExpiryPnl(maxSpot + 500) - calculateExpiryPnl(maxSpot);

    // Note: slopeLow < 0 means PnL rises as spot falls (long puts/naked puts upside at spot->0 is bounded by strike, so only upside slopeHigh > 0 is truly unlimited!)
    const isMaxProfitUnlimited = slopeHigh > 50;
    const isMaxLossUnlimited = slopeHigh < -50;
    if (slopeLow < -50 && !isMaxLossUnlimited) {
      // Short put / short future downside towards 0: evaluate at spot = 0
      const pnlAtZero = calculateExpiryPnl(0);
      if (pnlAtZero < maxLoss) maxLoss = pnlAtZero;
    }
    if (slopeLow > 50 && !isMaxProfitUnlimited) {
      const pnlAtZero = calculateExpiryPnl(0);
      if (pnlAtZero > maxProfit) maxProfit = pnlAtZero;
    }

    // Deduplicate nearby zero crossings and determine Lower & Higher Breakevens accurately
    const sortedBEs = [...breakevens].sort((a, b) => a - b).filter((val, idx, arr) => idx === 0 || Math.abs(val - arr[idx - 1]) > 2);
    const lowerBEs = sortedBEs.filter((b) => b <= spotPrice);
    const upperBEs = sortedBEs.filter((b) => b > spotPrice);
    let lowerBreakeven = null;
    let upperBreakeven = null;
    if (lowerBEs.length > 0 && upperBEs.length > 0) {
      lowerBreakeven = Math.max(...lowerBEs);
      upperBreakeven = Math.min(...upperBEs);
    } else if (sortedBEs.length >= 2) {
      lowerBreakeven = sortedBEs[0];
      upperBreakeven = sortedBEs[sortedBEs.length - 1];
    } else if (sortedBEs.length === 1) {
      if (sortedBEs[0] <= spotPrice) lowerBreakeven = sortedBEs[0];
      else upperBreakeven = sortedBEs[0];
    }

    // Average calibrated IV for POP
    const optLegs = parsedLegs.filter((l) => l.optType !== 'FUT' && l.iv > 0.02);
    const avgIv = optLegs.length > 0 ? optLegs.reduce((acc, l) => acc + l.iv, 0) / optLegs.length : 0.14;
    const tPop = Math.max(1 / 365, nowTimeToExpiryYears);
    const stdMove = Math.max(1, spotPrice * avgIv * Math.sqrt(tPop));

    let pop = 50.0;
    if (lowerBreakeven && upperBreakeven) {
      const midProfit = calculateExpiryPnl((lowerBreakeven + upperBreakeven) / 2) > 0;
      const probBetween = (cnd((upperBreakeven - spotPrice) / stdMove) - cnd((lowerBreakeven - spotPrice) / stdMove)) * 100;
      pop = midProfit ? probBetween : 100 - probBetween;
    } else if (lowerBreakeven && !upperBreakeven) {
      const rightProfit = calculateExpiryPnl(lowerBreakeven + 500) > 0;
      const pRight = (1 - cnd((lowerBreakeven - spotPrice) / stdMove)) * 100;
      pop = rightProfit ? pRight : 100 - pRight;
    } else if (!lowerBreakeven && upperBreakeven) {
      const leftProfit = calculateExpiryPnl(Math.max(1, upperBreakeven - 500)) > 0;
      const pLeft = cnd((upperBreakeven - spotPrice) / stdMove) * 100;
      pop = leftProfit ? pLeft : 100 - pLeft;
    } else {
      pop = calculateExpiryPnl(spotPrice) > 0 ? 99.0 : 1.0;
    }
    pop = Math.min(99.0, Math.max(1.0, Math.round(pop * 10) / 10));

    let rrRatio = 'N/A';
    if (!isMaxProfitUnlimited && !isMaxLossUnlimited && maxLoss < -1 && maxProfit > 1) {
      const rewardPerUnitRisk = maxProfit / Math.abs(maxLoss);
      rrRatio = `1 : ${rewardPerUnitRisk.toFixed(2)}`;
    } else if (isMaxLossUnlimited) {
      rrRatio = 'Unlimited Risk';
    } else if (isMaxProfitUnlimited) {
      rrRatio = 'Unlimited Reward';
    } else if (maxLoss >= 0) {
      rrRatio = 'Risk-Free';
    }

    // Portfolio Greeks using actual live TTE & calibrated IV
    let netDelta = 0;
    let netTheta = 0;
    let netGamma = 0;
    let netVega = 0;
    const r = 0.07;

    for (const leg of parsedLegs) {
      if (leg.optType === 'FUT') {
        netDelta += leg.signedQty;
      } else {
        const bs = bsOption(spotPrice, leg.strike, nowTimeToExpiryYears, r, leg.iv, leg.optType);
        netDelta += bs.delta * leg.signedQty;
        netTheta += bs.theta * leg.signedQty;
        netGamma += bs.gamma * leg.signedQty;
        netVega += bs.vega * leg.signedQty;
      }
    }

    // Live Delta-Neutral Spot (S* where netDelta(S*) = 0 using live TTE & calibrated IV)
    let deltaNeutralSpot = null;
    if (nowTimeToExpiryYears > 0.00005 && parsedLegs.some((l) => l.optType !== 'FUT')) {
      const calcLiveNetDeltaAtSpot = (s) => {
        let total = 0;
        for (const leg of parsedLegs) {
          if (leg.optType === 'FUT') {
            total += leg.signedQty;
          } else {
            total += bsOption(s, leg.strike, nowTimeToExpiryYears, r, leg.iv, leg.optType).delta * leg.signedQty;
          }
        }
        return total;
      };

      const dnMinS = Math.max(100, spotPrice * 0.85);
      const dnMaxS = spotPrice * 1.15;
      const dnSteps = 300;
      const dnStep = (dnMaxS - dnMinS) / dnSteps;
      const dnCandidates = [];

      let prevDnS = dnMinS;
      let prevDnD = calcLiveNetDeltaAtSpot(prevDnS);
      for (let i = 1; i <= dnSteps; i++) {
        const s = dnMinS + i * dnStep;
        const d = calcLiveNetDeltaAtSpot(s);
        if (((prevDnD < 0 && d >= 0) || (prevDnD > 0 && d <= 0)) && Math.abs(d - prevDnD) > 1e-6) {
          let lo = prevDnS;
          let hi = s;
          let loD = prevDnD;
          for (let iter = 0; iter < 20; iter++) {
            const mid = (lo + hi) / 2;
            const midD = calcLiveNetDeltaAtSpot(mid);
            if (Math.abs(midD) < 1e-6) {
              lo = hi = mid;
              break;
            }
            if ((loD < 0 && midD < 0) || (loD > 0 && midD > 0)) {
              lo = mid;
              loD = midD;
            } else {
              hi = mid;
            }
          }
          dnCandidates.push((lo + hi) / 2);
        }
        prevDnS = s;
        prevDnD = d;
      }

      if (dnCandidates.length > 0) {
        const closest = dnCandidates.reduce((best, val) =>
          Math.abs(val - spotPrice) < Math.abs(best - spotPrice) ? val : best
        );
        deltaNeutralSpot = Math.round(closest * 100) / 100;
      }
    }

    return {
      lowerBreakeven,
      upperBreakeven,
      breakevens,
      maxProfit: isMaxProfitUnlimited ? Infinity : maxProfit,
      maxLoss: isMaxLossUnlimited ? -Infinity : maxLoss,
      openMaxProfit: isMaxProfitUnlimited ? Infinity : maxProfit - realizedOffset,
      openMaxLoss: isMaxLossUnlimited ? -Infinity : maxLoss - realizedOffset,
      isMaxProfitUnlimited,
      isMaxLossUnlimited,
      pop,
      rrRatio,
      netDelta: Math.round(netDelta * 10) / 10,
      netTheta: Math.round(netTheta),
      netGamma: Math.round(netGamma * 1000) / 1000,
      netVega: Math.round(netVega),
      deltaNeutralSpot
    };
  }, [parsedLegs, spotPrice, rangePct, realizedOffset, nowTimeToExpiryYears]);

  // SVG Chart Data Points
  const chartData = useMemo(() => {
    const minS = Math.max(100, spotPrice * (1 - rangePct * 0.01));
    const maxS = spotPrice * (1 + rangePct * 0.01);
    const pointsCount = 200;
    const step = (maxS - minS) / pointsCount;

    const expiryPoints = [];
    const targetPoints = [];

    let minY = Infinity;
    let maxY = -Infinity;

    for (let i = 0; i <= pointsCount; i++) {
      const s = minS + i * step;
      const expY = calculateExpiryPnl(s);
      const tgtY = calculateTargetPnl(s);
      expiryPoints.push({ s, pnl: expY });
      targetPoints.push({ s, pnl: tgtY });
      if (expY < minY) minY = expY;
      if (expY > maxY) maxY = expY;
      if (tgtY < minY) minY = tgtY;
      if (tgtY > maxY) maxY = tgtY;
    }

    if (!isFinite(minY) || !isFinite(maxY)) {
      minY = -1000;
      maxY = 1000;
    }

    const span = Math.max(500, maxY - minY);
    const yPad = span * 0.14;
    const chartMinY = Math.min(-span * 0.05, minY - yPad);
    const chartMaxY = Math.max(span * 0.05, maxY + yPad);

    return {
      minS,
      maxS,
      chartMinY,
      chartMaxY,
      expiryPoints,
      targetPoints
    };
  }, [spotPrice, rangePct, parsedLegs, realizedOffset, timeToExpiryYears, effectiveIvAdjustment]);

  // SVG Geometry (Pass 1: horizontal scaling & anti-collision top pill rows determine padT)
  const { width, height } = svgSize;
  const padL = 74;
  const padR = 28;
  const padB = 38;
  const plotW = Math.max(100, width - padL - padR);
  const pillH = 25;
  const rowStep = 31; // 25px pill + 6px clean vertical gap

  const scaleX = (s) => padL + ((s - chartData.minS) / Math.max(1, chartData.maxS - chartData.minS)) * plotW;

  const topMarkerLayouts = useMemo(() => {
    const list = [];
    const inRange = (s) => s !== null && s !== undefined && s >= chartData.minS && s <= chartData.maxS;
    const isTargetMoved = Math.abs(activeTargetSpot - spotPrice) >= 0.5;
    const fmtSpot = (v) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
    const fmtBe = (v) => Math.round(v).toLocaleString('en-IN');
    const fmtBePct = (v) => {
      if (!v || !spotPrice) return '';
      const pct = ((v - spotPrice) / spotPrice) * 100;
      return ` (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
    };

    if (inRange(spotPrice)) {
      const label = `SPOT ₹${fmtSpot(spotPrice)}`;
      list.push({
        key: 'spot',
        x: scaleX(spotPrice),
        label,
        pillW: Math.max(130, Math.ceil(label.length * 9.2) + 24),
        stroke: '#334155',
        fill: '#0f172a',
        textFill: '#ffffff',
        border: '#0f172a',
        dash: '4 3',
        dotColor: '#0f172a',
        priority: 0,
        kind: 'spot'
      });
    }

    if (isTargetMoved && inRange(activeTargetSpot)) {
      const label = `TARGET ₹${fmtBe(activeTargetSpot)}`;
      list.push({
        key: 'target',
        x: scaleX(activeTargetSpot),
        label,
        pillW: Math.max(130, Math.ceil(label.length * 9.2) + 24),
        stroke: '#2563eb',
        fill: '#2563eb',
        textFill: '#ffffff',
        border: '#1d4ed8',
        dash: '4 2',
        dotColor: '#2563eb',
        priority: 1,
        kind: 'target'
      });
    }

    if (inRange(analytics.lowerBreakeven)) {
      const label = `LOWER BE ₹${fmtBe(analytics.lowerBreakeven)}${fmtBePct(analytics.lowerBreakeven)}`;
      list.push({
        key: 'lbe',
        x: scaleX(analytics.lowerBreakeven),
        label,
        pillW: Math.max(150, Math.ceil(label.length * 8.6) + 24),
        stroke: '#0891b2',
        fill: '#ecfeff',
        textFill: '#0e7490',
        border: '#06b6d4',
        dash: '3 2',
        dotColor: '#06b6d4',
        priority: 1,
        kind: 'zero'
      });
    }

    if (inRange(analytics.upperBreakeven)) {
      const label = `HIGHER BE ₹${fmtBe(analytics.upperBreakeven)}${fmtBePct(analytics.upperBreakeven)}`;
      list.push({
        key: 'ube',
        x: scaleX(analytics.upperBreakeven),
        label,
        pillW: Math.max(154, Math.ceil(label.length * 8.6) + 24),
        stroke: '#9333ea',
        fill: '#faf5ff',
        textFill: '#7e22ce',
        border: '#a855f7',
        dash: '3 2',
        dotColor: '#a855f7',
        priority: 1,
        kind: 'zero'
      });
    }

    if (inRange(analytics.deltaNeutralSpot)) {
      const label = `Δ=0 ₹${fmtBe(analytics.deltaNeutralSpot)}${fmtBePct(analytics.deltaNeutralSpot)}`;
      list.push({
        key: 'dn',
        x: scaleX(analytics.deltaNeutralSpot),
        label,
        pillW: Math.max(142, Math.ceil(label.length * 8.6) + 24),
        stroke: '#d97706',
        fill: '#fffbeb',
        textFill: '#b45309',
        border: '#f59e0b',
        dash: '5 3',
        dotColor: '#f59e0b',
        priority: 1,
        kind: 'deltaNeutral'
      });
    }

    list.sort((a, b) => a.x - b.x);

    const rowEnds = [-Infinity, -Infinity, -Infinity];
    return list.map((m) => {
      const half = m.pillW / 2;
      const pillCx = Math.max(padL + half, Math.min(width - padR - half, m.x));
      const leftEdge = pillCx - half - 8;
      let chosenRow = m.priority === 0 ? 0 : 1;
      if (leftEdge < rowEnds[chosenRow]) {
        const freeRow = rowEnds.findIndex((end) => leftEdge >= end);
        if (freeRow !== -1) {
          chosenRow = freeRow;
        } else {
          chosenRow = rowEnds.indexOf(Math.min(...rowEnds));
        }
      }
      rowEnds[chosenRow] = pillCx + half + 8;
      const pillY = 6 + chosenRow * rowStep;
      return { ...m, pillCx, pillY, row: chosenRow };
    });
  }, [chartData.minS, chartData.maxS, spotPrice, activeTargetSpot, analytics.lowerBreakeven, analytics.upperBreakeven, analytics.deltaNeutralSpot, width]);

  const maxMarkerRow = topMarkerLayouts.reduce((mx, m) => Math.max(mx, m.row), 0);
  const padT = topMarkerLayouts.length > 0 ? 6 + (maxMarkerRow + 1) * rowStep + 6 : 24;
  const plotH = Math.max(100, height - padT - padB);

  const scaleY = (pnl) => {
    const ratio = (pnl - chartData.chartMinY) / Math.max(1, chartData.chartMaxY - chartData.chartMinY);
    return padT + (1 - ratio) * plotH;
  };
  const zeroY = Math.max(padT, Math.min(padT + plotH, scaleY(0)));

  const topMarkers = useMemo(() => {
    return topMarkerLayouts.map((m) => ({
      ...m,
      dotY:
        m.kind === 'spot'
          ? scaleY(calculateExpiryPnl(spotPrice))
          : m.kind === 'target'
            ? scaleY(projectedPnl)
            : m.kind === 'deltaNeutral'
              ? -1
              : zeroY
    }));
  }, [topMarkerLayouts, spotPrice, projectedPnl, zeroY, chartData.chartMinY, chartData.chartMaxY, padT, plotH]);

  const expiryPathD = useMemo(() => {
    return chartData.expiryPoints
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${scaleX(pt.s).toFixed(1)} ${scaleY(pt.pnl).toFixed(1)}`)
      .join(' ');
  }, [chartData, width, height, padT, plotH]);

  const targetPathD = useMemo(() => {
    return chartData.targetPoints
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${scaleX(pt.s).toFixed(1)} ${scaleY(pt.pnl).toFixed(1)}`)
      .join(' ');
  }, [chartData, width, height, padT, plotH]);

  // Closed polygon under expiry curve anchored to zeroY (used with clipPath for exact profit/loss fill)
  const closedAreaD = useMemo(() => {
    if (chartData.expiryPoints.length === 0) return '';
    let d = `M ${scaleX(chartData.minS).toFixed(1)} ${zeroY.toFixed(1)}`;
    chartData.expiryPoints.forEach((pt) => {
      d += ` L ${scaleX(pt.s).toFixed(1)} ${scaleY(pt.pnl).toFixed(1)}`;
    });
    d += ` L ${scaleX(chartData.maxS).toFixed(1)} ${zeroY.toFixed(1)} Z`;
    return d;
  }, [chartData, zeroY, width, height, padT, plotH]);

  const yTicks = useMemo(() => {
    return computeNiceTicks(chartData.chartMinY, chartData.chartMaxY, 5).filter(
      (v) => Math.abs(v) > (chartData.chartMaxY - chartData.chartMinY) * 0.04
    );
  }, [chartData.chartMinY, chartData.chartMaxY]);

  const xTicks = useMemo(() => {
    const raw = computeNiceTicks(chartData.minS, chartData.maxS, Math.min(8, Math.max(4, Math.floor(plotW / 120))));
    return raw.filter((s) => s >= chartData.minS && s <= chartData.maxS);
  }, [chartData.minS, chartData.maxS, plotW]);

  // Unique strike markers along bottom axis
  const strikeMarkers = useMemo(() => {
    const map = new Map();
    parsedLegs.forEach((leg) => {
      if (leg.optType === 'FUT') return;
      if (leg.strike < chartData.minS || leg.strike > chartData.maxS) return;
      const prev = map.get(leg.strike) || { strike: leg.strike, hasShort: false, hasLong: false };
      if (leg.isShort) prev.hasShort = true;
      else prev.hasLong = true;
      map.set(leg.strike, prev);
    });
    return Array.from(map.values());
  }, [parsedLegs, chartData.minS, chartData.maxS]);

  // Mouse hover tracking
  const handleMouseMove = (e) => {
    if (!chartSvgRef.current || parsedLegs.length === 0) return;
    const rect = chartSvgRef.current.getBoundingClientRect();
    const mouseX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * width;

    if (mouseX < padL || mouseX > width - padR) {
      setHoverData(null);
      return;
    }

    const spot = chartData.minS + ((mouseX - padL) / plotW) * (chartData.maxS - chartData.minS);
    const expPnl = calculateExpiryPnl(spot);
    const tgtPnl = calculateTargetPnl(spot);
    const changePts = spot - spotPrice;
    const changePct = spotPrice > 0 ? (changePts / spotPrice) * 100 : 0;

    setHoverData({
      spot: Math.round(spot * 10) / 10,
      x: mouseX,
      yExp: Math.max(padT, Math.min(padT + plotH, scaleY(expPnl))),
      yTgt: Math.max(padT, Math.min(padT + plotH, scaleY(tgtPnl))),
      expPnl,
      tgtPnl,
      changePts,
      changePct
    });
  };

  // Payoff Matrix Table Rows
  const tableRows = useMemo(() => {
    const minS = Math.max(100, spotPrice * (1 - rangePct * 0.01));
    const maxS = spotPrice * (1 + rangePct * 0.01);
    const startStrike = Math.floor(minS / tableStep) * tableStep;
    const endStrike = Math.ceil(maxS / tableStep) * tableStep;

    const rows = [];
    const specialSpots = [
      { price: spotPrice, label: 'Current Spot', isSpot: true },
      analytics.lowerBreakeven ? { price: analytics.lowerBreakeven, label: 'Lower BE', isBE: true } : null,
      analytics.upperBreakeven ? { price: analytics.upperBreakeven, label: 'Upper BE', isBE: true } : null
    ].filter(Boolean);

    for (let s = startStrike; s <= endStrike; s += tableStep) {
      rows.push({ price: s, label: '', isSpot: false, isBE: false });
    }

    specialSpots.forEach((sp) => {
      const idx = rows.findIndex((r) => Math.abs(r.price - sp.price) < tableStep * 0.25);
      if (idx === -1) rows.push(sp);
      else rows[idx] = { ...rows[idx], ...sp };
    });

    rows.sort((a, b) => a.price - b.price);

    return rows.map((r) => {
      const expPnl = calculateExpiryPnl(r.price);
      const tgtPnl = calculateTargetPnl(r.price);
      const changePts = r.price - spotPrice;
      const changePct = spotPrice > 0 ? (changePts / spotPrice) * 100 : 0;
      const isProfit = expPnl > 5;
      const isLoss = expPnl < -5;
      return {
        ...r,
        changePts,
        changePct,
        expiryPnl: expPnl,
        targetPnl: tgtPnl,
        status: isProfit ? 'PROFIT' : isLoss ? 'LOSS' : 'BREAKEVEN'
      };
    });
  }, [spotPrice, rangePct, tableStep, analytics, parsedLegs, timeToExpiryYears, effectiveIvAdjustment, realizedOffset]);

  const todayIso = toIsoDate(new Date());
  const expiryIso = toIsoDate(expiryDate);
  const maxDateIso = expiryIso >= todayIso ? expiryIso : todayIso;

  return (
    <div className="w-full h-full flex flex-col bg-slate-100 text-slate-800 overflow-hidden select-none">
      {/* 1. Full-Screen Top Header Bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-white border-b border-slate-200 shadow-xs">
        {/* Left: Title + Instrument Switcher + Spot + Mode + Booked Toggle */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-indigo-600 text-white shadow-xs">
              <TrendingUp className="w-4 h-4" />
            </span>
            <div>
              <h1 className="font-extrabold text-sm text-slate-900 tracking-tight leading-none">
                Payoff Graph & Breakeven Analytics
              </h1>
              <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-2">
                <span>
                  Expiry: <strong className="text-slate-700">{formatDisplayDate(expiryDate)}</strong>
                </span>
                <span>•</span>
                <span>
                  {selectedInstrument} Spot: <strong className="text-indigo-700 tabular-nums">₹{formatCurrency(spotPrice)}</strong>
                </span>
              </div>
            </div>
          </div>

          {/* Instrument Selector */}
          <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
            {['NIFTY', 'SENSEX'].map((inst) => (
              <button
                key={inst}
                type="button"
                onClick={() => {
                  setSelectedInstrument(inst);
                  setTargetSpot(null);
                  setTargetStraddle(null);
                  setStraddleDraft(null);
                }}
                className={`px-2 py-0.5 text-[11px] font-bold rounded-md cursor-pointer transition-all flex items-center gap-1 ${
                  selectedInstrument === inst
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/70'
                }`}
              >
                <span>{inst}</span>
                {instrumentCounts[inst] > 0 && (
                  <span className={`px-1 rounded text-[9px] font-extrabold ${
                    selectedInstrument === inst ? 'bg-indigo-500 text-white' : 'bg-slate-200 text-slate-700'
                  }`}>
                    {instrumentCounts[inst]}
                  </span>
                )}
              </button>
            ))}
          </div>

          {/* Strategy Filter (when >1 strategy active) */}
          {availableStrategies.length > 1 && (
            <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setSelectedStrategy('ALL')}
                className={`px-2 py-0.5 text-[10px] font-bold rounded-md cursor-pointer transition-all ${
                  selectedStrategy === 'ALL' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-200'
                }`}
              >
                All ({instrumentPositions.length})
              </button>
              {availableStrategies.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSelectedStrategy(tag)}
                  className={`px-2 py-0.5 text-[10px] font-bold rounded-md cursor-pointer transition-all ${
                    selectedStrategy === tag ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {tag}
                </button>
              ))}
            </div>
          )}

          {/* Paper / Live / Snapshot Badge */}
          {snapshotMode ? (
            <span
              className="text-[10px] font-bold px-2 py-0.5 rounded-md border uppercase leading-none bg-amber-50 text-amber-800 border-amber-300"
              title="XTS broker server is offline. Payoff uses last saved positions and last known prices. View only."
            >
              📦 Last saved {snapshotSavedAt || '—'} • XTS offline • View only
            </span>
          ) : (
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md border uppercase leading-none ${
              isPaperMode
                ? 'bg-amber-50 text-amber-800 border-amber-300'
                : 'bg-emerald-50 text-emerald-800 border-emerald-300'
            }`}>
              {isPaperMode ? '📝 Paper' : '⚡ Live Broker'}
            </span>
          )}

          {/* Booked / Realized Profit Toggle */}
          {numRealizedPnl !== 0 && canApplyRealized && (
            <button
              type="button"
              onClick={() => setIncludeRealized(!includeRealized)}
              className={`flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-bold rounded-lg border cursor-pointer transition-all ${
                includeRealized
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300 shadow-2xs'
                  : 'bg-slate-100 text-slate-500 border-slate-200 hover:text-slate-800'
              }`}
              title={
                includeRealized
                  ? 'Click to view Open Positions only (exclude booked profit)'
                  : 'Click to include Booked Profit in payoff curve, breakevens & risk'
              }
            >
              <span className={`w-1.5 h-1.5 rounded-full ${includeRealized ? 'bg-emerald-600' : 'bg-slate-400'}`} />
              <span className="tabular-nums">Booked: {numRealizedPnl >= 0 ? '+' : '-'}₹{formatCurrency(numRealizedPnl)}</span>
              <span className={`text-[9px] uppercase px-1 rounded font-extrabold ${
                includeRealized ? 'bg-emerald-200/80 text-emerald-900' : 'bg-slate-200 text-slate-600'
              }`}>
                {includeRealized ? 'ON' : 'OFF'}
              </span>
            </button>
          )}
        </div>

        {/* Right: Range + View Mode + Close Button */}
        <div className="flex items-center gap-2">
          {/* Range Selectors */}
          <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
            {[1, 2, 3, 5, 8, 12].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRangePct(r)}
                className={`px-2 py-0.5 text-[11px] font-bold rounded-md cursor-pointer transition-all ${
                  rangePct === r
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
                title={`View ±${r}% underlying range`}
              >
                ±{r}%
              </button>
            ))}
          </div>

          {/* View Mode Switcher */}
          <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setViewMode('chart')}
              className={`px-2.5 py-0.5 text-[11px] font-bold rounded-md flex items-center gap-1 cursor-pointer transition-all ${
                viewMode === 'chart'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
              }`}
            >
              <LineChartIcon className="w-3.5 h-3.5" />
              <span>Chart</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('both')}
              className={`px-2.5 py-0.5 text-[11px] font-bold rounded-md flex items-center gap-1 cursor-pointer transition-all ${
                viewMode === 'both'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Split</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`px-2.5 py-0.5 text-[11px] font-bold rounded-md flex items-center gap-1 cursor-pointer transition-all ${
                viewMode === 'table'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
              }`}
            >
              <TableIcon className="w-3.5 h-3.5" />
              <span>Table</span>
            </button>
          </div>

          {/* Close Full-Screen Button */}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="flex items-center gap-1.5 px-3 py-1 text-xs font-bold text-slate-700 hover:text-rose-700 bg-slate-100 hover:bg-rose-50 rounded-lg border border-slate-300 hover:border-rose-300 transition-colors cursor-pointer"
              title="Close Payoff Graph (Esc)"
            >
              <X className="w-4 h-4" />
              <span>Close</span>
            </button>
          )}
        </div>
      </div>

      {/* 2. Executive Metrics Strip */}
      <div className="shrink-0 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 px-4 py-2 bg-slate-50 border-b border-slate-200">
        {/* Lower Breakeven */}
        <div className="bg-white border border-slate-200 rounded-xl px-3 py-2 flex flex-col justify-between shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 font-bold uppercase tracking-wider">
            <span>Lower Breakeven</span>
            <Target className="w-3.5 h-3.5 text-cyan-600" />
          </div>
          <div className="mt-1">
            <span className="text-sm font-black text-cyan-700 tabular-nums">
              {analytics.lowerBreakeven ? `₹${formatCurrency(analytics.lowerBreakeven)}` : 'None'}
            </span>
            {analytics.lowerBreakeven && spotPrice > 0 && (() => {
              const diff = analytics.lowerBreakeven - spotPrice;
              const pct = (diff / spotPrice) * 100;
              return (
                <span className="block text-[10px] text-slate-500 tabular-nums">
                  {diff >= 0 ? '+' : '-'}{Math.abs(diff).toFixed(1)} pts ({pct >= 0 ? '+' : ''}{pct.toFixed(2)}%)
                </span>
              );
            })()}
          </div>
        </div>

        {/* Higher Breakeven */}
        <div className="bg-white border border-slate-200 rounded-xl px-3 py-2 flex flex-col justify-between shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 font-bold uppercase tracking-wider">
            <span>Higher Breakeven</span>
            <Target className="w-3.5 h-3.5 text-purple-600" />
          </div>
          <div className="mt-1">
            <span className="text-sm font-black text-purple-700 tabular-nums">
              {analytics.upperBreakeven ? `₹${formatCurrency(analytics.upperBreakeven)}` : 'None'}
            </span>
            {analytics.upperBreakeven && spotPrice > 0 && (() => {
              const diff = analytics.upperBreakeven - spotPrice;
              const pct = (diff / spotPrice) * 100;
              return (
                <span className="block text-[10px] text-slate-500 tabular-nums">
                  {diff >= 0 ? '+' : '-'}{Math.abs(diff).toFixed(1)} pts ({pct >= 0 ? '+' : ''}{pct.toFixed(2)}%)
                </span>
              );
            })()}
          </div>
        </div>

        {/* Max Profit */}
        <div className="bg-white border border-emerald-200 rounded-xl px-3 py-2 flex flex-col justify-between shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-emerald-700 font-bold uppercase tracking-wider">
            <span>Max Profit</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-emerald-600" />
          </div>
          <div className="mt-1">
            <span className="text-sm font-black text-emerald-700 tabular-nums">
              {analytics.isMaxProfitUnlimited ? 'Unlimited (₹∞)' : `${analytics.maxProfit >= 0 ? '+' : '-'}₹${formatCurrency(analytics.maxProfit)}`}
            </span>
            <span className="block text-[10px] text-slate-500 truncate tabular-nums">
              {includeRealized && realizedOffset !== 0 && !analytics.isMaxProfitUnlimited
                ? `Open: ₹${formatCurrency(analytics.openMaxProfit)} | Booked: ${numRealizedPnl >= 0 ? '+' : '-'}₹${formatCurrency(numRealizedPnl)}`
                : (analytics.isMaxProfitUnlimited ? 'Uncapped Upside' : 'Defined Cap')}
            </span>
          </div>
        </div>

        {/* Max Loss / Min Guaranteed Profit */}
        {analytics.maxLoss >= 0 && !analytics.isMaxLossUnlimited && parsedLegs.length > 0 ? (
          <div className="bg-white border border-emerald-300 rounded-xl px-3 py-2 flex flex-col justify-between shadow-2xs">
            <div className="flex items-center justify-between text-[10px] text-emerald-700 font-bold uppercase tracking-wider">
              <span>Min Guaranteed</span>
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            </div>
            <div className="mt-1">
              <span className="text-sm font-black text-emerald-700 tabular-nums">
                +₹{formatCurrency(analytics.maxLoss)}
              </span>
              <span className="block text-[10px] text-emerald-600 font-semibold">
                Risk-Free Cushion
              </span>
            </div>
          </div>
        ) : (
          <div className="bg-white border border-rose-200 rounded-xl px-3 py-2 flex flex-col justify-between shadow-2xs">
            <div className="flex items-center justify-between text-[10px] text-rose-700 font-bold uppercase tracking-wider">
              <span>Max Loss</span>
              <ArrowDownRight className="w-3.5 h-3.5 text-rose-600" />
            </div>
            <div className="mt-1">
              <span className="text-sm font-black text-rose-700 tabular-nums">
                {analytics.isMaxLossUnlimited ? 'Unlimited (-₹∞)' : `${analytics.maxLoss >= 0 ? '+' : '-'}₹${formatCurrency(analytics.maxLoss)}`}
              </span>
              <span className="block text-[10px] text-slate-500 truncate tabular-nums">
                {includeRealized && realizedOffset !== 0
                  ? `Cushioned by ${numRealizedPnl >= 0 ? '+' : '-'}₹${formatCurrency(numRealizedPnl)}`
                  : (analytics.isMaxLossUnlimited ? 'Unhedged Risk' : 'Defined Risk')}
              </span>
            </div>
          </div>
        )}

        {/* POP & Risk:Reward */}
        <div className="bg-white border border-slate-200 rounded-xl px-3 py-2 flex flex-col justify-between shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 font-bold uppercase tracking-wider">
            <span>Prob. of Profit</span>
            <Percent className="w-3.5 h-3.5 text-amber-600" />
          </div>
          <div className="mt-1">
            <span className="text-sm font-black text-amber-700 tabular-nums">
              {analytics.pop}%
            </span>
            <span className="block text-[10px] text-slate-500 tabular-nums">
              R:R <strong className="text-slate-700">{analytics.rrRatio}</strong>
            </span>
          </div>
        </div>

        {/* Portfolio Greeks */}
        <div className="bg-white border border-slate-200 rounded-xl px-3 py-2 flex flex-col justify-between shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 font-bold uppercase tracking-wider">
            <span>Portfolio Greeks</span>
            <Activity className="w-3.5 h-3.5 text-indigo-600" />
          </div>
          <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 mt-1 text-[10px] tabular-nums">
            <div>
              <span className="text-slate-400 font-semibold">Δ </span>
              <span className={analytics.netDelta >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                {analytics.netDelta > 0 ? `+${analytics.netDelta}` : analytics.netDelta}
              </span>
            </div>
            <div>
              <span className="text-slate-400 font-semibold">Θ </span>
              <span className={analytics.netTheta >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                {analytics.netTheta >= 0 ? '+' : '-'}₹{formatCurrency(analytics.netTheta, 0)}/d
              </span>
            </div>
            <div>
              <span className="text-slate-400 font-semibold">Γ </span>
              <span className="text-slate-700 font-semibold">{analytics.netGamma}</span>
            </div>
            <div>
              <span className="text-slate-400 font-semibold">ν </span>
              <span className="text-slate-700 font-semibold">₹{analytics.netVega}</span>
            </div>
          </div>
        </div>
      </div>

      {/* 3. Main Content Workspace */}
      <div className={`flex-1 min-h-0 p-3 flex flex-col gap-3 ${viewMode === 'both' ? 'overflow-y-auto' : 'overflow-hidden'}`}>
        {(viewMode === 'chart' || viewMode === 'both') && (
          <div className={`grid grid-cols-1 lg:grid-cols-12 gap-3 ${viewMode === 'chart' ? 'flex-1 min-h-0' : 'shrink-0'}`}>
            {/* Left: Interactive Payoff Chart Canvas */}
            <div className={`lg:col-span-9 flex flex-col bg-white border border-slate-200 rounded-xl p-3 shadow-xs ${
              viewMode === 'chart' ? 'min-h-0 h-full' : 'min-h-[380px]'
            }`}>
              {/* Chart Legend & Projected PnL Pill */}
              <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-100 text-xs">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex items-center gap-1.5">
                    <span className="w-4 h-0.5 bg-rose-600 rounded-full inline-block" />
                    <span className="text-[11px] font-bold text-slate-800">Expiry Payoff</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-4 h-0.5 bg-blue-600 rounded-full inline-block" />
                    <span className="text-[11px] font-bold text-blue-900">
                      Target ({formatDisplayDate(parseIsoLocal(targetDate))} {targetTime})
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500/20 border border-emerald-500 inline-block" />
                    <span className="text-[11px] font-semibold text-emerald-800">Profit Zone</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-rose-500/20 border border-rose-500 inline-block" />
                    <span className="text-[11px] font-semibold text-rose-800">Loss Zone</span>
                  </div>
                </div>

                {/* Spot, Lower BE, Higher BE & Projected PnL Pills */}
                <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                  <span className="px-2.5 py-1 rounded-md bg-slate-900 text-white font-extrabold">
                    Spot: ₹{formatCurrency(spotPrice)}
                  </span>
                  {analytics.lowerBreakeven && (
                    <span className="px-2.5 py-1 rounded-md bg-cyan-50 text-cyan-800 border border-cyan-300 font-extrabold">
                      Lower BE: ₹{formatCurrency(analytics.lowerBreakeven, 0)}
                      {spotPrice > 0 && (() => {
                        const pct = ((analytics.lowerBreakeven - spotPrice) / spotPrice) * 100;
                        return ` (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
                      })()}
                    </span>
                  )}
                  {analytics.upperBreakeven && (
                    <span className="px-2.5 py-1 rounded-md bg-purple-50 text-purple-800 border border-purple-300 font-extrabold">
                      Higher BE: ₹{formatCurrency(analytics.upperBreakeven, 0)}
                      {spotPrice > 0 && (() => {
                        const pct = ((analytics.upperBreakeven - spotPrice) / spotPrice) * 100;
                        return ` (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
                      })()}
                    </span>
                  )}
                  {parsedLegs.length > 0 && (
                    <span
                      className={`px-2.5 py-1 rounded-md border font-extrabold ${
                        analytics.deltaNeutralSpot !== null
                          ? 'bg-amber-50 text-amber-800 border-amber-300'
                          : 'bg-slate-100 text-slate-500 border-slate-200'
                      }`}
                      title="Live spot price where net portfolio Black-Scholes delta equals 0"
                    >
                      {analytics.deltaNeutralSpot !== null && spotPrice > 0 ? (() => {
                        const diff = analytics.deltaNeutralSpot - spotPrice;
                        const pct = (diff / spotPrice) * 100;
                        return `Δ=0: ₹${formatCurrency(analytics.deltaNeutralSpot, 0)} (${diff >= 0 ? '+' : '-'}${Math.abs(diff).toFixed(1)} pts | ${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
                      })() : 'Δ=0: None'}
                    </span>
                  )}
                  <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-50 border border-slate-200">
                    <span className="text-slate-500 font-bold">Projected P&amp;L:</span>
                    <span className={`font-black ${projectedPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {projectedPnl >= 0 ? '+' : '-'}₹{formatCurrency(projectedPnl)} ({pctFromSpot >= 0 ? '+' : ''}{pctFromSpot.toFixed(2)}%)
                    </span>
                  </div>
                </div>
              </div>

              {/* SVG Canvas Container (fills available vertical & horizontal space) */}
              <div
                ref={chartContainerRef}
                className="relative flex-1 min-h-[260px] w-full bg-white rounded-lg overflow-hidden"
              >
                {parsedLegs.length === 0 ? (
                  <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 gap-2 p-6 text-center">
                    <Info className="w-8 h-8 text-slate-300" />
                    <div className="text-sm font-bold text-slate-600">
                      No open positions for {selectedInstrument}
                      {selectedStrategy !== 'ALL' ? ` (${selectedStrategy})` : ''}
                    </div>
                    <div className="text-xs text-slate-400 max-w-md">
                      {positions.length > 0
                        ? `Switch instrument or strategy filter above to view your active positions.`
                        : `Open single legs or straddles from the option chain to visualize the real-time payoff curve, breakevens, and target scenarios.`}
                    </div>
                  </div>
                ) : (
                  <svg
                    ref={chartSvgRef}
                    width={width}
                    height={height}
                    viewBox={`0 0 ${width} ${height}`}
                    className="w-full h-full block cursor-crosshair select-none"
                    onMouseMove={handleMouseMove}
                    onMouseLeave={() => setHoverData(null)}
                  >
                    <defs>
                      <linearGradient id="profitGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#10b981" stopOpacity="0.28" />
                        <stop offset="100%" stopColor="#10b981" stopOpacity="0.04" />
                      </linearGradient>
                      <linearGradient id="lossGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#ef4444" stopOpacity="0.04" />
                        <stop offset="100%" stopColor="#ef4444" stopOpacity="0.24" />
                      </linearGradient>
                      <clipPath id="profitClip">
                        <rect x={padL} y={padT} width={plotW} height={Math.max(0, zeroY - padT)} />
                      </clipPath>
                      <clipPath id="lossClip">
                        <rect x={padL} y={zeroY} width={plotW} height={Math.max(0, padT + plotH - zeroY)} />
                      </clipPath>
                      <clipPath id="plotClip">
                        <rect x={padL} y={padT} width={plotW} height={plotH} />
                      </clipPath>
                    </defs>

                    {/* Plot Area Background */}
                    <rect x={padL} y={padT} width={plotW} height={plotH} fill="#fcfcfd" stroke="#e2e8f0" strokeWidth="1" rx="4" />

                    {/* Horizontal Gridlines & Y-Axis Labels */}
                    {yTicks.map((val, idx) => {
                      const y = scaleY(val);
                      if (y < padT + 8 || y > padT + plotH - 8) return null;
                      return (
                        <g key={`y-${idx}`}>
                          <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#f1f5f9" strokeWidth="1" />
                          <text
                            x={padL - 8}
                            y={y + 4}
                            textAnchor="end"
                            fill={val > 0 ? '#059669' : '#e11d48'}
                            fontSize="11.5"
                            fontWeight="700"
                          >
                            {formatAxisPnl(val)}
                          </text>
                        </g>
                      );
                    })}

                    {/* Vertical Gridlines & X-Axis Strike Ticks */}
                    {xTicks.map((s) => {
                      const x = scaleX(s);
                      return (
                        <g key={`x-${s}`}>
                          <line x1={x} y1={padT} x2={x} y2={padT + plotH} stroke="#f1f5f9" strokeWidth="1" />
                          <line x1={x} y1={padT + plotH} x2={x} y2={padT + plotH + 5} stroke="#cbd5e1" strokeWidth="1" />
                          <text
                            x={x}
                            y={padT + plotH + 20}
                            textAnchor="middle"
                            fill="#64748b"
                            fontSize="11.5"
                            fontWeight="600"
                          >
                            {Math.round(s).toLocaleString('en-IN')}
                          </text>
                        </g>
                      );
                    })}

                    {/* Pixel-Exact Clipped Profit & Loss Area Shading */}
                    {closedAreaD && (
                      <>
                        <path d={closedAreaD} fill="url(#profitGrad)" clipPath="url(#profitClip)" />
                        <path d={closedAreaD} fill="url(#lossGrad)" clipPath="url(#lossClip)" />
                      </>
                    )}

                    {/* Zero Horizontal PnL Axis */}
                    <line
                      x1={padL}
                      y1={zeroY}
                      x2={width - padR}
                      y2={zeroY}
                      stroke="#64748b"
                      strokeWidth="1.4"
                      strokeDasharray="5 4"
                    />
                    <text
                      x={padL - 8}
                      y={zeroY + 3.5}
                      textAnchor="end"
                      fill="#334155"
                      fontSize="11"
                      fontWeight="800"
                    >
                      ₹0
                    </text>

                    {/* Open Option Strike Markers on Bottom Axis */}
                    {strikeMarkers.map((m) => {
                      const x = scaleX(m.strike);
                      const color = m.hasShort && m.hasLong ? '#6366f1' : m.hasShort ? '#e11d48' : '#10b981';
                      return (
                        <g key={`strike-${m.strike}`}>
                          <line x1={x} y1={padT + plotH - 6} x2={x} y2={padT + plotH} stroke={color} strokeWidth="2" />
                          <circle cx={x} cy={padT + plotH} r="3" fill={color} stroke="#ffffff" strokeWidth="1" />
                        </g>
                      );
                    })}

                    {/* Target Payoff Curve (Blue) */}
                    <path
                      d={targetPathD}
                      fill="none"
                      stroke="#2563eb"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      clipPath="url(#plotClip)"
                    />

                    {/* Expiry Payoff Curve (Red) */}
                    <path
                      d={expiryPathD}
                      fill="none"
                      stroke="#dc2626"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      clipPath="url(#plotClip)"
                    />

                    {/* Staggered Anti-Collision Top Markers (Pass 1: guide lines, Pass 2: dots, Pass 3: bigger font pills) */}
                    {topMarkers.map((m) => (
                      <line
                        key={`line-${m.key}`}
                        x1={m.x}
                        y1={m.pillY + pillH}
                        x2={m.x}
                        y2={padT + plotH}
                        stroke={m.stroke}
                        strokeWidth="1.5"
                        strokeDasharray={m.dash}
                        opacity="0.9"
                      />
                    ))}
                    {topMarkers.map((m) =>
                      m.dotY >= padT && m.dotY <= padT + plotH ? (
                        <circle
                          key={`dot-${m.key}`}
                          cx={m.x}
                          cy={m.dotY}
                          r="5"
                          fill={m.dotColor}
                          stroke="#ffffff"
                          strokeWidth="2"
                        />
                      ) : null
                    )}
                    {topMarkers.map((m) => (
                      <g key={`pill-${m.key}`}>
                        <rect
                          x={m.pillCx - m.pillW / 2}
                          y={m.pillY}
                          width={m.pillW}
                          height={pillH}
                          rx="5"
                          fill={m.fill}
                          stroke={m.border}
                          strokeWidth="1.25"
                        />
                        <text
                          x={m.pillCx}
                          y={m.pillY + 17}
                          textAnchor="middle"
                          fill={m.textFill}
                          fontSize="13"
                          fontWeight="800"
                        >
                          {m.label}
                        </text>
                      </g>
                    ))}

                    {/* Interactive Hover Crosshair */}
                    {hoverData && (
                      <g>
                        <line
                          x1={hoverData.x}
                          y1={padT}
                          x2={hoverData.x}
                          y2={padT + plotH}
                          stroke="#475569"
                          strokeWidth="1.2"
                          strokeDasharray="3 3"
                          opacity="0.85"
                        />
                        <circle
                          cx={hoverData.x}
                          cy={hoverData.yExp}
                          r="4.5"
                          fill="#dc2626"
                          stroke="#ffffff"
                          strokeWidth="2"
                        />
                        <circle
                          cx={hoverData.x}
                          cy={hoverData.yTgt}
                          r="4"
                          fill="#2563eb"
                          stroke="#ffffff"
                          strokeWidth="1.8"
                        />
                      </g>
                    )}
                  </svg>
                )}

                {/* Hover Floating Glass Tooltip (auto-flips left/right to never clip) */}
                {hoverData && parsedLegs.length > 0 && (
                  <div
                    className="absolute pointer-events-none bg-white/95 backdrop-blur-md border border-slate-300 p-2.5 rounded-xl shadow-xl text-xs z-20 min-w-[215px]"
                    style={{
                      left:
                        hoverData.x > width * 0.62
                          ? `${Math.max(8, hoverData.x - 230)}px`
                          : `${Math.min(width - 230, hoverData.x + 14)}px`,
                      top: `${padT + 8}px`
                    }}
                  >
                    <div className="flex items-center justify-between border-b border-slate-200 pb-1.5 mb-1.5">
                      <span className="font-extrabold text-slate-900 tabular-nums">
                        ₹{formatCurrency(hoverData.spot)}
                      </span>
                      <span className={`text-[10px] font-bold tabular-nums ${
                        hoverData.changePts >= 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}>
                        {hoverData.changePts >= 0 ? '+' : ''}{hoverData.changePts.toFixed(1)} ({hoverData.changePct.toFixed(2)}%)
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-0.5">
                      <span className="text-slate-600 text-[11px] flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-rose-600 inline-block" />
                        Expiry P&amp;L:
                      </span>
                      <span className={`font-extrabold tabular-nums ${
                        hoverData.expPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}>
                        {hoverData.expPnl >= 0 ? '+' : '-'}₹{formatCurrency(hoverData.expPnl)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-0.5">
                      <span className="text-slate-600 text-[11px] flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-blue-600 inline-block" />
                        Target P&amp;L:
                      </span>
                      <span className={`font-bold tabular-nums ${
                        hoverData.tgtPnl >= 0 ? 'text-emerald-600' : 'text-rose-600'
                      }`}>
                        {hoverData.tgtPnl >= 0 ? '+' : '-'}₹{formatCurrency(hoverData.tgtPnl)}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Right: Target Adjustment Controls */}
            <div className="lg:col-span-3 flex flex-col justify-between bg-white border border-slate-200 rounded-xl p-3 shadow-xs gap-2.5 overflow-y-auto">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <div className="flex items-center gap-1.5">
                  <Sliders className="w-4 h-4 text-indigo-600" />
                  <span className="text-xs font-black text-slate-800 tracking-wide uppercase">
                    Target Adjustment
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleResetTarget}
                  className="flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold text-slate-600 hover:text-indigo-600 bg-slate-50 hover:bg-indigo-50 border border-slate-200 rounded-md transition-all cursor-pointer"
                  title="Reset to current live spot and default time"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              </div>

              <div className="space-y-2.5 flex-1">
                {/* 1. Target Spot */}
                <div className="flex flex-col gap-1.5 p-2.5 bg-slate-50/80 rounded-xl border border-slate-200/80">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-extrabold uppercase text-slate-500 tracking-wider">
                      {selectedInstrument} Target Spot
                    </span>
                    <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded tabular-nums ${
                      pctFromSpot >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                    }`}>
                      {pctFromSpot >= 0 ? '+' : ''}{pctFromSpot.toFixed(2)}%
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setTargetSpot(Math.max(100, Math.round((activeTargetSpot - stepSize) * 10) / 10))}
                      className="w-7 h-7 flex items-center justify-center bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg font-bold cursor-pointer transition-colors"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="number"
                      step={stepSize}
                      value={Math.round(activeTargetSpot * 100) / 100}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setTargetSpot(isNaN(v) || v <= 0 ? null : v);
                      }}
                      className="w-full text-center py-1 font-black text-xs text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-hidden focus:ring-1 focus:ring-indigo-500 tabular-nums"
                    />
                    <button
                      type="button"
                      onClick={() => setTargetSpot(Math.round((activeTargetSpot + stepSize) * 10) / 10)}
                      className="w-7 h-7 flex items-center justify-center bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg font-bold cursor-pointer transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <input
                    type="range"
                    min={Math.round(spotPrice * (1 - rangePct * 0.01))}
                    max={Math.round(spotPrice * (1 + rangePct * 0.01))}
                    step={Math.max(1, stepSize / 2)}
                    value={activeTargetSpot}
                    onChange={(e) => setTargetSpot(Number(e.target.value))}
                    className="w-full accent-indigo-600 h-1.5 bg-slate-200 rounded-lg cursor-pointer"
                  />
                </div>

                {/* 2. Target Date */}
                <div className="flex flex-col gap-1.5 p-2.5 bg-slate-50/80 rounded-xl border border-slate-200/80">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-extrabold uppercase text-slate-500 tracking-wider">
                      Target Date
                    </span>
                    <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 tabular-nums">
                      {targetDte} DTE
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <input
                      type="date"
                      min={todayIso}
                      max={maxDateIso}
                      value={targetDate}
                      onChange={(e) => setTargetDate(e.target.value)}
                      className="w-full py-1 px-2 font-bold text-xs text-slate-800 bg-white border border-slate-200 rounded-lg focus:outline-hidden focus:ring-1 focus:ring-indigo-500 cursor-pointer"
                    />
                  </div>
                  <div className="flex items-center justify-between text-[9px] text-slate-500">
                    <span>Today: {formatDisplayDate(new Date())}</span>
                    <span>Exp: {formatDisplayDate(expiryDate)}</span>
                  </div>
                </div>

                {/* 3. Target Time */}
                <div className="flex flex-col gap-1.5 p-2.5 bg-slate-50/80 rounded-xl border border-slate-200/80">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-extrabold uppercase text-slate-500 tracking-wider">
                      Target Time
                    </span>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-700 tabular-nums">
                      {targetTime}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <input
                      type="time"
                      min="09:15"
                      max="15:45"
                      value={targetTime}
                      onChange={(e) => setTargetTime(e.target.value)}
                      className="w-full py-1 px-2 font-bold text-xs text-slate-800 bg-white border border-slate-200 rounded-lg focus:outline-hidden focus:ring-1 focus:ring-indigo-500 cursor-pointer"
                    />
                  </div>
                  <div className="flex items-center gap-1">
                    {['09:15', '11:30', '13:30', '15:45'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setTargetTime(preset)}
                        className={`flex-1 py-0.5 text-[9.5px] rounded border cursor-pointer transition-colors tabular-nums ${
                          targetTime === preset
                            ? 'bg-indigo-600 text-white font-bold border-indigo-600'
                            : 'bg-white text-slate-600 hover:bg-slate-100 border-slate-200'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 4. IV Shift Slider */}
                <div className="flex flex-col gap-1.5 p-2.5 bg-slate-50/80 rounded-xl border border-slate-200/80">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-extrabold uppercase text-slate-500 tracking-wider">
                      IV Shift (Vol)
                    </span>
                    <span className={`text-[10px] font-black px-1.5 py-0.5 rounded tabular-nums ${
                      effectiveIvAdjustment > 0
                        ? 'bg-purple-50 text-purple-700 border border-purple-200'
                        : effectiveIvAdjustment < 0
                          ? 'bg-amber-50 text-amber-700 border border-amber-200'
                          : 'bg-white text-slate-600 border border-slate-200'
                    }`}>
                      {effectiveIvAdjustment >= 0 ? '+' : ''}{effectiveIvAdjustment.toFixed(1)}%
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[9px] text-slate-400">-10%</span>
                    <input
                      type="range"
                      min={-10}
                      max={10}
                      step={0.5}
                      value={Math.max(-10, Math.min(10, effectiveIvAdjustment))}
                      onChange={(e) => {
                        setTargetStraddle(null);
                        setStraddleDraft(null);
                        setIvAdjustment(Number(e.target.value));
                      }}
                      className="w-full accent-purple-600 h-1.5 bg-slate-200 rounded-lg cursor-pointer"
                    />
                    <span className="text-[9px] text-slate-400">+10%</span>
                  </div>
                  <div className="flex items-center justify-between text-[9.5px]">
                    <button
                      type="button"
                      onClick={() => {
                        setTargetStraddle(null);
                        setStraddleDraft(null);
                        setIvAdjustment(0);
                      }}
                      className="text-indigo-600 hover:underline font-semibold cursor-pointer"
                    >
                      Reset IV
                    </button>
                    <span className="text-slate-500">
                      {targetStraddle !== null
                        ? (Math.abs(effectiveIvAdjustment) > 10 ? 'From Straddle (capped bar)' : 'Synced from Straddle')
                        : (effectiveIvAdjustment > 0 ? 'IV Expansion' : effectiveIvAdjustment < 0 ? 'IV Crush' : 'Neutral')}
                    </span>
                  </div>
                </div>

                {/* 5. Target ATM Straddle (What-If) */}
                <div className="flex flex-col gap-1.5 p-2.5 bg-slate-50/80 rounded-xl border border-slate-200/80">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-extrabold uppercase text-slate-500 tracking-wider truncate">
                      ATM Straddle ({atmStrike})
                    </span>
                    <span className={`text-[9.5px] font-black px-1.5 py-0.5 rounded tabular-nums whitespace-nowrap ${
                      straddleDiffPts < -0.5
                        ? 'bg-amber-50 text-amber-700 border border-amber-200'
                        : straddleDiffPts > 0.5
                          ? 'bg-purple-50 text-purple-700 border border-purple-200'
                          : 'bg-white text-slate-600 border border-slate-200'
                    }`}>
                      {straddleDiffPts >= 0 ? '+' : ''}{straddleDiffPts.toFixed(1)} pts • {straddleDiffPct >= 0 ? '+' : ''}{straddleDiffPct.toFixed(1)}%
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-slate-500 tabular-nums">
                    <span>
                      {isLiveStraddle ? 'Live' : 'Est.'}: <strong className="text-slate-800">₹{effectiveLiveStraddle.toFixed(1)}</strong>
                    </span>
                    <span className="font-semibold text-indigo-700">
                      ≈ {effectiveIvAdjustment >= 0 ? '+' : ''}{effectiveIvAdjustment.toFixed(1)}% IV
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => applyStraddleStep(-5)}
                      disabled={isAtExpiryTarget}
                      className="w-7 h-7 flex items-center justify-center rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer shrink-0"
                      title="Decrease target straddle by ₹5"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <div className="relative flex-1">
                      <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[11px] font-bold text-slate-400">₹</span>
                      <input
                        type="number"
                        step="1"
                        min="1"
                        disabled={isAtExpiryTarget}
                        value={straddleDraft !== null ? straddleDraft : displayedTargetStraddle.toFixed(1)}
                        onFocus={(e) => setStraddleDraft(e.target.value)}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setStraddleDraft(raw);
                          const val = parseFloat(raw);
                          if (Number.isFinite(val) && val > 0) {
                            setTargetStraddle(val);
                          }
                        }}
                        onBlur={() => setStraddleDraft(null)}
                        className="w-full py-1 pl-5 pr-2 font-black text-xs text-slate-800 bg-white border border-slate-200 rounded-lg text-center tabular-nums focus:outline-hidden focus:ring-1 focus:ring-indigo-500 disabled:opacity-50"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => applyStraddleStep(5)}
                      disabled={isAtExpiryTarget}
                      className="w-7 h-7 flex items-center justify-center rounded-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer shrink-0"
                      title="Increase target straddle by ₹5"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    {[-20, -10, 10, 20].map((delta) => (
                      <button
                        key={delta}
                        type="button"
                        disabled={isAtExpiryTarget}
                        onClick={() => applyStraddleStep(delta)}
                        className="flex-1 py-0.5 text-[9.5px] font-bold rounded border bg-white text-slate-600 hover:bg-indigo-50 hover:text-indigo-700 hover:border-indigo-300 border-slate-200 disabled:opacity-40 cursor-pointer transition-colors tabular-nums"
                      >
                        {delta > 0 ? `+${delta}` : delta}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center justify-between text-[9.5px]">
                    <button
                      type="button"
                      onClick={() => {
                        setTargetStraddle(null);
                        setStraddleDraft(null);
                        setIvAdjustment(0);
                      }}
                      className="text-indigo-600 hover:underline font-semibold cursor-pointer"
                    >
                      Reset Straddle
                    </button>
                    <span className={straddleClampInfo ? 'text-amber-700 font-semibold' : 'text-slate-500'}>
                      {isAtExpiryTarget
                        ? 'At expiry (IV N/A)'
                        : straddleClampInfo?.clamped === 'low'
                          ? `Min floor: ₹${straddleClampInfo.boundary.toFixed(1)}`
                          : straddleClampInfo?.clamped === 'high'
                            ? `Max cap: ₹${straddleClampInfo.boundary.toFixed(1)}`
                            : 'Parallel IV shift'}
                    </span>
                  </div>
                </div>
              </div>

              {/* 6. Projected Payoff Summary Card */}
              <div className="p-3 bg-indigo-50/90 border border-indigo-200 rounded-xl">
                <div className="text-[10px] font-extrabold uppercase tracking-wider text-indigo-700 mb-0.5">
                  Projected Payoff
                </div>
                <div className={`text-lg font-black tabular-nums leading-tight ${
                  projectedPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}>
                  {projectedPnl >= 0 ? '+' : '-'}₹{formatCurrency(projectedPnl)}
                </div>
                <div className="mt-1.5 pt-1.5 border-t border-indigo-200/80 flex flex-col gap-1 text-[10px] text-slate-600 tabular-nums">
                  <div className="flex justify-between">
                    <span>Live Net MTM:</span>
                    <strong className={currentLiveMtm >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                      {currentLiveMtm >= 0 ? '+' : '-'}₹{formatCurrency(currentLiveMtm)}
                    </strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Diff vs Live:</span>
                    <strong className={projectedPnl - currentLiveMtm >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                      {projectedPnl - currentLiveMtm >= 0 ? '+' : '-'}₹{formatCurrency(projectedPnl - currentLiveMtm)}
                    </strong>
                  </div>
                  {isStraddleAdjusted && (
                    <div className="flex justify-between text-indigo-800">
                      <span>Straddle Impact:</span>
                      <strong className={straddleDiffPts < 0 ? 'text-amber-700' : 'text-purple-700'}>
                        ₹{effectiveLiveStraddle.toFixed(1)} → ₹{displayedTargetStraddle.toFixed(1)} ({straddleDiffPts >= 0 ? '+' : ''}{straddleDiffPts.toFixed(1)})
                      </strong>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span>At Final Expiry:</span>
                    <strong className={calculateExpiryPnl(activeTargetSpot) >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                      {calculateExpiryPnl(activeTargetSpot) >= 0 ? '+' : '-'}₹{formatCurrency(calculateExpiryPnl(activeTargetSpot))}
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* PAYOFF MATRIX TABLE SECTION */}
        {(viewMode === 'table' || viewMode === 'both') && (
          <div className={`flex flex-col bg-white border border-slate-200 rounded-xl p-3 shadow-xs ${
            viewMode === 'table' ? 'flex-1 min-h-0' : 'shrink-0'
          }`}>
            <div className="shrink-0 flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <TableIcon className="w-4 h-4 text-indigo-600" />
                <span className="font-extrabold text-xs text-slate-900 uppercase tracking-wider">
                  Payoff Matrix Table
                </span>
                <span className="text-[11px] text-slate-500">
                  (Underlying Spot vs Expiry &amp; Target P&amp;L)
                </span>
              </div>

              <div className="flex items-center gap-1 text-[10px]">
                <span className="text-slate-500 font-semibold mr-1">Step:</span>
                {[50, 100, 200, 500].map((step) => (
                  <button
                    key={step}
                    type="button"
                    onClick={() => setTableStep(step)}
                    className={`px-2 py-0.5 rounded-md font-bold cursor-pointer transition-colors ${
                      tableStep === step
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-50 text-slate-600 border border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {step}
                  </button>
                ))}
              </div>
            </div>

            <div className={`overflow-x-auto overflow-y-auto border border-slate-200 rounded-lg bg-white select-text ${
              viewMode === 'table' ? 'flex-1 min-h-0' : 'max-h-[280px]'
            }`}>
              <table className="w-full text-center border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-slate-100 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-2 px-3 text-left">Underlying Spot</th>
                    <th className="py-2 px-2">Change (Pts / %)</th>
                    <th className="py-2 px-3 text-right">Expiry PnL (₹)</th>
                    <th className="py-2 px-3 text-right">Target PnL (₹)</th>
                    <th className="py-2 px-2 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 tabular-nums">
                  {tableRows.map((r, i) => {
                    const isPositive = r.expiryPnl >= 0;
                    const isTargetPositive = r.targetPnl >= 0;
                    return (
                      <tr
                        key={i}
                        className={`transition-colors ${
                          r.isSpot
                            ? 'bg-blue-50/90 font-extrabold border-y border-blue-300'
                            : r.isBE
                              ? 'bg-purple-50/90 font-bold border-y border-purple-300'
                              : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-1.5 px-3 text-left">
                          <div className="flex items-center gap-2">
                            <span className={r.isSpot ? 'text-blue-800 font-extrabold' : r.isBE ? 'text-purple-800 font-bold' : 'text-slate-800'}>
                              ₹{formatCurrency(r.price)}
                            </span>
                            {r.isSpot && (
                              <span className="px-1.5 py-0.5 text-[8px] font-extrabold bg-blue-600 text-white rounded">
                                CURRENT SPOT
                              </span>
                            )}
                            {r.isBE && (
                              <span className="px-1.5 py-0.5 text-[8px] font-extrabold bg-purple-600 text-white rounded">
                                BREAKEVEN ({r.changePct >= 0 ? '+' : ''}{r.changePct.toFixed(2)}%)
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-1.5 px-2">
                          <span className={r.changePts >= 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                            {r.changePts >= 0 ? '+' : ''}{r.changePts.toFixed(1)} ({r.changePct.toFixed(2)}%)
                          </span>
                        </td>
                        <td className={`py-1.5 px-3 text-right font-extrabold ${
                          isPositive ? 'text-emerald-700' : 'text-rose-700'
                        }`}>
                          {isPositive ? '+' : '-'}₹{formatCurrency(r.expiryPnl)}
                        </td>
                        <td className={`py-1.5 px-3 text-right font-bold ${
                          isTargetPositive ? 'text-emerald-600' : 'text-rose-600'
                        }`}>
                          {isTargetPositive ? '+' : '-'}₹{formatCurrency(r.targetPnl)}
                        </td>
                        <td className="py-1.5 px-2 text-center">
                          <span className={`px-2 py-0.5 text-[9px] font-bold rounded ${
                            r.status === 'PROFIT'
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-300'
                              : r.status === 'LOSS'
                                ? 'bg-rose-50 text-rose-800 border border-rose-300'
                                : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}>
                            {r.status}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* 4. Open Legs Breakdown Footer */}
      <div className="shrink-0 px-4 py-2 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-slate-700">Open Legs ({parsedLegs.length}):</span>
          {parsedLegs.length === 0 ? (
            <span className="text-slate-400 italic">None</span>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {parsedLegs.map((leg) => (
                <span
                  key={leg.id}
                  className="px-2 py-0.5 rounded-md bg-slate-50 border border-slate-200 text-[10px] tabular-nums flex items-center gap-1"
                >
                  <strong className={leg.isShort ? 'text-rose-700' : 'text-emerald-700'}>
                    {leg.isShort ? 'SELL' : 'BUY'}
                  </strong>
                  <span className="font-bold text-slate-800">
                    {leg.optType === 'FUT' ? 'FUT' : `${leg.strike} ${leg.optType}`}
                  </span>
                  <span className="text-slate-500">
                    ({leg.absQty} Qty @ ₹{formatCurrency(leg.avgPrice)} • LTP ₹{formatCurrency(leg.ltp)}
                    {leg.optType !== 'FUT' ? ` • IV ${(leg.iv * 100).toFixed(1)}%` : ''})
                  </span>
                  <strong className={leg.currentPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                    {leg.currentPnl >= 0 ? '+' : '-'}₹{formatCurrency(leg.currentPnl, 0)}
                  </strong>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="text-[10px] text-slate-400">
          Black-Scholes Calibrated Live IV + Exact Expiry Payoff
        </div>
      </div>
    </div>
  );
}

function LineChartIcon(props) {
  return (
    <svg
      {...props}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 3v18h18" />
      <path d="m19 9-5 5-4-4-3 3" />
    </svg>
  );
}
