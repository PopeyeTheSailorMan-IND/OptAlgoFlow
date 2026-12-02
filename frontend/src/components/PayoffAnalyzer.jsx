import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  TrendingUp,
  BarChart2,
  Table as TableIcon,
  ShieldAlert,
  ShieldCheck,
  Target,
  ArrowUpRight,
  ArrowDownRight,
  Maximize2,
  Minimize2,
  Info,
  Layers,
  Activity,
  Crosshair,
  Percent,
  CheckCircle,
  AlertTriangle,
  RotateCcw,
  ChevronUp,
  ChevronDown,
  Sliders,
  Calendar,
  Clock,
  Minus,
  Plus
} from 'lucide-react';

// Normal Cumulative Distribution Function (Abramowitz & Stegun approximation)
function cnd(x) {
  const a1 = 0.31938153;
  const a2 = -0.356563782;
  const a3 = 1.781477937;
  const a4 = -1.821255978;
  const a5 = 1.330274429;
  const k = 1.0 / (1.0 + 0.2316419 * Math.abs(x));
  const poly = ((((a5 * k + a4) * k + a3) * k + a2) * k + a1) * k;
  const pdf = (1.0 / Math.sqrt(2 * Math.PI)) * Math.exp(-0.5 * x * x);
  const cdf = 1.0 - pdf * poly;
  return x >= 0 ? cdf : 1.0 - cdf;
}

// Black-Scholes Option Price & Greeks calculation
function bsOption(s, k, t, r, sigma, optType) {
  if (t <= 0.0001) {
    const intr = optType === 'CE' ? Math.max(0, s - k) : Math.max(0, k - s);
    return {
      price: intr,
      delta: optType === 'CE' ? (s > k ? 1 : 0) : (s < k ? -1 : 0),
      gamma: 0,
      theta: 0,
      vega: 0
    };
  }
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(s / k) + (r + 0.5 * sigma * sigma) * t) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const pdfD1 = (1.0 / Math.sqrt(2 * Math.PI)) * Math.exp(-0.5 * d1 * d1);

  let price = 0;
  let delta = 0;

  if (optType === 'CE') {
    price = s * cnd(d1) - k * Math.exp(-r * t) * cnd(d2);
    delta = cnd(d1);
  } else {
    price = k * Math.exp(-r * t) * cnd(-d2) - s * cnd(-d1);
    delta = cnd(d1) - 1.0;
  }

  const gamma = pdfD1 / (s * sigma * sqrtT);
  // Theta per day
  const theta = (-(s * pdfD1 * sigma) / (2 * sqrtT) - (optType === 'CE' ? r * k * Math.exp(-r * t) * cnd(d2) : -r * k * Math.exp(-r * t) * cnd(-d2))) / 365.0;
  // Vega per 1% change in IV
  const vega = (s * sqrtT * pdfD1 * 0.01);

  return { price: Math.max(0, price), delta, gamma, theta, vega };
}

// Currency formatter with Indian numbering
const formatCurrency = (val) => {
  if (val === undefined || val === null || isNaN(val)) return '0.00';
  const num = Number(val);
  return Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
};

// Date helpers for Target Adjustment & Expiry calculation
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

function getUpcomingExpiry(instrument) {
  const d = new Date();
  // Target day of week: Thursday (4) for NIFTY, Friday (5) for SENSEX
  const targetDay = instrument === 'SENSEX' ? 5 : 4;
  const currentDay = d.getDay();
  let daysToAdd = (targetDay - currentDay + 7) % 7;
  // If today is expiry day but past 15:30, roll to next week
  if (daysToAdd === 0) {
    const hours = d.getHours();
    const minutes = d.getMinutes();
    if (hours > 15 || (hours === 15 && minutes >= 30)) {
      daysToAdd = 7;
    }
  }
  const expiry = new Date(d);
  expiry.setDate(d.getDate() + daysToAdd);
  expiry.setHours(15, 30, 0, 0);
  return expiry;
}

function extractExpiryFromPositions(positions, instrument) {
  const monthMap = {
    JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
    JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11
  };
  const fyersMonthMap = {
    '1': 0, '2': 1, '3': 2, '4': 3, '5': 4, '6': 5,
    '7': 6, '8': 7, '9': 8, 'O': 9, 'N': 10, 'D': 11
  };
  for (const p of positions) {
    const sym = (p.symbol || '').toUpperCase();
    const m1 = sym.match(/(\d{2})([A-Z]{3})(\d{2})/);
    if (m1) {
      const day = parseInt(m1[1], 10);
      const monStr = m1[2];
      const yr = 2000 + parseInt(m1[3], 10);
      if (monthMap[monStr] !== undefined) {
        const exp = new Date(yr, monthMap[monStr], day, 15, 30, 0, 0);
        if (exp.getTime() >= Date.now() - 24 * 3600 * 1000) return exp;
      }
    }
    const m2 = sym.match(/(?:NIFTY|SENSEX)(\d{2})([1-9OND])(\d{2})/);
    if (m2) {
      const yr = 2000 + parseInt(m2[1], 10);
      const monCode = m2[2];
      const day = parseInt(m2[3], 10);
      if (fyersMonthMap[monCode] !== undefined) {
        const exp = new Date(yr, fyersMonthMap[monCode], day, 15, 30, 0, 0);
        if (exp.getTime() >= Date.now() - 24 * 3600 * 1000) return exp;
      }
    }
  }
  return getUpcomingExpiry(instrument);
}

