import React, { useState, useMemo } from 'react';
import {
  Activity,
  TrendingUp,
  TrendingDown,
  Shield,
  Zap,
  Sliders,
  RotateCcw,
  Layers,
  ArrowRight,
  Info,
  ChevronDown,
  Percent,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Compass,
  Sparkles
} from 'lucide-react';

// ==========================================
// 1. BLACK-SCHOLES & GREEKS ENGINE (SAFE)
// ==========================================

function cnd(x) {
  if (isNaN(x)) return 0.5;
  const a1 = 0.31938153;
  const a2 = -0.356563782;
  const a3 = 1.781477937;
  const a4 = -1.821255978;
  const a5 = 1.330274429;
  const p = 0.2316419;

  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x);
  const t = 1.0 / (1.0 + p * absX);
  const pdf = Math.exp(-0.5 * absX * absX) / Math.sqrt(2 * Math.PI);

  const c = 1.0 - pdf * (a1 * t + a2 * Math.pow(t, 2) + a3 * Math.pow(t, 3) + a4 * Math.pow(t, 4) + a5 * Math.pow(t, 5));
  return sign === -1 ? 1.0 - c : c;
}

function normalPdf(x) {
  if (isNaN(x)) return 0;
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

function bsOption(s, k, t, r, sigma, optType) {
  s = Math.max(1, Number(s) || 25000);
  k = Math.max(1, Number(k) || 25000);
  t = Math.max(0.00005, Number(t) || 0.01);
  r = Number(r) || 0.07;
  sigma = Math.max(0.01, Number(sigma) || 0.15);

  if (t <= 0.00005) {
    const intrinsic = optType === 'CE' ? Math.max(0, s - k) : Math.max(0, k - s);
    return {
      price: intrinsic,
      delta: optType === 'CE' ? (s > k ? 1 : 0) : (s < k ? -1 : 0),
      gamma: 0,
      theta: 0,
      vega: 0
    };
  }

  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(s / k) + (r + 0.5 * sigma * sigma) * t) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const pdfD1 = normalPdf(d1);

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
  const thetaAnnual = -(s * pdfD1 * sigma) / (2 * sqrtT) - (optType === 'CE'
    ? r * k * Math.exp(-r * t) * cnd(d2)
    : -r * k * Math.exp(-r * t) * cnd(-d2));
  const theta = thetaAnnual / 365.0;
  const vega = s * sqrtT * pdfD1 * 0.01;

  return {
    price: Math.max(0, isNaN(price) ? 0 : price),
    delta: isNaN(delta) ? 0 : delta,
    gamma: isNaN(gamma) ? 0 : gamma,
    theta: isNaN(theta) ? 0 : theta,
    vega: isNaN(vega) ? 0 : vega
  };
}

