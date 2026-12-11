import React, { useMemo, useRef } from 'react';
import { Shield } from 'lucide-react';
import { resolveExpiryDate, calculateOptionDelta } from '../utils/greeksHelper';

export default function StraddleTable({
  strikes,
  atmStrike,
  spotLtp,
  expiry,
  strikeRange = 5,
  onSingleOrder,
  onStraddleOrder,
  universalLots,
  activeInstrument,
  useHedge,
  hedgeDistance = 20,
  positions = []
}) {
  const isSensex = activeInstrument === 'SENSEX';
  const lotSize = isSensex ? 20 : 65;
  const step = isSensex ? 100 : 50;
  const orderQty = universalLots * lotSize;
  // Filter out transient mismatched strikes and enforce selected ATM +- strikeRange (default +-5)
  const instStrikes = Array.isArray(strikes)
    ? strikes.filter((row) => (isSensex ? row.strike > 50000 : row.strike < 50000))
    : [];
  const effectiveAtm =
    atmStrike ||
    instStrikes.find((row) => row.is_atm)?.strike ||
    instStrikes[Math.floor(instStrikes.length / 2)]?.strike ||
    0;
  const displayStrikes =
    effectiveAtm > 0 && strikeRange > 0
      ? instStrikes.filter((row) => Math.abs(row.strike - effectiveAtm) <= strikeRange * step)
      : instStrikes;

  const isLoading = displayStrikes.length === 0;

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
      // 1. Direct strike match with option type
      if (p.strike && Number(p.strike) === Number(strike)) {
        const pType = (p.option_type || (p.symbol && p.symbol.includes('CE') ? 'CE' : 'PE')).toUpperCase();
        if (pType === optType.toUpperCase()) return true;
      }
      // 2. Direct symbol match
      if (symbol && (p.symbol === symbol || p.id === symbol)) {
        return true;
      }
      // 3. String search in symbol
      const sym = (p.symbol || '').toUpperCase();
      return sym.includes(String(strike)) && sym.includes(optType.toUpperCase());
    });
  };

  return (
    <div className="mx-4 mb-20 overflow-x-auto rounded-xl glass-panel border border-slate-200/80 shadow-md transition-all">
      <table className="w-full text-center border-collapse">
        {/* Table Header: 2-Tier Professional Institutional Layout */}
        <thead className="bg-slate-100/95 shadow-xs">
          {/* Tier 1: Primary Group Headers */}
          <tr className="border-b border-slate-300 text-xs font-black uppercase tracking-wider">
            <th colSpan={5} className="py-2 px-3 bg-blue-100/90 text-blue-900 border-r border-slate-300">
              CALL OPTIONS (CE)
            </th>
            <th className="py-2 px-4 bg-slate-200 text-slate-900 border-r border-slate-300 font-extrabold">
              STRIKE
            </th>
            <th colSpan={5} className="py-2 px-3 bg-rose-100/90 text-rose-900 border-r border-slate-300">
              PUT OPTIONS (PE)
            </th>
            <th colSpan={4} className="py-2 px-3 bg-indigo-100/90 text-indigo-900">
              STRADDLE (CE + PE)
            </th>
          </tr>

          {/* Tier 2: Specific Column Names */}
          <tr className="border-b border-slate-200 bg-slate-50 text-xs font-bold text-slate-600 tracking-wider uppercase">
            {/* Call Side */}
            <th className="py-2 px-2 text-slate-500 font-semibold bg-blue-50/50">Low</th>
            <th className="py-2 px-2 text-slate-500 font-semibold bg-blue-50/50">High</th>
            <th className="py-2 px-2 text-blue-700 font-semibold bg-blue-50/60 border-r border-blue-100">Delta</th>
            <th className="py-2 px-3 text-blue-900 font-bold bg-blue-50/80 border-r border-blue-100">CE LTP</th>
            <th className="py-2 px-2 bg-blue-50/80 border-r border-slate-300">Buy / Sell</th>

            {/* Strike */}
            <th className="py-2 px-4 text-slate-800 font-extrabold bg-slate-100 border-r border-slate-300">Strike</th>

            {/* Put Side */}
            <th className="py-2 px-2 bg-rose-50/80 border-r border-rose-100">Buy / Sell</th>
            <th className="py-2 px-3 text-rose-900 font-bold bg-rose-50/80 border-r border-rose-100">PE LTP</th>
            <th className="py-2 px-2 text-rose-700 font-semibold bg-rose-50/60 border-r border-rose-100">Delta</th>
            <th className="py-2 px-2 text-slate-500 font-semibold bg-rose-50/50">High</th>
            <th className="py-2 px-2 text-slate-500 font-semibold bg-rose-50/50 border-r border-slate-300">Low</th>

            {/* Straddle Side */}
            <th className="py-2 px-3 text-indigo-900 font-bold bg-indigo-50/70">Straddle LTP</th>
            <th className="py-2 px-3 text-indigo-800 font-bold bg-indigo-50/70 border-r border-indigo-100" title="Straddle price change from the latest 3-min checkpoint (09:15, 09:18, 09:21...)">
              3m Chg
            </th>
            <th className="py-2 px-3 text-slate-700 font-bold bg-indigo-50/70 border-r border-indigo-100">Decay (%)</th>
            <th className="py-2 px-3 text-slate-700 font-bold bg-indigo-50/90">1-Click Straddle</th>
          </tr>
        </thead>

        {/* Table Body */}
        <tbody className="divide-y divide-slate-100 text-xs">
          {isLoading ? (
            // Skeleton loader to maintain table height smoothly with no layout shifts
            Array.from({ length: 11 }).map((_, idx) => (
              <tr key={`skeleton-${idx}`} className="animate-pulse bg-slate-50/50">
                <td className="py-2.5 px-2 bg-blue-50/20"><div className="h-4 bg-slate-200/70 rounded mx-auto w-12" /></td>
                <td className="py-2.5 px-2 bg-blue-50/20"><div className="h-4 bg-slate-200/70 rounded mx-auto w-12" /></td>
                <td className="py-2.5 px-2 bg-blue-50/30 border-r border-blue-100"><div className="h-4 bg-blue-200/60 rounded mx-auto w-10" /></td>
                <td className="py-2.5 px-3 bg-blue-50/40 border-r border-blue-100"><div className="h-4 bg-blue-200/70 rounded mx-auto w-14" /></td>
                <td className="py-2 px-2 border-r border-slate-300 bg-blue-50/30"><div className="h-5 bg-slate-200 rounded mx-auto w-14" /></td>
                <td className="py-2.5 px-4 bg-slate-100/60 border-r border-slate-300"><div className="h-5 bg-slate-300/80 rounded mx-auto w-16" /></td>
                <td className="py-2 px-2 border-r border-rose-100 bg-rose-50/30"><div className="h-5 bg-slate-200 rounded mx-auto w-14" /></td>
                <td className="py-2.5 px-3 bg-rose-50/40 border-r border-rose-100"><div className="h-4 bg-rose-200/70 rounded mx-auto w-14" /></td>
                <td className="py-2.5 px-2 bg-rose-50/30 border-r border-rose-100"><div className="h-4 bg-rose-200/60 rounded mx-auto w-10" /></td>
                <td className="py-2.5 px-2 bg-rose-50/20"><div className="h-4 bg-slate-200/70 rounded mx-auto w-12" /></td>
                <td className="py-2.5 px-2 bg-rose-50/20 border-r border-slate-300"><div className="h-4 bg-slate-200/70 rounded mx-auto w-12" /></td>
                <td className="py-2.5 px-3 bg-indigo-50/30"><div className="h-4 bg-indigo-200/70 rounded mx-auto w-16" /></td>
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
                  className={`transition-colors duration-150 hover:bg-slate-50/90 ${
                    hasPosition
                      ? 'bg-amber-50/30'
                      : isAtm
                        ? 'bg-amber-50/60 ring-1 ring-amber-300/60 font-semibold'
                        : ''
                  }`}
                >
                  {/* 1. CE Low */}
                  <td className="py-2 px-2 tabular-nums text-slate-500 bg-blue-50/20">
                    ₹{row.ce_low.toFixed(2)}
                  </td>

                  {/* 2. CE High */}
                  <td className="py-2 px-2 tabular-nums text-slate-500 bg-blue-50/20">
                    ₹{row.ce_high.toFixed(2)}
                  </td>

                  {/* 3. CE Delta */}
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

                  {/* 5. Strike Price */}
                  <td
                    className={`py-2 px-4 tabular-nums font-extrabold border-r border-slate-300 transition-colors ${
                      hasPosition
                        ? 'bg-amber-100/60 text-amber-950 ring-1 ring-amber-300'
                        : 'text-slate-900 bg-slate-100/60'
                    }`}
                  >
                    <div className="flex items-center justify-center gap-1.5">
                      <span>{row.strike}</span>
                      {isAtm && (
                        <span className="text-[10px] font-extrabold px-1.5 py-0.2 rounded bg-amber-400 text-amber-950 uppercase tracking-wider shadow-xs animate-pulse">
                          ATM
                        </span>
                      )}
                      {hasPosition && !isAtm && (
                        <span className="text-[10px] font-extrabold px-1.5 py-0.2 rounded-full bg-amber-500 text-amber-950 uppercase tracking-wider shadow-xs">
                          POS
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
                    className="py-2 px-2 tabular-nums font-semibold text-rose-700 bg-rose-50/30 border-r border-rose-100"
                    title={`PE Delta: ${peDeltaStr} | Implied Vol: ${peIvStr}`}
                  >
                    {peDeltaStr}
                  </td>

                  {/* 9. PE High */}
                  <td className="py-2 px-2 tabular-nums text-slate-500 bg-rose-50/20">
                    ₹{row.pe_high.toFixed(2)}
                  </td>

                  {/* 10. PE Low */}
                  <td className="py-2 px-2 tabular-nums text-slate-500 bg-rose-50/20 border-r border-slate-300">
                    ₹{row.pe_low.toFixed(2)}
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

                  {/* 10b. 3-Minute Checkpoint Straddle Price Change */}
                  {(() => {
                    const chgPts = Number(row.straddle_3m_change_pts || 0);
                    const chgPct = Number(row.straddle_3m_change_pct || 0);
                    const refLtp = Number(row.straddle_3m_ref_ltp || 0);
                    const refTime = row.straddle_3m_ref_time || '';
                    const winSec = Number(row.straddle_3m_window_sec || 0);
                    const winLabel = refTime
                      ? `vs ${refTime}`
                      : winSec >= 150 ? '3m' : winSec >= 60 ? `${Math.round(winSec / 60)}m` : winSec > 0 ? `${winSec}s` : '3m';
                    const isDown = chgPts < -0.05;
                    const isUp = chgPts > 0.05;

                    return (
                      <td className="py-2 px-2.5 tabular-nums font-semibold border-r border-indigo-100 bg-indigo-50/30">
                        <span
                          title={
                            refLtp > 0
                              ? `${refTime ? `Saved @ ${refTime}` : `Last ${winLabel}`}: ₹${refLtp.toFixed(2)} → ₹${row.straddle_ltp.toFixed(2)} (${chgPts >= 0 ? '+' : ''}₹${chgPts.toFixed(2)} / ${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}%)`
                              : `Tracking 3-min checkpoint straddle movement`
                          }
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-bold transition-all whitespace-nowrap ${
                            isDown
                              ? 'text-emerald-700 bg-emerald-100/80 border border-emerald-200/80'
                              : isUp
                                ? 'text-rose-700 bg-rose-100/80 border border-rose-200/80'
                                : 'text-slate-500 bg-slate-100/80 border border-slate-200/70'
                          }`}
                        >
                          {isDown ? (
                            <>
                              <span>▼</span>
                              <span>−₹{Math.abs(chgPts).toFixed(2)}</span>
                              <span className="text-[10px] font-semibold opacity-80">({chgPct.toFixed(2)}%)</span>
                              {refTime && <span className="text-[9px] font-bold opacity-70">{refTime}</span>}
                            </>
                          ) : isUp ? (
                            <>
                              <span>▲</span>
                              <span>+₹{chgPts.toFixed(2)}</span>
                              <span className="text-[10px] font-semibold opacity-80">(+{chgPct.toFixed(2)}%)</span>
                              {refTime && <span className="text-[9px] font-bold opacity-70">{refTime}</span>}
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
                    );
                  })()}

                  {/* 11. Straddle Decay (%) */}
                  <td className="py-2 px-3 tabular-nums font-semibold border-r border-indigo-100 bg-indigo-50/30">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-bold transition-all ${
                        decayPositive
                          ? 'text-emerald-700 bg-emerald-100/70'
                          : 'text-rose-700 bg-rose-100/70'
                      }`}
                    >
                      {decayPositive ? '▼ ' : '▲ '}
                      {decayPositive ? '+' : ''}{row.straddle_decay_pct.toFixed(2)}%
                      <span className="text-[10px] font-normal ml-1 opacity-75">
                        ({row.straddle_decay_pts > 0 ? '+' : ''}{row.straddle_decay_pts.toFixed(1)} pts)
                      </span>
                    </span>
                  </td>

                  {/* 12. 1-Click Straddle Action Buttons */}
                  <td className="py-1.5 px-3 bg-indigo-50/50">
                    <div className="flex items-center justify-center gap-1.5">
                      <button
                        onClick={() => onStraddleOrder(row, 'SELL')}
                        className="px-3 py-1 text-xs font-extrabold rounded-md btn-straddle-sell cursor-pointer active:scale-95 flex items-center gap-1"
                        title={`1-Click SELL Straddle (${universalLots} Lots / ${orderQty} Qty): Sells CE & PE simultaneously with MPO`}
                      >
                        {useHedge && <Shield className="w-3 h-3 text-emerald-300" />}
                        <span>SELL STRADDLE</span>
                      </button>
                      <button
                        onClick={() => onStraddleOrder(row, 'BUY')}
                        className="px-2 py-1 text-xs font-bold rounded-md bg-slate-200 text-slate-700 hover:bg-slate-300 cursor-pointer active:scale-95"
                        title={`1-Click BUY Straddle (${universalLots} Lots / ${orderQty} Qty)`}
                      >
                        B
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}