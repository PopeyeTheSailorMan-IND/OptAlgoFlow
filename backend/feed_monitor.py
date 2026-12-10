import os
import json
import time
import threading
from collections import deque
from datetime import datetime, timezone, timedelta
from typing import Dict, List, Optional, Any
from pathlib import Path

# Diagnostics log path
LOG_DIR = Path(__file__).resolve().parent / "data"
LOG_DIR.mkdir(parents=True, exist_ok=True)
DIAG_LOG_FILE = LOG_DIR / "feed_diagnostics.jsonl"

_IST_TZ = timezone(timedelta(hours=5, minutes=30))

def get_ist_now_str() -> str:
    """Returns current ISO timestamp with IST timezone."""
    return datetime.now(_IST_TZ).isoformat()

def epoch_to_ist_str(ts: float) -> str:
    """Formats an epoch timestamp as an IST ISO string lazily outside the tick hot path."""
    if not ts:
        return ""
    return datetime.fromtimestamp(ts, _IST_TZ).isoformat()

class FeedDiagnosticsMonitor:
    """
    Dedicated Live Feed Telemetry & Blackbox Flight Recorder.
    Records every tick, connection state transition, dropped packet,
    and socket stall event for instant diagnosis and auto-rectification.
    """
    def __init__(self, buffer_size: int = 1000):
        self._lock = threading.Lock()
        # Ring buffer storing recent events in memory
        self.flight_recorder: deque = deque(maxlen=buffer_size)
        
        # Connection state
        self.connection_status: str = "DISCONNECTED"  # DISCONNECTED, CONNECTING, CONNECTED, STALLED, ERROR
        self.last_connect_time: float = 0.0
        self.last_disconnect_time: float = 0.0
        self.last_error_time: float = 0.0
        self.reconnect_count: int = 0
        self._connect_grace_until: float = 0.0
        
        # Tick telemetry
        self.total_ticks: int = 0
        self.last_tick_time: float = 0.0
        self.last_rest_sync_time: float = 0.0
        self.last_tick_iso: str = ""
        self._tick_timestamps: deque = deque(maxlen=2000)  # For rolling TPS calculation
        
        # Per-symbol telemetry: { symbol: { "last_ltp": float, "last_tick_time": float, "tick_count": int } }
        self.symbol_stats: Dict[str, Dict[str, Any]] = {}
        self.subscribed_symbols: List[str] = []
        
        # Error tracking
        self.recent_errors: deque = deque(maxlen=50)
        self.stall_events: deque = deque(maxlen=50)
        
        # Heartbeat / watchdog
        self.last_watchdog_check: float = 0.0
        self.last_health_summary_log: float = 0.0
        
        self.record_event("MONITOR_INITIALIZED", {"message": "Feed Diagnostics Monitor initialized."})

    def record_event(self, event_type: str, details: Optional[Dict[str, Any]] = None, write_to_file: bool = True):
        """Records a timestamped event into the memory ring buffer and optional jsonl file."""
        now_ts = time.time()
        now_str = get_ist_now_str()

        with self._lock:
            entry = {
                "timestamp": now_str,
                "epoch": round(now_ts, 3),
                "event": event_type,
                "status": self.connection_status,
                "details": details or {}
            }
            self.flight_recorder.append(entry)

        # Write critical lifecycle events to disk outside lock
        if write_to_file and event_type not in ["TICK_MICRO"]:
            try:
                with open(DIAG_LOG_FILE, "a", encoding="utf-8") as f:
                    f.write(json.dumps(entry) + "\n")
            except Exception:
                pass

    def record_connection_status(self, status: str, details: Optional[Dict[str, Any]] = None):
        """Updates connection status and logs state change."""
        now = time.time()
        with self._lock:
            old_status = self.connection_status
            self.connection_status = status

            if status == "CONNECTED":
                self.last_connect_time = now
                self._connect_grace_until = now + 12.0
            elif status in ["DISCONNECTED", "ERROR"]:
                self.last_disconnect_time = now

        self.record_event("STATUS_CHANGE", {
            "old_status": old_status,
            "new_status": status,
            "extra": details or {}
        }, write_to_file=True)

    def record_subscribed_symbols(self, symbols: List[str]):
        """Records active symbol subscriptions."""
        with self._lock:
            self.subscribed_symbols = list(set(symbols))
            for sym in symbols:
                if sym not in self.symbol_stats:
                    self.symbol_stats[sym] = {
                        "last_ltp": 0.0,
                        "last_tick_time": 0.0,
                        "tick_count": 0
                    }
            count = len(self.subscribed_symbols)
            sample = self.subscribed_symbols[:10]

        self.record_event("SYMBOLS_SUBSCRIBED", {
            "count": count,
            "symbols_sample": sample
        }, write_to_file=True)

    def record_tick(self, symbol: str, ltp: float, high: Optional[float] = None, low: Optional[float] = None, volume: Optional[int] = None):
        """Records an incoming live tick update with minimal lock contention (zero timezone allocs in hot path)."""
        now = time.time()
        heartbeat_details = None

        with self._lock:
            self.total_ticks += 1
            self.last_tick_time = now
            self._tick_timestamps.append(now)

            stat = self.symbol_stats.get(symbol)
            if stat is None:
                self.symbol_stats[symbol] = {
                    "last_ltp": ltp,
                    "last_tick_time": now,
                    "tick_count": 1
                }
            else:
                stat["last_ltp"] = ltp
                stat["last_tick_time"] = now
                stat["tick_count"] += 1

            # Periodic health summary log every 60 seconds
            if now - self.last_health_summary_log > 60.0:
                self.last_health_summary_log = now
                heartbeat_details = {
                    "total_ticks": self.total_ticks,
                    "current_tps": self._get_current_tps_unlocked(now),
                    "symbol_count": len(self.subscribed_symbols),
                    "connection_status": self.connection_status
                }

        if heartbeat_details is not None:
            self.record_event("PERIODIC_HEALTH_HEARTBEAT", heartbeat_details, write_to_file=True)

    def record_rest_sync(self):
        """Records a successful REST option-chain fallback sync timestamp."""
        with self._lock:
            self.last_rest_sync_time = time.time()

    def record_error(self, error_message: str, exc_details: Optional[str] = None):
        """Records an error event with full details."""
        now = time.time()
        err_entry = {
            "timestamp": get_ist_now_str(),
            "error": error_message,
            "details": exc_details or ""
        }
        with self._lock:
            self.last_error_time = now
            self.recent_errors.append(err_entry)
        self.record_event("FEED_ERROR", err_entry, write_to_file=True)

    def record_stall_event(self, elapsed_seconds: float, action_taken: str):
        """Records a detected tick freeze / stall."""
        with self._lock:
            stall_entry = {
                "timestamp": get_ist_now_str(),
                "elapsed_seconds": round(elapsed_seconds, 2),
                "action": action_taken,
                "subscribed_symbols_count": len(self.subscribed_symbols)
            }
            self.stall_events.append(stall_entry)
        self.record_event("TICK_STALL_DETECTED", stall_entry, write_to_file=True)

    def _get_current_tps_unlocked(self, now: Optional[float] = None, window_seconds: float = 3.0) -> float:
        if not self._tick_timestamps:
            return 0.0
        cutoff = (now if now is not None else time.time()) - window_seconds
        count = 0
        for t in reversed(self._tick_timestamps):
            if t < cutoff:
                break
            count += 1
        return round(count / window_seconds, 1)

    def get_current_tps(self, window_seconds: float = 3.0) -> float:
        """Calculates current rolling ticks-per-second over the specified window."""
        with self._lock:
            return self._get_current_tps_unlocked(window_seconds=window_seconds)

    def get_health_report(self, market_open: Optional[bool] = None) -> Dict[str, Any]:
        """
        Returns a complete diagnostic report.
        Designed for AI diagnosis and system health verification.
        """
        now = time.time()
        with self._lock:
            elapsed_since_tick = round(now - self.last_tick_time, 2) if self.last_tick_time > 0 else None
            elapsed_since_rest = round(now - self.last_rest_sync_time, 2) if self.last_rest_sync_time > 0 else None
            elapsed_since_connect = round(now - self.last_connect_time, 2) if self.last_connect_time > 0 else None

            # Quiet threshold (>5.0s no WS tick -> triggers REST quote sync) vs full stall (>20.0s -> socket reconnect)
            is_quiet = False
            is_stalled = False
            if self.connection_status == "CONNECTED" and now >= self._connect_grace_until:
                if elapsed_since_tick is not None:
                    if elapsed_since_tick > 5.0:
                        is_quiet = True
                    if elapsed_since_tick > 20.0:
                        is_stalled = True
                elif self.last_tick_time == 0.0 and elapsed_since_connect is not None and elapsed_since_connect > 20.0:
                    is_quiet = True
                    is_stalled = True

            # Effective age considers REST fallback freshness when WS is quiet/reconnecting
            ages = [a for a in (elapsed_since_tick, elapsed_since_rest) if a is not None]
            effective_age = min(ages) if ages else None

            # If authentic WS ticks are actively arriving (e.g. pre-open 09:00-09:15 or live session),
            # never mask an active live stream as MARKET_CLOSED.
            if self.connection_status == "CONNECTED" and not is_quiet and self.total_ticks > 0:
                feed_mode = "WS_LIVE"
            elif market_open is False:
                feed_mode = "MARKET_CLOSED"
            elif elapsed_since_rest is not None and elapsed_since_rest <= 12.0:
                feed_mode = "REST_SYNC"
            elif is_stalled:
                feed_mode = "STALLED"
            else:
                feed_mode = self.connection_status

            last_tick_iso = epoch_to_ist_str(self.last_tick_time) if self.last_tick_time > 0 else ""
            last_rest_iso = epoch_to_ist_str(self.last_rest_sync_time) if self.last_rest_sync_time > 0 else ""

            return {
                "status": "STALLED" if is_stalled else self.connection_status,
                "feed_mode": feed_mode,
                "is_connected": self.connection_status == "CONNECTED",
                "is_quiet": is_quiet,
                "is_stalled": is_stalled,
                "total_ticks_received": self.total_ticks,
                "current_tps": self._get_current_tps_unlocked(now),
                "last_tick_iso": last_tick_iso,
                "last_tick_epoch": round(self.last_tick_time, 3) if self.last_tick_time > 0 else None,
                "last_rest_sync_iso": last_rest_iso,
                "last_rest_sync_epoch": round(self.last_rest_sync_time, 3) if self.last_rest_sync_time > 0 else None,
                "seconds_since_last_tick": elapsed_since_tick,
                "last_rest_sync_seconds_ago": elapsed_since_rest,
                "seconds_since_last_update": effective_age,
                "subscribed_symbols_count": len(self.subscribed_symbols),
                "subscribed_symbols": list(self.subscribed_symbols),
                "reconnect_count": self.reconnect_count,
                "last_connect_time": round(self.last_connect_time, 2),
                "last_disconnect_time": round(self.last_disconnect_time, 2),
                "last_error_time": round(self.last_error_time, 2),
                "recent_errors": list(self.recent_errors)[-5:],
                "recent_stalls": list(self.stall_events)[-5:],
                "symbol_stats_sample": {
                    k: dict(self.symbol_stats[k])
                    for k in list(self.symbol_stats.keys())[:10]
                }
            }

    def get_flight_recorder_events(self, limit: int = 150) -> List[Dict[str, Any]]:
        """Returns the latest flight recorder events."""
        with self._lock:
            events = list(self.flight_recorder)
        return events[-limit:]

# Global singleton
feed_monitor = FeedDiagnosticsMonitor()
