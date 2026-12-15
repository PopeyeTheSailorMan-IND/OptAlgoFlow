import React, { useMemo, useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Shield, Target, ShieldAlert, X, Zap, Sparkles, SlidersHorizontal } from 'lucide-react';
import { resolveExpiryDate, calculateOptionDelta } from '../utils/greeksHelper';

export default function StrangleTable({
  strikes,
  allStrikes,
  atmStrike,
  spotLtp,
  expiry,
  strikeRange = 5,
  onSingleOrder,
  onStrangleOrder,
  universalLots,
  activeInstrument,
  useHedge,
  hedgeDistance = 20,
  positions = [],
  isPaperMode = true,
  strangleRules = [],
  onAddStrangleRule,
  onDeleteStrangleRule,
  onBookStrangleNow
}) {
  const isSensex = activeInstrument === 'SENSEX';
  const lotSize = isSensex ? 20 : 65;
  const step = isSensex ? 100 : 50;
  const orderQty = universalLots * lotSize;

  // Matching mode: 'symmetric' (±k steps around ATM) or 'premium' (1-to-1 closest LTP pairing)
  const [matchMode, setMatchMode] = useState('symmetric');
  // Anchor in 'premium' mode: 'auto' (cheaper OTM side), 'pe' (lock PE steps), 'ce' (lock CE steps)
  const [premiumAnchor, setPremiumAnchor] = useState('auto');

  // Active open positions for this instrument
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

  const rulesByPair = useMemo(() => {
    const map = {};
    if (isPaperMode || !Array.isArray(strangleRules)) return map;
    for (const r of strangleRules) {
      if ((r.instrument || '').toUpperCase() !== activeInstrument.toUpperCase()) continue;
      const key = `${Number(r.pe_strike)}-${Number(r.ce_strike)}`;
      if (!map[key]) map[key] = [];
      map[key].push(r);
    }
    return map;
  }, [strangleRules, activeInstrument, isPaperMode]);

  // Use wide strike pool (ATM ± 20) when available so Match Premium can search deep OTM skew
  const strikePool = useMemo(() => {
    const raw = Array.isArray(allStrikes) && allStrikes.length > 0 ? allStrikes : strikes;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((row) => row && (isSensex ? row.strike > 50000 : row.strike < 50000))
      .sort((a, b) => a.strike - b.strike);
  }, [allStrikes, strikes, isSensex]);

  const strikeMap = useMemo(() => {
    const map = new Map();
    for (const r of strikePool) {
      map.set(Number(r.strike), r);
    }
    return map;
  }, [strikePool]);

  const effectiveAtm =
    atmStrike ||
    strikePool.find((row) => row.is_atm)?.strike ||
    strikePool[Math.floor(strikePool.length / 2)]?.strike ||
    0;

  // Detect active short strangles (explicitly ruled pairs + unambiguous manual/STRANGLE-tagged OTM short pairs)
  const detectedActivePairs = useMemo(() => {
    const pairs = [];
    const seen = new Set();
    const addPair = (peStrike, ceStrike, source) => {
      if (!(peStrike > 0 && ceStrike > 0 && peStrike < ceStrike)) return;
      const key = `${peStrike}-${ceStrike}`;
      if (seen.has(key)) return;
      seen.add(key);
      pairs.push({ peStrike, ceStrike, source });
    };

    // 1. Live Strangle rules always define exact pairs
    if (!isPaperMode && Array.isArray(strangleRules)) {
      for (const r of strangleRules) {
        if ((r.instrument || '').toUpperCase() !== activeInstrument.toUpperCase()) continue;
        addPair(Number(r.pe_strike), Number(r.ce_strike), 'rule');
      }
    }

    // 2. Open short positions excluding exact same-strike Straddles
    const shortCes = [];
    const shortPes = [];
    const shortCeStrikes = new Set();
    const shortPeStrikes = new Set();
    for (const p of openPositions) {
      const isShort = p.action === 'SELL' || p.qty < 0;
      if (!isShort) continue;
      const opt = (p.option_type || (p.symbol?.includes('CE') ? 'CE' : 'PE')).toUpperCase();
      const stk = Number(p.strike || 0);
      if (!stk) continue;
      if (opt === 'CE') {
        shortCes.push(p);
        shortCeStrikes.add(stk);
      } else if (opt === 'PE') {
        shortPes.push(p);
        shortPeStrikes.add(stk);
      }
    }

    const straddleStrikes = new Set([...shortCeStrikes].filter((s) => shortPeStrikes.has(s)));
    const availPes = shortPes
      .filter((p) => !straddleStrikes.has(Number(p.strike)))
      .sort((a, b) => Number(b.strike) - Number(a.strike));
    const availCes = shortCes
      .filter((p) => !straddleStrikes.has(Number(p.strike)))
      .sort((a, b) => Number(a.strike) - Number(b.strike));

    // Pair STRANGLE-tagged legs first
    const taggedPes = availPes.filter((p) => (p.strategy_tag || '').toUpperCase() === 'STRANGLE');
    const taggedCes = availCes.filter((p) => (p.strategy_tag || '').toUpperCase() === 'STRANGLE');
    const usedPe = new Set();
    const usedCe = new Set();

    for (const peP of taggedPes) {
      const peStk = Number(peP.strike);
      const peLots = Math.abs(peP.lots || Math.round(Math.abs(peP.qty || 0) / lotSize));
      const matchCe =
        taggedCes.find(
          (c) =>
            !usedCe.has(Number(c.strike)) &&
            Number(c.strike) > peStk &&
            Math.abs(c.lots || Math.round(Math.abs(c.qty || 0) / lotSize)) === peLots
        ) || taggedCes.find((c) => !usedCe.has(Number(c.strike)) && Number(c.strike) > peStk);
      if (matchCe) {
        const ceStk = Number(matchCe.strike);
        usedPe.add(peStk);
        usedCe.add(ceStk);
        addPair(peStk, ceStk, 'strangle_tag');
      }
    }

    // Auto-pair unambiguous single open manual OTM short PE + short CE
    const remPes = availPes.filter((p) => !usedPe.has(Number(p.strike)));
    const remCes = availCes.filter((p) => !usedCe.has(Number(p.strike)));
    if (remPes.length === 1 && remCes.length === 1) {
      const peStk = Number(remPes[0].strike);
      const ceStk = Number(remCes[0].strike);
      if (peStk < ceStk) {
        addPair(peStk, ceStk, 'auto_manual');
      }
    }

    return pairs;
  }, [openPositions, strangleRules, activeInstrument, isPaperMode, lotSize]);

  // Build Strangle display pairs (Symmetric or Match Premium + pinned active pairs)
  const displayPairs = useMemo(() => {
    if (!effectiveAtm || strikePool.length === 0) return [];

    const count = Math.max(1, Number(strikeRange) || 5);
    const otmPesDesc = strikePool
      .filter((r) => r.strike < effectiveAtm && Number(r.pe_ltp) > 0)
      .sort((a, b) => b.strike - a.strike); // Nearest ATM PE first
    const otmCesAsc = strikePool
      .filter((r) => r.strike > effectiveAtm && Number(r.ce_ltp) > 0)
      .sort((a, b) => a.strike - b.strike); // Nearest ATM CE first

    const generated = [];
    const seenKeys = new Set();

    const makePairObj = (peRow, ceRow, meta = {}) => {
      const peLtp = Number(peRow.pe_ltp || 0);
      const ceLtp = Number(ceRow.ce_ltp || 0);
      const strangleLtp = peLtp + ceLtp;
      const pePrev = Number(peRow.pe_prev_close || 0);
      const cePrev = Number(ceRow.ce_prev_close || 0);
      const stranglePrev = pePrev + cePrev;
      const decayPts = stranglePrev > 0 ? stranglePrev - strangleLtp : 0;
      const decayPct = stranglePrev > 0 ? (decayPts / stranglePrev) * 100 : 0;

      const peRef = Number(peRow.pe_3m_ref_ltp || 0);
      const ceRef = Number(ceRow.ce_3m_ref_ltp || 0);
      const has3mRef = peRef > 0 && ceRef > 0;
      const refLtp = has3mRef ? peRef + ceRef : 0;
      const chg3mPts = has3mRef ? strangleLtp - refLtp : 0;
      const chg3mPct = has3mRef && refLtp > 0 ? (chg3mPts / refLtp) * 100 : 0;

      return {
        key: `${peRow.strike}-${ceRow.strike}`,
        peRow,
        ceRow,
        peStrike: peRow.strike,
        ceStrike: ceRow.strike,
        widthPts: ceRow.strike - peRow.strike,
        priceDiff: Math.abs(ceLtp - peLtp),
        strangleLtp,
        stranglePrev,
        decayPts,
        decayPct,
        chg3mPts,
        chg3mPct,
        refLtp,
        refTime: ceRow.straddle_3m_ref_time || peRow.straddle_3m_ref_time || '',
        winSec: Number(ceRow.straddle_3m_window_sec || peRow.straddle_3m_window_sec || 0),
        ...meta
      };
    };

    if (matchMode === 'symmetric') {
      for (let k = 1; k <= count; k++) {
        const peStk = effectiveAtm - k * step;
        const ceStk = effectiveAtm + k * step;
        const peRow = strikeMap.get(peStk);
        const ceRow = strikeMap.get(ceStk);
        if (!peRow || !ceRow) continue;
        const pair = makePairObj(peRow, ceRow, { offsetSteps: k, isPinned: false });
        generated.push(pair);
        seenKeys.add(pair.key);
      }
    } else {
      // Match Premium (Near LTP): 1-to-1 pairing starting from cheaper OTM side (or forced PE/CE anchor)
      let anchorSide = premiumAnchor;
      if (anchorSide === 'auto') {
        const firstPeLtp = Number(otmPesDesc[0]?.pe_ltp || 0);
        const firstCeLtp = Number(otmCesAsc[0]?.ce_ltp || 0);
        anchorSide = firstCeLtp > 0 && (firstPeLtp <= 0 || firstCeLtp <= firstPeLtp) ? 'ce' : 'pe';
      }

      if (anchorSide === 'ce') {
        const usedPeStrikes = new Set();
        for (const ceRow of otmCesAsc) {
          if (generated.length >= count) break;
          const targetLtp = Number(ceRow.ce_ltp || 0);
          let bestPe = null;
          let bestDiff = Infinity;
          for (const peRow of otmPesDesc) {
            if (usedPeStrikes.has(peRow.strike)) continue;
            const diff = Math.abs(Number(peRow.pe_ltp || 0) - targetLtp);
            if (diff < bestDiff) {
              bestDiff = diff;
              bestPe = peRow;
            }
          }
          if (bestPe) {
            usedPeStrikes.add(bestPe.strike);
            const pair = makePairObj(bestPe, ceRow, { anchorUsed: 'ce', isPinned: false });
            generated.push(pair);
            seenKeys.add(pair.key);
          }
        }
      } else {
        const usedCeStrikes = new Set();
        for (const peRow of otmPesDesc) {
          if (generated.length >= count) break;
          const targetLtp = Number(peRow.pe_ltp || 0);
          let bestCe = null;
          let bestDiff = Infinity;
          for (const ceRow of otmCesAsc) {
            if (usedCeStrikes.has(ceRow.strike)) continue;
            const diff = Math.abs(Number(ceRow.ce_ltp || 0) - targetLtp);
            if (diff < bestDiff) {
              bestDiff = diff;
              bestCe = ceRow;
            }
          }
          if (bestCe) {
            usedCeStrikes.add(bestCe.strike);
            const pair = makePairObj(peRow, bestCe, { anchorUsed: 'pe', isPinned: false });
            generated.push(pair);
            seenKeys.add(pair.key);
          }
        }
      }
    }

    // Pin active/ruled asymmetric or out-of-range strangles at top if not already in generated rows
    const pinned = [];
    for (const ap of detectedActivePairs) {
      const key = `${ap.peStrike}-${ap.ceStrike}`;
      if (seenKeys.has(key)) continue;
      const peRow = strikeMap.get(ap.peStrike);
      const ceRow = strikeMap.get(ap.ceStrike);
      if (peRow && ceRow) {
        pinned.push(makePairObj(peRow, ceRow, { isPinned: true, activeSource: ap.source }));
        seenKeys.add(key);
      }
    }

    return [...pinned, ...generated];
  }, [effectiveAtm, strikePool, strikeMap, strikeRange, step, matchMode, premiumAnchor, detectedActivePairs]);

  const isLoading = strikePool.length === 0 || displayPairs.length === 0;

  // Popover state for live Combined Strangle Book / Target & SL
  const [managePairKey, setManagePairKey] = useState(null);
  const [popoverPos, setPopoverPos] = useState({ top: 0, left: 0, openUp: false });
  const [bookLotsInput, setBookLotsInput] = useState(1);
  const [targetRateInput, setTargetRateInput] = useState('');
  const [slRateInput, setSlRateInput] = useState('');
  const [bookHedgesChecked, setBookHedgesChecked] = useState(true);
  const [popoverError, setPopoverError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const triggerBtnRefs = useRef({});
  const popoverRef = useRef(null);

  const findMatchingHedges = (peStrike, ceStrike) => {
    const expCe = ceStrike + hedgeDistance * step;
    const expPe = peStrike - hedgeDistance * step;
    const longCes = [];
    const longPes = [];
    for (const p of openPositions) {
      const isLong = p.action === 'BUY' || p.qty > 0;
      if (!isLong) continue;
      const pType = (p.option_type || (p.symbol?.includes('CE') ? 'CE' : 'PE')).toUpperCase();
      const pStrike = Number(p.strike || 0);
      if (!pStrike) continue;
      if (pType === 'CE' && pStrike > ceStrike) longCes.push(p);
      else if (pType === 'PE' && pStrike < peStrike) longPes.push(p);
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

  const openManagePopover = (pair, pairedLots) => {
    if (managePairKey === pair.key) {
      setManagePairKey(null);
      return;
    }
    const btn = triggerBtnRefs.current[pair.key];
    if (btn) {
      const rect = btn.getBoundingClientRect();
      const popWidth = 320;
      const popHeight = 370;
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < popHeight && rect.top > spaceBelow;
      const left = Math.max(10, Math.min(rect.right - popWidth, window.innerWidth - popWidth - 10));
      setPopoverPos({
        top: openUp ? rect.top - 6 : rect.bottom + 6,
        left,
        openUp
      });
    }
    const { ceHedge, peHedge } = findMatchingHedges(pair.peStrike, pair.ceStrike);
    const defaultLots = Math.max(1, Math.min(pairedLots, Math.ceil(pairedLots * 0.25)));
    setBookLotsInput(defaultLots);
    setTargetRateInput('');
    setSlRateInput('');
    setBookHedgesChecked(Boolean(useHedge || ceHedge || peHedge));
    setPopoverError('');
    setManagePairKey(pair.key);
  };

  useEffect(() => {
    if (managePairKey === null) return;
    const handleOutside = (e) => {
      const activeBtn = triggerBtnRefs.current[managePairKey];
      if (popoverRef.current?.contains(e.target) || activeBtn?.contains(e.target)) return;
      setManagePairKey(null);
    };
    const handleEsc = (e) => {
      if (e.key === 'Escape') setManagePairKey(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [managePairKey]);

  // Compute live Black-Scholes Delta for visible strikes in pairs
  const deltaByStrike = useMemo(() => {
    const map = {};
    const effectiveSpot = Number(spotLtp) > 0 ? Number(spotLtp) : Number(effectiveAtm);
    if (!(effectiveSpot > 0) || displayPairs.length === 0) return map;

    const firstPair = displayPairs[0];
    const sampleSymbol = firstPair?.ceRow?.ce_symbol || firstPair?.peRow?.pe_symbol || '';
    const expDate = resolveExpiryDate(expiry, sampleSymbol, activeInstrument);
    const msRemaining = expDate.getTime() - Date.now();
    const timeToExpiryYears = Math.max(0.00005, msRemaining / (1000 * 60 * 60 * 24 * 365));

    for (const pair of displayPairs) {
      if (!map[pair.ceStrike]) {
        map[pair.ceStrike] = {
          ce: calculateOptionDelta(pair.ceRow.ce_ltp, effectiveSpot, pair.ceStrike, timeToExpiryYears, 'CE'),
          pe: calculateOptionDelta(pair.ceRow.pe_ltp, effectiveSpot, pair.ceStrike, timeToExpiryYears, 'PE')
        };
      }
      if (!map[pair.peStrike]) {
        map[pair.peStrike] = {
          ce: calculateOptionDelta(pair.peRow.ce_ltp, effectiveSpot, pair.peStrike, timeToExpiryYears, 'CE'),
          pe: calculateOptionDelta(pair.peRow.pe_ltp, effectiveSpot, pair.peStrike, timeToExpiryYears, 'PE')
        };
      }
    }
    return map;
  }, [displayPairs, spotLtp, effectiveAtm, expiry, activeInstrument]);

  // Track tick blinks per pair key
  const prevTickMapRef = useRef({ instrument: activeInstrument, pairs: {} });
  const tickBlinks = useMemo(() => {
    const store = prevTickMapRef.current;
    if (store.instrument !== activeInstrument) {
      store.instrument = activeInstrument;
      store.pairs = {};
    }
    const now = Date.now();
    const out = {};
    for (const pair of displayPairs) {
      const ceLtp = Number(pair.ceRow.ce_ltp || 0);
      const peLtp = Number(pair.peRow.pe_ltp || 0);
      const stLtp = Number(pair.strangleLtp || 0);
      const prev = store.pairs[pair.key];
      if (!prev) {
        store.pairs[pair.key] = {
          ce: ceLtp,
          pe: peLtp,
          st: stLtp,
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
        if (ceLtp - prev.ce > 0.001) {
          prev.ceDir = 'up';
          prev.ceSeq += 1;
          prev.ceAt = now;
        } else if (ceLtp - prev.ce < -0.001) {
          prev.ceDir = 'down';
          prev.ceSeq += 1;
          prev.ceAt = now;
        }
        prev.ce = ceLtp;

        if (peLtp - prev.pe > 0.001) {
          prev.peDir = 'up';
          prev.peSeq += 1;
          prev.peAt = now;
        } else if (peLtp - prev.pe < -0.001) {
          prev.peDir = 'down';
          prev.peSeq += 1;
          prev.peAt = now;
        }
        prev.pe = peLtp;

        if (stLtp - prev.st > 0.001) {
          prev.stDir = 'up';
          prev.stSeq += 1;
          prev.stAt = now;
        } else if (stLtp - prev.st < -0.001) {
          prev.stDir = 'down';
          prev.stSeq += 1;
          prev.stAt = now;
        }
        prev.st = stLtp;
      }
      const cur = store.pairs[pair.key];
      out[pair.key] = {
        ceDir: now - cur.ceAt < 650 ? cur.ceDir : null,
        ceSeq: cur.ceSeq,
        peDir: now - cur.peAt < 650 ? cur.peDir : null,
        peSeq: cur.peSeq,
        stDir: now - cur.stAt < 650 ? cur.stDir : null,
        stSeq: cur.stSeq
      };
    }
    return out;
  }, [displayPairs, activeInstrument]);

  const effectiveAutoSide = useMemo(() => {
    if (premiumAnchor !== 'auto') return premiumAnchor;
    const otmPes = strikePool.filter((r) => r.strike < effectiveAtm && Number(r.pe_ltp) > 0).sort((a, b) => b.strike - a.strike);
    const otmCes = strikePool.filter((r) => r.strike > effectiveAtm && Number(r.ce_ltp) > 0).sort((a, b) => a.strike - b.strike);
    const firstPe = Number(otmPes[0]?.pe_ltp || 0);
    const firstCe = Number(otmCes[0]?.ce_ltp || 0);
    return firstCe > 0 && (firstPe <= 0 || firstCe <= firstPe) ? 'CE' : 'PE';
  }, [premiumAnchor, strikePool, effectiveAtm]);

  return (
    <div className="mx-4 mb-20 overflow-x-auto rounded-xl glass-panel border border-slate-200/80 shadow-md transition-all">
      {/* Strangle Pairing Controls Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-50/90 border-b border-slate-200/80 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 flex items-center gap-1">
            <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-500" />
            Pairing:
          </span>
          <div className="inline-flex items-center bg-slate-200/80 p-0.5 rounded-lg">
            <button
              type="button"
              onClick={() => setMatchMode('symmetric')}
              className={`px-3 py-1 rounded-md text-xs font-bold transition-all cursor-pointer ${
                matchMode === 'symmetric'
                  ? 'bg-white text-indigo-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Symmetric (±Steps)
            </button>
            <button
              type="button"
              onClick={() => setMatchMode('premium')}
              className={`px-3 py-1 rounded-md text-xs font-bold transition-all cursor-pointer flex items-center gap-1 ${
                matchMode === 'premium'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              Match Premium (Near LTP)
            </button>
          </div>

          {matchMode === 'premium' && (
            <div className="inline-flex items-center gap-1 bg-indigo-50/80 border border-indigo-200/80 px-2 py-0.5 rounded-lg">
              <span className="text-[10px] font-bold text-indigo-800 uppercase tracking-wider">Anchor:</span>
              {[
                { id: 'auto', label: `Auto (${effectiveAutoSide})` },
                { id: 'pe', label: 'PE' },
                { id: 'ce', label: 'CE' }
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPremiumAnchor(opt.id)}
                  className={`px-2 py-0.5 rounded text-[11px] font-bold transition-all cursor-pointer ${
                    premiumAnchor === opt.id
                      ? 'bg-indigo-600 text-white shadow-2xs'
                      : 'text-indigo-700 hover:bg-indigo-100'
                  }`}
                  title={
                    opt.id === 'auto'
                      ? 'Automatically anchors on whichever OTM side has lower starting premium'
                      : `Lock OTM ${opt.label} strikes and match closest ${opt.id === 'pe' ? 'CE' : 'PE'} LTP`
                  }
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-600">
          <span className="px-2 py-0.5 rounded bg-amber-100/80 text-amber-900 border border-amber-200 font-bold">
            ATM: {effectiveAtm || '--'}
          </span>
          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
            Step: {step} pts
          </span>
          {matchMode === 'premium' && (
            <span className="hidden sm:inline px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
              1-to-1 Near LTP across {strikePool.length} strikes
            </span>
          )}
        </div>
      </div>

      <table className="w-full text-center border-collapse">
        {/* Table Header: 2-Tier Professional Institutional Layout */}
        <thead className="bg-slate-100/95 shadow-xs">
          {/* Tier 1: Primary Group Headers */}
          <tr className="border-b border-slate-300 text-xs font-black uppercase tracking-wider">
            <th colSpan={6} className="py-2 px-3 bg-blue-100/90 text-blue-900 border-r border-slate-300">
              CALL OPTIONS (OTM CE)
            </th>
            <th className="py-2 px-3 bg-slate-200 text-slate-900 border-r border-slate-300 font-extrabold">
              {matchMode === 'symmetric' ? 'OFFSET / GAP' : 'GAP / DIFF'}
            </th>
            <th colSpan={6} className="py-2 px-3 bg-rose-100/90 text-rose-900 border-r border-slate-300">
              PUT OPTIONS (OTM PE)
            </th>
            <th colSpan={4} className="py-2 px-3 bg-indigo-100/90 text-indigo-900">
              STRANGLE (PE + CE)
            </th>
          </tr>

          {/* Tier 2: Specific Column Names */}
          <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600 tracking-wider uppercase">
            {/* Call Side */}
            <th className="py-2 px-2 text-slate-500 font-semibold bg-blue-50/50">Low</th>
            <th className="py-2 px-2 text-slate-500 font-semibold bg-blue-50/50">High</th>
            <th className="py-2 px-2 text-blue-700 font-semibold bg-blue-50/60 border-r border-blue-100">Delta</th>
            <th className="py-2 px-3 text-blue-900 font-bold bg-blue-50/80 border-r border-blue-100">CE LTP</th>
            <th className="py-2 px-2 bg-blue-50/80 border-r border-blue-100">B / S</th>
            <th className="py-2 px-3 text-blue-950 font-extrabold bg-blue-100/60 border-r border-slate-300">CE Strike</th>

            {/* Center Pair Gap */}
            <th className="py-2 px-3 text-slate-800 font-extrabold bg-slate-100 border-r border-slate-300">
              {matchMode === 'symmetric' ? 'Steps • Net Δ' : 'Width • ΔLTP'}
            </th>

            {/* Put Side */}
            <th className="py-2 px-3 text-rose-950 font-extrabold bg-rose-100/60 border-r border-rose-100">PE Strike</th>
            <th className="py-2 px-2 bg-rose-50/80 border-r border-rose-100">B / S</th>
            <th className="py-2 px-3 text-rose-900 font-bold bg-rose-50/80 border-r border-rose-100">PE LTP</th>
            <th className="py-2 px-2 text-rose-700 font-semibold bg-rose-50/60 border-r border-rose-100">Delta</th>
            <th className="py-2 px-2 text-slate-500 font-semibold bg-rose-50/50">High</th>
            <th className="py-2 px-2 text-slate-500 font-semibold bg-rose-50/50 border-r border-slate-300">Low</th>

            {/* Strangle Side */}
            <th className="py-2 px-3 text-indigo-900 font-bold bg-indigo-50/70">Strangle LTP</th>
            <th
              className="py-2 px-3 text-indigo-800 font-bold bg-indigo-50/70 border-r border-indigo-100"
              title="Strangle price change from the latest 3-min checkpoint (09:15, 09:18, 09:21...)"
            >
              3m Chg
            </th>
            <th className="py-2 px-3 text-slate-700 font-bold bg-indigo-50/70 border-r border-indigo-100 whitespace-nowrap">Decay (%)</th>
            <th className="py-2 px-3 text-slate-700 font-bold bg-indigo-50/90">1-Click Strangle</th>
          </tr>
        </thead>

        <tbody className="divide-y divide-slate-100 text-xs">
          {isLoading ? (
            Array.from({ length: 6 }).map((_, idx) => (
              <tr key={`skeleton-${idx}`} className="animate-pulse bg-slate-50/50">
                {Array.from({ length: 17 }).map((__, cIdx) => (
                  <td key={cIdx} className="py-2.5 px-2">
                    <div className="h-4 bg-slate-200/70 rounded mx-auto w-12" />
                  </td>
                ))}
              </tr>
            ))
          ) : (
            displayPairs.map((pair) => {
              const { ceRow, peRow } = pair;
              const cePos = getStrikePosition(pair.ceStrike, 'CE', ceRow.ce_symbol);
              const pePos = getStrikePosition(pair.peStrike, 'PE', peRow.pe_symbol);
              const hasPosition = Boolean(cePos || pePos);
              const bothInPosition = Boolean(cePos && pePos);
              const blink = tickBlinks[pair.key] || {};

              const ceDeltaVal = deltaByStrike[pair.ceStrike]?.ce?.delta;
              const peDeltaVal = deltaByStrike[pair.peStrike]?.pe?.delta;
              const ceDeltaStr = ceDeltaVal !== null && ceDeltaVal !== undefined ? ceDeltaVal.toFixed(2) : '--';
              const peDeltaStr = peDeltaVal !== null && peDeltaVal !== undefined ? peDeltaVal.toFixed(2) : '--';
              const netDelta =
                ceDeltaVal !== null && ceDeltaVal !== undefined && peDeltaVal !== null && peDeltaVal !== undefined
                  ? ceDeltaVal + peDeltaVal
                  : null;
              const ceIvStr = deltaByStrike[pair.ceStrike]?.ce?.iv ? `${(deltaByStrike[pair.ceStrike].ce.iv * 100).toFixed(1)}%` : '--';
              const peIvStr = deltaByStrike[pair.peStrike]?.pe?.iv ? `${(deltaByStrike[pair.peStrike].pe.iv * 100).toFixed(1)}%` : '--';

              const ceDiff = ceRow.ce_prev_close > 0 ? ceRow.ce_ltp - ceRow.ce_prev_close : 0;
              const ceColorClass = ceDiff > 0.001 ? 'text-emerald-600 font-bold' : ceDiff < -0.001 ? 'text-rose-600 font-bold' : 'text-slate-800 font-bold';

              const peDiff = peRow.pe_prev_close > 0 ? peRow.pe_ltp - peRow.pe_prev_close : 0;
              const peColorClass = peDiff > 0.001 ? 'text-emerald-600 font-bold' : peDiff < -0.001 ? 'text-rose-600 font-bold' : 'text-slate-800 font-bold';

              const decayPositive = pair.decayPts >= 0;
              const isDown3m = pair.chg3mPts < -0.05;
              const isUp3m = pair.chg3mPts > 0.05;
              const winLabel = pair.refTime
                ? `vs ${pair.refTime}`
                : pair.winSec >= 150
                  ? '3m'
                  : pair.winSec >= 60
                    ? `${Math.round(pair.winSec / 60)}m`
                    : pair.winSec > 0
                      ? `${pair.winSec}s`
                      : '3m';

              const isShortStrangle =
                bothInPosition &&
                (cePos.action === 'SELL' || cePos.qty < 0) &&
                (pePos.action === 'SELL' || pePos.qty < 0);
              const ceLots = cePos ? Math.abs(cePos.lots || Math.round(Math.abs(cePos.qty || 0) / lotSize)) : 0;
              const peLots = pePos ? Math.abs(pePos.lots || Math.round(Math.abs(pePos.qty || 0) / lotSize)) : 0;
              const pairedLots = isShortStrangle ? Math.min(ceLots, peLots) : 0;
              const rowRules = rulesByPair[pair.key] || [];
              const canManageLive = !isPaperMode && isShortStrangle && pairedLots > 0;

              return (
                <tr
                  key={pair.key}
                  className={`transition-colors duration-150 hover:bg-slate-50/90 ${
                    bothInPosition || pair.isPinned
                      ? 'bg-amber-50/40 ring-1 ring-amber-300/60'
                      : hasPosition
                        ? 'bg-amber-50/25'
                        : ''
                  }`}
                >
                  {/* 1. CE Low */}
                  <td className="py-2 px-2 tabular-nums text-slate-500 bg-blue-50/20">₹{Number(ceRow.ce_low || 0).toFixed(2)}</td>
                  {/* 2. CE High */}
                  <td className="py-2 px-2 tabular-nums text-slate-500 bg-blue-50/20">₹{Number(ceRow.ce_high || 0).toFixed(2)}</td>
                  {/* 3. CE Delta */}
                  <td
                    className="py-2 px-2 tabular-nums font-semibold text-blue-700 bg-blue-50/30 border-r border-blue-100"
                    title={`CE Delta: ${ceDeltaStr} | Implied Vol: ${ceIvStr}`}
                  >
                    {ceDeltaStr}
                  </td>
                  {/* 4. CE LTP */}
                  <td
                    className={`relative py-1.5 px-2 tabular-nums font-bold border-r transition-colors ${
                      cePos ? 'bg-amber-50/50 border-amber-200/60' : `${ceColorClass} bg-blue-50/40 border-blue-100`
                    }`}
                  >
                    {blink.ceDir && (
                      <span
                        key={`ce-${pair.key}-${blink.ceSeq}`}
                        className={`tick-blink-layer ${blink.ceDir === 'up' ? 'tick-blink-up' : 'tick-blink-down'}`}
                      />
                    )}
                    <div className="relative z-10">
                      {cePos ? (
                        <div
                          title={`In Position: ${cePos.action} ${ceLots}L @ BEP ₹${(cePos.bep || cePos.avg_price || 0).toFixed(2)} | PnL: ₹${(cePos.pnl || 0).toFixed(2)}`}
                          className="inline-flex items-center justify-center gap-1.5 px-2 py-0.5 rounded-full bg-gradient-to-r from-amber-400/25 via-yellow-300/35 to-amber-500/25 backdrop-blur-md border border-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.4)] text-amber-950 font-black cursor-default select-none"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse flex-shrink-0" />
                          <span className={`tabular-nums ${ceColorClass}`}>₹{Number(ceRow.ce_ltp || 0).toFixed(2)}</span>
                          <span
                            className={`text-[10px] font-extrabold px-1 py-0.2 rounded-full uppercase leading-none ${
                              cePos.action === 'BUY' ? 'bg-blue-600 text-white' : 'bg-rose-600 text-white'
                            }`}
                          >
                            {cePos.action === 'BUY' ? 'B' : 'S'} {ceLots}L
                          </span>
                        </div>
                      ) : (
                        <span className={ceColorClass}>₹{Number(ceRow.ce_ltp || 0).toFixed(2)}</span>
                      )}
                    </div>
                  </td>
                  {/* 5. CE B/S */}
                  <td className="py-1.5 px-2 border-r border-blue-100 bg-blue-50/30">
                    <div className="flex items-center justify-center gap-1">
                      <button
                        onClick={() => onSingleOrder(ceRow.ce_symbol, 'BUY', ceRow.ce_ltp, pair.ceStrike, 'CE')}
                        className="px-2 py-0.5 text-xs font-bold rounded btn-buy shadow-xs cursor-pointer active:scale-95"
                        title={`Buy ${universalLots}L (${orderQty} Qty) ${pair.ceStrike} CE`}
                      >
                        B
                      </button>
                      <button
                        onClick={() => onSingleOrder(ceRow.ce_symbol, 'SELL', ceRow.ce_ltp, pair.ceStrike, 'CE')}
                        className="px-2 py-0.5 text-xs font-bold rounded btn-sell shadow-xs cursor-pointer active:scale-95 flex items-center justify-center gap-0.5"
                        title={`Sell ${universalLots}L (${orderQty} Qty) ${pair.ceStrike} CE${useHedge ? ' with Auto-Hedge' : ''}`}
                      >
                        {useHedge && <Shield className="w-2.5 h-2.5 text-emerald-200" />}
                        <span>S</span>
                      </button>
                    </div>
                  </td>
                  {/* 6. CE Strike */}
                  <td className="py-2 px-3 tabular-nums font-extrabold text-blue-950 bg-blue-100/40 border-r border-slate-300">
                    {pair.ceStrike}
                  </td>

                  {/* 7. Center Pair Info */}
                  <td className="py-1.5 px-2.5 tabular-nums border-r border-slate-300 bg-slate-100/60">
                    <div className="flex flex-col items-center justify-center leading-tight gap-0.5">
                      {pair.isPinned ? (
                        <span className="text-[10px] font-black px-1.5 py-0.2 rounded-full bg-amber-500 text-amber-950 uppercase tracking-wider">
                          ACTIVE POS
                        </span>
                      ) : matchMode === 'symmetric' ? (
                        <span className="text-[11px] font-black text-slate-800">
                          ±{pair.offsetSteps}S <span className="text-slate-500 font-semibold">({pair.widthPts} pts)</span>
                        </span>
                      ) : (
                        <span className="text-[11px] font-black text-indigo-900">
                          {pair.widthPts} pts{' '}
                          <span className="text-[10px] font-bold text-indigo-600">(Δ₹{pair.priceDiff.toFixed(1)})</span>
                        </span>
                      )}
                      {netDelta !== null && (
                        <span
                          className={`text-[10px] font-bold ${
                            Math.abs(netDelta) <= 0.06 ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                          title="Net Pair Delta (CE Δ + PE Δ)"
                        >
                          Net Δ: {netDelta >= 0 ? '+' : ''}{netDelta.toFixed(2)}
                        </span>
                      )}
                    </div>
                  </td>

                  {/* 8. PE Strike */}
                  <td className="py-2 px-3 tabular-nums font-extrabold text-rose-950 bg-rose-100/40 border-r border-rose-100">
                    {pair.peStrike}
                  </td>
                  {/* 9. PE B/S */}
                  <td className="py-1.5 px-2 border-r border-rose-100 bg-rose-50/30">
                    <div className="flex items-center justify-center gap-1">
                      <button
                        onClick={() => onSingleOrder(peRow.pe_symbol, 'BUY', peRow.pe_ltp, pair.peStrike, 'PE')}
                        className="px-2 py-0.5 text-xs font-bold rounded btn-buy shadow-xs cursor-pointer active:scale-95"
                        title={`Buy ${universalLots}L (${orderQty} Qty) ${pair.peStrike} PE`}
                      >
                        B
                      </button>
                      <button
                        onClick={() => onSingleOrder(peRow.pe_symbol, 'SELL', peRow.pe_ltp, pair.peStrike, 'PE')}
                        className="px-2 py-0.5 text-xs font-bold rounded btn-sell shadow-xs cursor-pointer active:scale-95 flex items-center justify-center gap-0.5"
                        title={`Sell ${universalLots}L (${orderQty} Qty) ${pair.peStrike} PE${useHedge ? ' with Auto-Hedge' : ''}`}
                      >
                        {useHedge && <Shield className="w-2.5 h-2.5 text-emerald-200" />}
                        <span>S</span>
                      </button>
                    </div>
                  </td>
                  {/* 10. PE LTP */}
                  <td
                    className={`relative py-1.5 px-2 tabular-nums font-bold border-r transition-colors ${
                      pePos ? 'bg-amber-50/50 border-amber-200/60' : `${peColorClass} bg-rose-50/40 border-rose-100`
                    }`}
                  >
                    {blink.peDir && (
                      <span
                        key={`pe-${pair.key}-${blink.peSeq}`}
                        className={`tick-blink-layer ${blink.peDir === 'up' ? 'tick-blink-up' : 'tick-blink-down'}`}
                      />
                    )}
                    <div className="relative z-10">
                      {pePos ? (
                        <div
                          title={`In Position: ${pePos.action} ${peLots}L @ BEP ₹${(pePos.bep || pePos.avg_price || 0).toFixed(2)} | PnL: ₹${(pePos.pnl || 0).toFixed(2)}`}
                          className="inline-flex items-center justify-center gap-1.5 px-2 py-0.5 rounded-full bg-gradient-to-r from-amber-400/25 via-yellow-300/35 to-amber-500/25 backdrop-blur-md border border-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.4)] text-amber-950 font-black cursor-default select-none"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse flex-shrink-0" />
                          <span className={`tabular-nums ${peColorClass}`}>₹{Number(peRow.pe_ltp || 0).toFixed(2)}</span>
                          <span
                            className={`text-[10px] font-extrabold px-1 py-0.2 rounded-full uppercase leading-none ${
                              pePos.action === 'BUY' ? 'bg-blue-600 text-white' : 'bg-rose-600 text-white'
                            }`}
                          >
                            {pePos.action === 'BUY' ? 'B' : 'S'} {peLots}L
                          </span>
                        </div>
                      ) : (
                        <span className={peColorClass}>₹{Number(peRow.pe_ltp || 0).toFixed(2)}</span>
                      )}
                    </div>
                  </td>
                  {/* 11. PE Delta */}
                  <td
                    className="py-2 px-2 tabular-nums font-semibold text-rose-700 bg-rose-50/30 border-r border-rose-100"
                    title={`PE Delta: ${peDeltaStr} | Implied Vol: ${peIvStr}`}
                  >
                    {peDeltaStr}
                  </td>
                  {/* 12. PE High */}
                  <td className="py-2 px-2 tabular-nums text-slate-500 bg-rose-50/20">₹{Number(peRow.pe_high || 0).toFixed(2)}</td>
                  {/* 13. PE Low */}
                  <td className="py-2 px-2 tabular-nums text-slate-500 bg-rose-50/20 border-r border-slate-300">
                    ₹{Number(peRow.pe_low || 0).toFixed(2)}
                  </td>

                  {/* 14. Combined Strangle LTP */}
                  <td
                    className={`relative py-1.5 px-2 tabular-nums font-extrabold transition-colors ${
                      bothInPosition ? 'bg-amber-50/50' : 'text-indigo-900 bg-indigo-50/30'
                    }`}
                  >
                    {blink.stDir && (
                      <span
                        key={`st-${pair.key}-${blink.stSeq}`}
                        className={`tick-blink-layer ${blink.stDir === 'up' ? 'tick-blink-up' : 'tick-blink-down'}`}
                      />
                    )}
                    <div className="relative z-10">
                      {bothInPosition ? (
                        <div
                          title="Active Strangle (Both PE & CE in Position)"
                          className="inline-flex items-center justify-center gap-1.5 px-2.5 py-0.5 rounded-full bg-gradient-to-r from-amber-400/25 via-yellow-300/35 to-amber-500/25 backdrop-blur-md border border-amber-400 shadow-[0_0_10px_rgba(245,158,11,0.45)] text-amber-950 font-black select-none"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse flex-shrink-0" />
                          <span className="tabular-nums">₹{pair.strangleLtp.toFixed(2)}</span>
                          <span className="text-[10px] font-extrabold px-1.5 py-0.2 rounded-full bg-indigo-600 text-white uppercase leading-none">
                            STRANGLE
                          </span>
                        </div>
                      ) : (
                        <span>₹{pair.strangleLtp.toFixed(2)}</span>
                      )}
                    </div>
                  </td>

                  {/* 15. 3m Chg */}
                  <td className="py-2 px-2.5 tabular-nums font-semibold border-r border-indigo-100 bg-indigo-50/30">
                    <span
                      title={
                        pair.refLtp > 0
                          ? `${pair.refTime ? `Saved @ ${pair.refTime}` : `Last ${winLabel}`}: ₹${pair.refLtp.toFixed(2)} → ₹${pair.strangleLtp.toFixed(2)}`
                          : 'Tracking 3-min checkpoint strangle movement'
                      }
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap ${
                        isDown3m
                          ? 'text-emerald-700 bg-emerald-100/80 border border-emerald-200/80'
                          : isUp3m
                            ? 'text-rose-700 bg-rose-100/80 border border-rose-200/80'
                            : 'text-slate-500 bg-slate-100/80 border border-slate-200/70'
                      }`}
                    >
                      {isDown3m ? (
                        <>
                          <span>▼</span>
                          <span>−₹{Math.abs(pair.chg3mPts).toFixed(2)}</span>
                          <span className="text-[10px] font-semibold opacity-80">({pair.chg3mPct.toFixed(2)}%)</span>
                          {pair.refTime && <span className="text-[9px] font-bold opacity-70">{pair.refTime}</span>}
                        </>
                      ) : isUp3m ? (
                        <>
                          <span>▲</span>
                          <span>+₹{pair.chg3mPts.toFixed(2)}</span>
                          <span className="text-[10px] font-semibold opacity-80">(+{pair.chg3mPct.toFixed(2)}%)</span>
                          {pair.refTime && <span className="text-[9px] font-bold opacity-70">{pair.refTime}</span>}
                        </>
                      ) : (
                        <>
                          <span>•</span>
                          <span>₹0.00</span>
                          <span className="text-[10px] font-normal opacity-75">({winLabel})</span>
                        </>
                      )}
                    </span>
                  </td>

                  {/* 16. Decay (%) */}
                  <td className="py-2 px-3 tabular-nums font-semibold border-r border-indigo-100 bg-indigo-50/30 whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap ${
                        decayPositive ? 'text-emerald-700 bg-emerald-100/70' : 'text-rose-700 bg-rose-100/70'
                      }`}
                    >
                      <span>{decayPositive ? '▼' : '▲'}</span>
                      <span>
                        {decayPositive ? '+' : ''}
                        {pair.decayPct.toFixed(2)}%
                      </span>
                      <span className="text-[10px] font-normal opacity-75">
                        ({pair.decayPts > 0 ? '+' : ''}
                        {pair.decayPts.toFixed(1)} pts)
                      </span>
                    </span>
                  </td>

                  {/* 17. 1-Click Strangle Actions + Live Combined Target/SL & Book */}
                  <td className="py-1.5 px-3 bg-indigo-50/50">
                    <div className="flex flex-col items-center justify-center gap-1">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          onClick={() => onStrangleOrder(pair, 'SELL')}
                          className="px-3 py-1 text-xs font-extrabold rounded-md btn-straddle-sell cursor-pointer active:scale-95 flex items-center gap-1 whitespace-nowrap"
                          title={`1-Click SELL Strangle (${universalLots}L / ${orderQty} Qty): Sells ${pair.peStrike} PE & ${pair.ceStrike} CE simultaneously`}
                        >
                          {useHedge && <Shield className="w-3 h-3 text-emerald-300" />}
                          <span>SELL STRANGLE</span>
                        </button>
                        <button
                          onClick={() => onStrangleOrder(pair, 'BUY')}
                          className="px-2 py-1 text-xs font-bold rounded-md bg-slate-200 text-slate-700 hover:bg-slate-300 cursor-pointer active:scale-95"
                          title={`1-Click BUY Strangle (${universalLots}L): Buys ${pair.peStrike} PE & ${pair.ceStrike} CE`}
                        >
                          B
                        </button>
                        {canManageLive && (
                          <button
                            ref={(el) => {
                              if (el) triggerBtnRefs.current[pair.key] = el;
                            }}
                            type="button"
                            onClick={() => openManagePopover(pair, pairedLots)}
                            className={`px-2 py-1 text-[11px] font-extrabold rounded-md border cursor-pointer active:scale-95 flex items-center gap-1 transition-colors whitespace-nowrap ${
                              managePairKey === pair.key
                                ? 'bg-indigo-700 text-white border-indigo-800 shadow-sm'
                                : 'bg-amber-100 text-amber-950 border-amber-400 hover:bg-amber-200 shadow-2xs'
                            }`}
                            title={`Book partial/full lots or set Combined Strangle Target & SL (${pairedLots}L open)`}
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
                                title={`${rule.rule_type}: Book ${rule.lots}L when Strangle ${isTgt ? '≤' : '≥'} ₹${Number(rule.trigger_price).toFixed(2)}${rule.book_hedges ? ' + Hedges' : ''}`}
                              >
                                <span>{isTgt ? '🎯' : '🛑'}</span>
                                <span>{rule.lots}L@₹{Number(rule.trigger_price).toFixed(1)}</span>
                                {rule.book_hedges && <Shield className="w-2.5 h-2.5 opacity-75" />}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onDeleteStrangleRule && onDeleteStrangleRule(rule.id);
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
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>

      {/* Portal Popover for Live Combined Strangle Target / SL / Partial Book */}
      {!isPaperMode && managePairKey !== null && (() => {
        const activePair = displayPairs.find((p) => p.key === managePairKey);
        if (!activePair) return null;
        const cePos = getStrikePosition(activePair.ceStrike, 'CE', activePair.ceRow.ce_symbol);
        const pePos = getStrikePosition(activePair.peStrike, 'PE', activePair.peRow.pe_symbol);
        if (!cePos || !pePos) return null;

        const ceLots = Math.abs(cePos.lots || Math.round(Math.abs(cePos.qty || 0) / lotSize));
        const peLots = Math.abs(pePos.lots || Math.round(Math.abs(pePos.qty || 0) / lotSize));
        const pairedLots = Math.min(ceLots, peLots);
        if (pairedLots <= 0) return null;

        const soldAvgStrangle = (Number(cePos.avg_price) || 0) + (Number(pePos.avg_price) || 0);
        const liveStrangleLtp = Number(activePair.strangleLtp) || 0;
        const rowRules = rulesByPair[activePair.key] || [];
        const { ceHedge, peHedge } = findMatchingHedges(activePair.peStrike, activePair.ceStrike);
        const validLots = Math.max(1, Math.min(pairedLots, parseInt(bookLotsInput, 10) || 1));

        const handleSubmitRule = async (ruleType) => {
          const rawStr = ruleType === 'TARGET' ? targetRateInput : slRateInput;
          const val = parseFloat(rawStr);
          if (!val || val <= 0) {
            setPopoverError(`Enter a valid ${ruleType === 'TARGET' ? 'Target' : 'SL'} Strangle rate.`);
            return;
          }
          if (liveStrangleLtp > 0 && ruleType === 'TARGET' && val >= liveStrangleLtp) {
            setPopoverError(`Target (₹${val.toFixed(2)}) must be below live Strangle LTP (₹${liveStrangleLtp.toFixed(2)}).`);
            return;
          }
          if (liveStrangleLtp > 0 && ruleType === 'SL' && val <= liveStrangleLtp) {
            setPopoverError(`SL (₹${val.toFixed(2)}) must be above live Strangle LTP (₹${liveStrangleLtp.toFixed(2)}).`);
            return;
          }
          setPopoverError('');
          setIsSubmitting(true);
          try {
            const ok = onAddStrangleRule && (await onAddStrangleRule({
              instrument: activeInstrument,
              pe_strike: activePair.peStrike,
              ce_strike: activePair.ceStrike,
              ce_symbol: activePair.ceRow.ce_symbol,
              pe_symbol: activePair.peRow.pe_symbol,
              rule_type: ruleType,
              trigger_price: val,
              lots: validLots,
              book_hedges: bookHedgesChecked,
              hedge_distance: hedgeDistance,
              hedge_ce_symbol: ceHedge?.symbol || null,
              hedge_pe_symbol: peHedge?.symbol || null
            }));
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
            const ok = onBookStrangleNow && (await onBookStrangleNow({
              instrument: activeInstrument,
              pe_strike: activePair.peStrike,
              ce_strike: activePair.ceStrike,
              ce_symbol: activePair.ceRow.ce_symbol,
              pe_symbol: activePair.peRow.pe_symbol,
              lots: validLots,
              ce_ltp: activePair.ceRow.ce_ltp,
              pe_ltp: activePair.peRow.pe_ltp,
              book_hedges: bookHedgesChecked,
              hedge_distance: hedgeDistance,
              hedge_ce_symbol: ceHedge?.symbol || null,
              hedge_pe_symbol: peHedge?.symbol || null
            }));
            if (ok && validLots >= pairedLots) {
              setManagePairKey(null);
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
            className="w-[325px] rounded-xl border border-slate-200 bg-white shadow-2xl p-3 text-left text-xs text-slate-800"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2 mb-2.5">
              <div>
                <div className="font-black text-slate-900 text-xs flex items-center gap-1.5">
                  <span>{activeInstrument} {activePair.peStrike}P + {activePair.ceStrike}C</span>
                  <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-extrabold">
                    {pairedLots}L Open
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                  Sold Avg: <b className="text-slate-700">₹{soldAvgStrangle.toFixed(2)}</b> • Live:{' '}
                  <b className="text-indigo-700">₹{liveStrangleLtp.toFixed(2)}</b>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setManagePairKey(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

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

            <div className="space-y-2 mb-2.5">
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  step="0.05"
                  placeholder={`Target ≤ ₹${Math.max(0.05, liveStrangleLtp - 5).toFixed(0)}`}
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
                  placeholder={`SL ≥ ₹${(liveStrangleLtp + 10).toFixed(0)}`}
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
                          onClick={() => onDeleteStrangleRule && onDeleteStrangleRule(rule.id)}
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
