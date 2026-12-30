import React from 'react';
import { TrendingUp, TrendingDown, Clock } from 'lucide-react';

export default function TickerBar({
  niftyData,
  sensexData,
  strikes = [],
  activeInstrument,
  selectedExpiry,
  setSelectedExpiry,
  onOpenMtmChart,
  feedHealth
}) {
  const current = activeInstrument === 'NIFTY' ? niftyData : sensexData;
  const isPositive = (current?.spot_change || 0) >= 0;
  const isSensex = activeInstrument === 'SENSEX';
  const spotLtp = Number(current?.spot_ltp) || 0;

  // Compute lowest-straddle-price strike from visible strikes as resilient fallback
  const lowestStrikeRow = React.useMemo(() => {
    if (!Array.isArray(strikes) || strikes.length === 0) return null;
    const validRows = strikes.filter(
      (r) =>
        r &&
        (isSensex ? r.strike > 50000 : r.strike < 50000) &&
        Number(r.ce_ltp) > 0 &&
        Number(r.pe_ltp) > 0
    );
    if (validRows.length === 0) return null;

    let best = validRows[0];
    let bestPrice = Number(best.ce_ltp) + Number(best.pe_ltp);
    let bestDist = spotLtp > 0 ? Math.abs(best.strike - spotLtp) : 0;

    for (let i = 1; i < validRows.length; i++) {
      const r = validRows[i];
      const p = Number(r.ce_ltp) + Number(r.pe_ltp);
      const dist = spotLtp > 0 ? Math.abs(r.strike - spotLtp) : 0;
      if (p < bestPrice - 0.001 || (Math.abs(p - bestPrice) <= 0.001 && dist < bestDist)) {
        best = r;
        bestPrice = p;
        bestDist = dist;
      }
    }
    return {
      strike: best.strike,
      straddle_ltp: Math.round(bestPrice * 100) / 100,
      ce_ltp: Number(best.ce_ltp),
      pe_ltp: Number(best.pe_ltp),
      straddle_3m_change_pts: Number(best.straddle_3m_change_pts || 0),
      straddle_3m_change_pct: Number(best.straddle_3m_change_pct || 0),
      straddle_3m_ref_ltp: Number(best.straddle_3m_ref_ltp || 0),
      straddle_3m_ref_time: best.straddle_3m_ref_time || '',
      straddle_3m_window_sec: Number(best.straddle_3m_window_sec || 0)
    };
  }, [strikes, isSensex, spotLtp]);

  const atmRow = Array.isArray(strikes)
    ? (strikes.find((r) => r.strike === current?.atm_strike) || strikes.find((r) => r.is_atm))
    : null;

  const hasBackendLowest =
    typeof current?.lowest_atm_strike === 'number' &&
    current.lowest_atm_strike > 0 &&
    typeof current?.lowest_atm_straddle_ltp === 'number' &&
    current.lowest_atm_straddle_ltp > 0;

  const displayAtmStrike = hasBackendLowest
    ? current.lowest_atm_strike
    : (lowestStrikeRow?.strike ?? current?.atm_strike);

  const atmPrice = hasBackendLowest
    ? current.lowest_atm_straddle_ltp
    : (lowestStrikeRow?.straddle_ltp ??
      (typeof current?.atm_straddle_ltp === 'number' && current.atm_straddle_ltp > 0
        ? current.atm_straddle_ltp
        : (typeof atmRow?.straddle_ltp === 'number' && atmRow.straddle_ltp > 0 ? atmRow.straddle_ltp : null)));

  const atmCeLtp = hasBackendLowest
    ? current.lowest_atm_ce_ltp
    : (lowestStrikeRow?.ce_ltp ?? (typeof current?.atm_ce_ltp === 'number' ? current.atm_ce_ltp : atmRow?.ce_ltp));
  const atmPeLtp = hasBackendLowest
    ? current.lowest_atm_pe_ltp
    : (lowestStrikeRow?.pe_ltp ?? (typeof current?.atm_pe_ltp === 'number' ? current.atm_pe_ltp : atmRow?.pe_ltp));

  const matchedDisplayRow = Array.isArray(strikes)
    ? strikes.find((r) => r && r.strike === displayAtmStrike)
    : null;
  const atm3mPts = Number(
    matchedDisplayRow?.straddle_3m_change_pts ??
      (hasBackendLowest
        ? current?.lowest_atm_straddle_3m_change_pts
        : lowestStrikeRow?.straddle_3m_change_pts) ??
      0
  );
  const atm3mPct = Number(
    matchedDisplayRow?.straddle_3m_change_pct ??
      (hasBackendLowest
        ? current?.lowest_atm_straddle_3m_change_pct
        : lowestStrikeRow?.straddle_3m_change_pct) ??
      0
  );
  const atm3mWinSec = Number(
    matchedDisplayRow?.straddle_3m_window_sec ??
      (hasBackendLowest
        ? current?.lowest_atm_straddle_3m_window_sec
        : lowestStrikeRow?.straddle_3m_window_sec) ??
      0
  );
  const atm3mRefLtp = Number(
    matchedDisplayRow?.straddle_3m_ref_ltp ??
      (hasBackendLowest
        ? current?.lowest_atm_straddle_3m_ref_ltp
        : lowestStrikeRow?.straddle_3m_ref_ltp) ??
      0
  );
  const atm3mRefTime =
    matchedDisplayRow?.straddle_3m_ref_time ||
    (hasBackendLowest ? current?.lowest_atm_straddle_3m_ref_time : lowestStrikeRow?.straddle_3m_ref_time) ||
    '';
  const atm3mWinLabel = atm3mRefTime
    ? `vs ${atm3mRefTime}`
    : atm3mWinSec >= 150 ? '3m' : atm3mWinSec >= 60 ? `${Math.round(atm3mWinSec / 60)}m` : atm3mWinSec > 0 ? `${atm3mWinSec}s` : '3m';
  const isAtm3mDown = atm3mPts < -0.05;
  const isAtm3mUp = atm3mPts > 0.05;
  const atmDayLow = Number(current?.lowest_atm_straddle_day_low || 0);
  const atmDayLowStrike = Number(current?.lowest_atm_straddle_day_low_strike || 0);
  const atmDayLowTime = String(current?.lowest_atm_straddle_day_low_time || '');
  const isAtDayLow =
    atmDayLow > 0 &&
    typeof atmPrice === 'number' &&
    atmPrice > 0 &&
    (Boolean(current?.lowest_atm_straddle_is_day_low) || atmPrice <= atmDayLow + 0.05);
  const pctFromDayLow =
    atmDayLow > 0 && typeof atmPrice === 'number' && atmPrice > atmDayLow
      ? ((atmPrice - atmDayLow) / atmDayLow) * 100
      : 0;
  const isRiseAlertLevel = !isAtDayLow && pctFromDayLow >= 10;
  const isWsStreaming =
    feedHealth?.feed_mode === 'WS_LIVE' ||
    (feedHealth?.is_connected && typeof feedHealth?.seconds_since_last_tick === 'number' && feedHealth.seconds_since_last_tick <= 5);
  const showClosedBadge = Boolean(current?.is_market_closed) && !isWsStreaming;

  return (
    <div className="glass-card mx-4 mt-2 mb-2 px-3 py-2 rounded-xl flex items-center justify-between gap-4 flex-nowrap overflow-x-auto whitespace-nowrap text-xs">
      
      {/* Left: Active Spot Overview */}
      <div className="flex items-center gap-4">
        <div className="flex items-center gap-2">
          <span className="font-bold text-slate-800 text-sm tracking-tight">
            {activeInstrument} SPOT
          </span>
          <span className="tabular-nums text-sm font-bold text-slate-900 bg-white px-2 py-0.5 rounded border border-slate-200 shadow-xs">
            ₹{current?.spot_ltp ? current.spot_ltp.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '---'}
          </span>
          <span
            className={`tabular-nums font-semibold flex items-center gap-0.5 px-1.5 py-0.5 rounded ${
              isPositive
                ? 'text-emerald-700 bg-emerald-50 border border-emerald-200'
                : 'text-rose-700 bg-rose-50 border border-rose-200'
            }`}
          >
            {isPositive ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
            {isPositive ? '+' : ''}{current?.spot_change ? current.spot_change.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '0.00'} ({isPositive ? '+' : ''}{current?.spot_change_pct?.toFixed(2)}%)
          </span>
        </div>

        <div className="h-4 w-px bg-slate-200" />

        {/* High / Low / ATM */}
        <div className="flex items-center gap-3 text-slate-500 font-medium">
          <div>
            <span>H: </span>
            <span className="tabular-nums font-semibold text-slate-700">₹{current?.spot_high ? current.spot_high.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '---'}</span>
          </div>
          <div>
            <span>L: </span>
            <span className="tabular-nums font-semibold text-slate-700">₹{current?.spot_low ? current.spot_low.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '---'}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span>ATM: </span>
            <span
              title={
                displayAtmStrike
                  ? `Synthetic / Lowest-Straddle ATM Strike: ${displayAtmStrike.toLocaleString('en-IN')}${typeof current?.synthetic_future === 'number' && current.synthetic_future > 0 ? ` | Syn Fut: ₹${current.synthetic_future.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : ''}${current?.spot_atm_strike && current.spot_atm_strike !== displayAtmStrike ? ` | Spot ATM: ${current.spot_atm_strike.toLocaleString('en-IN')}` : ''}`
                  : 'Synthetic / Lowest-Straddle ATM Strike'
              }
              className="tabular-nums font-bold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded border border-blue-200"
            >
              {displayAtmStrike ? displayAtmStrike.toLocaleString('en-IN') : '---'}
            </span>
            <span
              title={
                typeof atmPrice === 'number' && typeof atmCeLtp === 'number' && typeof atmPeLtp === 'number'
                  ? `Lowest ATM Straddle Price (${displayAtmStrike}): ₹${atmPrice.toFixed(2)} (CE: ₹${atmCeLtp.toFixed(2)} + PE: ₹${atmPeLtp.toFixed(2)})`
                  : 'Lowest ATM Straddle Price (CE + PE)'
              }
              className="inline-flex items-center gap-1 tabular-nums font-bold text-indigo-700 bg-indigo-50/90 px-2.5 py-0.5 rounded-full border border-indigo-200 shadow-xs"
            >
              <span className="text-[10px] font-semibold text-indigo-500 uppercase tracking-wide">ATM Price:</span>
              <span>
                {typeof atmPrice === 'number' && atmPrice > 0
                  ? `₹${atmPrice.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                  : '---'}
              </span>
            </span>
            {atmDayLow > 0 && (
              isAtDayLow ? (
                <span
                  title={`${activeInstrument} Straddle is at DAY LOW: ₹${atmDayLow.toFixed(2)}${atmDayLowStrike > 0 ? ` (${atmDayLowStrike} ATM)` : ''}${atmDayLowTime ? ` @ ${atmDayLowTime}` : ''}`}
                  className="day-low-badge-glow inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-gradient-to-r from-amber-400 via-yellow-300 to-cyan-300 text-slate-950 border border-amber-500 text-[10px] font-black uppercase tracking-wider shrink-0"
                >
                  <TrendingDown className="w-3 h-3 stroke-[2.8]" />
                  <span>DAY LOW</span>
                </span>
              ) : isRiseAlertLevel ? (
                <span
                  title={`${activeInstrument} Straddle rose +${pctFromDayLow.toFixed(2)}% from Day Low ₹${atmDayLow.toFixed(2)}${atmDayLowStrike > 0 ? ` (${atmDayLowStrike} ATM)` : ''}${atmDayLowTime ? ` hit @ ${atmDayLowTime}` : ''}`}
                  className="rise-from-low-badge-glow inline-flex items-center gap-1 tabular-nums px-2 py-0.5 rounded-full bg-gradient-to-r from-orange-400 via-amber-300 to-rose-400 text-slate-950 border border-orange-500 text-[10px] font-black uppercase tracking-wider shrink-0"
                >
                  <TrendingUp className="w-3 h-3 stroke-[2.8]" />
                  <span>+{pctFromDayLow.toFixed(1)}% vs DL</span>
                </span>
              ) : (
                <span
                  title={`Today's Lowest-ATM Straddle Day Low: ₹${atmDayLow.toFixed(2)}${atmDayLowStrike > 0 ? ` (${atmDayLowStrike} ATM)` : ''}${atmDayLowTime ? ` hit @ ${atmDayLowTime}` : ''}${pctFromDayLow >= 0.1 ? ` · Now +${pctFromDayLow.toFixed(1)}% off DL` : ''}`}
                  className="inline-flex items-center gap-1 tabular-nums px-1.5 py-0.5 rounded-full bg-cyan-50 text-cyan-800 border border-cyan-200 text-[10px] font-bold shrink-0"
                >
                  <span className="uppercase opacity-75">DL:</span>
                  <span>₹{atmDayLow.toFixed(2)}</span>
                </span>
              )
            )}
            {typeof atmPrice === 'number' && atmPrice > 0 && (
              <span
                title={
                  atm3mRefLtp > 0
                    ? `Straddle Price Change (${atm3mRefTime ? `saved @ ${atm3mRefTime}` : atm3mWinLabel}): ₹${atm3mRefLtp.toFixed(2)} → ₹${atmPrice.toFixed(2)} (${atm3mPts >= 0 ? '+' : ''}₹${atm3mPts.toFixed(2)} / ${atm3mPct >= 0 ? '+' : ''}${atm3mPct.toFixed(2)}%)`
                    : `Straddle Price Change (${atm3mWinLabel}): tracking live`
                }
                className={`inline-flex items-center gap-1 tabular-nums font-extrabold px-2 py-0.5 rounded-full border text-[11px] shadow-2xs ${
                  isAtm3mDown
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : isAtm3mUp
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}
              >
                {isAtm3mDown ? (
                  <TrendingDown className="w-3 h-3 text-emerald-600" />
                ) : isAtm3mUp ? (
                  <TrendingUp className="w-3 h-3 text-rose-600" />
                ) : null}
                <span>
                  {isAtm3mDown
                    ? `DOWN -₹${Math.abs(atm3mPts).toFixed(2)} (${atm3mPct.toFixed(2)}%)`
                    : isAtm3mUp
                      ? `UP +₹${atm3mPts.toFixed(2)} (+${atm3mPct.toFixed(2)}%)`
                      : `FLAT ₹0.00`}
                </span>
                <span className="text-[9px] font-bold opacity-75 uppercase">· {atm3mWinLabel}</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Right: Expiry & Engine Indicators */}
      <div className="flex items-center gap-3">
        {/* Expiry Dropdown */}
        <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2 py-1 shadow-xs">
          <Clock className="w-3 h-3 text-slate-400" />
          <span className="text-[11px] font-medium text-slate-500">Expiry:</span>
          <select
            value={selectedExpiry}
            onChange={(e) => setSelectedExpiry(e.target.value)}
            className="text-xs font-semibold text-slate-800 bg-transparent focus:outline-none cursor-pointer"
          >
            <option value="Current Weekly">Current Weekly</option>
            <option value="Next Weekly">Next Weekly</option>
            <option value="Monthly">Monthly</option>
          </select>
        </div>

        {/* Market Status Badge */}
        {showClosedBadge ? (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-300 text-[10px] font-bold">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
            Market Closed{current?.last_saved_time ? ` (${current.last_saved_time})` : ' (Last Saved LTP)'}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            {current?.is_market_closed && isWsStreaming ? 'Pre-Open Live' : 'Market Live'}
          </span>
        )}

        {/* MTM Line Chart Button */}
        <button
          onClick={onOpenMtmChart}
          className="inline-flex items-center px-3 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
          title="Open Real-Time Intraday MTM Line Chart"
        >
          MTM
        </button>
      </div>

    </div>
  );
}