// Numerically solve for option Implied Volatility given its current market LTP
function getImpliedVol(ltp, s, k, t, r, optType) {
  const intrinsic = optType === 'CE' ? Math.max(0, s - k) : Math.max(0, k - s);
  if (ltp <= intrinsic + 0.1 || t <= 0.0001) return 0.14;

  let low = 0.01;
  let high = 3.0;
  for (let iter = 0; iter < 24; iter++) {
    const mid = (low + high) / 2;
    const p = bsOption(s, k, t, r, mid, optType).price;
    if (Math.abs(p - ltp) < 0.05) return mid;
    if (p < ltp) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

// Current market time (defaulting to live market time or 15:30)
function getCurrentMarketTime() {
  const d = new Date();
  const h = d.getHours();
  const m = d.getMinutes();
  const mins = h * 60 + m;
  if (mins < 9 * 60 + 15) return '09:15';
  if (mins > 15 * 60 + 30) return '15:30';
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export default function PayoffAnalyzer({
  positions = [],
  realizedPnl = 0,
  totalMtm,
  niftyOverview,
  sensexOverview,
  isPaperMode = false,
  onClose
}) {
  const [viewMode, setViewMode] = useState('chart'); // 'chart' | 'table' | 'both'
  const [rangePct, setRangePct] = useState(5.0); // ±5% default range
  const [tableStep, setTableStep] = useState(100); // Step points for payoff table
  const [hoverData, setHoverData] = useState(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [includeRealized, setIncludeRealized] = useState(true);

  // Target Adjustment States (FYERS Feature)
  const [targetSpot, setTargetSpot] = useState(null);
  const [targetDate, setTargetDate] = useState(() => toIsoDate(new Date()));
  const [targetTime, setTargetTime] = useState(() => getCurrentMarketTime());
  const [ivAdjustment, setIvAdjustment] = useState(0);

  const chartSvgRef = useRef(null);

  const numRealizedPnl = Number(realizedPnl) || 0;
  const realizedOffset = includeRealized ? numRealizedPnl : 0;

  // 1. Detect active instrument and current spot price
  const { instrument, spotPrice, stepSize } = useMemo(() => {
    let inst = 'SENSEX';
    if (positions.length > 0) {
      const sym = positions[0].symbol.toUpperCase();
      if (sym.includes('NIFTY') && !sym.includes('BANKNIFTY')) {
        inst = 'NIFTY';
      } else if (positions[0].instrument) {
        inst = positions[0].instrument.toUpperCase();
      }
    }
    const overview = inst === 'SENSEX' ? sensexOverview : niftyOverview;
    const spot = overview?.spot_ltp || (inst === 'SENSEX' ? 83938.28 : 25819.25);
    const step = inst === 'SENSEX' ? 100 : 50;
    return { instrument: inst, spotPrice: spot, stepSize: step };
  }, [positions, niftyOverview, sensexOverview]);

  // Active Target Spot (defaults to live spot price if untouched)
  const activeTargetSpot = targetSpot !== null ? targetSpot : spotPrice;

  // Determine Instrument / Position Expiry Date
  const expiryDate = useMemo(() => {
    return extractExpiryFromPositions(positions, instrument);
  }, [positions, instrument]);

  // Current Live Time-to-Expiry in years (from NOW to expiry)
  const nowTimeToExpiryYears = useMemo(() => {
    const now = new Date();
    const expiryDateTime = new Date(expiryDate);
    expiryDateTime.setHours(15, 30, 0, 0);

    const msRemaining = expiryDateTime.getTime() - now.getTime();
    if (msRemaining <= 0) return 0.00001;
    return Math.max(0.00001, msRemaining / (1000 * 60 * 60 * 24 * 365));
  }, [expiryDate]);

  // Calculate Exact Remaining Time to Target (in years t) & Days to Expiry (DTE)
  const { timeToExpiryYears, targetDte } = useMemo(() => {
    const [th, tm] = (targetTime || '15:30').split(':').map(Number);
    const [ty, tmo, td] = (targetDate || toIsoDate(new Date())).split('-').map(Number);
    const targetDateTime = new Date(ty, tmo - 1, td, th || 15, tm || 30, 0, 0);

    const expiryDateTime = new Date(expiryDate);
    expiryDateTime.setHours(15, 30, 0, 0);

    const msRemaining = expiryDateTime.getTime() - targetDateTime.getTime();
    const dte = Math.max(0, Math.ceil(msRemaining / (1000 * 60 * 60 * 24)));

    let tYears = 0;
    if (msRemaining <= 0) {
      tYears = 0.00001; // Intrinsic / at expiry
    } else {
      tYears = Math.max(0.00001, msRemaining / (1000 * 60 * 60 * 24 * 365));
    }

    return {
      timeToExpiryYears: tYears,
      targetDte: dte
    };
  }, [targetDate, targetTime, expiryDate]);

  // 2. Parse positions into normalized option legs calibrated to live LTP & IV
  const parsedLegs = useMemo(() => {
    const r = 0.07;
    return positions.map((p) => {
      let strike = p.strike;
      if (!strike) {
        const m =
          p.symbol.match(/(?:CE|PE)\s+(\d+)/i) ||
          p.symbol.match(/(\d+)\s*(?:CE|PE)/i) ||
          p.symbol.match(/(\d{4,5})/);
        if (m) strike = parseInt(m[1], 10);
      }
      if (!strike) strike = Math.round(spotPrice / stepSize) * stepSize;

      const optType = p.option_type || (p.symbol.toUpperCase().includes('CE') ? 'CE' : 'PE');
      const isShort = p.action === 'SELL' || p.qty < 0;
      const absQty = Math.abs(p.qty);
      const signedQty = isShort ? -absQty : absQty;
      const avgPrice = p.avg_price || p.ltp || 0;
      const ltp = p.ltp || avgPrice;
      const currentPnl = p.pnl !== undefined && p.pnl !== null ? p.pnl : (ltp - avgPrice) * signedQty;

      // Implied Volatility calibrated to actual live market LTP
      const iv = getImpliedVol(ltp, spotPrice, strike, nowTimeToExpiryYears, r, optType);
      const baseBs = bsOption(spotPrice, strike, nowTimeToExpiryYears, r, iv, optType).price;

      return {
        id: p.id || p.symbol,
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
  }, [positions, spotPrice, stepSize, nowTimeToExpiryYears]);

  // Current Live Total Net MTM (Broker or Paper)
  const currentLiveMtm = useMemo(() => {
    if (totalMtm !== undefined && totalMtm !== null) return Number(totalMtm);
    let sum = 0;
    for (const leg of parsedLegs) {
      if (leg.currentPnl !== undefined && leg.currentPnl !== null) {
        sum += leg.currentPnl;
      } else {
        sum += (leg.ltp - leg.avgPrice) * leg.signedQty;
      }
    }
    return sum + realizedOffset;
  }, [totalMtm, parsedLegs, realizedOffset]);

  // 3. Compute Expiry Payoff at given spot price S (incorporates realized/booked profit when active)
  const calculateExpiryPnl = (spot) => {
    let totalPnl = 0;
    for (const leg of parsedLegs) {
      let intrinsic = 0;
      if (leg.optType === 'CE') {
        intrinsic = Math.max(0, spot - leg.strike);
      } else if (leg.optType === 'PE') {
        intrinsic = Math.max(0, leg.strike - spot);
      } else {
        intrinsic = spot - leg.strike;
      }
      if (leg.isShort) {
        totalPnl += (leg.avgPrice - intrinsic) * leg.absQty;
      } else {
        totalPnl += (intrinsic - leg.avgPrice) * leg.absQty;
      }
    }
    return totalPnl + realizedOffset;
  };

  // 4. Compute Target Date & Time (T+t) Payoff at given spot price S with IV Shift
  // Anchored to live market LTP so that at current spot & current time, Projected PnL matches current MTM!
  const calculateTargetPnl = (spot) => {
    // If target is at or past expiry, return exact expiry intrinsic payoff
    if (timeToExpiryYears <= 0.0001) {
      return calculateExpiryPnl(spot);
    }
    const r = 0.07;
    let totalTargetPnl = 0;

    for (const leg of parsedLegs) {
      // Effective volatility with user's IV shift
      const legSigma = Math.max(0.01, leg.iv + (ivAdjustment / 100.0));

      // Theoretical BS price at target spot, target time, and target IV
      const targetBs = bsOption(spot, leg.strike, timeToExpiryYears, r, legSigma, leg.optType).price;

      // Differential BS change from current market state
      const deltaBs = targetBs - leg.baseBs;

      // Estimated market price anchored to current LTP
      const estPrice = Math.max(0, leg.ltp + deltaBs);

      if (leg.isShort) {
        totalTargetPnl += (leg.avgPrice - estPrice) * leg.absQty;
      } else {
        totalTargetPnl += (estPrice - leg.avgPrice) * leg.absQty;
      }
    }
    return totalTargetPnl + realizedOffset;
  };

  // Alias for today/target compatibility
  const calculateTodayPnl = calculateTargetPnl;

  // Reset Target Adjustment to Live Defaults
  const handleResetTarget = () => {
    setTargetSpot(spotPrice);
    setTargetDate(toIsoDate(new Date()));
    setTargetTime(getCurrentMarketTime());
    setIvAdjustment(0);
  };

  // Projected PnL at Target Spot Scenario
  const projectedPnl = calculateTargetPnl(activeTargetSpot);
  const pctFromSpot = spotPrice > 0 ? ((activeTargetSpot - spotPrice) / spotPrice) * 100 : 0;

  // 5. Strategy Analytics: Breakevens, Max Profit, Max Loss, POP, Net Greeks
  const analytics = useMemo(() => {
    if (parsedLegs.length === 0) {
      return {
        lowerBreakeven: null,
        upperBreakeven: null,
        breakevens: [],
        maxProfit: 0,
        maxLoss: 0,
        isMaxProfitUnlimited: false,
        isMaxLossUnlimited: false,
        pop: 0,
        rrRatio: 'N/A',
        netDelta: 0,
        netTheta: 0,
        netGamma: 0,
        netVega: 0
      };
    }

    const minSpot = Math.max(100, spotPrice * (1 - rangePct * 0.01 * 2.5));
    const maxSpot = spotPrice * (1 + rangePct * 0.01 * 2.5);
    const sampleStep = 5; // Sample every 5 points for accurate breakeven detection

    const breakevens = [];
    let prevSpot = minSpot;
    let prevPnl = calculateExpiryPnl(prevSpot);

    let maxProfit = -Infinity;
    let maxLoss = Infinity;

    // Sample across range
    for (let s = minSpot + sampleStep; s <= maxSpot; s += sampleStep) {
      const pnl = calculateExpiryPnl(s);
      if (pnl > maxProfit) maxProfit = pnl;
      if (pnl < maxLoss) maxLoss = pnl;

      // Check sign crossing for breakeven
      if ((prevPnl <= 0 && pnl >= 0) || (prevPnl >= 0 && pnl <= 0)) {
        if (Math.abs(pnl - prevPnl) > 0.0001) {
          const be = prevSpot + (0 - prevPnl) * ((s - prevSpot) / (pnl - prevPnl));
          breakevens.push(Math.round(be * 100) / 100);
        }
      }
      prevSpot = s;
      prevPnl = pnl;
    }

    // Check boundary slopes for unlimited profit / loss
    const slopeLow = calculateExpiryPnl(minSpot) - calculateExpiryPnl(minSpot - 500);
    const slopeHigh = calculateExpiryPnl(maxSpot + 500) - calculateExpiryPnl(maxSpot);

    const isMaxProfitUnlimited = slopeLow > 50 || slopeHigh > 50;
    const isMaxLossUnlimited = slopeLow < -50 || slopeHigh < -50;

    // Identify lower and upper breakevens closest to spot
    const lowerBEs = breakevens.filter((b) => b < spotPrice);
    const upperBEs = breakevens.filter((b) => b > spotPrice);
    const lowerBreakeven = lowerBEs.length > 0 ? Math.max(...lowerBEs) : (breakevens[0] || null);
    const upperBreakeven = upperBEs.length > 0 ? Math.min(...upperBEs) : (breakevens[1] || null);

    // Probability of Profit (POP) approximation based on normal distribution of breakeven range
    let pop = 50.0;
    if (lowerBreakeven && upperBreakeven) {
      const dailyVol = spotPrice * 0.14 * Math.sqrt(1 / 365);
      const zLower = (lowerBreakeven - spotPrice) / dailyVol;
      const zUpper = (upperBreakeven - spotPrice) / dailyVol;
      const prob = (cnd(zUpper) - cnd(zLower)) * 100;
      pop = Math.min(99.0, Math.max(1.0, Math.round(prob * 10) / 10));
    } else if (lowerBreakeven && !upperBreakeven) {
      pop = Math.round(cnd((spotPrice - lowerBreakeven) / (spotPrice * 0.14 * Math.sqrt(1 / 365))) * 100);
    } else if (!lowerBreakeven && upperBreakeven) {
      pop = Math.round(cnd((upperBreakeven - spotPrice) / (spotPrice * 0.14 * Math.sqrt(1 / 365))) * 100);
    }

    // Risk to Reward Ratio
    let rrRatio = 'N/A';
    if (!isMaxProfitUnlimited && !isMaxLossUnlimited && maxLoss < 0 && maxProfit > 0) {
      const ratio = Math.abs(maxLoss) / maxProfit;
      rrRatio = `1 : ${ratio < 1 ? (1 / ratio).toFixed(2) : (1 / ratio).toFixed(2)}`;
    } else if (isMaxLossUnlimited) {
      rrRatio = 'Undefined (Unlimited Risk)';
    } else if (isMaxProfitUnlimited) {
      rrRatio = 'Undefined (Unlimited Reward)';
    }

    // Portfolio Greeks
    let netDelta = 0;
    let netTheta = 0;
    let netGamma = 0;
    let netVega = 0;

    const t = 1.0 / 365.0;
    const r = 0.07;
    const sigma = 0.14;

    for (const leg of parsedLegs) {
      const bs = bsOption(spotPrice, leg.strike, t, r, sigma, leg.optType);
      const mul = leg.signedQty;
      netDelta += bs.delta * mul;
      netTheta += bs.theta * mul;
      netGamma += bs.gamma * mul;
      netVega += bs.vega * mul;
    }

    return {
      lowerBreakeven,
      upperBreakeven,
      breakevens,
      maxProfit: isMaxProfitUnlimited ? Infinity : maxProfit,
      maxLoss: isMaxLossUnlimited ? -Infinity : maxLoss,
      openMaxProfit: isMaxProfitUnlimited ? Infinity : (maxProfit - realizedOffset),
      openMaxLoss: isMaxLossUnlimited ? -Infinity : (maxLoss - realizedOffset),
      isMaxProfitUnlimited,
      isMaxLossUnlimited,
      pop,
      rrRatio,
      netDelta: Math.round(netDelta * 10) / 10,
      netTheta: Math.round(netTheta),
      netGamma: Math.round(netGamma * 1000) / 1000,
      netVega: Math.round(netVega)
    };
  }, [parsedLegs, spotPrice, rangePct, realizedOffset]);

  // 6. Generate SVG Curve Points
  const chartData = useMemo(() => {
    const minS = spotPrice * (1 - rangePct * 0.01);
    const maxS = spotPrice * (1 + rangePct * 0.01);
    const pointsCount = 140;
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

    // Give 15% breathing padding on Y-axis
    const yPad = Math.max(1000, (maxY - minY) * 0.15);
    const chartMinY = Math.min(0, minY - yPad);
    const chartMaxY = Math.max(0, maxY + yPad);

    return {
      minS,
      maxS,
      chartMinY,
      chartMaxY,
      expiryPoints,
      targetPoints,
      todayPoints: targetPoints
    };
  }, [spotPrice, rangePct, parsedLegs, realizedOffset, timeToExpiryYears, ivAdjustment]);

  // SVG Dimension Constants
  const width = 850;
  const height = 220;
  const padL = 65;
  const padR = 25;
  const padT = 20;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  // Scale helpers
  const scaleX = (s) => padL + ((s - chartData.minS) / (chartData.maxS - chartData.minS)) * plotW;
  const scaleY = (pnl) => padT + (1 - (pnl - chartData.chartMinY) / (chartData.chartMaxY - chartData.chartMinY)) * plotH;
  const zeroY = scaleY(0);

  // SVG Paths
  const expiryPathD = useMemo(() => {
    return chartData.expiryPoints
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${scaleX(pt.s).toFixed(1)} ${scaleY(pt.pnl).toFixed(1)}`)
      .join(' ');
  }, [chartData]);

  const targetPathD = useMemo(() => {
    return chartData.targetPoints
      .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${scaleX(pt.s).toFixed(1)} ${scaleY(pt.pnl).toFixed(1)}`)
      .join(' ');
  }, [chartData]);

  const todayPathD = targetPathD;

  // Profit Area polygon (fill above zero line)
  const profitAreaD = useMemo(() => {
    const pts = chartData.expiryPoints.map((pt) => ({
      x: scaleX(pt.s),
      y: Math.min(zeroY, scaleY(pt.pnl))
    }));
    let d = `M ${scaleX(chartData.minS)} ${zeroY}`;
    pts.forEach((p) => {
      d += ` L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    });
    d += ` L ${scaleX(chartData.maxS)} ${zeroY} Z`;
    return d;
  }, [chartData, zeroY]);

  // Loss Area polygon (fill below zero line)
  const lossAreaD = useMemo(() => {
    const pts = chartData.expiryPoints.map((pt) => ({
      x: scaleX(pt.s),
      y: Math.max(zeroY, scaleY(pt.pnl))
    }));
    let d = `M ${scaleX(chartData.minS)} ${zeroY}`;
    pts.forEach((p) => {
      d += ` L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    });
    d += ` L ${scaleX(chartData.maxS)} ${zeroY} Z`;
    return d;
  }, [chartData, zeroY]);

  // Mouse hover tracking
  const handleMouseMove = (e) => {
    if (!chartSvgRef.current) return;
    const rect = chartSvgRef.current.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const plotX = (mouseX / rect.width) * width;

    if (plotX < padL || plotX > width - padR) {
      setHoverData(null);
      return;
    }

    const spot = chartData.minS + ((plotX - padL) / plotW) * (chartData.maxS - chartData.minS);
    const expPnl = calculateExpiryPnl(spot);
    const tgtPnl = calculateTargetPnl(spot);
    const changePts = spot - spotPrice;
    const changePct = (changePts / spotPrice) * 100;

    setHoverData({
      spot: Math.round(spot * 10) / 10,
      x: plotX,
      yExp: scaleY(expPnl),
      yTgt: scaleY(tgtPnl),
      yTod: scaleY(tgtPnl),
      expPnl,
      tgtPnl,
      todPnl: tgtPnl,
      changePts,
      changePct
    });
  };

  // 7. Generate Comprehensive Payoff Matrix Table Rows
  const tableRows = useMemo(() => {
    const minS = spotPrice * (1 - rangePct * 0.01);
    const maxS = spotPrice * (1 + rangePct * 0.01);
    const startStrike = Math.floor(minS / tableStep) * tableStep;
    const endStrike = Math.ceil(maxS / tableStep) * tableStep;

    const rows = [];
    const specialSpots = [
      { price: spotPrice, label: 'Current Spot', isSpot: true },
      analytics.lowerBreakeven
        ? { price: analytics.lowerBreakeven, label: 'Lower BE', isBE: true }
        : null,
      analytics.upperBreakeven
        ? { price: analytics.upperBreakeven, label: 'Upper BE', isBE: true }
        : null
    ].filter(Boolean);

    for (let s = startStrike; s <= endStrike; s += tableStep) {
      rows.push({ price: s, label: '', isSpot: false, isBE: false });
    }

    // Merge in exact spot and breakeven rows
    specialSpots.forEach((sp) => {
      const exists = rows.some((r) => Math.abs(r.price - sp.price) < tableStep * 0.2);
      if (!exists) {
        rows.push(sp);
      } else {
        const idx = rows.findIndex((r) => Math.abs(r.price - sp.price) < tableStep * 0.2);
        if (idx !== -1) {
          rows[idx] = { ...rows[idx], ...sp };
        }
      }
    });

    rows.sort((a, b) => a.price - b.price);

    return rows.map((r) => {
      const expPnl = calculateExpiryPnl(r.price);
      const tgtPnl = calculateTargetPnl(r.price);
      const changePts = r.price - spotPrice;
      const changePct = (changePts / spotPrice) * 100;
      const isProfit = expPnl > 5;
      const isLoss = expPnl < -5;

      return {
        ...r,
        changePts,
        changePct,
        expiryPnl: expPnl,
        targetPnl: tgtPnl,
        todayPnl: tgtPnl,
        status: isProfit ? 'PROFIT' : isLoss ? 'LOSS' : 'BREAKEVEN'
      };
    });
  }, [spotPrice, rangePct, tableStep, analytics, parsedLegs, timeToExpiryYears, ivAdjustment]);

  return (
    <div className={`flex flex-col bg-white text-slate-800 rounded-xl border border-slate-200/90 shadow-md overflow-hidden transition-all duration-200 ${
      isExpanded ? 'fixed inset-4 z-50 overflow-y-auto' : 'w-full'
    }`}>
      {/* Top Header Bar */}
      <div className="flex items-center justify-between px-4 py-2 bg-slate-50/90 border-b border-slate-200">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-2">
            <span className="p-1 rounded-md bg-indigo-100 text-indigo-700 border border-indigo-200">
              <TrendingUp className="w-3.5 h-3.5" />
            </span>
            <div>
              <span className="font-extrabold text-xs text-slate-900 tracking-tight">
                Payoff Graph & Breakeven Analytics
              </span>
              <span className="text-[10px] text-slate-500 ml-2 font-mono">
                {instrument} Spot: <strong className="text-indigo-600 font-bold">₹{formatCurrency(spotPrice)}</strong>
              </span>
            </div>
          </div>

          <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border uppercase leading-none ${
            isPaperMode
              ? 'bg-amber-50 text-amber-800 border-amber-300'
              : 'bg-emerald-50 text-emerald-800 border-emerald-300'
          }`}>
            {isPaperMode ? '📝 Paper' : '⚡ Live Broker'}
          </span>

          {/* Booked / Realized Profit in Payoff Toggle */}
          {numRealizedPnl !== 0 && (
            <button
              type="button"
              onClick={() => setIncludeRealized(!includeRealized)}
              className={`flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-bold rounded-lg border cursor-pointer transition-all ${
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
              <span>Booked: {numRealizedPnl >= 0 ? '+' : '-'}₹{formatCurrency(numRealizedPnl)}</span>
              <span className={`text-[8px] uppercase font-mono px-1 py-0.2 rounded font-extrabold ${includeRealized ? 'bg-emerald-200/80 text-emerald-900' : 'bg-slate-200 text-slate-600'}`}>
                {includeRealized ? 'INCLUDED' : 'OFF'}
              </span>
            </button>
          )}
        </div>

        {/* View Switcher Tabs (Chart | Table | Both) + Range + Expand */}
        <div className="flex items-center gap-1.5">
          {/* Zoom / Range Selectors */}
          <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
            {[3, 5, 8, 12].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRangePct(r)}
                className={`px-1.5 py-0.5 text-[10px] font-bold rounded cursor-pointer transition-all ${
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

          {/* View Mode Toggle */}
          <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
            <button
              onClick={() => setViewMode('chart')}
              className={`px-2 py-0.5 text-[11px] font-bold rounded flex items-center gap-1 cursor-pointer transition-all ${
                viewMode === 'chart'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
              }`}
            >
              <LineChartIcon className="w-3 h-3" />
              <span>Chart</span>
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={`px-2 py-0.5 text-[11px] font-bold rounded flex items-center gap-1 cursor-pointer transition-all ${
                viewMode === 'table'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
              }`}
            >
              <TableIcon className="w-3 h-3" />
              <span>Table</span>
            </button>
            <button
              onClick={() => setViewMode('both')}
              className={`px-2 py-0.5 text-[11px] font-bold rounded flex items-center gap-1 cursor-pointer transition-all ${
                viewMode === 'both'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
              }`}
            >
              <Layers className="w-3 h-3" />
              <span>Split</span>
            </button>
          </div>

          {/* Fullscreen Expand / Collapse */}
          <button
            onClick={() => setIsExpanded(!isExpanded)}
            className="p-1 text-slate-500 hover:text-slate-900 bg-white hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors cursor-pointer"
            title={isExpanded ? 'Restore Size' : 'Expand Fullscreen'}
          >
            {isExpanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          {onClose && (
            <button
              onClick={onClose}
              className="p-1 text-slate-500 hover:text-rose-600 bg-white hover:bg-rose-50 rounded-lg border border-slate-200 transition-colors cursor-pointer"
              title="Close Payoff Panel"
            >
              <Minimize2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 2. Executive Metrics Summary Grid (Breakevens, Max Profit, Max Loss, POP, Net Greeks) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 p-2 bg-slate-50/70 border-b border-slate-200">
        {/* Lower Breakeven */}
        <div className="bg-white border border-slate-200/90 rounded-lg p-2 flex flex-col justify-between shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 font-bold uppercase tracking-wider">
            <span>Lower Breakeven</span>
            <Target className="w-3 h-3 text-cyan-600" />
          </div>
          <div className="mt-0.5">
            <span className="text-xs font-black text-cyan-700 tabular-nums">
              {analytics.lowerBreakeven ? `₹${formatCurrency(analytics.lowerBreakeven)}` : 'None'}
            </span>
            {analytics.lowerBreakeven && (
              <span className="block text-[9px] text-slate-500 tabular-nums font-mono">
                {analytics.lowerBreakeven < spotPrice ? '-' : '+'}
                {Math.abs(spotPrice - analytics.lowerBreakeven).toFixed(1)} pts ({(((analytics.lowerBreakeven - spotPrice) / spotPrice) * 100).toFixed(2)}%)
              </span>
            )}
          </div>
        </div>

        {/* Upper Breakeven */}
        <div className="bg-white border border-slate-200/90 rounded-lg p-2 flex flex-col justify-between shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 font-bold uppercase tracking-wider">
            <span>Upper Breakeven</span>
            <Target className="w-3 h-3 text-purple-600" />
          </div>
          <div className="mt-0.5">
            <span className="text-xs font-black text-purple-700 tabular-nums">
              {analytics.upperBreakeven ? `₹${formatCurrency(analytics.upperBreakeven)}` : 'None'}
            </span>
            {analytics.upperBreakeven && (
              <span className="block text-[9px] text-slate-500 tabular-nums font-mono">
                +{Math.abs(analytics.upperBreakeven - spotPrice).toFixed(1)} pts (+{(((analytics.upperBreakeven - spotPrice) / spotPrice) * 100).toFixed(2)}%)
              </span>
            )}
          </div>
        </div>

        {/* Max Profit */}
        <div className="bg-white border border-emerald-200 rounded-lg p-2 flex flex-col justify-between shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-emerald-700 font-bold uppercase tracking-wider">
            <span>Max Profit</span>
            <ArrowUpRight className="w-3 h-3 text-emerald-600" />
          </div>
          <div className="mt-0.5">
            <span className="text-xs font-black text-emerald-700 tabular-nums">
              {analytics.isMaxProfitUnlimited ? 'Unlimited (₹∞)' : `${analytics.maxProfit >= 0 ? '+' : '-'}₹${formatCurrency(analytics.maxProfit)}`}
            </span>
            <span className="block text-[9px] text-slate-500 font-mono truncate">
              {includeRealized && numRealizedPnl !== 0 && !analytics.isMaxProfitUnlimited
                ? `Open: ₹${formatCurrency(analytics.openMaxProfit)} | Booked: ${numRealizedPnl >= 0 ? '+' : '-'}₹${formatCurrency(numRealizedPnl)}`
                : (analytics.isMaxProfitUnlimited ? 'Capped: No' : 'Defined Cap')}
            </span>
          </div>
        </div>

        {/* Max Loss / Guaranteed Minimum Profit */}
        {analytics.maxLoss >= 0 && !analytics.isMaxLossUnlimited ? (
          <div className="bg-white border border-emerald-300 rounded-lg p-2 flex flex-col justify-between shadow-2xs">
            <div className="flex items-center justify-between text-[10px] text-emerald-700 font-bold uppercase tracking-wider">
              <span>Min Guaranteed Profit</span>
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            </div>
            <div className="mt-0.5">
              <span className="text-xs font-black text-emerald-700 tabular-nums">
                +₹{formatCurrency(analytics.maxLoss)}
              </span>
              <span className="block text-[9px] text-emerald-600 font-mono font-bold">
                Risk-Free (Booked Cushion)
              </span>
            </div>
          </div>
        ) : (
          <div className="bg-white border border-rose-200 rounded-lg p-2 flex flex-col justify-between shadow-2xs">
            <div className="flex items-center justify-between text-[10px] text-rose-700 font-bold uppercase tracking-wider">
              <span>Max Loss</span>
              <ArrowDownRight className="w-3 h-3 text-rose-600" />
            </div>
            <div className="mt-0.5">
              <span className="text-xs font-black text-rose-700 tabular-nums">
                {analytics.isMaxLossUnlimited ? 'Unlimited (-₹∞)' : `-₹${formatCurrency(Math.abs(analytics.maxLoss))}`}
              </span>
              <span className="block text-[9px] text-slate-500 font-mono truncate">
                {includeRealized && numRealizedPnl !== 0
                  ? `Cushioned by ${numRealizedPnl >= 0 ? '+' : '-'}₹${formatCurrency(numRealizedPnl)}`
                  : (analytics.isMaxLossUnlimited ? 'Unhedged Risk' : 'Defined Risk')}
              </span>
            </div>
          </div>
        )}

        {/* POP & Risk:Reward */}
        <div className="bg-white border border-slate-200/90 rounded-lg p-2 flex flex-col justify-between shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 font-bold uppercase tracking-wider">
            <span>Prob. of Profit (POP)</span>
            <Percent className="w-3 h-3 text-amber-600" />
          </div>
          <div className="mt-0.5">
            <span className="text-xs font-black text-amber-700 tabular-nums">
              {analytics.pop}%
            </span>
            <span className="block text-[9px] text-slate-500 font-mono">
              R:R: <strong className="text-slate-700">{analytics.rrRatio}</strong>
            </span>
          </div>
        </div>

        {/* Net Greeks Pill Card */}
        <div className="bg-white border border-slate-200/90 rounded-lg p-2 flex flex-col justify-between shadow-2xs">
          <div className="flex items-center justify-between text-[10px] text-slate-500 font-bold uppercase tracking-wider">
            <span>Portfolio Greeks</span>
            <Activity className="w-3 h-3 text-indigo-600" />
          </div>
          <div className="grid grid-cols-2 gap-x-1 gap-y-0.5 mt-0.5 text-[9px] tabular-nums font-mono">
            <div>
              <span className="text-slate-400">Δ: </span>
              <span className={analytics.netDelta >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                {analytics.netDelta > 0 ? `+${analytics.netDelta}` : analytics.netDelta}
              </span>
            </div>
            <div>
              <span className="text-slate-400">Θ: </span>
              <span className={analytics.netTheta >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                {analytics.netTheta >= 0 ? '+' : ''}₹{Math.abs(analytics.netTheta)}/d
              </span>
            </div>
            <div>
              <span className="text-slate-400">Γ: </span>
              <span className="text-slate-700">{analytics.netGamma}</span>
            </div>
            <div>
              <span className="text-slate-400">ν: </span>
              <span className="text-slate-700">₹{analytics.netVega}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content Area: Chart (75%) + Target Adjustment (25%), Table, or Both */}
      <div className={`p-2.5 gap-2.5 ${viewMode === 'both' ? 'flex flex-col' : 'flex flex-col'}`}>
        {/* CHART & TARGET ADJUSTMENT SECTION */}
        {(viewMode === 'chart' || viewMode === 'both') && (
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-2.5 items-stretch">
            {/* 1. Left 75%: Payoff Chart Canvas (3 cols) */}
            <div className="lg:col-span-3 flex flex-col bg-slate-50/50 border border-slate-200/90 rounded-xl p-2.5 relative">
              {/* Chart Legend & Indicators Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-xs">
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <div className="w-3.5 h-0.5 bg-rose-600 rounded-full" />
                    <span className="text-[11px] font-bold text-rose-900">Expiry Payoff</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="w-3.5 h-0.5 bg-blue-600 rounded-full" />
                    <span className="text-[11px] font-bold text-blue-900">
                      Target Payoff ({formatDisplayDate(new Date(targetDate))} {targetTime})
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="w-2 h-2 rounded-xs bg-emerald-100 border border-emerald-500" />
                    <span className="text-[11px] font-semibold text-emerald-800">Profit Zone</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <div className="w-2 h-2 rounded-xs bg-rose-100 border border-rose-500" />
                    <span className="text-[11px] font-semibold text-rose-800">Loss Zone</span>
                  </div>
                </div>

                {/* Spot and Breakeven labels */}
                <div className="flex items-center gap-1.5 text-[10px] font-mono">
                  <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-bold">
                    Spot: ₹{formatCurrency(spotPrice)}
                  </span>
                  {analytics.lowerBreakeven && (
                    <span className="px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-700 border border-cyan-200 font-semibold">
                      L.BE: {analytics.lowerBreakeven}
                    </span>
                  )}
                  {analytics.upperBreakeven && (
                    <span className="px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 font-semibold">
                      U.BE: {analytics.upperBreakeven}
                    </span>
                  )}
                </div>
              </div>

              {/* Interactive SVG Payoff Canvas */}
              <div className="relative w-full overflow-hidden bg-white border border-slate-200/80 rounded-lg shadow-2xs">
                <svg
                  ref={chartSvgRef}
                  viewBox={`0 0 ${width} ${height}`}
                  className="w-full h-auto cursor-crosshair select-none"
                  onMouseMove={handleMouseMove}
                  onMouseLeave={() => setHoverData(null)}
                >
                  <defs>
                    {/* Profit Area Green Gradient */}
                    <linearGradient id="profitGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#10b981" stopOpacity="0.03" />
                    </linearGradient>

                    {/* Loss Area Red Gradient */}
                    <linearGradient id="lossGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#ef4444" stopOpacity="0.03" />
                      <stop offset="100%" stopColor="#ef4444" stopOpacity="0.18" />
                    </linearGradient>

                    {/* Grid Line Pattern */}
                    <pattern id="grid" width="40" height="25" patternUnits="userSpaceOnUse">
                      <path d="M 40 0 L 0 0 0 25" fill="none" stroke="#f1f5f9" strokeWidth="0.8" />
                    </pattern>
                  </defs>

                  {/* Grid Background */}
                  <rect x={padL} y={padT} width={plotW} height={plotH} fill="url(#grid)" />

                  {/* Profit and Loss Filled Polygons */}
                  <path d={profitAreaD} fill="url(#profitGrad)" />
                  <path d={lossAreaD} fill="url(#lossGrad)" />

                  {/* Zero Horizontal PnL Axis */}
                  <line
                    x1={padL}
                    y1={zeroY}
                    x2={width - padR}
                    y2={zeroY}
                    stroke="#94a3b8"
                    strokeWidth="1.2"
                    strokeDasharray="4 3"
                  />
                  <text
                    x={padL - 6}
                    y={zeroY + 3}
                    textAnchor="end"
                    fill="#64748b"
                    fontSize="10"
                    fontFamily="monospace"
                    fontWeight="bold"
                  >
                    ₹0
                  </text>

                  {/* Live Spot Price Vertical Dotted Line, Circle & Intelligent Anti-Collision Pill */}
                  {(() => {
                    if (spotPrice < chartData.minS || spotPrice > chartData.maxS) return null;
                    const xSpot = scaleX(spotPrice);
                    const xLower = (analytics.lowerBreakeven && analytics.lowerBreakeven >= chartData.minS && analytics.lowerBreakeven <= chartData.maxS)
                      ? scaleX(analytics.lowerBreakeven)
                      : null;
                    const xUpper = (analytics.upperBreakeven && analytics.upperBreakeven >= chartData.minS && analytics.upperBreakeven <= chartData.maxS)
                      ? scaleX(analytics.upperBreakeven)
                      : null;

                    const isNearLower = xLower !== null && Math.abs(xSpot - xLower) < 76;
                    const isNearUpper = xUpper !== null && Math.abs(xSpot - xUpper) < 76;
                    const isColliding = isNearLower || isNearUpper;

                    const pillY = isColliding ? padT + 4 : padT - 15;
                    const textY = isColliding ? padT + 13 : padT - 6;

                    return (
                      <g>
                        <line
                          x1={xSpot}
                          y1={padT}
                          x2={xSpot}
                          y2={height - padB}
                          stroke="#64748b"
                          strokeWidth="1"
                          strokeDasharray="3 3"
                        />
                        <circle
                          cx={xSpot}
                          cy={scaleY(calculateExpiryPnl(spotPrice))}
                          r="3"
                          fill="#475569"
                          stroke="#ffffff"
                          strokeWidth="1.5"
                        />
                        <rect
                          x={xSpot - 32}
                          y={pillY}
                          width="64"
                          height="12"
                          rx="3"
                          fill="#ffffff"
                          fillOpacity="0.96"
                          stroke="#64748b"
                          strokeWidth="0.8"
                        />
                        <text
                          x={xSpot}
                          y={textY}
                          textAnchor="middle"
                          fill="#334155"
                          fontSize="8"
                          fontFamily="monospace"
                          fontWeight="bold"
                        >
                          SPOT {spotPrice.toFixed(0)}
                        </text>
                      </g>
                    );
                  })()}

                  {/* Target Spot Price Vertical Line & Marker (Blue FYERS Indicator) */}
                  {activeTargetSpot >= chartData.minS && activeTargetSpot <= chartData.maxS && (
                    <g>
                      <line
                        x1={scaleX(activeTargetSpot)}
                        y1={padT}
                        x2={scaleX(activeTargetSpot)}
                        y2={height - padB}
                        stroke="#2563eb"
                        strokeWidth="1.4"
                        strokeDasharray="4 2"
                      />
                      <circle
                        cx={scaleX(activeTargetSpot)}
                        cy={scaleY(projectedPnl)}
                        r="4.5"
                        fill="#2563eb"
                        stroke="#ffffff"
                        strokeWidth="2"
                      />
                      {/* Target Rate Pill */}
                      <rect
                        x={scaleX(activeTargetSpot) - 36}
                        y={padT - 16}
                        width="72"
                        height="13"
                        rx="3"
                        fill="#2563eb"
                        stroke="#1d4ed8"
                        strokeWidth="1"
                      />
                      <text
                        x={scaleX(activeTargetSpot)}
                        y={padT - 7}
                        textAnchor="middle"
                        fill="#ffffff"
                        fontSize="8"
                        fontFamily="monospace"
                        fontWeight="bold"
                      >
                        TARGET {activeTargetSpot.toFixed(0)}
                      </text>
                    </g>
                  )}

                  {/* Lower Breakeven Line & Label */}
                  {analytics.lowerBreakeven && analytics.lowerBreakeven >= chartData.minS && analytics.lowerBreakeven <= chartData.maxS && (
                    <g>
                      <line
                        x1={scaleX(analytics.lowerBreakeven)}
                        y1={padT}
                        x2={scaleX(analytics.lowerBreakeven)}
                        y2={height - padB}
                        stroke="#06b6d4"
                        strokeWidth="1.2"
                        strokeDasharray="2 2"
                      />
                      <rect
                        x={scaleX(analytics.lowerBreakeven) - 34}
                        y={padT - 15}
                        width="68"
                        height="12"
                        rx="3"
                        fill="#ffffff"
                        fillOpacity="0.96"
                        stroke="#06b6d4"
                        strokeWidth="0.9"
                      />
                      <text
                        x={scaleX(analytics.lowerBreakeven)}
                        y={padT - 6}
                        textAnchor="middle"
                        fill="#0e7490"
                        fontSize="8.5"
                        fontFamily="monospace"
                        fontWeight="bold"
                      >
                        BE {analytics.lowerBreakeven}
                      </text>
                    </g>
                  )}

                  {/* Upper Breakeven Line & Label */}
                  {analytics.upperBreakeven && analytics.upperBreakeven >= chartData.minS && analytics.upperBreakeven <= chartData.maxS && (
                    <g>
                      <line
                        x1={scaleX(analytics.upperBreakeven)}
                        y1={padT}
                        x2={scaleX(analytics.upperBreakeven)}
                        y2={height - padB}
                        stroke="#a855f7"
                        strokeWidth="1.2"
                        strokeDasharray="2 2"
                      />
                      <rect
                        x={scaleX(analytics.upperBreakeven) - 34}
                        y={padT - 15}
                        width="68"
                        height="12"
                        rx="3"
                        fill="#ffffff"
                        fillOpacity="0.96"
                        stroke="#a855f7"
                        strokeWidth="0.9"
                      />
                      <text
                        x={scaleX(analytics.upperBreakeven)}
                        y={padT - 6}
                        textAnchor="middle"
                        fill="#7e22ce"
                        fontSize="8.5"
                        fontFamily="monospace"
                        fontWeight="bold"
                      >
                        BE {analytics.upperBreakeven}
                      </text>
                    </g>
                  )}

                  {/* Target Payoff Curve (Blue curve - FYERS style) */}
                  <path
                    d={targetPathD}
                    fill="none"
                    stroke="#2563eb"
                    strokeWidth="2.2"
                    opacity="0.95"
                  />

                  {/* Expiry Payoff Curve (Red solid line) */}
                  <path
                    d={expiryPathD}
                    fill="none"
                    stroke="#dc2626"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />

                  {/* X-Axis Ticks & Labels */}
                  {[0, 0.25, 0.5, 0.75, 1.0].map((pct) => {
                    const s = chartData.minS + pct * (chartData.maxS - chartData.minS);
                    const x = scaleX(s);
                    return (
                      <g key={pct}>
                        <line x1={x} y1={height - padB} x2={x} y2={height - padB + 4} stroke="#cbd5e1" strokeWidth="1" />
                        <text
                          x={x}
                          y={height - padB + 14}
                          textAnchor="middle"
                          fill="#64748b"
                          fontSize="9"
                          fontFamily="monospace"
                          fontWeight="600"
                        >
                          {Math.round(s).toLocaleString('en-IN')}
                        </text>
                      </g>
                    );
                  })}

                  {/* Y-Axis PnL Ticks */}
                  {[chartData.chartMaxY, chartData.chartMaxY * 0.5, chartData.chartMinY * 0.5, chartData.chartMinY].map((val, idx) => {
                    if (Math.abs(val) < 100) return null;
                    const y = scaleY(val);
                    return (
                      <g key={idx}>
                        <text
                          x={padL - 6}
                          y={y + 3}
                          textAnchor="end"
                          fill={val > 0 ? '#059669' : '#e11d48'}
                          fontSize="9"
                          fontFamily="monospace"
                          fontWeight="bold"
                        >
                          {val > 0 ? '+' : '-'}₹{(Math.abs(val) / 1000).toFixed(0)}k
                        </text>
                      </g>
                    );
                  })}

                  {/* Interactive Crosshair & Hover Tooltip Marker */}
                  {hoverData && (
                    <g>
                      <line
                        x1={hoverData.x}
                        y1={padT}
                        x2={hoverData.x}
                        y2={height - padB}
                        stroke="#64748b"
                        strokeWidth="1"
                        strokeDasharray="2 2"
                        opacity="0.8"
                      />
                      {/* Circle on Expiry Line */}
                      <circle
                        cx={hoverData.x}
                        cy={hoverData.yExp}
                        r="4"
                        fill="#dc2626"
                        stroke="#ffffff"
                        strokeWidth="2"
                      />
                      {/* Circle on Target Line */}
                      <circle
                        cx={hoverData.x}
                        cy={hoverData.yTgt}
                        r="3.5"
                        fill="#2563eb"
                        stroke="#ffffff"
                        strokeWidth="1.5"
                      />
                    </g>
                  )}
                </svg>

                {/* Hover Floating Glass Tooltip */}
                {hoverData && (
                  <div
                    className="absolute pointer-events-none bg-white/95 backdrop-blur-md border border-slate-300 p-2 rounded-lg shadow-xl text-xs z-20 min-w-[200px]"
                    style={{
                      left: `${Math.min(width - 220, Math.max(10, (hoverData.x / width) * 100))}%`,
                      top: '12px'
                    }}
                  >
                    <div className="flex items-center justify-between border-b border-slate-200 pb-1 mb-1">
                      <span className="font-extrabold text-slate-900 font-mono">
                        ₹{formatCurrency(hoverData.spot)}
                      </span>
                      <span className={`text-[10px] font-bold font-mono ${
                        hoverData.changePts >= 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}>
                        {hoverData.changePts >= 0 ? '+' : ''}{hoverData.changePts.toFixed(1)} ({hoverData.changePct.toFixed(2)}%)
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-0.5">
                      <span className="text-slate-600 text-[11px] flex items-center gap-1">
                        <div className="w-2 h-2 rounded-full bg-rose-600" />
                        Expiry P&L:
                      </span>
                      <span className={`font-extrabold tabular-nums font-mono ${
                        hoverData.expPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'
                      }`}>
                        {hoverData.expPnl >= 0 ? '+' : '-'}₹{formatCurrency(hoverData.expPnl)}
                      </span>
                    </div>
                    <div className="flex justify-between items-center py-0.5">
                      <span className="text-slate-600 text-[11px] flex items-center gap-1">
                        <div className="w-2 h-2 rounded-full bg-blue-600" />
                        Target ({formatDisplayDate(new Date(targetDate))} {targetTime}):
                      </span>
                      <span className={`font-bold tabular-nums font-mono ${
                        hoverData.tgtPnl >= 0 ? 'text-emerald-600' : 'text-rose-600'
                      }`}>
                        {hoverData.tgtPnl >= 0 ? '+' : '-'}₹{formatCurrency(hoverData.tgtPnl)}
                      </span>
                    </div>
                  </div>
                )}

                {/* Projected P&L Banner Inside Chart Canvas (FYERS Style) */}
                <div className="absolute bottom-2 left-1/2 -translate-x-1/2 pointer-events-none px-3.5 py-1 bg-white/95 backdrop-blur-md rounded-full border border-slate-300 shadow-sm flex items-center gap-2 text-xs font-mono">
                  <span className="text-slate-500 font-bold">Projected P&L:</span>
                  <span className={`font-black tabular-nums ${projectedPnl >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {projectedPnl >= 0 ? '+' : '-'}₹{formatCurrency(projectedPnl)} ({pctFromSpot >= 0 ? '+' : ''}{pctFromSpot.toFixed(2)}%)
                  </span>
                </div>
              </div>
            </div>

            {/* 2. Right 25%: Target Adjustment Panel (1 col) */}
            <div className="lg:col-span-1 flex flex-col justify-between bg-slate-50/70 border border-slate-200/90 rounded-xl p-2.5 shadow-xs gap-2">
              {/* Header */}
              <div className="flex items-center justify-between pb-1.5 border-b border-slate-200/80">
                <div className="flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-indigo-600" />
                  <span className="text-xs font-black text-slate-800 tracking-wide uppercase">
                    Target Adjustment
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleResetTarget}
                  className="flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 hover:text-indigo-600 bg-white hover:bg-indigo-50 border border-slate-200 rounded-md transition-all cursor-pointer shadow-2xs"
                  title="Reset to current live spot and default time"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              </div>

              {/* Controls Vertical Stack */}
              <div className="space-y-2 flex-1">
                {/* 1. Underlying Target Spot */}
                <div className="flex flex-col gap-1 p-2 bg-white rounded-lg border border-slate-200/80 shadow-2xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-extrabold uppercase text-slate-500 tracking-wider">
                      {instrument} Target
                    </span>
                    <span className={`text-[9px] font-bold font-mono px-1 py-0.2 rounded ${
                      pctFromSpot >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                    }`}>
                      {pctFromSpot >= 0 ? '+' : ''}{pctFromSpot.toFixed(2)}% Spot
                    </span>
                  </div>

                  <div className="flex items-center gap-1 mt-0.5">
                    <button
                      type="button"
                      onClick={() => setTargetSpot(Math.max(100, Math.round((activeTargetSpot - stepSize) * 10) / 10))}
                      className="w-6 h-6 flex items-center justify-center bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-bold cursor-pointer transition-colors"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <input
                      type="number"
                      step={stepSize}
                      value={activeTargetSpot}
                      onChange={(e) => setTargetSpot(Number(e.target.value) || spotPrice)}
                      className="w-full text-center py-0.5 font-mono font-black text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded focus:bg-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => setTargetSpot(Math.round((activeTargetSpot + stepSize) * 10) / 10)}
                      className="w-6 h-6 flex items-center justify-center bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-bold cursor-pointer transition-colors"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>

                  {/* Spot Range Slider */}
                  <input
                    type="range"
                    min={Math.round(spotPrice * (1 - rangePct * 0.01))}
                    max={Math.round(spotPrice * (1 + rangePct * 0.01))}
                    step={stepSize / 2}
                    value={activeTargetSpot}
                    onChange={(e) => setTargetSpot(Number(e.target.value))}
                    className="w-full accent-indigo-600 h-1.5 bg-slate-200 rounded-lg cursor-pointer mt-0.5"
                  />
                </div>

                {/* 2. Target Date */}
                <div className="flex flex-col gap-1 p-2 bg-white rounded-lg border border-slate-200/80 shadow-2xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-extrabold uppercase text-slate-500 tracking-wider">
                      Target Date
                    </span>
                    <span className="text-[9px] font-extrabold font-mono px-1 py-0.2 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                      {targetDte} DTE
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 mt-0.5">
                    <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <input
                      type="date"
                      min={toIsoDate(new Date())}
                      max={toIsoDate(expiryDate)}
                      value={targetDate}
                      onChange={(e) => setTargetDate(e.target.value)}
                      className="w-full py-0.5 px-1.5 font-mono font-bold text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded focus:bg-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500 cursor-pointer"
                    />
                  </div>

                  <div className="flex items-center justify-between text-[8.5px] text-slate-400 font-mono mt-0.5">
                    <span>Today: {formatDisplayDate(new Date())}</span>
                    <span>Exp: {formatDisplayDate(expiryDate)}</span>
                  </div>
                </div>

                {/* 3. Target Time */}
                <div className="flex flex-col gap-1 p-2 bg-white rounded-lg border border-slate-200/80 shadow-2xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-extrabold uppercase text-slate-500 tracking-wider">
                      Target Time
                    </span>
                    <span className="text-[9px] font-bold font-mono px-1 py-0.2 rounded bg-slate-100 text-slate-700">
                      {targetTime <= '12:00' ? `${targetTime} AM` : `${String(Number(targetTime.split(':')[0]) - 12).padStart(2, '0')}:${targetTime.split(':')[1]} PM`}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 mt-0.5">
                    <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <input
                      type="time"
                      min="09:15"
                      max="15:30"
                      value={targetTime}
                      onChange={(e) => setTargetTime(e.target.value)}
                      className="w-full py-0.5 px-1.5 font-mono font-bold text-xs text-slate-800 bg-slate-50 border border-slate-200 rounded focus:bg-white focus:outline-hidden focus:ring-1 focus:ring-indigo-500 cursor-pointer"
                    />
                  </div>

                  {/* Quick Time Presets */}
                  <div className="flex items-center justify-between gap-1 mt-0.5">
                    {['09:15', '11:30', '13:30', '15:30'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setTargetTime(preset)}
                        className={`flex-1 py-0.5 text-[8.5px] font-mono rounded border transition-colors ${
                          targetTime === preset
                            ? 'bg-indigo-600 text-white font-bold border-indigo-600'
                            : 'bg-slate-50 text-slate-600 hover:bg-slate-100 border-slate-200'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 4. IV Shift Slider */}
                <div className="flex flex-col gap-1 p-2 bg-white rounded-lg border border-slate-200/80 shadow-2xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-extrabold uppercase text-slate-500 tracking-wider">
                      IV Shift (Vol)
                    </span>
                    <div className="flex items-center gap-1 font-mono">
                      <span className={`text-[9px] font-black px-1 py-0.2 rounded ${
                        ivAdjustment > 0
                          ? 'bg-purple-50 text-purple-700 border border-purple-200'
                          : ivAdjustment < 0
                            ? 'bg-amber-50 text-amber-700 border border-amber-200'
                            : 'bg-slate-100 text-slate-600'
                      }`}>
                        {ivAdjustment >= 0 ? '+' : ''}{ivAdjustment.toFixed(1)}%
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 mt-0.5">
                    <span className="text-[8px] font-mono text-slate-400">-10%</span>
                    <input
                      type="range"
                      min={-10}
                      max={10}
                      step={0.5}
                      value={ivAdjustment}
                      onChange={(e) => setIvAdjustment(Number(e.target.value))}
                      className="w-full accent-purple-600 h-1.5 bg-slate-200 rounded-lg cursor-pointer"
                    />
                    <span className="text-[8px] font-mono text-slate-400">+10%</span>
                  </div>

                  <div className="flex items-center justify-between text-[8.5px] mt-0.5">
                    <button
                      type="button"
                      onClick={() => setIvAdjustment(0)}
                      className="text-indigo-600 hover:underline font-semibold cursor-pointer"
                    >
                      Reset IV
                    </button>
                    <span className="text-slate-400 font-mono">
                      {ivAdjustment > 0 ? 'Expansion' : ivAdjustment < 0 ? 'Crush' : 'Neutral'}
                    </span>
                  </div>
                </div>
              </div>

              {/* 5. Projected P&L Result Card */}
              <div className="p-2.5 bg-indigo-50/90 border border-indigo-200/80 rounded-lg shadow-2xs">
                <div className="text-[9px] font-extrabold uppercase tracking-wider text-slate-500 mb-0.5">
                  Projected Payoff
                </div>
                <div className={`text-base font-black font-mono tabular-nums leading-tight ${
                  projectedPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}>
                  {projectedPnl >= 0 ? '+' : '-'}₹{formatCurrency(projectedPnl)}
                </div>
                <div className="mt-1 pt-1 border-t border-indigo-100/90 flex flex-col gap-0.5 text-[9px] font-mono text-slate-600">
                  <div className="flex justify-between">
                    <span>Live Net MTM:</span>
                    <strong className={currentLiveMtm >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                      {currentLiveMtm >= 0 ? '+' : '-'}₹{formatCurrency(currentLiveMtm)}
                    </strong>
                  </div>
                  <div className="flex justify-between">
                    <span>Diff vs Live:</span>
                    <span className="text-slate-700 font-semibold">
                      {projectedPnl - currentLiveMtm >= 0 ? '+' : ''}₹{formatCurrency(projectedPnl - currentLiveMtm)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>At Final Expiry:</span>
                    <span className="text-slate-700 font-semibold">
                      ₹{formatCurrency(calculateExpiryPnl(activeTargetSpot))}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* PAYOFF TABLE SECTION */}
        {(viewMode === 'table' || viewMode === 'both') && (
          <div className="flex flex-col bg-slate-50/50 border border-slate-200 rounded-xl p-2.5">
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-1.5">
                <TableIcon className="w-3.5 h-3.5 text-indigo-600" />
                <span className="font-bold text-xs text-slate-900 uppercase tracking-wider">
                  Payoff Matrix Table
                </span>
                <span className="text-[10px] text-slate-500">
                  (Underlying Price vs Expiry PnL)
                </span>
              </div>

              {/* Step Interval Selector */}
              <div className="flex items-center gap-1 text-[10px]">
                <span className="text-slate-500 font-semibold">Step:</span>
                {[50, 100, 200, 500].map((step) => (
                  <button
                    key={step}
                    type="button"
                    onClick={() => setTableStep(step)}
                    className={`px-1.5 py-0.5 rounded font-mono font-bold cursor-pointer transition-colors ${
                      tableStep === step
                        ? 'bg-indigo-600 text-white'
                        : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {step}
                  </button>
                ))}
              </div>
            </div>

            {/* Scrollable Payoff Matrix Table */}
            <div className="overflow-x-auto max-h-[260px] overflow-y-auto border border-slate-200 rounded-lg bg-white">
              <table className="w-full text-center border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-slate-100 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[10px]">
                  <tr>
                    <th className="py-1.5 px-3 text-left">Underlying Spot</th>
                    <th className="py-1.5 px-2">Change (Pts / %)</th>
                    <th className="py-1.5 px-3 text-right">Expiry PnL (₹)</th>
                    <th className="py-1.5 px-3 text-right">Target PnL (₹)</th>
                    <th className="py-1.5 px-2 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {tableRows.map((r, i) => {
                    const isPositive = r.expiryPnl >= 0;
                    return (
                      <tr
                        key={i}
                        className={`transition-colors ${
                          r.isSpot
                            ? 'bg-blue-50/80 font-extrabold border-y border-blue-300'
                            : r.isBE
                              ? 'bg-purple-50/80 font-bold border-y border-purple-300'
                              : 'hover:bg-slate-50'
                        }`}
                      >
                        {/* 1. Underlying Price + Marker Badges */}
                        <td className="py-1 px-3 text-left">
                          <div className="flex items-center gap-1.5">
                            <span className={r.isSpot ? 'text-blue-800 font-extrabold' : r.isBE ? 'text-purple-800 font-bold' : 'text-slate-800'}>
                              ₹{formatCurrency(r.price)}
                            </span>
                            {r.isSpot && (
                              <span className="px-1.5 py-0.2 text-[8px] font-extrabold bg-blue-600 text-white rounded">
                                CURRENT SPOT
                              </span>
                            )}
                            {r.isBE && (
                              <span className="px-1.5 py-0.2 text-[8px] font-extrabold bg-purple-600 text-white rounded">
                                BREAKEVEN
                              </span>
                            )}
                          </div>
                        </td>

                        {/* 2. Change Pts & % */}
                        <td className="py-1 px-2 tabular-nums">
                          <span className={r.changePts >= 0 ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                            {r.changePts >= 0 ? '+' : ''}{r.changePts.toFixed(1)} ({r.changePct.toFixed(2)}%)
                          </span>
                        </td>

                        {/* 3. Expiry PnL */}
                        <td className={`py-1 px-3 text-right font-extrabold tabular-nums ${
                          isPositive ? 'text-emerald-700' : 'text-rose-700'
                        }`}>
                          {isPositive ? '+' : '-'}₹{formatCurrency(r.expiryPnl)}
                        </td>

                        {/* 4. Target PnL */}
                        <td className={`py-1 px-3 text-right font-bold tabular-nums ${
                          (r.targetPnl ?? r.todayPnl) >= 0 ? 'text-emerald-600' : 'text-rose-600'
                        }`}>
                          {(r.targetPnl ?? r.todayPnl) >= 0 ? '+' : '-'}₹{formatCurrency(r.targetPnl ?? r.todayPnl)}
                        </td>

                        {/* 5. Status Pill */}
                        <td className="py-1 px-2 text-center">
                          <span className={`px-2 py-0.2 text-[9px] font-bold rounded ${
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

      {/* Leg Contributions Breakdown Footer */}
      <div className="px-4 py-1.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between text-[11px] text-slate-500">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-700">Open Legs in Strategy ({parsedLegs.length}):</span>
          <div className="flex flex-wrap gap-1.5">
            {parsedLegs.map((leg) => (
              <span
                key={leg.id}
                className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[9px] shadow-2xs"
              >
                <strong className={leg.isShort ? 'text-rose-700' : 'text-emerald-700'}>
                  {leg.isShort ? 'SELL' : 'BUY'}
                </strong>{' '}
                {leg.strike} {leg.optType} ({Math.abs(leg.signedQty)} Qty @ ₹{formatCurrency(leg.avgPrice)})
              </span>
            ))}
          </div>
        </div>

        <div className="text-[10px] text-slate-400 font-mono">
          Model: Exact Expiry Payoff + Black-Scholes (Dynamic Target Date/Time & IV Shift)
        </div>
      </div>
    </div>
  );
}

// Icon helper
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
