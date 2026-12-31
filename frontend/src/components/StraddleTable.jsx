import React, { useMemo, useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Shield, Target, ShieldAlert, X, Zap } from 'lucide-react';
import { resolveExpiryDate, calculateOptionDelta } from '../utils/greeksHelper';

const parseTradeTimestamp = (row) => {
  const timeStr = String(row?.time || '').trim();
  const dateStr = String(row?.date || '').trim();
  if (!timeStr && !dateStr) return 0;

  // Handle DD-MM-YYYY HH:MM:SS or DD/MM/YYYY HH:MM:SS (XTS format)
  const dmyMatch = timeStr.match(/^(\d{2})[-/](\d{2})[-/](\d{4})[T\s](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/);
  if (dmyMatch) {
    const [, dd, mm, yyyy, hh, mi, ss, ms = '0'] = dmyMatch;
    return Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss), Number(ms.padEnd(3, '0').slice(0, 3)));
  }

  // Handle ISO or YYYY-MM-DD HH:MM:SS
  const combined = dateStr && !timeStr.includes(dateStr) ? `${dateStr}T${timeStr}` : timeStr;
  const parsed = Date.parse(combined.includes(' ') && !combined.includes('T') ? combined.replace(' ', 'T') : combined);
  if (!Number.isNaN(parsed)) return parsed;

  // Handle bare HH:MM:SS(.mmm)
  const hmsMatch = timeStr.match(/(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d+))?/);
  if (hmsMatch) {
    const [, hh, mi, ss, ms = '0'] = hmsMatch;
    return Number(hh) * 3600000 + Number(mi) * 60000 + Number(ss) * 1000 + Number(ms.padEnd(3, '0').slice(0, 3));
  }
  return 0;
};

// Reconstruct exact FIFO open-lot weighted average fill price from executed Trade Book fills
const computeExactLegEntry = (pos, tradeRows, instrument) => {
  const fallbackPrice = Number(pos?.avg_price || 0);
  const absPosQty = Math.abs(Number(pos?.qty || 0));
  const targetSide = pos?.action === 'BUY' || Number(pos?.qty || 0) > 0 ? 'BUY' : 'SELL';

  if (!pos || absPosQty <= 0 || !Array.isArray(tradeRows) || tradeRows.length === 0) {
    return { price: fallbackPrice, source: 'position_avg', fillsCount: 0, side: targetSide, entryTime: '' };
  }

  const posSym = String(pos.symbol || '').trim().toUpperCase();
  const posStrike = Number(pos.strike || 0);
  const posOpt = String(pos.option_type || (posSym.includes('CE') ? 'CE' : posSym.includes('PE') ? 'PE' : '')).toUpperCase();
  const posInst = String(pos.instrument || instrument || '').toUpperCase();

  // Prefer exact symbol match; otherwise match instrument + strike + option_type
  const matched = tradeRows.filter((t) => {
    const qty = Number(t?.filled_qty || 0);
    const px = Number(t?.trade_price || 0);
    const side = String(t?.side || '').toUpperCase();
    if (qty <= 0 || px <= 0 || (side !== 'BUY' && side !== 'SELL')) return false;
    const tSym = String(t?.symbol || '').trim().toUpperCase();
    if (posSym && tSym && tSym === posSym) return true;
    const tInst = String(t?.instrument || '').toUpperCase();
    const tStrike = Number(t?.strike || 0);
    const tOpt = String(t?.option_type || '').toUpperCase();
    return Boolean(posStrike && posOpt && tInst === posInst && tStrike === posStrike && tOpt === posOpt);
  });

  if (matched.length === 0) {
    return { price: fallbackPrice, source: 'position_avg', fillsCount: 0, side: targetSide, entryTime: '' };
  }

  // Sort chronologically (oldest first) with stable tie-break by numeric trade_id
  const sorted = [...matched].sort((a, b) => {
    const ta = parseTradeTimestamp(a);
    const tb = parseTradeTimestamp(b);
    if (ta !== tb) return ta - tb;
    const na = Number(a?.trade_id);
    const nb = Number(b?.trade_id);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    return String(a?.trade_id || '').localeCompare(String(b?.trade_id || ''));
  });

  // FIFO inventory matching so closed-and-reentered trades drop completely
  const openLots = [];
  for (const t of sorted) {
    let qty = Math.abs(Number(t.filled_qty || 0));
    const px = Number(t.trade_price || 0);
    const side = String(t.side || '').toUpperCase();
    const time = String(t.time || '');

    if (openLots.length === 0 || openLots[0].side === side) {
      openLots.push({ qty, price: px, side, time });
      continue;
    }

    while (qty > 0 && openLots.length > 0) {
      const head = openLots[0];
      if (head.qty <= qty) {
        qty -= head.qty;
        openLots.shift();
      } else {
        head.qty -= qty;
        qty = 0;
      }
    }
    if (qty > 0) {
      openLots.push({ qty, price: px, side, time });
    }
  }

  const totalOpenQty = openLots.reduce((acc, l) => acc + l.qty, 0);
  if (openLots.length > 0 && openLots[0].side === targetSide && totalOpenQty === absPosQty) {
    const weightedValue = openLots.reduce((acc, l) => acc + l.qty * l.price, 0);
    return {
      price: weightedValue / totalOpenQty,
      source: 'trade_book',
      fillsCount: openLots.length,
      side: targetSide,
      entryTime: openLots[openLots.length - 1]?.time || ''
    };
  }

  // Fallback for overnight carried positions or incomplete trade book sync
  return { price: fallbackPrice, source: 'position_avg', fillsCount: 0, side: targetSide, entryTime: '' };
};

