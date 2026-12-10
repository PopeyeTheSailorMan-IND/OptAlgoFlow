import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  Activity,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Wifi,
  Key,
  Layers,
  Clock
} from 'lucide-react';

export default function DiagnosticsModal({
  isOpen,
  onClose,
  apiBase = '',
  onConnectFyers,
  showToast
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  const fetchDiagnostics = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/diagnostics/overview`);
      if (res.ok) {
        setData(await res.json());
      }
    } catch (e) {
      console.error('Diagnostics fetch failed:', e);
    } finally {
      setLoading(false);
    }
  }, [apiBase]);

  useEffect(() => {
    if (!isOpen) return;
    fetchDiagnostics();
    const timer = setInterval(fetchDiagnostics, 2000);
    return () => clearInterval(timer);
  }, [isOpen, fetchDiagnostics]);

  const handleForceReconnect = async () => {
    setReconnecting(true);
    try {
      const res = await fetch(`${apiBase}/api/diagnostics/reconnect`, { method: 'POST' });
      const json = await res.json();
      if (showToast) {
        showToast('Feed Reconnect Triggered', json.message || 'Recycling FYERS WebSocket...', 'info');
      }
      setTimeout(fetchDiagnostics, 1000);
    } catch (e) {
      if (showToast) showToast('Reconnect Failed', e.message, 'error');
    } finally {
      setReconnecting(false);
    }
  };

  if (!isOpen) return null;

  const feed = data?.feed || {};
  const token = data?.token || {};
  const brokers = data?.brokers || {};
  const events = data?.events || [];
  const marketOpen = Boolean(data?.market_open);

  const feedMode = feed.feed_mode || feed.status || 'UNKNOWN';
  const isStalled = Boolean(feed.is_stalled);
  const isTokenOk = Boolean(token.is_valid);
  const isWsLive = feedMode === 'WS_LIVE';
  const isRestSync = feedMode === 'REST_SYNC';

  let verdictColor = 'bg-emerald-50 border-emerald-200 text-emerald-900';
  let VerdictIcon = CheckCircle2;
  let verdictTitle = 'SYSTEM HEALTHY — READY';
  let verdictSub = 'FYERS token, WebSocket engine, and XTS execution are healthy.';

  if (!isTokenOk) {
    verdictColor = 'bg-rose-50 border-rose-300 text-rose-900';
    VerdictIcon = XCircle;
    verdictTitle = 'ACTION NEEDED — FYERS TOKEN EXPIRED OR MISSING';
    verdictSub = 'Click "Connect FYERS" in the header before 9:00 AM to generate today\'s token.';
  } else if (!marketOpen) {
    verdictColor = 'bg-slate-50 border-slate-300 text-slate-800';
    VerdictIcon = Clock;
    verdictTitle = 'PRE-MARKET / MARKET CLOSED — READY FOR 09:00 AM';
    verdictSub = `Token valid (${token.ttl_hours}h left). Live ticks will stream automatically from 09:00 to 15:45 IST.`;
  } else if (isStalled || !feed.is_connected) {
    verdictColor = 'bg-rose-50 border-rose-300 text-rose-900';
    VerdictIcon = AlertTriangle;
    verdictTitle = isStalled ? 'FEED STALLED — RECONNECTING' : 'WEBSOCKET DISCONNECTED';
    verdictSub = 'Watchdog is recovering connection (REST backup keeps prices moving). You can also click Reconnect Feed.';
  } else if (isRestSync) {
    verdictColor = 'bg-amber-50 border-amber-300 text-amber-900';
    VerdictIcon = AlertTriangle;
    verdictTitle = 'REST FALLBACK ACTIVE';
    verdictSub = 'WebSocket is quiet; REST fallback is refreshing prices every 3–4s.';
  } else if (isWsLive) {
    verdictTitle = `OPTIMAL — LIVE WEBSOCKET STREAMING (${feed.current_tps ?? 0} TPS)`;
    verdictSub = `Subscribed to ${feed.subscribed_symbols_count ?? 0} contracts. Zero intervention needed.`;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4 animate-in fade-in duration-150">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden text-slate-800">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 bg-slate-50/80">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-blue-100 text-blue-700 rounded-xl">
              <Activity className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900">Pre-Market & Live Feed Diagnostics</h2>
              <p className="text-[11px] text-slate-500">Auto-refreshes every 2s — check health before 9:00 AM or anytime live</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchDiagnostics}
              className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-blue-600' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={handleForceReconnect}
              disabled={reconnecting}
              className="flex items-center gap-1 px-3 py-1.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-xs cursor-pointer active:scale-95"
            >
              <Wifi className={`w-3.5 h-3.5 ${reconnecting ? 'animate-pulse' : ''}`} />
              <span>{reconnecting ? 'Reconnecting...' : 'Reconnect Feed'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-200/70 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          {/* Verdict Banner */}
          <div className={`flex items-start justify-between gap-3 p-3.5 rounded-xl border ${verdictColor}`}>
            <div className="flex items-start gap-2.5">
              <VerdictIcon className="w-5 h-5 flex-shrink-0 mt-0.5" />
              <div>
                <div className="text-xs font-black uppercase tracking-wide">{verdictTitle}</div>
                <div className="text-xs opacity-90 mt-0.5">{verdictSub}</div>
              </div>
            </div>
            {!isTokenOk && onConnectFyers && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onConnectFyers();
                }}
                className="px-3 py-1.5 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-lg shrink-0 cursor-pointer"
              >
                Connect FYERS
              </button>
            )}
          </div>

          {/* 4 Health Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            {/* 1. Token Card */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
              <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
                <span>FYERS TOKEN</span>
                <Key className="w-3.5 h-3.5 text-slate-400" />
              </div>
              <div className={`text-sm font-black ${isTokenOk ? 'text-emerald-700' : 'text-rose-600'}`}>
                {isTokenOk ? 'VALID (OK)' : token.has_token ? 'EXPIRED' : 'MISSING'}
              </div>
              <div className="text-[11px] text-slate-500 mt-1 font-mono truncate" title={token.expires_at}>
                {isTokenOk ? `TTL: ${token.ttl_hours}h` : token.expires_at || '--'}
              </div>
            </div>

            {/* 2. WebSocket Rate */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
              <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
                <span>LIVE RATE</span>
                <Activity className="w-3.5 h-3.5 text-blue-500" />
              </div>
              <div className="text-sm font-black text-slate-900 font-mono">
                {feed.current_tps ?? 0} <span className="text-[11px] font-semibold text-slate-500">ticks/sec</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1 font-mono">
                Total: {(feed.total_ticks_received ?? 0).toLocaleString()}
              </div>
            </div>

            {/* 3. Subscriptions & Last Tick */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
              <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
                <span>CONTRACTS</span>
                <Layers className="w-3.5 h-3.5 text-indigo-500" />
              </div>
              <div className="text-sm font-black text-slate-900 font-mono">
                {feed.subscribed_symbols_count ?? 0} <span className="text-[11px] font-semibold text-slate-500">syms</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1 font-mono">
                Last tick: {feed.seconds_since_last_tick !== null && feed.seconds_since_last_tick !== undefined ? `${feed.seconds_since_last_tick}s ago` : 'Never'}
              </div>
            </div>

            {/* 4. Brokers & Reconnects */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
              <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1">
                <span>BROKERS</span>
                <Wifi className="w-3.5 h-3.5 text-emerald-500" />
              </div>
              <div className="flex items-center gap-2 text-xs font-bold mt-0.5">
                <span className={brokers.fyers_connected ? 'text-emerald-700' : 'text-rose-600'}>
                  FYERS {brokers.fyers_connected ? '✓' : '✗'}
                </span>
                <span className="text-slate-300">|</span>
                <span className={brokers.xts_connected ? 'text-emerald-700' : 'text-amber-600'}>
                  XTS {brokers.xts_connected ? '✓' : '✗'}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1 font-mono">
                Reconnects: {feed.reconnect_count ?? 0}
              </div>
            </div>
          </div>

          {/* Errors / Stalls Alert Box (only if any) */}
          {((feed.recent_errors && feed.recent_errors.length > 0) || (feed.recent_stalls && feed.recent_stalls.length > 0)) && (
            <div className="bg-rose-50/70 border border-rose-200 rounded-xl p-3 text-xs space-y-1.5">
              <div className="font-bold text-rose-800 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-rose-600" />
                Recent Errors / Stalls
              </div>
              {(feed.recent_errors || []).slice(-3).map((err, i) => (
                <div key={`err-${i}`} className="font-mono text-[11px] text-rose-700 truncate">
                  [{String(err.timestamp || '').split('T').pop()?.slice(0, 8)}] {err.error}
                </div>
              ))}
              {(feed.recent_stalls || []).slice(-3).map((st, i) => (
                <div key={`st-${i}`} className="font-mono text-[11px] text-amber-800 truncate">
                  [{String(st.timestamp || '').split('T').pop()?.slice(0, 8)}] Stall {st.elapsed_seconds}s → {st.action}
                </div>
              ))}
            </div>
          )}

          {/* Flight Recorder Table */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Flight Recorder (Latest {events.length} Events)
              </h3>
              <span className="text-[11px] text-slate-400 font-mono">
                Mode: {feedMode}
              </span>
            </div>
            <div className="border border-slate-200 rounded-xl overflow-hidden max-h-60 overflow-y-auto">
              <table className="w-full text-left text-[11px] font-mono">
                <thead className="bg-slate-100 text-slate-600 font-bold sticky top-0">
                  <tr>
                    <th className="py-2 px-3">Time</th>
                    <th className="py-2 px-3">Event</th>
                    <th className="py-2 px-3">State</th>
                    <th className="py-2 px-3">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {events.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-4 text-center text-slate-400">
                        No flight recorder events yet.
                      </td>
                    </tr>
                  ) : (
                    events.map((ev, idx) => {
                      const t = String(ev.timestamp || '').split('T').pop()?.slice(0, 8) || '--';
                      const isErr = ev.event === 'FEED_ERROR' || ev.event === 'TICK_STALL_DETECTED';
                      return (
                        <tr key={idx} className={isErr ? 'bg-rose-50/50' : 'hover:bg-slate-50'}>
                          <td className="py-1.5 px-3 text-slate-500 whitespace-nowrap">{t}</td>
                          <td className={`py-1.5 px-3 font-bold whitespace-nowrap ${isErr ? 'text-rose-700' : 'text-slate-800'}`}>
                            {ev.event}
                          </td>
                          <td className="py-1.5 px-3 text-slate-600 whitespace-nowrap">{ev.status}</td>
                          <td className="py-1.5 px-3 text-slate-500 truncate max-w-xs" title={JSON.stringify(ev.details || {})}>
                            {JSON.stringify(ev.details || {})}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
