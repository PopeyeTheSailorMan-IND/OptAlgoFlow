import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Shield, Zap, Settings, Wifi, WifiOff, Clock, Activity, ChevronDown, Check, RefreshCw } from 'lucide-react';
import optAlgoIcon from '../assets/optalgoflow-icon.png';

function GlassSelect({ value, options, onChange, title, label, menuAlign = 'right', columns = 1, compact = false }) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState(null);
  const wrapRef = useRef(null);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);

  const updateMenuPos = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setMenuPos(
      menuAlign === 'left'
        ? { top: rect.bottom + 6, left: rect.left }
        : { top: rect.bottom + 6, right: window.innerWidth - rect.right }
    );
  };

  const openMenu = () => {
    updateMenuPos();
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const handleClick = (e) => {
      const inTrigger = wrapRef.current && wrapRef.current.contains(e.target);
      const inMenu = menuRef.current && menuRef.current.contains(e.target);
      if (!inTrigger && !inMenu) setOpen(false);
    };
    const handleKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const handleClose = () => setOpen(false);
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    window.addEventListener('resize', handleClose);
    window.addEventListener('scroll', handleClose, true);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', handleClose);
      window.removeEventListener('scroll', handleClose, true);
    };
  }, [open]);

  const selected = options.find((o) => String(o.value) === String(value));

  return (
    <div ref={wrapRef} className="relative inline-flex">
      <button
        ref={buttonRef}
        type="button"
        title={title}
        onClick={() => (open ? setOpen(false) : openMenu())}
        className={`group inline-flex items-center justify-between gap-1.5 rounded-xl border font-black backdrop-blur-md transition-all duration-150 active:scale-95 focus:outline-none focus:ring-2 focus:ring-indigo-300/60 ${compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5 text-xs'} ${open
          ? 'border-indigo-400 bg-indigo-50/90 text-indigo-700 ring-2 ring-indigo-200/70 shadow-sm'
          : 'border-slate-200/90 bg-white/75 text-slate-700 hover:border-indigo-300 hover:bg-white hover:text-indigo-700 hover:shadow-sm'
          }`}
      >
        <span>{selected ? selected.label : value}</span>
        <ChevronDown className={`w-3.5 h-3.5 transition-transform duration-200 ${open ? 'rotate-180 text-indigo-500' : 'text-slate-400 group-hover:text-indigo-500'}`} />
      </button>

      {open && menuPos && createPortal(
        <div
          ref={menuRef}
          style={{ position: 'fixed', top: menuPos.top, left: menuPos.left, right: menuPos.right, zIndex: 9999, minWidth: columns > 1 ? 176 : 132 }}
          className="rounded-2xl border border-slate-200/90 bg-white/95 backdrop-blur-2xl shadow-[0_18px_45px_-8px_rgba(15,23,42,0.28),0_4px_14px_-2px_rgba(15,23,42,0.12)] p-1.5 animate-in fade-in zoom-in-95 duration-100"
        >
          <div className="px-2 pb-1.5 pt-0.5 text-[9px] font-black uppercase tracking-wider text-slate-400">
            {label || 'Select'}
          </div>
          <div className={columns > 1 ? 'grid grid-cols-3 gap-1' : 'flex flex-col gap-0.5'}>
            {options.map((o) => {
              const isSelected = String(o.value) === String(value);
              return (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => {
                    onChange(o.value);
                    setOpen(false);
                  }}
                  className={`rounded-lg text-xs font-bold transition-all ${columns > 1 ? 'flex items-center justify-center px-1 py-1.5' : 'w-full flex items-center justify-between gap-3 px-2.5 py-1.5 text-left'} ${isSelected
                    ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-sm'
                    : 'text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'
                    }`}
                >
                  <span>{o.label}</span>
                  {columns === 1 && isSelected && <Check className="w-3.5 h-3.5 text-white" />}
                </button>
              );
            })}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

export default function Header({
  activeInstrument,
  setActiveInstrument,
  isPaperMode,
  setIsPaperMode,
  universalLots,
  setUniversalLots,
  useHedge,
  setUseHedge,
  hedgeDistance,
  setHedgeDistance,
  strikeRange,
  setStrikeRange,
  onOpenSettings,
  fyersConnected,
  xtsConnected,
  marginData,
  onConnectFyers,
  lastTickTime,
  feedHealth,
  onOpenMtmChart,
  onOpenDiagnostics,
  onSyncClosingPrices,
  closingSyncBusy = false,
  lastClosingSync = null
}) {
  const [now, setNow] = useState(() => Date.now());
  const [lotsText, setLotsText] = useState(String(universalLots || 1));

  useEffect(() => {
    setLotsText(String(universalLots || 1));
  }, [universalLots]);

  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const { elapsedText, diffSec, receivedAtText } = useMemo(() => {
    if (!lastTickTime) return { elapsedText: '--', diffSec: 999, receivedAtText: '' };
    const tickDate = lastTickTime instanceof Date ? lastTickTime : new Date(lastTickTime);
    const tickMs = tickDate.getTime();
    if (isNaN(tickMs)) return { elapsedText: '--', diffSec: 999, receivedAtText: '' };
    const diff = Math.max(0, Math.floor((now - tickMs) / 1000));
    const timeStr = tickDate.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });

    if (diff < 2) return { elapsedText: '0s ago', diffSec: diff, receivedAtText: timeStr };
    if (diff < 60) return { elapsedText: `${diff}s ago`, diffSec: diff, receivedAtText: timeStr };
    const mins = Math.floor(diff / 60);
    const secs = diff % 60;
    if (mins < 60) {
      return { elapsedText: `${mins}m ${secs}s ago`, diffSec: diff, receivedAtText: timeStr };
    }
    const hrs = Math.floor(mins / 60);
    return { elapsedText: `${hrs}h ${mins % 60}m ago`, diffSec: diff, receivedAtText: timeStr };
  }, [lastTickTime, now]);
  return (
    <header className="glass-panel border-b border-slate-200/80 px-3 py-2">
      <div className="flex items-center justify-between gap-2 flex-nowrap overflow-x-auto">

        {/* Left: Brand with Watch & Instrument Selector */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex flex-col">
            <div className="flex items-center gap-2">
              <img
                src={optAlgoIcon}
                alt="OptAlgoFlow"
                className="w-8 h-8 rounded-lg object-contain shadow-sm"
              />
              <span className="font-bold text-base tracking-tight text-slate-900 leading-none">
                OptAlgoFlow
              </span>
            </div>

            {/* Feed source & last data fetch elapsed timer */}
            {(() => {
              const hasFreshTick = typeof feedHealth?.seconds_since_last_tick === 'number' && feedHealth.seconds_since_last_tick <= 5;
              const rawMode = feedHealth?.feed_mode || (feedHealth?.is_connected ? 'WS_LIVE' : '');
              const feedMode = hasFreshTick && rawMode === 'MARKET_CLOSED' ? 'WS_LIVE' : rawMode;
              const isClosed = feedMode === 'MARKET_CLOSED';
              const isWsLive = feedMode === 'WS_LIVE';
              const isRestSync = feedMode === 'REST_SYNC';
              const isConnecting = feedMode === 'CONNECTING';
              const dotClass = isClosed
                ? 'bg-slate-400'
                : isWsLive && diffSec < 5
                ? 'bg-emerald-500 animate-pulse'
                : isRestSync || isConnecting || diffSec < 15
                ? 'bg-amber-500'
                : 'bg-rose-500';
              const modeLabel = isClosed
                ? 'CLOSED'
                : isWsLive
                ? 'WS'
                : isRestSync
                ? 'REST'
                : isConnecting
                ? 'CONN'
                : feedMode === 'STALLED'
                ? 'STALE'
                : '';

              return (
                <div
                  className="flex items-center gap-1 mt-1 ml-0.5"
                  title={
                    receivedAtText
                      ? `Last tick received at: ${receivedAtText} IST (${elapsedText})${feedHealth?.feed_mode ? ` | Mode: ${feedHealth.feed_mode}` : ''}${feedHealth?.current_tps !== undefined ? ` (${feedHealth.current_tps} tps)` : ''}`
                      : 'Waiting for first live tick'
                  }
                >
                  <button
                    type="button"
                    onClick={onOpenDiagnostics}
                    className="flex items-center gap-1.5 bg-slate-100/90 hover:bg-blue-50 border border-slate-200/90 hover:border-blue-300 px-2 py-0.5 rounded shadow-2xs transition-colors cursor-pointer"
                    title="Click to open Pre-Market & Live Feed Diagnostics Dashboard"
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
                    <Clock className="w-3.5 h-3.5 text-blue-600" />
                    {modeLabel && (
                      <span className={`text-[9px] font-extrabold uppercase tracking-wider px-1 rounded ${
                        isClosed
                          ? 'bg-slate-200 text-slate-600'
                          : isWsLive
                          ? 'bg-emerald-100 text-emerald-700'
                          : isRestSync
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-rose-100 text-rose-700'
                      }`}>
                        {modeLabel}
                      </span>
                    )}
                    <span className="tabular-nums font-mono font-bold text-[11px] text-slate-700 tracking-tight">
                      {isClosed
                        ? (lastClosingSync?.synced_at
                            ? `Closed • Adj: ${lastClosingSync.synced_at.replace(' IST', '')}`
                            : (receivedAtText ? `Market Closed • Last: ${receivedAtText}` : 'Market Closed'))
                        : (receivedAtText ? `${receivedAtText} (${elapsedText})` : 'Waiting for tick...')}
                    </span>
                  </button>
                  {isClosed && onSyncClosingPrices && (
                    <button
                      type="button"
                      disabled={closingSyncBusy}
                      onClick={onSyncClosingPrices}
                      title={
                        lastClosingSync?.synced_at
                          ? `Sync NSE/BSE Adjusted Closing Prices (FYERS + XTS). Last synced: ${lastClosingSync.synced_at} (${lastClosingSync.reason})`
                          : 'Fetch NSE/BSE Adjusted Closing Prices from FYERS + XTS and update daily snapshot & final MTM point'
                      }
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[10px] font-bold shadow-2xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      <RefreshCw className={`w-3 h-3 ${closingSyncBusy ? 'animate-spin' : ''}`} />
                      <span>{closingSyncBusy ? 'Syncing...' : 'Sync Close'}</span>
                    </button>
                  )}
                </div>
              );
            })()}
          </div>

          <div className="h-5 w-px bg-slate-200 mx-1" />

          {/* Instrument Tabs */}
          <div className="flex bg-slate-100 p-0.5 rounded-lg border border-slate-200 shadow-inner">
            <button
              onClick={() => setActiveInstrument('NIFTY')}
              className={`px-3 py-1 text-xs font-bold rounded-md transition-all duration-150 cursor-pointer active:scale-95 ${activeInstrument === 'NIFTY'
                ? 'bg-white text-blue-700 shadow-sm ring-1 ring-slate-200'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
                }`}
            >
              NIFTY
            </button>
            <button
              onClick={() => setActiveInstrument('SENSEX')}
              className={`px-3 py-1 text-xs font-bold rounded-md transition-all duration-150 cursor-pointer active:scale-95 ${activeInstrument === 'SENSEX'
                ? 'bg-white text-blue-700 shadow-sm ring-1 ring-slate-200'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/50'
                }`}
            >
              SENSEX
            </button>
          </div>
        </div>

        {/* Center: Controls (Universal Lot, Hedge, Range, Paper Mode) */}
        <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">

          {/* Universal Lot Input Box */}
          <div
            className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-lg px-2.5 py-1 shadow-sm"
            title={`${activeInstrument} Lot Size: ${activeInstrument === 'SENSEX' ? 20 : 65} Qty/Lot • Order Qty: ${universalLots * (activeInstrument === 'SENSEX' ? 20 : 65)}`}
          >
            <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">Lot:</span>
            <input
              type="number"
              min="1"
              max="500"
              value={lotsText}
              onChange={(e) => {
                const raw = e.target.value;
                setLotsText(raw);
                const parsed = parseInt(raw, 10);
                if (Number.isFinite(parsed) && parsed >= 1) {
                  setUniversalLots(Math.min(500, parsed));
                }
              }}
              onBlur={() => {
                const parsed = parseInt(lotsText, 10);
                const safe = Number.isFinite(parsed) && parsed >= 1 ? Math.min(500, parsed) : 1;
                setUniversalLots(safe);
                setLotsText(String(safe));
              }}
              className="w-12 text-center text-xs font-bold text-slate-900 bg-transparent focus:outline-none"
            />
            <div className="flex flex-col -my-0.5">
              <button
                onClick={() => setUniversalLots((prev) => prev + 1)}
                className="text-[9px] text-slate-400 hover:text-slate-700 px-0.5"
              >
                ▲
              </button>
              <button
                onClick={() => setUniversalLots((prev) => Math.max(1, prev - 1))}
                className="text-[9px] text-slate-400 hover:text-slate-700 px-0.5"
              >
                ▼
              </button>
            </div>
          </div>

          {/* HEDGE Toggle & Strike Distance Selector */}
          <div className="flex items-center bg-white border border-slate-200 rounded-lg px-2 py-0.5 shadow-sm gap-1.5">
            <label className="flex items-center gap-1 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={useHedge}
                onChange={(e) => setUseHedge(e.target.checked)}
                className="w-3.5 h-3.5 text-blue-600 rounded border-slate-300 focus:ring-0 cursor-pointer"
              />
              <span className="text-xs font-bold text-slate-800 flex items-center gap-1">
                <Shield className="w-3 h-3 text-emerald-600" />
                HEDGE
              </span>
            </label>

            {useHedge ? (
              <div className="flex items-center gap-1.5 pl-1.5 border-l border-slate-200">
                <span className="text-[10px] text-slate-400 font-semibold uppercase">OTM:</span>
                <GlassSelect
                  value={hedgeDistance}
                  options={[2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20].map((n) => ({ value: n, label: String(n) }))}
                  onChange={(v) => setHedgeDistance(parseInt(v, 10))}
                  title="Select how many strikes OTM from ATM to buy for hedge (Default: 20 Strikes)"
                  label="Hedge OTM"
                  columns={3}
                  compact
                />
              </div>
            ) : (
              <span className="text-[10px] text-slate-400 font-medium pl-1.5 border-l border-slate-200">(Auto Margin)</span>
            )}
          </div>

          {/* Strike Range Selector */}
          <GlassSelect
            value={strikeRange}
            options={[5, 10, 15, 20, 25, 35].map((n) => ({ value: n, label: `ATM ± ${n}` }))}
            onChange={(v) => setStrikeRange(parseInt(v, 10))}
            title="Strike Range (ATM ± N strikes)"
            label="Strike Range"
          />

          {/* Mode Switch: Paper Trading vs Live FYERS */}
          <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
            <button
              onClick={() => setIsPaperMode(true)}
              className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-all flex items-center gap-1 ${isPaperMode
                ? 'bg-amber-500 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <span>Sandbox (Paper)</span>
            </button>
            <button
              onClick={() => setIsPaperMode(false)}
              className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-all flex items-center gap-1 ${!isPaperMode
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
                }`}
            >
              <span>LIVE Broker</span>
            </button>
          </div>
        </div>

        {/* Right: Icon Action Controls */}
        <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">

          {/* XTS Broker & Margin Live Badge */}
          <div className="flex items-center gap-1.5 px-2 py-1 text-xs font-semibold rounded-lg bg-indigo-50/80 text-indigo-900 border border-indigo-200 shadow-xs">
            <div className="flex items-center gap-1">
              <span className={`w-2 h-2 rounded-full ${xtsConnected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
              <span className="font-bold text-indigo-700">XTS: PRO61</span>
            </div>
            {marginData?.net_margin_available !== undefined && (
              <>
                <span className="text-slate-300">|</span>
                <span className="text-[10px] text-slate-500 font-medium">Margin:</span>
                <span className="tabular-nums font-bold text-emerald-700">
                  ₹{(marginData.net_margin_available / 100000).toFixed(2)}L
                </span>
                <span className="text-[10px] text-slate-400 font-normal">
                  (Used: ₹{(marginData.margin_utilized / 100000).toFixed(2)}L)
                </span>
              </>
            )}
          </div>

          {/* FYERS Connect Status (Icon Only) */}
          <button
            onClick={onConnectFyers}
            aria-label={fyersConnected ? 'FYERS Live' : 'Connect FYERS'}
            title={fyersConnected ? 'FYERS Live (Streaming) — Click to re-authorize' : 'FYERS NOT CONNECTED — Click to Connect Immediately'}
            className={`relative p-1.5 rounded-lg border transition-all cursor-pointer ${fyersConnected
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
              : 'bg-rose-600 text-white border-rose-700 hover:bg-rose-500 shadow-[0_0_12px_rgba(225,29,72,0.5)] animate-pulse'
              }`}
          >
            {fyersConnected ? (
              <Wifi className="w-4 h-4 text-emerald-600" />
            ) : (
              <WifiOff className="w-4 h-4 text-white" />
            )}
          </button>

          {/* Feed Diagnostics Dashboard Button (Icon Only) */}
          <button
            onClick={onOpenDiagnostics}
            aria-label="Feed Check"
            className="p-1.5 text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg border border-blue-200 transition-colors cursor-pointer"
            title="Feed Check — Open Live Feed & Pre-Market Diagnostics Dashboard"
          >
            <Activity className="w-4 h-4" />
          </button>

          {/* Settings / Configure Dashboard Button (Icon Only) */}
          <button
            onClick={onOpenSettings}
            aria-label="Configure Dashboard"
            className="p-1.5 text-slate-600 hover:text-slate-900 bg-white/80 hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors cursor-pointer"
            title="Configure — Dashboard Font Sizes, Display & Broker Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>

      </div>
    </header>
  );
}