function getImpliedVol(ltp, s, k, t, r, optType) {
  ltp = Math.max(0.05, Number(ltp) || 10);
  s = Math.max(1, Number(s) || 25000);
  k = Math.max(1, Number(k) || 25000);
  t = Math.max(0.00005, Number(t) || 0.01);
  r = Number(r) || 0.07;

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

function getUpcomingExpiry(instrument) {
  const d = new Date();
  const targetDay = instrument === 'SENSEX' ? 4 : 2;
  const currentDay = d.getDay();
  let daysToAdd = (targetDay - currentDay + 7) % 7;
  if (daysToAdd === 0) {
    if (d.getHours() > 15 || (d.getHours() === 15 && d.getMinutes() >= 45)) {
      daysToAdd = 7;
    }
  }
  const exp = new Date(d);
  exp.setDate(d.getDate() + daysToAdd);
  exp.setHours(15, 45, 0, 0);
  return exp;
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
  if (Array.isArray(positions)) {
    for (const p of positions) {
      if (!p) continue;
      const sym = String(p.symbol || '').toUpperCase();
      const m1 = sym.match(/(\d{2})([A-Z]{3})(\d{2,4})/);
      if (m1) {
        const day = parseInt(m1[1], 10);
        const monStr = m1[2];
        let yr = parseInt(m1[3], 10);
        if (yr < 100) yr += 2000;
        if (monthMap[monStr] !== undefined) {
          const exp = new Date(yr, monthMap[monStr], day, 15, 45, 0, 0);
          if (exp.getTime() >= Date.now() - 24 * 3600 * 1000) return exp;
        }
      }
      const m2 = sym.match(/(?:NIFTY|SENSEX)(\d{2})([1-9OND])(\d{2})/);
      if (m2) {
        const yr = 2000 + parseInt(m2[1], 10);
        const monCode = m2[2];
        const day = parseInt(m2[3], 10);
        if (fyersMonthMap[monCode] !== undefined) {
          const exp = new Date(yr, fyersMonthMap[monCode], day, 15, 45, 0, 0);
          if (exp.getTime() >= Date.now() - 24 * 3600 * 1000) return exp;
        }
      }
    }
  }
  return getUpcomingExpiry(instrument);
}

function formatCurrency(val, decimals = 2) {
  if (val === undefined || val === null || isNaN(val) || !isFinite(val)) return '0.00';
  const num = Number(val);
  return Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

function formatNumber(val, decimals = 2) {
  if (val === undefined || val === null || isNaN(val) || !isFinite(val)) return '0.00';
  const num = Number(val);
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

// ==========================================
// 2. MAIN COMPONENT (SAFE)
// ==========================================

export default function GreeksHedgeView({
  positions = [],
  niftyOverview,
  sensexOverview,
  strikesCache = { NIFTY: [], SENSEX: [] },
  isPaperMode,
  mtm,
  onRefreshPositions,
  onExecuteHedge
}) {
  const [selectedInstrument, setSelectedInstrument] = useState('ALL');
  const [whatIfSpotShiftPct, setWhatIfSpotShiftPct] = useState(0);
  const [whatIfIvShiftPct, setWhatIfIvShiftPct] = useState(0);
  const [showWhatIf, setShowWhatIf] = useState(false);

  const niftySpot = Number(niftyOverview?.spot_ltp) || 25819.25;
  const sensexSpot = Number(sensexOverview?.spot_ltp) || 83938.28;

  // Safe filter for positions - Permanently locked to Manual + Straddle only (excluding automated strategies)
  const indexPositions = useMemo(() => {
    if (!Array.isArray(positions)) return [];
    return positions.filter((p) => {
      if (!p || typeof p !== 'object') return false;
      const sym = String(p.symbol || '').toUpperCase();
      const inst = String(p.instrument || '').toUpperCase();
      const isIndex =
        inst === 'NIFTY' ||
        inst === 'SENSEX' ||
        sym.includes('NIFTY') ||
        sym.includes('SENSEX');
      if (!isIndex) return false;

      // Filter: Permanently locked to Manual & Straddle positions only
      // Exclude all positions taken from automated strategy tabs (RangeFlow, Sensex VWAP, Delta Neutral, Martingale)
      const stratTag = String(p.strategy_tag || '').toUpperCase();
      const isAutomatedStrategy =
        stratTag.includes('RANGEFLOW') ||
        stratTag.includes('VWAP') ||
        stratTag.includes('DELTA_NEUTRAL') ||
        stratTag.includes('MARTINGALE');
      if (isAutomatedStrategy) return false;

      if (selectedInstrument === 'ALL') return true;
      if (selectedInstrument === 'NIFTY') return inst === 'NIFTY' || sym.includes('NIFTY');
      if (selectedInstrument === 'SENSEX') return inst === 'SENSEX' || sym.includes('SENSEX');
      return true;
    });
  }, [positions, selectedInstrument]);

  const r = 0.07;

  // Process and compute Greeks for each leg with error wrapping
  const legsWithGreeks = useMemo(() => {
    try {
      return indexPositions.map((p) => {
        const sym = String(p.symbol || '').toUpperCase();
        const isSensex = sym.includes('SENSEX') || String(p.instrument || '').toUpperCase() === 'SENSEX';
        const instrument = isSensex ? 'SENSEX' : 'NIFTY';
        const spot = Math.max(1, isSensex ? sensexSpot : niftySpot);
        const step = isSensex ? 100 : 50;

        let strike = Number(p.strike) || 0;
        if (!strike) {
          const m =
            sym.match(/(?:CE|PE)\s+(\d+)/i) ||
            sym.match(/(\d+)\s*(?:CE|PE)/i) ||
            sym.match(/(\d{4,5})/);
          if (m) strike = parseInt(m[1], 10);
        }
        if (!strike) strike = Math.round(spot / step) * step;

        const optType = (p.option_type || (sym.includes('CE') ? 'CE' : 'PE')).toUpperCase();
        const isShort = p.action === 'SELL' || (Number(p.qty) || 0) < 0;
        const absQty = Math.abs(Number(p.qty) || 0);
        const signedQty = isShort ? -absQty : absQty;
        const avgPrice = Number(p.avg_price) || Number(p.ltp) || 0;
        const ltp = Number(p.ltp) || avgPrice;
        const livePnl = p.pnl !== undefined && p.pnl !== null ? Number(p.pnl) : (ltp - avgPrice) * signedQty;

        const expDate = extractExpiryFromPositions([p], instrument);
        const now = new Date();
        const msRemaining = expDate.getTime() - now.getTime();
        const expMidnight = new Date(expDate.getFullYear(), expDate.getMonth(), expDate.getDate());
        const nowMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const dte = Math.max(0, Math.round((expMidnight.getTime() - nowMidnight.getTime()) / (1000 * 60 * 60 * 24)));
        const timeToExpiryYears = Math.max(0.00005, msRemaining / (1000 * 60 * 60 * 24 * 365));

        const baseIv = getImpliedVol(ltp, spot, strike, timeToExpiryYears, r, optType);

        const effectiveSpot = spot * (1 + (whatIfSpotShiftPct || 0) / 100.0);
        const effectiveIv = Math.max(0.01, baseIv + ((whatIfIvShiftPct || 0) / 100.0));

        const greeks = bsOption(effectiveSpot, strike, timeToExpiryYears, r, effectiveIv, optType);

        const unitDelta = greeks.delta * signedQty;
        const cashDelta = unitDelta * effectiveSpot;
        const thetaVal = greeks.theta * signedQty;
        const vegaVal = greeks.vega * signedQty;
        const gammaVal = greeks.gamma * signedQty;

        const projectedLtp = greeks.price;
        const projectedPnl = (projectedLtp - avgPrice) * signedQty;
        // Net Value: LTP * Open Qty (Positive for Short, Negative for Long)
        const netValue = -signedQty * ltp;

        const lotSize = isSensex ? 20 : 65;
        const lots = Number(p.lots) || Math.round(absQty / lotSize);
        const signedLots = isShort ? -lots : lots;

        return {
          id: p.id || p.symbol || String(strike),
          symbol: p.symbol || `${instrument} ${strike} ${optType}`,
          instrument,
          lotSize,
          strike,
          optType,
          isShort,
          absQty,
          signedQty,
          lots,
          signedLots,
          avgPrice,
          ltp,
          livePnl,
          projectedPnl,
          netValue,
          dte,
          iv: baseIv * 100,
          unitPerShareDelta: greeks.delta,
          unitDelta,
          cashDelta,
          unitPerShareTheta: greeks.theta,
          thetaVal,
          unitPerShareVega: greeks.vega,
          vegaVal,
          unitPerShareGamma: greeks.gamma,
          gammaVal,
          theoreticalPrice: greeks.price
        };
      });
    } catch (e) {
      console.error("[GreeksHedgeView] Error computing legs:", e);
      return [];
    }
  }, [indexPositions, niftySpot, sensexSpot, whatIfSpotShiftPct, whatIfIvShiftPct]);

  // Aggregate Greeks (including lot counts & per-instrument breakdown)
  const aggregates = useMemo(() => {
    let callNetValue = 0, callTheta = 0, callVega = 0, callGamma = 0, callUnitDelta = 0, callCashDelta = 0;
    let callShortQty = 0, callLongQty = 0, callNetQty = 0, callPnl = 0;
    let callShortLots = 0, callLongLots = 0, callNetLots = 0;

    let putNetValue = 0, putTheta = 0, putVega = 0, putGamma = 0, putUnitDelta = 0, putCashDelta = 0;
    let putShortQty = 0, putLongQty = 0, putNetQty = 0, putPnl = 0;
    let putShortLots = 0, putLongLots = 0, putNetLots = 0;

    const makeInstBucket = (inst, lotSize) => ({
      instrument: inst,
      lotSize,
      legsCount: 0,
      shortQty: 0,
      longQty: 0,
      netQty: 0,
      shortLots: 0,
      longLots: 0,
      netLots: 0,
      unitDelta: 0,
      cashDelta: 0,
      netValue: 0,
      theta: 0,
      vega: 0,
      gamma: 0,
      pnl: 0
    });

    const byInstrument = {
      NIFTY: makeInstBucket('NIFTY', 65),
      SENSEX: makeInstBucket('SENSEX', 20)
    };

    for (const leg of legsWithGreeks) {
      const bucket = byInstrument[leg.instrument] || byInstrument.NIFTY;
      bucket.legsCount += 1;
      bucket.netQty += (leg.signedQty || 0);
      bucket.netLots += (leg.signedLots || 0);
      bucket.unitDelta += (leg.unitDelta || 0);
      bucket.cashDelta += (leg.cashDelta || 0);
      bucket.netValue += (leg.netValue || 0);
      bucket.theta += (leg.thetaVal || 0);
      bucket.vega += (leg.vegaVal || 0);
      bucket.gamma += (leg.gammaVal || 0);
      bucket.pnl += (leg.livePnl || 0);
      if (leg.isShort) {
        bucket.shortQty += leg.absQty;
        bucket.shortLots += (leg.lots || 0);
      } else {
        bucket.longQty += leg.absQty;
        bucket.longLots += (leg.lots || 0);
      }

      if (leg.optType === 'CE') {
        callNetValue += (leg.netValue || 0);
        callTheta += (leg.thetaVal || 0);
        callVega += (leg.vegaVal || 0);
        callGamma += (leg.gammaVal || 0);
        callUnitDelta += (leg.unitDelta || 0);
        callCashDelta += (leg.cashDelta || 0);
        callNetQty += (leg.signedQty || 0);
        callNetLots += (leg.signedLots || 0);
        callPnl += (leg.livePnl || 0);
        if (leg.isShort) {
          callShortQty += leg.absQty;
          callShortLots += (leg.lots || 0);
        } else {
          callLongQty += leg.absQty;
          callLongLots += (leg.lots || 0);
        }
      } else {
        putNetValue += (leg.netValue || 0);
        putTheta += (leg.thetaVal || 0);
        putVega += (leg.vegaVal || 0);
        putGamma += (leg.gammaVal || 0);
        putUnitDelta += (leg.unitDelta || 0);
        putCashDelta += (leg.cashDelta || 0);
        putNetQty += (leg.signedQty || 0);
        putNetLots += (leg.signedLots || 0);
        putPnl += (leg.livePnl || 0);
        if (leg.isShort) {
          putShortQty += leg.absQty;
          putShortLots += (leg.lots || 0);
        } else {
          putLongQty += leg.absQty;
          putLongLots += (leg.lots || 0);
        }
      }
    }

    const totalNetValue = callNetValue + putNetValue;
    const totalTheta = callTheta + putTheta;
    const totalVega = callVega + putVega;
    const totalGamma = callGamma + putGamma;
    const totalUnitDelta = callUnitDelta + putUnitDelta;
    const totalCashDelta = callCashDelta + putCashDelta;
    const totalShortQty = callShortQty + putShortQty;
    const totalLongQty = callLongQty + putLongQty;
    const totalNetQty = callNetQty + putNetQty;
    const totalShortLots = callShortLots + putShortLots;
    const totalLongLots = callLongLots + putLongLots;
    const totalNetLots = callNetLots + putNetLots;
    const totalLivePnl = callPnl + putPnl;

    return {
      byInstrument,
      call: {
        netValue: callNetValue,
        theta: callTheta,
        vega: callVega,
        gamma: callGamma,
        unitDelta: callUnitDelta,
        cashDelta: callCashDelta,
        shortQty: callShortQty,
        longQty: callLongQty,
        netQty: callNetQty,
        shortLots: callShortLots,
        longLots: callLongLots,
        netLots: callNetLots,
        pnl: callPnl
      },
      put: {
        netValue: putNetValue,
        theta: putTheta,
        vega: putVega,
        gamma: putGamma,
        unitDelta: putUnitDelta,
        cashDelta: putCashDelta,
        shortQty: putShortQty,
        longQty: putLongQty,
        netQty: putNetQty,
        shortLots: putShortLots,
        longLots: putLongLots,
        netLots: putNetLots,
        pnl: putPnl
      },
      total: {
        netValue: totalNetValue,
        theta: totalTheta,
        vega: totalVega,
        gamma: totalGamma,
        unitDelta: totalUnitDelta,
        cashDelta: totalCashDelta,
        shortQty: totalShortQty,
        longQty: totalLongQty,
        netQty: totalNetQty,
        shortLots: totalShortLots,
        longLots: totalLongLots,
        netLots: totalNetLots,
        pnl: totalLivePnl
      }
    };
  }, [legsWithGreeks]);

  // Active instrument for Lot-Size calculations & Re-Hedge Suggestions:
  // Uses selected filter, or auto-detects SENSEX when SENSEX positions dominate / are the only positions.
  const activeCalcInstrument = useMemo(() => {
    if (selectedInstrument === 'SENSEX') return 'SENSEX';
    if (selectedInstrument === 'NIFTY') return 'NIFTY';
    const sx = aggregates.byInstrument.SENSEX;
    const nf = aggregates.byInstrument.NIFTY;
    if (sx.legsCount > 0 && nf.legsCount === 0) return 'SENSEX';
    if (nf.legsCount > 0 && sx.legsCount === 0) return 'NIFTY';
    if (sx.legsCount > 0 && nf.legsCount > 0) {
      return Math.abs(sx.unitDelta) >= Math.abs(nf.unitDelta) ? 'SENSEX' : 'NIFTY';
    }
    return 'NIFTY';
  }, [selectedInstrument, aggregates.byInstrument]);

  const activeLotSize = activeCalcInstrument === 'SENSEX' ? 20 : 65;

  // 3-Tier Dynamic Glass Theme for Continuous Delta Monitoring:
  // - Tier 1 (-150 to +150): BLUE (Safe Inaction Zone)
  // - Tier 2 (-300 to -150 OR +150 to +300): ORANGE Capsule in glass theme (Watch / Alert Zone)
  // - Tier 3 (< -300 OR > +300): RED Capsule in glass theme (Critical Action Required)
  const deltaTheme = useMemo(() => {
    const d = aggregates.total.unitDelta || 0;
    const absD = Math.abs(d);

    if (absD <= 150) {
      return {
        tier: 'BLUE',
        cardBg: 'bg-slate-900/90 border-sky-500/40 shadow-[0_0_18px_rgba(56,189,248,0.18)] backdrop-blur-md',
        textColor: 'text-sky-400 drop-shadow-[0_0_8px_rgba(56,189,248,0.3)]',
        capsuleBadge: 'bg-sky-500/20 text-sky-300 border-sky-400/40 shadow-[0_0_10px_rgba(56,189,248,0.2)]',
        capsuleLabel: 'SAFE (BLUE)',
        statusText: `${d >= 0 ? '+' : ''}${formatNumber(d, 1)} Δ • SAFE ZONE (BLUE)`,
        statusClass: 'text-sky-300 bg-sky-950/70 border-sky-400/40 shadow-[0_0_12px_rgba(56,189,248,0.25)]',
        subtext: 'Inaction Zone [-150, +150] • No Action'
      };
    } else if (absD <= 300) {
      return {
        tier: 'ORANGE',
        cardBg: 'bg-gradient-to-br from-amber-950/50 via-slate-900/95 to-orange-950/40 border-orange-500/60 shadow-[0_0_22px_rgba(249,115,22,0.3)] ring-1 ring-orange-500/30 backdrop-blur-md',
        textColor: 'text-orange-400 drop-shadow-[0_0_10px_rgba(249,115,22,0.45)]',
        capsuleBadge: 'bg-orange-500/25 text-orange-200 border-orange-400/60 shadow-[0_0_12px_rgba(249,115,22,0.3)] animate-pulse',
        capsuleLabel: 'WATCH (ORANGE)',
        statusText: `${d >= 0 ? '+' : ''}${formatNumber(d, 1)} Δ • WATCH ZONE (ORANGE)`,
        statusClass: 'text-orange-300 bg-orange-950/70 border-orange-400/60 shadow-[0_0_15px_rgba(249,115,22,0.35)] ring-1 ring-orange-500/30',
        subtext: 'Alert Zone [±150, ±300] • Prepare Adjustment'
      };
    } else {
      return {
        tier: 'RED',
        cardBg: 'bg-gradient-to-br from-rose-950/70 via-slate-900/95 to-red-950/50 border-rose-500/80 shadow-[0_0_28px_rgba(244,63,94,0.5)] ring-2 ring-rose-500/50 backdrop-blur-md animate-pulse',
        textColor: 'text-rose-400 drop-shadow-[0_0_12px_rgba(244,63,94,0.6)]',
        capsuleBadge: 'bg-rose-500/30 text-rose-100 border-rose-400/80 shadow-[0_0_15px_rgba(244,63,94,0.5)]',
        capsuleLabel: 'ACTION REQUIRED (RED)',
        statusText: `${d >= 0 ? '+' : ''}${formatNumber(d, 1)} Δ • CRITICAL RED ZONE`,
        statusClass: 'text-rose-200 bg-rose-950/80 border-rose-400/80 shadow-[0_0_20px_rgba(244,63,94,0.5)] ring-2 ring-rose-500/50 animate-pulse',
        subtext: '🚨 Range Broken (> ±300) • Adjust Now!'
      };
    }
  }, [aggregates.total.unitDelta]);

  // Delta-Neutral Re-Hedge Recommendation (Instrument & Lot-Size Aware)
  const hedgeRecommendation = useMemo(() => {
    const netDelta = aggregates.total.unitDelta || 0;
    const primaryInst = activeCalcInstrument;
    const lotSize = primaryInst === 'SENSEX' ? 20 : 65;

    if (Math.abs(netDelta) < 30) {
      return {
        isNeutral: true,
        instrument: primaryInst,
        lotSize,
        message: `Your ${legsWithGreeks.length > 0 ? primaryInst : ''} portfolio is currently well balanced and Delta-Neutral (Δ ≈ 0). No hedge required.`.trim()
      };
    }

    const spot = primaryInst === 'SENSEX' ? sensexSpot : niftySpot;
    const step = primaryInst === 'SENSEX' ? 100 : 50;
    const ov = primaryInst === 'SENSEX' ? sensexOverview : niftyOverview;
    const atmStrike = Number(ov?.lowest_atm_strike || ov?.atm_strike) || Math.round(spot / step) * step;

    const chain = Array.isArray(strikesCache?.[primaryInst]) ? strikesCache[primaryInst] : [];
    const atmRow = chain.find((row) => row.strike === atmStrike) || null;
    let atmCeDelta = 0.5;
    if (atmRow && atmRow.ce_ltp > 0) {
      const expDate = getUpcomingExpiry(primaryInst);
      const timeToExp = Math.max(0.00005, (expDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24 * 365));
      const ceIv = getImpliedVol(atmRow.ce_ltp, spot, atmStrike, timeToExp, r, 'CE');
      const bs = bsOption(spot, atmStrike, timeToExp, r, ceIv, 'CE');
      if (bs.delta > 0.1 && bs.delta < 0.9) {
        atmCeDelta = bs.delta;
      }
    }

    const deltaPerLot = Math.max(1, atmCeDelta * lotSize);
    const unitsToHedge = Math.abs(netDelta);
    const lotsToHedge = Math.max(1, Math.round(unitsToHedge / deltaPerLot));
    const qtyToHedge = lotsToHedge * lotSize;
    const ceSymbol = atmRow?.ce_symbol || `${primaryInst} ${atmStrike} CE`;
    const ceLtp = atmRow?.ce_ltp || 0;

    if (netDelta > 0) {
      return {
        isNeutral: false,
        bias: 'LONG',
        action: 'SELL',
        strike: atmStrike,
        optType: 'CE',
        symbol: ceSymbol,
        ltp: ceLtp,
        lots: lotsToHedge,
        qty: qtyToHedge,
        lotSize,
        atmDelta: atmCeDelta,
        deltaPerLot,
        instrument: primaryInst,
        explanation: `Portfolio has +${formatNumber(netDelta, 0)} Unit Delta long exposure. Using ${primaryInst} Lot Size = ${lotSize} (ATM ${atmStrike} CE Δ ≈ ${formatNumber(atmCeDelta, 2)} → ~${formatNumber(deltaPerLot, 1)} Δ/lot), consider SELLing ~${lotsToHedge} Lot(s) (${qtyToHedge} Qty) of ${primaryInst} ${atmStrike} CE or BUYing ATM PE.`
      };
    } else {
      return {
        isNeutral: false,
        bias: 'SHORT',
        action: 'BUY',
        strike: atmStrike,
        optType: 'CE',
        symbol: ceSymbol,
        ltp: ceLtp,
        lots: lotsToHedge,
        qty: qtyToHedge,
        lotSize,
        atmDelta: atmCeDelta,
        deltaPerLot,
        instrument: primaryInst,
        explanation: `Portfolio has ${formatNumber(netDelta, 0)} Unit Delta short exposure. Using ${primaryInst} Lot Size = ${lotSize} (ATM ${atmStrike} CE Δ ≈ ${formatNumber(atmCeDelta, 2)} → ~${formatNumber(deltaPerLot, 1)} Δ/lot), consider BUYing ~${lotsToHedge} Lot(s) (${qtyToHedge} Qty) of ${primaryInst} ${atmStrike} CE or SELLing ATM PE.`
      };
    }
  }, [aggregates.total.unitDelta, activeCalcInstrument, legsWithGreeks.length, niftySpot, sensexSpot, niftyOverview, sensexOverview, strikesCache]);

  return (
    <div className="greeks-view flex flex-col gap-3 p-3 bg-slate-950 text-slate-100 min-h-[calc(100vh-140px)] rounded-2xl border border-slate-800 shadow-2xl font-sans">
      
      {/* 1. HEADER & CONTROL BAR */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 bg-slate-900/95 border border-slate-800/90 px-4 py-2.5 rounded-xl shadow-md">
        <div className="flex items-center gap-3">
          <div className="p-1.5 bg-indigo-500/20 border border-indigo-500/40 rounded-lg">
            <Activity className="w-5 h-5 text-indigo-400 animate-pulse" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-black tracking-wider uppercase text-white">
                Portfolio Greeks & Hedge
              </h1>
              <span className={`px-2.5 py-0.5 text-[10px] font-black rounded-full border backdrop-blur-md transition-all duration-300 ${deltaTheme.statusClass}`}>
                {deltaTheme.statusText}
              </span>
              <span className={`px-2 py-0.5 text-[10px] font-bold rounded border ${
                isPaperMode
                  ? 'bg-amber-950/60 border-amber-600/40 text-amber-300'
                  : 'bg-emerald-950/60 border-emerald-600/40 text-emerald-300'
              }`}>
                {isPaperMode ? 'PAPER POSITIONS' : 'LIVE XTS FEED'}
              </span>
              <span className="px-2 py-0.5 text-[10px] font-bold rounded border bg-purple-950/70 border-purple-500/40 text-purple-300">
                MANUAL & STRADDLE ONLY
              </span>
            </div>
            <p className="text-[11px] text-slate-400 font-mono">
              Real-Time Delta & Vega Hedging Matrix • Manual & Straddle Positions Only (Strategies Excluded)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 bg-slate-950/80 border border-slate-800/80 px-3 py-1.5 rounded-xl font-mono text-xs">
          <div className="flex items-center gap-2 pr-3 border-r border-slate-800">
            <span className="text-[11px] font-bold text-slate-400">NIFTY 50:</span>
            <span className="text-white font-extrabold">{formatCurrency(niftySpot)}</span>
            <span className={`text-[10px] font-bold ${
              (niftyOverview?.spot_change || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}>
              {(niftyOverview?.spot_change || 0) >= 0 ? '+' : ''}
              {formatNumber(niftyOverview?.spot_change_pct || 0)}%
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold text-slate-400">SENSEX:</span>
            <span className="text-white font-extrabold">{formatCurrency(sensexSpot)}</span>
            <span className={`text-[10px] font-bold ${
              (sensexOverview?.spot_change || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}>
              {(sensexOverview?.spot_change || 0) >= 0 ? '+' : ''}
              {formatNumber(sensexOverview?.spot_change_pct || 0)}%
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center bg-slate-950 p-1 rounded-lg border border-slate-800 text-xs font-bold font-mono">
            {['ALL', 'NIFTY', 'SENSEX'].map((inst) => (
              <button
                key={inst}
                onClick={() => setSelectedInstrument(inst)}
                className={`px-3 py-1 rounded-md transition-all ${
                  selectedInstrument === inst
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/50'
                }`}
              >
                {inst}
              </button>
            ))}
          </div>

          <button
            onClick={() => setShowWhatIf(!showWhatIf)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-bold transition-all ${
              showWhatIf
                ? 'bg-amber-500/20 border-amber-500/60 text-amber-300'
                : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Scenario Stress Test</span>
          </button>

          {onRefreshPositions && (
            <button
              onClick={onRefreshPositions}
              title="Refresh Live Positions from Broker"
              className="p-1.5 bg-slate-800/80 hover:bg-slate-700 border border-slate-700 rounded-lg text-slate-300 hover:text-white transition-all"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 2. WHAT-IF SCENARIO STRESS TEST DRAWER */}
      {showWhatIf && (
        <div className="bg-slate-900/90 border border-amber-500/30 p-3 rounded-xl flex flex-wrap items-center justify-between gap-4 text-xs font-mono">
          <div className="flex items-center gap-2 text-amber-400 font-bold">
            <Sparkles className="w-4 h-4" />
            <span>WHAT-IF GREEKS STRESS TESTER:</span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-slate-300">Spot Shift:</span>
            <input
              type="range"
              min="-3"
              max="3"
              step="0.5"
              value={whatIfSpotShiftPct}
              onChange={(e) => setWhatIfSpotShiftPct(parseFloat(e.target.value))}
              className="w-32 accent-amber-500 cursor-pointer"
            />
            <span className={`font-bold w-14 ${
              whatIfSpotShiftPct > 0 ? 'text-emerald-400' : whatIfSpotShiftPct < 0 ? 'text-rose-400' : 'text-slate-300'
            }`}>
              {whatIfSpotShiftPct > 0 ? '+' : ''}{whatIfSpotShiftPct}%
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-slate-300">IV Shift:</span>
            <input
              type="range"
              min="-5"
              max="5"
              step="0.5"
              value={whatIfIvShiftPct}
              onChange={(e) => setWhatIfIvShiftPct(parseFloat(e.target.value))}
              className="w-32 accent-purple-500 cursor-pointer"
            />
            <span className={`font-bold w-14 ${
              whatIfIvShiftPct > 0 ? 'text-purple-400' : whatIfIvShiftPct < 0 ? 'text-rose-400' : 'text-slate-300'
            }`}>
              {whatIfIvShiftPct > 0 ? '+' : ''}{whatIfIvShiftPct}%
            </span>
          </div>

          {(whatIfSpotShiftPct !== 0 || whatIfIvShiftPct !== 0) && (
            <button
              onClick={() => {
                setWhatIfSpotShiftPct(0);
                setWhatIfIvShiftPct(0);
              }}
              className="flex items-center gap-1 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-amber-300 font-bold transition-all"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset to Live</span>
            </button>
          )}
        </div>
      )}

      {/* 3. EXECUTIVE GREEKS SUMMARY METRIC CARDS */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2.5 font-mono">
        {/* Card 1: Unit Delta with Dynamic Glass Capsule Theme (Blue: -150 to +150 | Orange: ±150 to ±300 | Red: > ±300) */}
        <div className={`p-3 rounded-xl flex flex-col justify-between border transition-all duration-300 ${deltaTheme.cardBg}`}>
          <div className="flex items-center justify-between text-[11px] font-bold">
            <span className="text-slate-300">PORTFOLIO UNIT DELTA</span>
            <span className={`px-2 py-0.5 rounded-full text-[9px] font-black border uppercase tracking-wider backdrop-blur-md transition-all duration-300 ${deltaTheme.capsuleBadge}`}>
              {deltaTheme.capsuleLabel}
            </span>
          </div>
          <div className="my-1.5 flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <div className={`text-2xl font-black font-mono tracking-tight transition-colors duration-300 ${deltaTheme.textColor}`}>
                {aggregates.total.unitDelta >= 0 ? '+' : ''}
                {formatNumber(aggregates.total.unitDelta, 1)}
              </div>
              <span className="text-[10px] text-slate-400 font-mono">Δ</span>
            </div>
            <span className="text-[10px] font-bold text-slate-300 bg-slate-800/80 px-1.5 py-0.5 rounded border border-slate-700">
              {activeCalcInstrument} ({activeLotSize}/L) ≈ {formatNumber(Math.abs(aggregates.total.unitDelta) / (activeLotSize * 0.5), 1)}L
            </span>
          </div>
          <div className="text-[10px] font-bold text-slate-300 truncate">
            {deltaTheme.subtext}
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 p-3 rounded-xl flex flex-col justify-between shadow-sm">
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-bold">
            <span>RUPEE CASH DELTA</span>
            <span className="text-[10px] text-slate-500">Δ × Qty × Spot</span>
          </div>
          <div className="my-1">
            <div className={`text-xl font-black ${
              aggregates.total.cashDelta >= 0 ? 'text-sky-400' : 'text-rose-400'
            }`}>
              {aggregates.total.cashDelta >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.total.cashDelta, 0)}
            </div>
          </div>
          <div className="text-[10px] text-slate-400">
            Eqv. underlying index cash value
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 p-3 rounded-xl flex flex-col justify-between shadow-sm">
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-bold">
            <span>NET VEGA RISK</span>
            <span className="text-[10px] text-purple-400 font-bold">₹ / 1% IV</span>
          </div>
          <div className="my-1">
            <div className={`text-xl font-black ${
              aggregates.total.vega >= 0 ? 'text-purple-400' : 'text-amber-400'
            }`}>
              {aggregates.total.vega >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.total.vega, 0)}
            </div>
          </div>
          <div className="text-[10px] text-slate-400">
            {aggregates.total.vega >= 0 ? 'Long Vol (Gains on IV Spike)' : 'Short Vol (Gains on IV Crush)'}
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 p-3 rounded-xl flex flex-col justify-between shadow-sm">
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-bold">
            <span>DAILY THETA DECAY</span>
            <span className="text-[10px] text-emerald-400 font-bold">₹ / Day</span>
          </div>
          <div className="my-1">
            <div className={`text-xl font-black ${
              aggregates.total.theta >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}>
              {aggregates.total.theta >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.total.theta, 0)}
            </div>
          </div>
          <div className="text-[10px] text-slate-400">
            {aggregates.total.theta >= 0 ? 'Time decay pocketed daily' : 'Time decay paid daily'}
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 p-3 rounded-xl flex flex-col justify-between shadow-sm">
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-bold">
            <span>PORTFOLIO GAMMA</span>
            <span className="text-[10px] text-slate-500">dΔ / dS</span>
          </div>
          <div className="my-1">
            <div className="text-xl font-black text-cyan-400">
              {formatNumber(aggregates.total.gamma, 3)}
            </div>
          </div>
          <div className="text-[10px] text-slate-400">
            Delta curvature sensitivity
          </div>
        </div>

        <div className="bg-slate-900/90 border border-slate-800 p-3 rounded-xl flex flex-col justify-between shadow-sm">
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-bold">
            <span>OPEN POSITIONS P&L</span>
            <span className="text-[10px] text-slate-500 font-mono">{legsWithGreeks.length} Legs</span>
          </div>
          <div className="my-1">
            <div className={`text-xl font-black ${
              aggregates.total.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}>
              {aggregates.total.pnl >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.total.pnl, 2)}
            </div>
          </div>
          <div className="text-[10px] text-slate-400 flex justify-between">
            <span>Gross MTM:</span>
            <span className={(mtm?.total_pnl || 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
              {(mtm?.total_pnl || 0) >= 0 ? '+' : ''}₹{formatCurrency(mtm?.total_pnl || 0)}
            </span>
          </div>
        </div>
      </div>

      {/* 3b. INSTRUMENT LOT-SIZE EXPOSURE SUMMARY (When SENSEX or NIFTY positions are open) */}
      {(aggregates.byInstrument.SENSEX.legsCount > 0 || aggregates.byInstrument.NIFTY.legsCount > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 font-mono text-xs">
          {['SENSEX', 'NIFTY']
            .filter((inst) => aggregates.byInstrument[inst].legsCount > 0)
            .map((inst) => {
              const b = aggregates.byInstrument[inst];
              const atmDeltaPerLot = (b.lotSize * 0.5);
              const eqvAtmLots = Math.abs(b.unitDelta) / atmDeltaPerLot;
              return (
                <div
                  key={inst}
                  className={`px-3.5 py-2 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${
                    inst === 'SENSEX'
                      ? 'bg-purple-950/30 border-purple-500/40 text-purple-100'
                      : 'bg-blue-950/30 border-blue-500/40 text-blue-100'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase ${
                      inst === 'SENSEX' ? 'bg-purple-600 text-white' : 'bg-blue-600 text-white'
                    }`}>
                      {inst}
                    </span>
                    <span className="text-[11px] font-bold text-slate-300">
                      Lot Size: <strong className="text-white">{b.lotSize}</strong>
                    </span>
                    <span className="text-[11px] text-slate-400">
                      • Net: <strong className="text-white">{b.netLots > 0 ? `+${b.netLots}` : b.netLots} Lots</strong> ({b.netQty > 0 ? `+${b.netQty}` : b.netQty} Qty)
                    </span>
                  </div>
                  <div className="flex items-center gap-3 text-[11px]">
                    <span className={b.unitDelta >= 0 ? 'text-sky-300 font-bold' : 'text-rose-300 font-bold'}>
                      {b.unitDelta >= 0 ? '+' : ''}{formatNumber(b.unitDelta, 1)} Δ (≈ {formatNumber(eqvAtmLots, 1)} ATM Lots)
                    </span>
                    <span className={b.pnl >= 0 ? 'text-emerald-400 font-extrabold' : 'text-rose-400 font-extrabold'}>
                      {b.pnl >= 0 ? '+' : '-'}₹{formatCurrency(b.pnl, 2)}
                    </span>
                  </div>
                </div>
              );
            })}
        </div>
      )}

      {/* 4. CALL vs PUT vs TOTAL AGGREGATE MATRIX */}
      <div className="bg-slate-900/95 border border-slate-800 rounded-xl overflow-hidden shadow-lg">
        <div className="px-4 py-2 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-indigo-400" />
            <h2 className="text-xs font-black uppercase tracking-wider text-slate-200">
              Greeks Breakdown by Option Class (Calls vs Puts vs Total)
            </h2>
          </div>
          <span className="text-[10px] text-slate-400 font-mono">
            Net Value • Theta • Vega • Gamma • Quantities • Unit Delta • Rupee Cash Delta
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono border-collapse">
            <thead>
              <tr className="bg-slate-950 text-slate-400 text-[11px] font-bold border-b border-slate-800">
                <th className="py-2.5 px-4">Class</th>
                <th className="py-2.5 px-3 text-right">Net Value</th>
                <th className="py-2.5 px-3 text-right">Theta (₹/Day)</th>
                <th className="py-2.5 px-3 text-right">Vega (₹/1% IV)</th>
                <th className="py-2.5 px-3 text-right">Gamma</th>
                <th className="py-2.5 px-3 text-right text-rose-400">Short Qty</th>
                <th className="py-2.5 px-3 text-right text-emerald-400">Long Qty</th>
                <th className="py-2.5 px-3 text-right">Total Net Qty</th>
                <th className="py-2.5 px-3 text-right text-sky-400">Unit Delta</th>
                <th className="py-2.5 px-3 text-right text-sky-300">Rupee Cash Delta</th>
                <th className="py-2.5 px-4 text-right">Live P&L</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              <tr className="hover:bg-slate-800/40 transition-colors">
                <td className="py-2 px-4 font-black text-indigo-400 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-indigo-500"></span>
                  <span>C (Calls)</span>
                </td>
                <td className={`py-2 px-3 text-right font-bold ${
                  aggregates.call.netValue >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {aggregates.call.netValue >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.call.netValue, 0)}
                </td>
                <td className={`py-2 px-3 text-right font-bold ${
                  aggregates.call.theta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {aggregates.call.theta >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.call.theta, 0)}
                </td>
                <td className={`py-2 px-3 text-right font-bold ${
                  aggregates.call.vega >= 0 ? 'text-purple-400' : 'text-amber-400'
                }`}>
                  {aggregates.call.vega >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.call.vega, 0)}
                </td>
                <td className="py-2 px-3 text-right text-cyan-400">
                  {formatNumber(aggregates.call.gamma, 3)}
                </td>
                <td className="py-2 px-3 text-right font-bold text-rose-400">
                  {aggregates.call.shortQty > 0 ? `-${formatNumber(aggregates.call.shortQty, 0)}` : '0'}
                  {aggregates.call.shortLots > 0 && (
                    <span className="text-[10px] text-slate-400 ml-1">(-{aggregates.call.shortLots}L)</span>
                  )}
                </td>
                <td className="py-2 px-3 text-right font-bold text-emerald-400">
                  {aggregates.call.longQty > 0 ? `+${formatNumber(aggregates.call.longQty, 0)}` : '0'}
                  {aggregates.call.longLots > 0 && (
                    <span className="text-[10px] text-slate-400 ml-1">(+{aggregates.call.longLots}L)</span>
                  )}
                </td>
                <td className="py-2 px-3 text-right font-extrabold text-white">
                  {aggregates.call.netQty > 0 ? `+${formatNumber(aggregates.call.netQty, 0)}` : formatNumber(aggregates.call.netQty, 0)}
                  {aggregates.call.netLots !== 0 && (
                    <span className="text-[10px] text-slate-400 ml-1">({aggregates.call.netLots > 0 ? `+${aggregates.call.netLots}` : aggregates.call.netLots}L)</span>
                  )}
                </td>
                <td className={`py-2 px-3 text-right font-black ${
                  aggregates.call.unitDelta >= 0 ? 'text-sky-400' : 'text-rose-400'
                }`}>
                  {aggregates.call.unitDelta >= 0 ? '+' : ''}{formatNumber(aggregates.call.unitDelta, 1)}
                </td>
                <td className={`py-2 px-3 text-right font-black ${
                  aggregates.call.cashDelta >= 0 ? 'text-sky-400' : 'text-rose-400'
                }`}>
                  {aggregates.call.cashDelta >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.call.cashDelta, 0)}
                </td>
                <td className={`py-2 px-4 text-right font-extrabold ${
                  aggregates.call.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {aggregates.call.pnl >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.call.pnl, 2)}
                </td>
              </tr>

              <tr className="hover:bg-slate-800/40 transition-colors">
                <td className="py-2 px-4 font-black text-amber-400 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                  <span>P (Puts)</span>
                </td>
                <td className={`py-2 px-3 text-right font-bold ${
                  aggregates.put.netValue >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {aggregates.put.netValue >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.put.netValue, 0)}
                </td>
                <td className={`py-2 px-3 text-right font-bold ${
                  aggregates.put.theta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {aggregates.put.theta >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.put.theta, 0)}
                </td>
                <td className={`py-2 px-3 text-right font-bold ${
                  aggregates.put.vega >= 0 ? 'text-purple-400' : 'text-amber-400'
                }`}>
                  {aggregates.put.vega >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.put.vega, 0)}
                </td>
                <td className="py-2 px-3 text-right text-cyan-400">
                  {formatNumber(aggregates.put.gamma, 3)}
                </td>
                <td className="py-2 px-3 text-right font-bold text-rose-400">
                  {aggregates.put.shortQty > 0 ? `-${formatNumber(aggregates.put.shortQty, 0)}` : '0'}
                  {aggregates.put.shortLots > 0 && (
                    <span className="text-[10px] text-slate-400 ml-1">(-{aggregates.put.shortLots}L)</span>
                  )}
                </td>
                <td className="py-2 px-3 text-right font-bold text-emerald-400">
                  {aggregates.put.longQty > 0 ? `+${formatNumber(aggregates.put.longQty, 0)}` : '0'}
                  {aggregates.put.longLots > 0 && (
                    <span className="text-[10px] text-slate-400 ml-1">(+{aggregates.put.longLots}L)</span>
                  )}
                </td>
                <td className="py-2 px-3 text-right font-extrabold text-white">
                  {aggregates.put.netQty > 0 ? `+${formatNumber(aggregates.put.netQty, 0)}` : formatNumber(aggregates.put.netQty, 0)}
                  {aggregates.put.netLots !== 0 && (
                    <span className="text-[10px] text-slate-400 ml-1">({aggregates.put.netLots > 0 ? `+${aggregates.put.netLots}` : aggregates.put.netLots}L)</span>
                  )}
                </td>
                <td className={`py-2 px-3 text-right font-black ${
                  aggregates.put.unitDelta >= 0 ? 'text-sky-400' : 'text-rose-400'
                }`}>
                  {aggregates.put.unitDelta >= 0 ? '+' : ''}{formatNumber(aggregates.put.unitDelta, 1)}
                </td>
                <td className={`py-2 px-3 text-right font-black ${
                  aggregates.put.cashDelta >= 0 ? 'text-sky-400' : 'text-rose-400'
                }`}>
                  {aggregates.put.cashDelta >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.put.cashDelta, 0)}
                </td>
                <td className={`py-2 px-4 text-right font-extrabold ${
                  aggregates.put.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {aggregates.put.pnl >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.put.pnl, 2)}
                </td>
              </tr>

              <tr className="bg-slate-950 font-black text-white border-t-2 border-slate-700">
                <td className="py-2.5 px-4 flex items-center gap-1.5 text-white">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-emerald-400/30"></span>
                  <span>T (Total Combined)</span>
                </td>
                <td className={`py-2.5 px-3 text-right ${
                  aggregates.total.netValue >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {aggregates.total.netValue >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.total.netValue, 0)}
                </td>
                <td className={`py-2.5 px-3 text-right ${
                  aggregates.total.theta >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {aggregates.total.theta >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.total.theta, 0)}
                </td>
                <td className={`py-2.5 px-3 text-right ${
                  aggregates.total.vega >= 0 ? 'text-purple-400' : 'text-amber-400'
                }`}>
                  {aggregates.total.vega >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.total.vega, 0)}
                </td>
                <td className="py-2.5 px-3 text-right text-cyan-400">
                  {formatNumber(aggregates.total.gamma, 3)}
                </td>
                <td className="py-2.5 px-3 text-right text-rose-400 font-black">
                  {aggregates.total.shortQty > 0 ? `-${formatNumber(aggregates.total.shortQty, 0)}` : '0'}
                  {aggregates.total.shortLots > 0 && (
                    <span className="text-[10px] text-slate-400 ml-1">(-{aggregates.total.shortLots}L)</span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-right text-emerald-400 font-black">
                  {aggregates.total.longQty > 0 ? `+${formatNumber(aggregates.total.longQty, 0)}` : '0'}
                  {aggregates.total.longLots > 0 && (
                    <span className="text-[10px] text-slate-400 ml-1">(+{aggregates.total.longLots}L)</span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-right text-white font-black">
                  {aggregates.total.netQty > 0 ? `+${formatNumber(aggregates.total.netQty, 0)}` : formatNumber(aggregates.total.netQty, 0)}
                  {aggregates.total.netLots !== 0 && (
                    <span className="text-[10px] text-slate-400 ml-1">({aggregates.total.netLots > 0 ? `+${aggregates.total.netLots}` : aggregates.total.netLots}L)</span>
                  )}
                </td>
                <td className={`py-2.5 px-3 text-right text-sm ${
                  aggregates.total.unitDelta >= 0 ? 'text-sky-400' : 'text-rose-400'
                }`}>
                  {aggregates.total.unitDelta >= 0 ? '+' : ''}{formatNumber(aggregates.total.unitDelta, 1)}
                </td>
                <td className={`py-2.5 px-3 text-right text-sm ${
                  aggregates.total.cashDelta >= 0 ? 'text-sky-400' : 'text-rose-400'
                }`}>
                  {aggregates.total.cashDelta >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.total.cashDelta, 0)}
                </td>
                <td className={`py-2.5 px-4 text-right text-sm ${
                  aggregates.total.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}>
                  {aggregates.total.pnl >= 0 ? '+' : '-'}₹{formatCurrency(aggregates.total.pnl, 2)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 5. DELTA-NEUTRAL HEDGE ADVISOR */}
      <div className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
        hedgeRecommendation.isNeutral
          ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
          : 'bg-indigo-950/40 border-indigo-500/40 text-indigo-200'
      }`}>
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5">
            {hedgeRecommendation.isNeutral ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-400" />
            ) : (
              <Zap className="w-5 h-5 text-indigo-400 animate-bounce" />
            )}
          </div>
          <div>
            <div className="font-extrabold text-sm flex items-center gap-2 flex-wrap">
              <span>{hedgeRecommendation.isNeutral ? 'Portfolio is Delta-Neutral' : 'Delta-Neutral Re-Hedge Advisor'}</span>
              <span className={`px-2 py-0.5 text-[10px] rounded font-mono font-bold ${
                hedgeRecommendation.instrument === 'SENSEX'
                  ? 'bg-purple-500/30 text-purple-200 border border-purple-400/40'
                  : 'bg-blue-500/30 text-blue-200 border border-blue-400/40'
              }`}>
                {hedgeRecommendation.instrument} • Lot Size: {hedgeRecommendation.lotSize}
              </span>
              {!hedgeRecommendation.isNeutral && (
                <span className="px-2 py-0.5 text-[10px] bg-indigo-500/30 text-indigo-300 rounded font-mono font-bold">
                  Recommended Action
                </span>
              )}
            </div>
            <p className="text-slate-300 text-xs mt-0.5 leading-relaxed">
              {hedgeRecommendation.explanation || hedgeRecommendation.message}
            </p>
          </div>
        </div>

        {!hedgeRecommendation.isNeutral && (
          <div className="flex items-center gap-2 font-mono shrink-0">
            <div className="px-3 py-1.5 bg-slate-900 border border-indigo-500/40 rounded-lg text-center">
              <span className="text-[10px] text-slate-400 block">Suggested Leg:</span>
              <span className="font-bold text-indigo-300">
                {hedgeRecommendation.action} {hedgeRecommendation.instrument} {hedgeRecommendation.strike} {hedgeRecommendation.optType}
              </span>
            </div>
            <div className="px-3 py-1.5 bg-slate-900 border border-indigo-500/40 rounded-lg text-center">
              <span className="text-[10px] text-slate-400 block">Quantity (Lot: {hedgeRecommendation.lotSize}):</span>
              <span className="font-bold text-white">
                {hedgeRecommendation.lots} Lots ({hedgeRecommendation.qty} Qty)
              </span>
              <span className="text-[9px] text-slate-400 block">
                ~{formatNumber(hedgeRecommendation.deltaPerLot, 1)} Δ/lot
              </span>
            </div>
            {onExecuteHedge && (
              <button
                type="button"
                onClick={() => onExecuteHedge(hedgeRecommendation)}
                className="px-3.5 py-2.5 bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white font-black text-xs rounded-lg transition-all shadow-lg shadow-indigo-600/30 flex items-center gap-1.5 border border-indigo-400/50 cursor-pointer"
              >
                <span>⚡ Re-Hedge</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* 6. DETAILED OPEN POSITIONS GREEKS GRID */}
      <div className="bg-slate-900/95 border border-slate-800 rounded-xl overflow-hidden shadow-lg flex-1">
        <div className="px-4 py-2.5 border-b border-slate-800 bg-slate-950/60 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-indigo-400" />
            <h2 className="text-xs font-black uppercase tracking-wider text-slate-200">
              Open Option Positions — Greek Values & Live Exposures (Manual & Straddle)
            </h2>
          </div>
          <span className="text-[11px] text-slate-400 font-mono">
            {legsWithGreeks.length} Active Manual/Straddle Positions • Real-time Greeks Calibrated to Market LTP
          </span>
        </div>

        {legsWithGreeks.length === 0 ? (
          <div className="py-16 text-center text-slate-400 font-mono text-xs">
            <AlertTriangle className="w-8 h-8 text-slate-600 mx-auto mb-2" />
            <p className="font-bold text-slate-300">No Open Manual or Straddle Positions Found for {selectedInstrument}</p>
            <p className="text-[11px] text-slate-500 mt-1">
              Open a position via Straddle / Strangle or Manual trading to monitor live Delta & Vega.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
            <table className="w-full text-left text-xs font-mono border-collapse">
              <thead className="sticky top-0 bg-slate-950/95 backdrop-blur-xs z-10 text-slate-400 text-[11px] font-bold border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3">Symbol</th>
                  <th className="py-2.5 px-2 text-center">Strike</th>
                  <th className="py-2.5 px-2 text-center">CP</th>
                  <th className="py-2.5 px-2 text-center">DTE</th>
                  <th className="py-2.5 px-3 text-right">Unit Qty</th>
                  <th className="py-2.5 px-3 text-right">Traded</th>
                  <th className="py-2.5 px-3 text-right">Live LTP</th>
                  <th className="py-2.5 px-2 text-right">IV (%)</th>
                  <th className="py-2.5 px-2 text-right text-sky-400">Delta</th>
                  <th className="py-2.5 px-3 text-right text-sky-300">Unit Delta (D.Val)</th>
                  <th className="py-2.5 px-3 text-right text-sky-200">Rupee Cash Delta</th>
                  <th className="py-2.5 px-2 text-right text-emerald-400">Theta</th>
                  <th className="py-2.5 px-3 text-right text-emerald-300">T.Val (₹/Day)</th>
                  <th className="py-2.5 px-2 text-right text-purple-400">Vega</th>
                  <th className="py-2.5 px-3 text-right text-purple-300">V.Val (₹/1% IV)</th>
                  <th className="py-2.5 px-2 text-right text-cyan-400">Gamma</th>
                  <th className="py-2.5 px-3 text-right">Live P&L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {legsWithGreeks.map((leg, idx) => {
                  const displaySymbol = String(leg.symbol || '').replace(/^(NSE:|BSE:)/, '');
                  return (
                    <tr
                      key={leg.id || idx}
                      className="hover:bg-slate-800/50 transition-colors"
                    >
                      <td className="py-2 px-3 font-bold text-white">
                        <div className="flex items-center gap-1.5">
                          <span className={`px-1.5 py-0.2 rounded text-[10px] font-black ${
                            leg.instrument === 'SENSEX' ? 'bg-purple-900/60 text-purple-300' : 'bg-blue-900/60 text-blue-300'
                          }`}>
                            {leg.instrument}
                          </span>
                          <span className="truncate max-w-[140px]" title={leg.symbol}>
                            {displaySymbol}
                          </span>
                        </div>
                      </td>

                      <td className="py-2 px-2 text-center font-bold text-slate-200">
                        {leg.strike}
                      </td>

                      <td className="py-2 px-2 text-center">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-black ${
                          leg.optType === 'CE' ? 'bg-indigo-900/60 text-indigo-300' : 'bg-amber-900/60 text-amber-300'
                        }`}>
                          {leg.optType}
                        </span>
                      </td>

                      <td className="py-2 px-2 text-center text-slate-400 text-[11px]">
                        {leg.dte}d
                      </td>

                      <td className={`py-2 px-3 text-right font-black ${
                        leg.signedQty < 0 ? 'text-rose-400' : 'text-emerald-400'
                      }`}>
                        <div>{leg.signedQty > 0 ? `+${leg.signedQty}` : leg.signedQty}</div>
                        <div className="text-[9px] font-semibold text-slate-400">
                          {leg.signedLots > 0 ? `+${leg.signedLots}` : leg.signedLots}L × {leg.lotSize}
                        </div>
                      </td>

                      <td className="py-2 px-3 text-right text-slate-300">
                        ₹{formatCurrency(leg.avgPrice)}
                      </td>

                      <td className="py-2 px-3 text-right font-bold text-white">
                        ₹{formatCurrency(leg.ltp)}
                      </td>

                      <td className="py-2 px-2 text-right text-purple-300 font-bold">
                        {formatNumber(leg.iv, 1)}%
                      </td>

                      <td className={`py-2 px-2 text-right font-medium ${
                        leg.unitPerShareDelta >= 0 ? 'text-sky-300' : 'text-rose-300'
                      }`}>
                        {formatNumber(leg.unitPerShareDelta, 3)}
                      </td>

                      <td className={`py-2 px-3 text-right font-bold ${
                        leg.unitDelta >= 0 ? 'text-sky-400' : 'text-rose-400'
                      }`}>
                        {leg.unitDelta >= 0 ? '+' : ''}{formatNumber(leg.unitDelta, 1)}
                      </td>

                      <td className={`py-2 px-3 text-right font-bold ${
                        leg.cashDelta >= 0 ? 'text-sky-400' : 'text-rose-400'
                      }`}>
                        {leg.cashDelta >= 0 ? '+' : '-'}₹{formatCurrency(leg.cashDelta, 0)}
                      </td>

                      <td className="py-2 px-2 text-right text-slate-400 text-[11px]">
                        {formatNumber(leg.unitPerShareTheta, 2)}
                      </td>

                      <td className={`py-2 px-3 text-right font-bold ${
                        leg.thetaVal >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}>
                        {leg.thetaVal >= 0 ? '+' : '-'}₹{formatCurrency(leg.thetaVal, 0)}
                      </td>

                      <td className="py-2 px-2 text-right text-slate-400 text-[11px]">
                        {formatNumber(leg.unitPerShareVega, 2)}
                      </td>

                      <td className={`py-2 px-3 text-right font-bold ${
                        leg.vegaVal >= 0 ? 'text-purple-400' : 'text-amber-400'
                      }`}>
                        {leg.vegaVal >= 0 ? '+' : '-'}₹{formatCurrency(leg.vegaVal, 0)}
                      </td>

                      <td className="py-2 px-2 text-right text-cyan-300 text-[11px]">
                        {formatNumber(leg.unitPerShareGamma, 4)}
                      </td>

                      <td className={`py-2 px-3 text-right font-black ${
                        leg.livePnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                      }`}>
                        {leg.livePnl >= 0 ? '+' : '-'}₹{formatCurrency(leg.livePnl, 2)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 7. FOOTER LEGEND */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-900/60 border border-slate-800/60 rounded-xl text-[10px] text-slate-400 font-mono">
        <div className="flex items-center gap-4 flex-wrap">
          <span><strong className="text-emerald-300">Net Value:</strong> LTP × Open Qty (+Short / -Long)</span>
          <span><strong className="text-sky-300">Unit Delta (D.Val):</strong> Δ × Net Qty</span>
          <span><strong className="text-sky-300">Rupee Cash Delta:</strong> Δ × Net Qty × Spot</span>
          <span><strong className="text-purple-300">Vega Value (V.Val):</strong> Vega × Net Qty (₹ / 1% IV)</span>
          <span><strong className="text-emerald-300">Theta Value (T.Val):</strong> Theta × Net Qty (₹ / Day)</span>
        </div>
        <div className="text-slate-500">
          Black-Scholes-Merton • Standardized Risk Engine
        </div>
      </div>

    </div>
  );
}