export default function StraddleTable({
  strikes,
  atmStrike,
  anchorAtm = 0,
  spotLtp,
  expiry,
  strikeRange = 5,
  onSingleOrder,
  onStraddleOrder,
  universalLots,
  activeInstrument,
  useHedge,
  hedgeDistance = 20,
  positions = [],
  isPaperMode = true,
  straddleRules = [],
  onAddStraddleRule,
  onDeleteStraddleRule,
  onBookStraddleNow,
  apiBase = ''
}) {
  const isSensex = activeInstrument === 'SENSEX';
  const lotSize = isSensex ? 20 : 65;
  const step = isSensex ? 100 : 50;
  const orderQty = universalLots * lotSize;

  // Active open positions for this instrument (ignoring 0 quantity closed legs)
  const openPositions = useMemo(() => {
    if (!Array.isArray(positions)) return [];
    return positions.filter((p) => {
      if (!p || !p.qty || p.qty === 0) return false;
      if (p.instrument && p.instrument.toUpperCase() !== activeInstrument.toUpperCase()) {
        return false;
      }
      return true;
    });
  }, [positions, activeInstrument]);

  // Helper to find open position for a strike and option type (CE or PE)
  const getStrikePosition = (strike, optType, symbol) => {
    return openPositions.find((p) => {
      if (p.strike && Number(p.strike) === Number(strike)) {
        const pType = (p.option_type || (p.symbol && p.symbol.includes('CE') ? 'CE' : 'PE')).toUpperCase();
        if (pType === optType.toUpperCase()) return true;
      }
      if (symbol && (p.symbol === symbol || p.id === symbol)) {
        return true;
      }
      const sym = (p.symbol || '').toUpperCase();
      return sym.includes(String(strike)) && sym.includes(optType.toUpperCase());
    });
  };

  const rulesByStrike = useMemo(() => {
    const map = {};
    if (isPaperMode || !Array.isArray(straddleRules)) return map;
    for (const r of straddleRules) {
      if ((r.instrument || '').toUpperCase() !== activeInstrument.toUpperCase()) continue;
      const stk = Number(r.strike);
      if (!map[stk]) map[stk] = [];
      map[stk].push(r);
    }
    return map;
  }, [straddleRules, activeInstrument, isPaperMode]);

  // Signature of active open straddles so Trade Book only fetches when needed & refreshes on entry/exit/scale
  const activeStraddleEntries = useMemo(() => {
    const pairs = [];
    const seen = new Set();
    for (const p of openPositions) {
      const strike = Number(p.strike || 0);
      if (!strike || seen.has(strike)) continue;
      const ceP = getStrikePosition(strike, 'CE');
      const peP = getStrikePosition(strike, 'PE');
      if (!ceP || !peP) continue;
      const ceSide = ceP.action === 'BUY' || Number(ceP.qty || 0) > 0 ? 'BUY' : 'SELL';
      const peSide = peP.action === 'BUY' || Number(peP.qty || 0) > 0 ? 'BUY' : 'SELL';
      if (ceSide !== peSide) continue;
      seen.add(strike);
      pairs.push({ strike, ceP, peP, side: ceSide });
    }
    return pairs;
  }, [openPositions]);

  const activeStraddlesSig = useMemo(() => {
    if (activeStraddleEntries.length === 0) return '';
    return activeStraddleEntries
      .map((e) => `${e.strike}:${e.side}:${e.ceP.qty}:${e.peP.qty}`)
      .sort()
      .join('|');
  }, [activeStraddleEntries]);

  const [tradeBook, setTradeBook] = useState([]);
  const lastFetchedSigRef = useRef('');

  useEffect(() => {
    if (!activeStraddlesSig) {
      lastFetchedSigRef.current = '';
      return;
    }
    let cancelled = false;
    const sigChanged = lastFetchedSigRef.current !== activeStraddlesSig;
    lastFetchedSigRef.current = activeStraddlesSig;

    const loadTrades = async (force = false) => {
      try {
        const res = await fetch(`${apiBase}/api/trade-book?is_paper=${isPaperMode}&force=${force}&scope=today`);
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data)) {
          setTradeBook(data);
        }
      } catch (err) {
        console.error('[StraddleTable] Trade book fetch failed:', err);
      }
    };

    // Force fresh fetch once when straddle positions change; gentle cached poll otherwise
    loadTrades(sigChanged);
    const intervalId = setInterval(() => loadTrades(false), 5000);
    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, [apiBase, isPaperMode, activeStraddlesSig]);

  const straddleEntryByStrike = useMemo(() => {
    const map = {};
    for (const pair of activeStraddleEntries) {
      const ceEntry = computeExactLegEntry(pair.ceP, tradeBook, activeInstrument);
      const peEntry = computeExactLegEntry(pair.peP, tradeBook, activeInstrument);
      const entryPrice = (ceEntry.price || 0) + (peEntry.price || 0);
      if (entryPrice <= 0) continue;
      map[pair.strike] = {
        side: pair.side,
        entryPrice,
        ceEntry,
        peEntry,
        isExactTradeBook: ceEntry.source === 'trade_book' && peEntry.source === 'trade_book'
      };
    }
    return map;
  }, [activeStraddleEntries, tradeBook, activeInstrument]);

  // Filter out transient mismatched strikes and enforce selected ATM +- strikeRange (always keeping active straddle/rule rows visible)
  const instStrikes = Array.isArray(strikes)
    ? strikes.filter((row) => (isSensex ? row.strike > 50000 : row.strike < 50000))
    : [];
  const effectiveAtm =
    atmStrike ||
    instStrikes.find((row) => row.is_atm)?.strike ||
    instStrikes[Math.floor(instStrikes.length / 2)]?.strike ||
    0;
  const windowCenterAtm = anchorAtm || effectiveAtm;
  const displayStrikes =
    windowCenterAtm > 0 && strikeRange > 0
      ? instStrikes.filter((row) => {
          if (Math.abs(row.strike - windowCenterAtm) <= strikeRange * step) return true;
          const ceP = getStrikePosition(row.strike, 'CE', row.ce_symbol);
          const peP = getStrikePosition(row.strike, 'PE', row.pe_symbol);
          return Boolean((ceP && peP) || (rulesByStrike[row.strike]?.length > 0));
        })
      : instStrikes;

  const isLoading = displayStrikes.length === 0;

  // Popover state for inline Straddle Book / Combined Target & SL
  const [manageRowStrike, setManageRowStrike] = useState(null);
  const [popoverPos, setPopoverPos] = useState({ top: 0, left: 0, openUp: false });
  const [bookLotsInput, setBookLotsInput] = useState(1);
  const [targetRateInput, setTargetRateInput] = useState('');
  const [slRateInput, setSlRateInput] = useState('');
  const [bookHedgesChecked, setBookHedgesChecked] = useState(true);
  const [popoverError, setPopoverError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const triggerBtnRefs = useRef({});
  const popoverRef = useRef(null);

  const findMatchingHedges = (strike) => {
    const expCe = strike + hedgeDistance * step;
    const expPe = strike - hedgeDistance * step;
    const longCes = [];
    const longPes = [];
    for (const p of openPositions) {
      const isLong = p.action === 'BUY' || p.qty > 0;
      if (!isLong) continue;
      const pType = (p.option_type || (p.symbol?.includes('CE') ? 'CE' : 'PE')).toUpperCase();
      const pStrike = Number(p.strike || 0);
      if (!pStrike) continue;
      if (pType === 'CE' && pStrike > strike) longCes.push(p);
      else if (pType === 'PE' && pStrike < strike) longPes.push(p);
    }
    const pickNearest = (list, expStk) => {
      if (!list.length) return null;
      return (
        list.find((p) => Number(p.strike) === expStk) ||
        [...list].sort((a, b) => Math.abs(Number(a.strike) - expStk) - Math.abs(Number(b.strike) - expStk))[0]
      );
    };
    return {
      ceHedge: pickNearest(longCes, expCe),
      peHedge: pickNearest(longPes, expPe)
    };
  };

  const openManagePopover = (row, pairedLots) => {
    if (manageRowStrike === row.strike) {
      setManageRowStrike(null);
      return;
    }
    const btn = triggerBtnRefs.current[row.strike];
    if (btn) {
      const rect = btn.getBoundingClientRect();
      const popWidth = 310;
      const popHeight = 360;
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < popHeight && rect.top > spaceBelow;
      const left = Math.max(10, Math.min(rect.right - popWidth, window.innerWidth - popWidth - 10));
      setPopoverPos({
        top: openUp ? rect.top - 6 : rect.bottom + 6,
        left,
        openUp
      });
    }
    const { ceHedge, peHedge } = findMatchingHedges(row.strike);
    const defaultLots = Math.max(1, Math.min(pairedLots, Math.ceil(pairedLots * 0.25)));
    setBookLotsInput(defaultLots);
    setTargetRateInput('');
    setSlRateInput('');
    setBookHedgesChecked(Boolean(useHedge || ceHedge || peHedge));
    setPopoverError('');
    setManageRowStrike(row.strike);
  };

  useEffect(() => {
    if (manageRowStrike === null) return;
    const handleOutside = (e) => {
      const activeBtn = triggerBtnRefs.current[manageRowStrike];
      if (popoverRef.current?.contains(e.target) || activeBtn?.contains(e.target)) return;
      setManageRowStrike(null);
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setManageRowStrike(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [manageRowStrike]);

  // Compute live Black-Scholes Delta for visible strikes without any extra network calls
  const deltaByStrike = useMemo(() => {
    const map = {};
    const effectiveSpot = Number(spotLtp) > 0 ? Number(spotLtp) : Number(effectiveAtm);
    if (!(effectiveSpot > 0) || displayStrikes.length === 0) return map;

    const sampleSymbol = displayStrikes[0]?.ce_symbol || displayStrikes[0]?.pe_symbol || '';
    const expDate = resolveExpiryDate(expiry, sampleSymbol, activeInstrument);
    const msRemaining = expDate.getTime() - Date.now();
    const timeToExpiryYears = Math.max(0.00005, msRemaining / (1000 * 60 * 60 * 24 * 365));

    for (const row of displayStrikes) {
      map[row.strike] = {
        ce: calculateOptionDelta(row.ce_ltp, effectiveSpot, row.strike, timeToExpiryYears, 'CE'),
        pe: calculateOptionDelta(row.pe_ltp, effectiveSpot, row.strike, timeToExpiryYears, 'PE')
      };
    }
    return map;
  }, [displayStrikes, spotLtp, effectiveAtm, expiry, activeInstrument]);

  // Track last seen prices per instrument+strike to blink green on tick UP and red on tick DOWN
  const prevTickMapRef = useRef({ instrument: activeInstrument, rows: {} });
  const tickBlinks = useMemo(() => {
    const store = prevTickMapRef.current;
    if (store.instrument !== activeInstrument) {
      store.instrument = activeInstrument;
      store.rows = {};
    }
    const now = Date.now();
    const out = {};
    for (const row of displayStrikes) {
      const prev = store.rows[row.strike];
      if (!prev) {
        store.rows[row.strike] = {
          ce: row.ce_ltp,
          pe: row.pe_ltp,
          st: row.straddle_ltp,
          ceDir: null,
          ceSeq: 0,
          ceAt: 0,
          peDir: null,
          peSeq: 0,
          peAt: 0,
          stDir: null,
          stSeq: 0,
          stAt: 0
        };
      } else {
        if (row.ce_ltp - prev.ce > 0.001) {
          prev.ceDir = 'up';
          prev.ceSeq += 1;
          prev.ceAt = now;
        } else if (row.ce_ltp - prev.ce < -0.001) {
          prev.ceDir = 'down';
          prev.ceSeq += 1;
          prev.ceAt = now;
        }
        prev.ce = row.ce_ltp;

        if (row.pe_ltp - prev.pe > 0.001) {
          prev.peDir = 'up';
          prev.peSeq += 1;
          prev.peAt = now;
        } else if (row.pe_ltp - prev.pe < -0.001) {
          prev.peDir = 'down';
          prev.peSeq += 1;
          prev.peAt = now;
        }
        prev.pe = row.pe_ltp;

        if (row.straddle_ltp - prev.st > 0.001) {
          prev.stDir = 'up';
          prev.stSeq += 1;
          prev.stAt = now;
        } else if (row.straddle_ltp - prev.st < -0.001) {
          prev.stDir = 'down';
          prev.stSeq += 1;
          prev.stAt = now;
        }
        prev.st = row.straddle_ltp;
      }
      const cur = store.rows[row.strike];
      out[row.strike] = {
        ceDir: now - cur.ceAt < 650 ? cur.ceDir : null,
        ceSeq: cur.ceSeq,
        peDir: now - cur.peAt < 650 ? cur.peDir : null,
        peSeq: cur.peSeq,
        stDir: now - cur.stAt < 650 ? cur.stDir : null,
        stSeq: cur.stSeq
      };
    }
    return out;
  }, [displayStrikes, activeInstrument]);

  // Track exact Straddle LTP vs VWAP (ATP) state per instrument+strike
  // Triggers a one-shot brief glow only on a fresh cross from LTP >= VWAP -> LTP < VWAP
  const prevVwapMapRef = useRef({ instrument: activeInstrument, rows: {} });
  const vwapStatusByStrike = useMemo(() => {
    const store = prevVwapMapRef.current;
    if (store.instrument !== activeInstrument) {
      store.instrument = activeInstrument;
      store.rows = {};
    }
    const out = {};
    for (const row of displayStrikes) {
      const ceAtp = Number(row.ce_atp || 0);
      const peAtp = Number(row.pe_atp || 0);
      const computedVwap = ceAtp > 0 && peAtp > 0 ? ceAtp + peAtp : 0;
      const vwap = Number(row.straddle_vwap || 0) > 0 ? Number(row.straddle_vwap) : computedVwap;
      const hasVwap = vwap > 0;
      const straddleLtp = Number(row.straddle_ltp || 0);
      const ltpPaise = Math.round(straddleLtp * 100);
      const vwapPaise = Math.round(vwap * 100);
      const isBelowVwap = hasVwap && ltpPaise < vwapPaise;
      const isAboveVwap = hasVwap && ltpPaise > vwapPaise;

      const prev = store.rows[row.strike];
      if (!prev) {
        store.rows[row.strike] = {
          hasVwap,
          isBelow: isBelowVwap,
          crossSeq: 0
        };
      } else {
        if (prev.hasVwap && !prev.isBelow && isBelowVwap) {
          prev.crossSeq += 1;
        }
        prev.hasVwap = hasVwap;
        prev.isBelow = isBelowVwap;
      }

      const cur = store.rows[row.strike];
      out[row.strike] = {
        ceAtp,
        peAtp,
        vwap,
        hasVwap,
        straddleLtp,
        diffPts: hasVwap ? straddleLtp - vwap : 0,
        diffPct: hasVwap ? ((straddleLtp - vwap) / vwap) * 100 : 0,
        isBelowVwap,
        isAboveVwap,
        crossSeq: cur.crossSeq
      };
    }
    return out;
  }, [displayStrikes, activeInstrument]);

  // Active open positions helper moved above displayStrikes so out-of-range active straddles stay visible

  return (
    <div className="mx-4 mb-20 overflow-x-auto rounded-xl glass-panel border border-slate-200/80 shadow-md transition-all">
      <table className="w-full text-center border-collapse">
        {/* Table Header: 2-Tier Professional Institutional Layout */}
        <thead className="bg-slate-100/95 shadow-xs">
          {/* Tier 1: Primary Group Headers */}
          <tr className="border-b border-slate-300 text-xs font-black uppercase tracking-wider">
            <th colSpan={3} className="py-2 px-3 bg-blue-100/90 text-blue-900 border-r border-slate-300">
              CALL OPTIONS (CE)
            </th>
            <th className="py-2 px-4 bg-slate-200 text-slate-900 border-r border-slate-300 font-extrabold">
              STRIKE
            </th>
            <th colSpan={3} className="py-2 px-3 bg-rose-100/90 text-rose-900 border-r border-slate-300">
              PUT OPTIONS (PE)
            </th>
            <th colSpan={5} className="py-2 px-3 bg-indigo-100/90 text-indigo-900">
              STRADDLE (CE + PE)
            </th>
          </tr>

          {/* Tier 2: Specific Column Names */}
          <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600 tracking-wider uppercase">
            {/* Call Side */}
            <th className="py-2 px-2 text-blue-700 font-semibold bg-blue-50/60 border-r border-blue-100">Delta</th>
            <th className="py-2 px-3 text-blue-900 font-bold bg-blue-50/80 border-r border-blue-100">CE LTP</th>
            <th className="py-2 px-2 bg-blue-50/80 border-r border-slate-300">Buy / Sell</th>

            {/* Strike */}
            <th className="py-2 px-4 text-slate-800 font-extrabold bg-slate-100 border-r border-slate-300 min-w-[130px] whitespace-nowrap">Strike</th>

            {/* Put Side */}
            <th className="py-2 px-2 bg-rose-50/80 border-r border-rose-100">Buy / Sell</th>
            <th className="py-2 px-3 text-rose-900 font-bold bg-rose-50/80 border-r border-rose-100">PE LTP</th>
            <th className="py-2 px-2 text-rose-700 font-semibold bg-rose-50/60 border-r border-slate-300">Delta</th>

            {/* Straddle Side */}
            <th className="py-2 px-3 text-indigo-900 font-bold bg-indigo-50/70">Straddle LTP</th>
            <th className="py-2 px-3 text-indigo-900 font-bold bg-indigo-50/80 border-r border-indigo-100 whitespace-nowrap" title="Exact Straddle Entry fill matched from XTS Trade Book (FIFO) + live Pts P&L">
              Entry
            </th>
            <th className="py-2 px-3 text-indigo-800 font-bold bg-indigo-50/70 border-r border-indigo-100 whitespace-nowrap" title="Straddle VWAP / ATP (CE ATP + PE ATP). Green when LTP < VWAP, Red when LTP > VWAP.">
              VWAP (ATP)
            </th>
            <th className="py-2 px-3 text-slate-700 font-bold bg-indigo-50/70 border-r border-indigo-100 whitespace-nowrap">Decay (%)</th>
            <th className="py-2 px-3 text-slate-700 font-bold bg-indigo-50/90">1-Click Straddle</th>
          </tr>
        </thead>

        {/* Table Body */}
        <tbody className="divide-y divide-slate-100 text-xs">
          {isLoading ? (
            // Skeleton loader to maintain table height smoothly with no layout shifts
            Array.from({ length: 11 }).map((_, idx) => (
              <tr key={`skeleton-${idx}`} className="animate-pulse bg-slate-50/50">
                <td className="py-2.5 px-2 bg-blue-50/30 border-r border-blue-100"><div className="h-4 bg-blue-200/60 rounded mx-auto w-10" /></td>
                <td className="py-2.5 px-3 bg-blue-50/40 border-r border-blue-100"><div className="h-4 bg-blue-200/70 rounded mx-auto w-14" /></td>
                <td className="py-2 px-2 border-r border-slate-300 bg-blue-50/30"><div className="h-5 bg-slate-200 rounded mx-auto w-14" /></td>
                <td className="py-2.5 px-4 bg-slate-100/60 border-r border-slate-300"><div className="h-5 bg-slate-300/80 rounded mx-auto w-16" /></td>
                <td className="py-2 px-2 border-r border-rose-100 bg-rose-50/30"><div className="h-5 bg-slate-200 rounded mx-auto w-14" /></td>
                <td className="py-2.5 px-3 bg-rose-50/40 border-r border-rose-100"><div className="h-4 bg-rose-200/70 rounded mx-auto w-14" /></td>
                <td className="py-2.5 px-2 bg-rose-50/30 border-r border-slate-300"><div className="h-4 bg-rose-200/60 rounded mx-auto w-10" /></td>
                <td className="py-2.5 px-3 bg-indigo-50/30"><div className="h-4 bg-indigo-200/70 rounded mx-auto w-16" /></td>
                <td className="py-2.5 px-3 border-r border-indigo-100 bg-indigo-50/30"><div className="h-5 bg-slate-200/70 rounded mx-auto w-20" /></td>
                <td className="py-2.5 px-3 border-r border-indigo-100 bg-indigo-50/30"><div className="h-5 bg-slate-200/70 rounded mx-auto w-20" /></td>
                <td className="py-2.5 px-3 border-r border-indigo-100 bg-indigo-50/30"><div className="h-5 bg-slate-200/70 rounded mx-auto w-20" /></td>
                <td className="py-2 px-3 bg-indigo-50/50"><div className="h-6 bg-indigo-200/60 rounded mx-auto w-28" /></td>
              </tr>
            ))
          ) : (
            displayStrikes.map((row) => {
              const isAtm = row.strike === atmStrike;
              const decayPositive = row.straddle_decay_pts >= 0;
              const cePos = getStrikePosition(row.strike, 'CE', row.ce_symbol);
              const pePos = getStrikePosition(row.strike, 'PE', row.pe_symbol);
              const hasPosition = Boolean(cePos || pePos);
              const blink = tickBlinks[row.strike] || {};
              const vwapInfo = vwapStatusByStrike[row.strike] || {
                ceAtp: 0,
                peAtp: 0,
                vwap: 0,
                hasVwap: false,
                straddleLtp: Number(row.straddle_ltp || 0),
                diffPts: 0,
                diffPct: 0,
                isBelowVwap: false,
                isAboveVwap: false,
                crossSeq: 0
              };
              const isBelowVwap = vwapInfo.isBelowVwap;
              const rowDeltas = deltaByStrike[row.strike] || {};
              const ceDeltaVal = rowDeltas.ce?.delta;
              const peDeltaVal = rowDeltas.pe?.delta;
              const ceDeltaStr = ceDeltaVal !== null && ceDeltaVal !== undefined ? ceDeltaVal.toFixed(2) : '--';
              const peDeltaStr = peDeltaVal !== null && peDeltaVal !== undefined ? peDeltaVal.toFixed(2) : '--';
              const ceIvStr = rowDeltas.ce?.iv ? `${(rowDeltas.ce.iv * 100).toFixed(1)}%` : '--';
              const peIvStr = rowDeltas.pe?.iv ? `${(rowDeltas.pe.iv * 100).toFixed(1)}%` : '--';

              // Dynamic LTP Color based on Prev Close: Green if above, Red if below
              const ceDiff = row.ce_prev_close && row.ce_prev_close > 0 ? (row.ce_ltp - row.ce_prev_close) : 0;
              const isCeUp = ceDiff > 0.001;
              const isCeDown = ceDiff < -0.001;
              const ceColorClass = isCeUp
                ? 'text-emerald-600 font-bold'
                : isCeDown
                  ? 'text-rose-600 font-bold'
                  : 'text-slate-800 font-bold';

              const peDiff = row.pe_prev_close && row.pe_prev_close > 0 ? (row.pe_ltp - row.pe_prev_close) : 0;
              const isPeUp = peDiff > 0.001;
              const isPeDown = peDiff < -0.001;
              const peColorClass = isPeUp
                ? 'text-emerald-600 font-bold'
                : isPeDown
                  ? 'text-rose-600 font-bold'
                  : 'text-slate-800 font-bold';

              return (
                <tr
                  key={row.strike}
                  className={`hover:bg-slate-50/90 ${
                    hasPosition
                      ? 'bg-amber-50/30'
                      : isAtm
                        ? 'bg-violet-50/60'
                        : ''
                  }`}
                >
                  {/* 1. CE Delta */}
                  <td
                    className="py-2 px-2 tabular-nums font-semibold text-blue-700 bg-blue-50/30 border-r border-blue-100"
                    title={`CE Delta: ${ceDeltaStr} | Implied Vol: ${ceIvStr}`}
                  >
                    {ceDeltaStr}
                  </td>

                  {/* 4. CE LTP (Green if above Prev Close, Red if below + live tick flash) */}
                  <td
                    className={`relative py-1.5 px-2 tabular-nums font-bold border-r transition-colors ${
                      cePos
                        ? 'bg-amber-50/50 border-amber-200/60'
                        : `${ceColorClass} bg-blue-50/40 border-blue-100`
                    }`}
                  >
                    {blink.ceDir && (
                      <span
                        key={`ce-${row.strike}-${blink.ceSeq}`}
                        className={`tick-blink-layer ${blink.ceDir === 'up' ? 'tick-blink-up' : 'tick-blink-down'}`}
                      />
                    )}
                    <div className="relative z-10">
                    {cePos ? (
                      <div
                        title={`In Position: ${cePos.action} ${Math.abs(cePos.lots || 1)} Lot(s) (${Math.abs(cePos.qty || 0)} Qty) @ BEP ₹${(cePos.bep || cePos.avg_price || 0).toFixed(2)} | PnL: ₹${(cePos.pnl || 0).toFixed(2)} | Prev Close: ₹${(row.ce_prev_close || 0).toFixed(2)} (${ceDiff >= 0 ? '+' : ''}${ceDiff.toFixed(2)})`}
                        className="inline-flex items-center justify-center gap-1.5 px-2.5 py-0.5 rounded-full bg-gradient-to-r from-amber-400/25 via-yellow-300/35 to-amber-500/25 backdrop-blur-md border border-amber-400 shadow-[0_0_10px_rgba(245,158,11,0.45),inset_0_1px_1.5px_rgba(255,255,255,0.7)] text-amber-950 font-black tracking-tight cursor-default transition-all duration-200 hover:scale-105 select-none"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-[0_0_6px_rgba(245,158,11,0.9)] animate-pulse flex-shrink-0" />
                        <span className={`tabular-nums ${ceColorClass}`}>₹{row.ce_ltp.toFixed(2)}</span>
                        <span
                          className={`text-[10px] font-extrabold px-1.5 py-0.2 rounded-full uppercase leading-none shadow-xs ${
                            cePos.action === 'BUY'
                              ? 'bg-blue-600 text-white'
                              : 'bg-rose-600 text-white'
                          }`}
                        >
                          {cePos.action === 'BUY' ? 'B' : 'S'} {Math.abs(cePos.lots || 1)}L
                        </span>
                      </div>
                    ) : (
                      <span
                        className={ceColorClass}
                        title={`LTP: ₹${row.ce_ltp.toFixed(2)} | Prev Close: ₹${(row.ce_prev_close || 0).toFixed(2)} (${ceDiff >= 0 ? '+' : ''}${ceDiff.toFixed(2)})`}
                      >
                        ₹{row.ce_ltp.toFixed(2)}
                      </span>
                    )}
                    </div>
                  </td>

                  {/* 4. CE B/S Buttons */}
                  <td className="py-1.5 px-2 border-r border-slate-300 bg-blue-50/30">
                    <div className="flex items-center justify-center gap-1">
                      <button
                        onClick={() => onSingleOrder(row.ce_symbol, 'BUY', row.ce_ltp, row.strike, 'CE')}
                        className="px-2 py-0.5 text-xs font-bold rounded btn-buy shadow-xs cursor-pointer active:scale-95"
                        title={`Buy ${universalLots}L (${orderQty} Qty) CE @ Limit ₹${(row.ce_ltp * 1.15).toFixed(2)}`}
                      >
                        B
                      </button>
                      <button
                        onClick={() => onSingleOrder(row.ce_symbol, 'SELL', row.ce_ltp, row.strike, 'CE')}
                        className="px-2 py-0.5 text-xs font-bold rounded btn-sell shadow-xs cursor-pointer active:scale-95 flex items-center justify-center gap-0.5"
                        title={useHedge ? `Sell ${universalLots}L (${orderQty} Qty) CE with Auto-Hedge (+${hedgeDistance} strikes OTM) @ Limit ₹${(row.ce_ltp * 0.85).toFixed(2)}` : `Sell ${universalLots}L (${orderQty} Qty) CE @ Limit ₹${(row.ce_ltp * 0.85).toFixed(2)}`}
                      >
                        {useHedge && <Shield className="w-2.5 h-2.5 text-emerald-200" />}
                        <span>S</span>
                      </button>
                    </div>
                  </td>

                  {/* 5. Strike Price (highlights emerald when Straddle LTP < VWAP; brief glow on fresh cross below) */}
                  <td
                    className={`relative py-2 px-4 tabular-nums font-extrabold border-r border-slate-300 min-w-[130px] whitespace-nowrap transition-colors ${
                      hasPosition
                        ? 'bg-amber-100/60 text-amber-950 ring-1 ring-amber-300'
                        : isBelowVwap
                          ? 'bg-emerald-100/80 text-emerald-950 ring-1 ring-inset ring-emerald-400/80'
                          : isAtm
                            ? 'bg-violet-100/70 text-violet-950'
                            : 'text-slate-900 bg-slate-100/60'
                    }`}
                    title={
                      isBelowVwap
                        ? `Below VWAP: LTP ₹${vwapInfo.straddleLtp.toFixed(2)} < VWAP ₹${vwapInfo.vwap.toFixed(2)} (${vwapInfo.diffPts.toFixed(2)} / ${vwapInfo.diffPct.toFixed(2)}%)`
                        : undefined
                    }
                  >
                    {isBelowVwap && vwapInfo.crossSeq > 0 && (
                      <span
                        key={`vwap-cross-${activeInstrument}-${row.strike}-${vwapInfo.crossSeq}`}
                        className="vwap-cross-glow-layer"
                      />
                    )}
                    <div className="relative z-10 flex items-center justify-center gap-1.5 whitespace-nowrap">
                      <span>{row.strike}</span>
                      {isAtm && (
                        <span className="text-[10px] font-extrabold px-1.5 py-0.2 rounded bg-violet-600 text-white uppercase tracking-wider shadow-xs">
                          ATM
                        </span>
                      )}
                      {hasPosition && (
                        <span className="text-[10px] font-extrabold px-1.5 py-0.2 rounded-full bg-amber-500 text-amber-950 uppercase tracking-wider shadow-xs">
                          POS
                        </span>
                      )}
                      {isBelowVwap && (
                        <span
                          className="text-[9px] font-extrabold px-1 py-0.2 rounded bg-emerald-600 text-white uppercase tracking-wide shadow-xs"
                          title={`Straddle LTP ₹${vwapInfo.straddleLtp.toFixed(2)} is below VWAP ₹${vwapInfo.vwap.toFixed(2)}`}
                        >
                          &lt;V
                        </span>
                      )}
                    </div>
                  </td>

                  {/* 6. PE B/S Buttons */}
                  <td className="py-1.5 px-2 border-r border-rose-100 bg-rose-50/30">
                    <div className="flex items-center justify-center gap-1">
                      <button
                        onClick={() => onSingleOrder(row.pe_symbol, 'BUY', row.pe_ltp, row.strike, 'PE')}
                        className="px-2 py-0.5 text-xs font-bold rounded btn-buy shadow-xs cursor-pointer active:scale-95"
                        title={`Buy ${universalLots}L (${orderQty} Qty) PE @ Limit ₹${(row.pe_ltp * 1.15).toFixed(2)}`}
                      >
                        B
                      </button>
                      <button
                        onClick={() => onSingleOrder(row.pe_symbol, 'SELL', row.pe_ltp, row.strike, 'PE')}
                        className="px-2 py-0.5 text-xs font-bold rounded btn-sell shadow-xs cursor-pointer active:scale-95 flex items-center justify-center gap-0.5"
                        title={useHedge ? `Sell ${universalLots}L (${orderQty} Qty) PE with Auto-Hedge (-${hedgeDistance} strikes OTM) @ Limit ₹${(row.pe_ltp * 0.85).toFixed(2)}` : `Sell ${universalLots}L (${orderQty} Qty) PE @ Limit ₹${(row.pe_ltp * 0.85).toFixed(2)}`}
                      >
                        {useHedge && <Shield className="w-2.5 h-2.5 text-emerald-200" />}
                        <span>S</span>
                      </button>
                    </div>
                  </td>

                  {/* 7. PE LTP (Green if above Prev Close, Red if below + live tick flash) */}
                  <td
                    className={`relative py-1.5 px-2 tabular-nums font-bold border-r transition-colors ${
                      pePos
                        ? 'bg-amber-50/50 border-amber-200/60'
                        : `${peColorClass} bg-rose-50/40 border-rose-100`
                    }`}
                  >
                    {blink.peDir && (
                      <span
                        key={`pe-${row.strike}-${blink.peSeq}`}
                        className={`tick-blink-layer ${blink.peDir === 'up' ? 'tick-blink-up' : 'tick-blink-down'}`}
                      />
                    )}
                    <div className="relative z-10">
                    {pePos ? (
                      <div
                        title={`In Position: ${pePos.action} ${Math.abs(pePos.lots || 1)} Lot(s) (${Math.abs(pePos.qty || 0)} Qty) @ BEP ₹${(pePos.bep || pePos.avg_price || 0).toFixed(2)} | PnL: ₹${(pePos.pnl || 0).toFixed(2)} | Prev Close: ₹${(row.pe_prev_close || 0).toFixed(2)} (${peDiff >= 0 ? '+' : ''}${peDiff.toFixed(2)})`}
                        className="inline-flex items-center justify-center gap-1.5 px-2.5 py-0.5 rounded-full bg-gradient-to-r from-amber-400/25 via-yellow-300/35 to-amber-500/25 backdrop-blur-md border border-amber-400 shadow-[0_0_10px_rgba(245,158,11,0.45),inset_0_1px_1.5px_rgba(255,255,255,0.7)] text-amber-950 font-black tracking-tight cursor-default transition-all duration-200 hover:scale-105 select-none"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-[0_0_6px_rgba(245,158,11,0.9)] animate-pulse flex-shrink-0" />
                        <span className={`tabular-nums ${peColorClass}`}>₹{row.pe_ltp.toFixed(2)}</span>
                        <span
                          className={`text-[10px] font-extrabold px-1.5 py-0.2 rounded-full uppercase leading-none shadow-xs ${
                            pePos.action === 'BUY'
                              ? 'bg-blue-600 text-white'
                              : 'bg-rose-600 text-white'
                          }`}
                        >
                          {pePos.action === 'BUY' ? 'B' : 'S'} {Math.abs(pePos.lots || 1)}L
                        </span>
                      </div>
                    ) : (
                      <span
                        className={peColorClass}
                        title={`LTP: ₹${row.pe_ltp.toFixed(2)} | Prev Close: ₹${(row.pe_prev_close || 0).toFixed(2)} (${peDiff >= 0 ? '+' : ''}${peDiff.toFixed(2)})`}
                      >
                        ₹{row.pe_ltp.toFixed(2)}
                      </span>
                    )}
                    </div>
                  </td>

                  {/* 8. PE Delta */}
                  <td
                    className="py-2 px-2 tabular-nums font-semibold text-rose-700 bg-rose-50/30 border-r border-slate-300"
                    title={`PE Delta: ${peDeltaStr} | Implied Vol: ${peIvStr}`}
                  >
                    {peDeltaStr}
                  </td>

                  {/* 10. Straddle LTP (Golden Glass Capsule Frame if both CE & PE in position + live tick flash) */}
                  <td
                    className={`relative py-1.5 px-2 tabular-nums font-extrabold transition-colors ${
                      cePos && pePos
                        ? 'bg-amber-50/50'
                        : 'text-indigo-900 bg-indigo-50/30'
                    }`}
                  >
                    {blink.stDir && (
                      <span
                        key={`st-${row.strike}-${blink.stSeq}`}
                        className={`tick-blink-layer ${blink.stDir === 'up' ? 'tick-blink-up' : 'tick-blink-down'}`}
                      />
                    )}
                    <div className="relative z-10">
                    {cePos && pePos ? (
                      <div
                        title="Active Straddle (Both CE & PE in Position)"
                        className="inline-flex items-center justify-center gap-1.5 px-2.5 py-0.5 rounded-full bg-gradient-to-r from-amber-400/25 via-yellow-300/35 to-amber-500/25 backdrop-blur-md border border-amber-400 shadow-[0_0_10px_rgba(245,158,11,0.45),inset_0_1px_1.5px_rgba(255,255,255,0.7)] text-amber-950 font-black tracking-tight cursor-default transition-all duration-200 hover:scale-105 select-none"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shadow-[0_0_6px_rgba(245,158,11,0.9)] animate-pulse flex-shrink-0" />
                        <span className="tabular-nums">₹{row.straddle_ltp.toFixed(2)}</span>
                        <span className="text-[10px] font-extrabold px-1.5 py-0.2 rounded-full bg-indigo-600 text-white uppercase leading-none shadow-xs">
                          STRADDLE
                        </span>
                      </div>
                    ) : (
                      <span>₹{row.straddle_ltp.toFixed(2)}</span>
                    )}
                    </div>
                  </td>

                  {/* 10b. Straddle Entry (Matched from XTS Trade Book FIFO) + Live Pts */}
                  <td className="py-2 px-2.5 tabular-nums font-semibold border-r border-indigo-100 bg-indigo-50/40 whitespace-nowrap">
                    {(() => {
                      const entryInfo = straddleEntryByStrike[row.strike];
                      if (!entryInfo || entryInfo.entryPrice <= 0) {
                        return <span className="text-slate-400 font-medium">—</span>;
                      }
                      const straddleLtp = Number(row.straddle_ltp || 0);
                      const isShortEntry = entryInfo.side === 'SELL';
                      const livePts = isShortEntry
                        ? entryInfo.entryPrice - straddleLtp
                        : straddleLtp - entryInfo.entryPrice;
                      const isGain = livePts >= 0;
                      const srcLabel = entryInfo.isExactTradeBook
                        ? 'XTS Trade Book (Exact FIFO Fill)'
                        : `${entryInfo.ceEntry.source === 'trade_book' ? 'CE: Trade Book' : 'CE: Pos Avg'} · ${entryInfo.peEntry.source === 'trade_book' ? 'PE: Trade Book' : 'PE: Pos Avg'}`;
                      const tooltip = [
                        `${isShortEntry ? 'SHORT' : 'LONG'} Straddle Entry: ₹${entryInfo.entryPrice.toFixed(2)}${entryInfo.isExactTradeBook ? '' : ' (fallback)'}`,
                        `CE: ₹${entryInfo.ceEntry.price.toFixed(2)}${entryInfo.ceEntry.fillsCount > 0 ? ` (${entryInfo.ceEntry.fillsCount} fill${entryInfo.ceEntry.fillsCount > 1 ? 's' : ''})` : ''} + PE: ₹${entryInfo.peEntry.price.toFixed(2)}${entryInfo.peEntry.fillsCount > 0 ? ` (${entryInfo.peEntry.fillsCount} fill${entryInfo.peEntry.fillsCount > 1 ? 's' : ''})` : ''}`,
                        `Live LTP: ₹${straddleLtp.toFixed(2)} | Live: ${livePts >= 0 ? '+' : ''}${livePts.toFixed(2)} pts`,
                        `Source: ${srcLabel}`
                      ].join('\n');

                      return (
                        <div className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap" title={tooltip}>
                          <span className="font-extrabold text-slate-900">
                            {entryInfo.isExactTradeBook ? '' : '~'}₹{entryInfo.entryPrice.toFixed(2)}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[11px] font-bold border leading-none ${
                              isGain
                                ? 'text-emerald-700 bg-emerald-100/80 border-emerald-200'
                                : 'text-rose-700 bg-rose-100/80 border-rose-200'
                            }`}
                          >
                            {livePts >= 0 ? '+' : ''}{livePts.toFixed(1)} pts
                          </span>
                        </div>
                      );
                    })()}
                  </td>

                  {/* 10c. Straddle VWAP (ATP = CE ATP + PE ATP) */}
                  <td className="py-2 px-2.5 tabular-nums font-semibold border-r border-indigo-100 bg-indigo-50/30 whitespace-nowrap">
                    <span
                      title={
                        vwapInfo.hasVwap
                          ? `CE ATP: ₹${vwapInfo.ceAtp.toFixed(2)} + PE ATP: ₹${vwapInfo.peAtp.toFixed(2)} = VWAP: ₹${vwapInfo.vwap.toFixed(2)} | LTP: ₹${vwapInfo.straddleLtp.toFixed(2)} (${vwapInfo.diffPts >= 0 ? '+' : ''}₹${vwapInfo.diffPts.toFixed(2)} / ${vwapInfo.diffPct >= 0 ? '+' : ''}${vwapInfo.diffPct.toFixed(2)}%)`
                          : 'Waiting for CE & PE ATP (VWAP) from FYERS'
                      }
                      className={`inline-flex items-center justify-center px-2.5 py-0.5 rounded text-xs font-bold transition-all whitespace-nowrap ${
                        vwapInfo.isBelowVwap
                          ? 'text-emerald-700 bg-emerald-100/80 border border-emerald-200/80'
                          : vwapInfo.isAboveVwap
                            ? 'text-rose-700 bg-rose-100/80 border border-rose-200/80'
                            : 'text-slate-500 bg-slate-100/80 border border-slate-200/70'
                      }`}
                    >
                      {vwapInfo.hasVwap ? `₹${vwapInfo.vwap.toFixed(2)}` : '—'}
                    </span>
                  </td>

                  {/* 11. Straddle Decay (%) */}
                  <td className="py-2 px-3 tabular-nums font-semibold border-r border-indigo-100 bg-indigo-50/30 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-bold transition-all whitespace-nowrap ${
                        decayPositive
                          ? 'text-emerald-700 bg-emerald-100/70'
                          : 'text-rose-700 bg-rose-100/70'
                      }`}
                    >
                      <span>{decayPositive ? '▼' : '▲'}</span>
                      <span>{decayPositive ? '+' : ''}{row.straddle_decay_pct.toFixed(2)}%</span>
                      <span className="text-[10px] font-normal opacity-75">
                        ({row.straddle_decay_pts > 0 ? '+' : ''}{row.straddle_decay_pts.toFixed(1)} pts)
                      </span>
                    </span>
                  </td>

                  {/* 12. 1-Click Straddle Action Buttons + Live Combined Target/SL & Book */}
                  <td className="py-1.5 px-3 bg-indigo-50/50">
                    {(() => {
                      const isShortStraddle =
                        Boolean(cePos && pePos) &&
                        (cePos.action === 'SELL' || cePos.qty < 0) &&
                        (pePos.action === 'SELL' || pePos.qty < 0);
                      const ceLots = cePos ? Math.abs(cePos.lots || Math.round(Math.abs(cePos.qty || 0) / lotSize)) : 0;
                      const peLots = pePos ? Math.abs(pePos.lots || Math.round(Math.abs(pePos.qty || 0) / lotSize)) : 0;
                      const pairedLots = isShortStraddle ? Math.min(ceLots, peLots) : 0;
                      const rowRules = rulesByStrike[row.strike] || [];
                      const canManageLive = !isPaperMode && isShortStraddle && pairedLots > 0;

                      return (
                        <div className="flex flex-col items-center justify-center gap-1">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => onStraddleOrder(row, 'SELL')}
                              className="px-3 py-1 text-xs font-extrabold rounded-md btn-straddle-sell cursor-pointer active:scale-95 flex items-center gap-1"
                              title={`1-Click SELL Straddle (${universalLots} Lots / ${orderQty} Qty): Sells CE & PE simultaneously with MPO`}
                            >
                              {useHedge && <Shield className="w-3 h-3 text-emerald-300" />}
                              <span>SELL</span>
                            </button>
                            <button
                              onClick={() => onStraddleOrder(row, 'BUY')}
                              className="px-2 py-1 text-xs font-bold rounded-md bg-slate-200 text-slate-700 hover:bg-slate-300 cursor-pointer active:scale-95"
                              title={`1-Click BUY Straddle (${universalLots} Lots / ${orderQty} Qty)`}
                            >
                              B
                            </button>
                            {canManageLive && (
                              <button
                                ref={(el) => {
                                  if (el) triggerBtnRefs.current[row.strike] = el;
                                }}
                                type="button"
                                onClick={() => openManagePopover(row, pairedLots)}
                                className={`px-2 py-1 text-[11px] font-extrabold rounded-md border cursor-pointer active:scale-95 flex items-center gap-1 transition-colors whitespace-nowrap ${
                                  manageRowStrike === row.strike
                                    ? 'bg-indigo-700 text-white border-indigo-800 shadow-sm'
                                    : 'bg-amber-100 text-amber-950 border-amber-400 hover:bg-amber-200 shadow-2xs'
                                }`}
                                title={`Book partial/full lots or set Combined Straddle Target & SL (${pairedLots}L open)`}
                              >
                                <Target className="w-3 h-3" />
                                <span>Book ({pairedLots}L)</span>
                              </button>
                            )}
                          </div>
                          {!isPaperMode && rowRules.length > 0 && (
                            <div className="flex flex-wrap items-center justify-center gap-1 max-w-[260px]">
                              {rowRules.map((rule) => {
                                const isTgt = rule.rule_type === 'TARGET';
                                return (
                                  <span
                                    key={rule.id}
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                      isTgt
                                        ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                                        : 'bg-rose-50 text-rose-800 border-rose-300'
                                    }`}
                                    title={`${rule.rule_type}: Book ${rule.lots}L when Straddle ${isTgt ? '≤' : '≥'} ₹${Number(rule.trigger_price).toFixed(2)}${rule.book_hedges ? ' + Hedges' : ''}`}
                                  >
                                    <span>{isTgt ? '🎯' : '🛑'}</span>
                                    <span>{rule.lots}L@₹{Number(rule.trigger_price).toFixed(1)}</span>
                                    {rule.book_hedges && <Shield className="w-2.5 h-2.5 opacity-75" />}
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onDeleteStraddleRule && onDeleteStraddleRule(rule.id);
                                      }}
                                      className="ml-0.5 text-slate-400 hover:text-rose-700 cursor-pointer"
                                      title="Remove rule"
                                    >
                                      <X className="w-2.5 h-2.5" />
                                    </button>
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>

      {/* Portal Popover for Live Combined Straddle Target / SL / Partial Book */}
      {!isPaperMode && manageRowStrike !== null && (() => {
        const activeRow = displayStrikes.find((r) => r.strike === manageRowStrike);
        if (!activeRow) return null;
        const cePos = getStrikePosition(activeRow.strike, 'CE', activeRow.ce_symbol);
        const pePos = getStrikePosition(activeRow.strike, 'PE', activeRow.pe_symbol);
        if (!cePos || !pePos) return null;

        const ceLots = Math.abs(cePos.lots || Math.round(Math.abs(cePos.qty || 0) / lotSize));
        const peLots = Math.abs(pePos.lots || Math.round(Math.abs(pePos.qty || 0) / lotSize));
        const pairedLots = Math.min(ceLots, peLots);
        if (pairedLots <= 0) return null;

        const soldAvgStraddle = (Number(cePos.avg_price) || 0) + (Number(pePos.avg_price) || 0);
        const liveStraddleLtp = Number(activeRow.straddle_ltp) || ((Number(activeRow.ce_ltp) || 0) + (Number(activeRow.pe_ltp) || 0));
        const rowRules = rulesByStrike[activeRow.strike] || [];
        const { ceHedge, peHedge } = findMatchingHedges(activeRow.strike);
        const validLots = Math.max(1, Math.min(pairedLots, parseInt(bookLotsInput, 10) || 1));

        const handleSubmitRule = async (ruleType) => {
          const rawStr = ruleType === 'TARGET' ? targetRateInput : slRateInput;
          const val = parseFloat(rawStr);
          if (!val || val <= 0) {
            setPopoverError(`Enter a valid ${ruleType === 'TARGET' ? 'Target' : 'SL'} Straddle rate.`);
            return;
          }
          if (liveStraddleLtp > 0 && ruleType === 'TARGET' && val >= liveStraddleLtp) {
            setPopoverError(`Target (₹${val.toFixed(2)}) must be below live Straddle LTP (₹${liveStraddleLtp.toFixed(2)}).`);
            return;
          }
          if (liveStraddleLtp > 0 && ruleType === 'SL' && val <= liveStraddleLtp) {
            setPopoverError(`SL (₹${val.toFixed(2)}) must be above live Straddle LTP (₹${liveStraddleLtp.toFixed(2)}).`);
            return;
          }
          setPopoverError('');
          setIsSubmitting(true);
          try {
            const ok = onAddStraddleRule && await onAddStraddleRule({
              instrument: activeInstrument,
              strike: activeRow.strike,
              ce_symbol: activeRow.ce_symbol,
              pe_symbol: activeRow.pe_symbol,
              rule_type: ruleType,
              trigger_price: val,
              lots: validLots,
              book_hedges: bookHedgesChecked,
              hedge_distance: hedgeDistance,
              hedge_ce_symbol: ceHedge?.symbol || null,
              hedge_pe_symbol: peHedge?.symbol || null
            });
            if (ok) {
              if (ruleType === 'TARGET') setTargetRateInput('');
              else setSlRateInput('');
            }
          } finally {
            setIsSubmitting(false);
          }
        };

        const handleBookNow = async () => {
          setPopoverError('');
          setIsSubmitting(true);
          try {
            const ok = onBookStraddleNow && await onBookStraddleNow({
              instrument: activeInstrument,
              strike: activeRow.strike,
              ce_symbol: activeRow.ce_symbol,
              pe_symbol: activeRow.pe_symbol,
              lots: validLots,
              ce_ltp: activeRow.ce_ltp,
              pe_ltp: activeRow.pe_ltp,
              book_hedges: bookHedgesChecked,
              hedge_distance: hedgeDistance,
              hedge_ce_symbol: ceHedge?.symbol || null,
              hedge_pe_symbol: peHedge?.symbol || null
            });
            if (ok && validLots >= pairedLots) {
              setManageRowStrike(null);
            }
          } finally {
            setIsSubmitting(false);
          }
        };

        return createPortal(
          <div
            ref={popoverRef}
            style={{
              position: 'fixed',
              top: `${popoverPos.top}px`,
              left: `${popoverPos.left}px`,
              transform: popoverPos.openUp ? 'translateY(-100%)' : 'none',
              zIndex: 9999
            }}
            className="w-[315px] rounded-xl border border-slate-200 bg-white shadow-2xl p-3 text-left text-xs text-slate-800"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 pb-2 mb-2.5">
              <div>
                <div className="font-black text-slate-900 text-xs flex items-center gap-1.5">
                  <span>{activeInstrument} {activeRow.strike} STRADDLE</span>
                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-extrabold">
                    {pairedLots}L Open
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                  Sold Avg: <b className="text-slate-700">₹{soldAvgStraddle.toFixed(2)}</b> • Live:{' '}
                  <b className="text-indigo-700">₹{liveStraddleLtp.toFixed(2)}</b>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setManageRowStrike(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Lots Selector */}
            <div className="mb-2.5">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">Lots to Book</span>
                <span className="text-[10px] text-slate-400 tabular-nums">{validLots * lotSize} Qty/leg</span>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  min={1}
                  max={pairedLots}
                  value={bookLotsInput}
                  onChange={(e) => setBookLotsInput(Math.max(1, Math.min(pairedLots, parseInt(e.target.value, 10) || 1)))}
                  className="w-16 px-2 py-1 text-xs font-extrabold text-center border border-indigo-300 rounded-md focus:outline-none focus:ring-1 focus:ring-indigo-500 tabular-nums"
                />
                {[25, 50, 100].map((pct) => {
                  const pctLots = Math.max(1, Math.min(pairedLots, Math.round((pairedLots * pct) / 100)));
                  return (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => setBookLotsInput(pctLots)}
                      className={`flex-1 py-1 text-[10px] font-bold rounded-md border cursor-pointer transition-colors ${
                        validLots === pctLots
                          ? 'bg-indigo-600 text-white border-indigo-700'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {pct}% ({pctLots}L)
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Book Hedges Toggle */}
            <label className="flex items-start gap-2 p-2 mb-2.5 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={bookHedgesChecked}
                onChange={(e) => setBookHedgesChecked(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
              />
              <div className="text-[11px] leading-tight">
                <div className="font-bold text-slate-800 flex items-center gap-1">
                  <Shield className="w-3 h-3 text-emerald-600" />
                  <span>Book Hedges too ({validLots}L)</span>
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  {ceHedge || peHedge
                    ? `Closes short legs first, then ${ceHedge ? `${ceHedge.strike}CE` : ''}${ceHedge && peHedge ? ' + ' : ''}${peHedge ? `${peHedge.strike}PE` : ''}`
                    : 'Closes short legs first, then matching OTM hedges'}
                </div>
              </div>
            </label>

            {/* Combined Target & SL Inputs */}
            <div className="space-y-2 mb-2.5">
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  step="0.05"
                  placeholder={`Target ≤ ₹${Math.max(0.05, liveStraddleLtp - 5).toFixed(0)}`}
                  value={targetRateInput}
                  onChange={(e) => setTargetRateInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSubmitRule('TARGET')}
                  className="flex-1 px-2 py-1 text-xs font-bold border border-emerald-300 rounded-md focus:outline-none focus:ring-1 focus:ring-emerald-500 tabular-nums"
                />
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => handleSubmitRule('TARGET')}
                  className="px-2.5 py-1 text-[11px] font-extrabold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 rounded-md cursor-pointer flex items-center gap-1 whitespace-nowrap"
                >
                  <Target className="w-3 h-3" />
                  <span>Set Target ({validLots}L)</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  step="0.05"
                  placeholder={`SL ≥ ₹${(liveStraddleLtp + 10).toFixed(0)}`}
                  value={slRateInput}
                  onChange={(e) => setSlRateInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSubmitRule('SL')}
                  className="flex-1 px-2 py-1 text-xs font-bold border border-rose-300 rounded-md focus:outline-none focus:ring-1 focus:ring-rose-500 tabular-nums"
                />
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => handleSubmitRule('SL')}
                  className="px-2.5 py-1 text-[11px] font-extrabold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50 rounded-md cursor-pointer flex items-center gap-1 whitespace-nowrap"
                >
                  <ShieldAlert className="w-3 h-3" />
                  <span>Set SL ({validLots}L)</span>
                </button>
              </div>
            </div>

            {popoverError && (
              <div className="mb-2 px-2 py-1 rounded bg-rose-50 border border-rose-200 text-[11px] font-semibold text-rose-700">
                {popoverError}
              </div>
            )}

            {/* Active Rules List */}
            {rowRules.length > 0 && (
              <div className="mb-2.5 pt-2 border-t border-slate-100">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Active Tranches ({rowRules.length})
                </div>
                <div className="max-h-28 overflow-y-auto space-y-1">
                  {rowRules.map((rule) => {
                    const isTgt = rule.rule_type === 'TARGET';
                    return (
                      <div
                        key={rule.id}
                        className={`flex items-center justify-between px-2 py-1 rounded border text-[11px] font-bold ${
                          isTgt
                            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                            : 'bg-rose-50/70 border-rose-200 text-rose-900'
                        }`}
                      >
                        <span className="tabular-nums">
                          {isTgt ? '🎯 TGT' : '🛑 SL'}: {rule.lots}L @ {isTgt ? '≤' : '≥'} ₹{Number(rule.trigger_price).toFixed(2)}
                          {rule.book_hedges ? ' +H' : ''}
                        </span>
                        <button
                          type="button"
                          onClick={() => onDeleteStraddleRule && onDeleteStraddleRule(rule.id)}
                          className="text-slate-400 hover:text-rose-700 cursor-pointer"
                          title="Delete rule"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Instant Book Now Button */}
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleBookNow}
              className="w-full py-1.5 text-xs font-extrabold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg cursor-pointer flex items-center justify-center gap-1.5 shadow-sm"
            >
              <Zap className="w-3.5 h-3.5 text-amber-400" />
              <span>Book {validLots}L Now @ CMP (MPO){bookHedgesChecked ? ' + Hedges' : ''}</span>
            </button>
          </div>,
          document.body
        );
      })()}
    </div>
  );
}