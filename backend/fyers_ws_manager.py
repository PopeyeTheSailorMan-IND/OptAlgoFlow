import ast
import re
import time
import asyncio
import threading
from datetime import datetime, date, timezone, timedelta
from typing import Optional, List, Dict, Any, Set

from fyers_apiv3.FyersWebsocket import data_ws
from fyers_auth import auth_manager
import fyers_http  # noqa: F401 - installs SSL-resilient & token-cached requests patch for fyers.in
from feed_monitor import feed_monitor
from option_chain_engine import option_chain_engine

_IST = timezone(timedelta(hours=5, minutes=30))
_WEEKLY_SYM_RE = re.compile(r'^(?:NSE:|BSE:)?(?:NIFTY|SENSEX)(\d{2})([1-9OND])(\d{2})\d+(?:CE|PE)$')
_FYERS_MON_MAP = {
    "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6,
    "7": 7, "8": 8, "9": 9, "O": 10, "N": 11, "D": 12,
}


def _is_expired_fyers_symbol(symbol: str, today_ist: Optional[date] = None) -> bool:
    """Returns True when a FYERS weekly option symbol carries an expiry date strictly before today."""
    if not symbol:
        return False
    m = _WEEKLY_SYM_RE.match(symbol.strip().upper())
    if not m:
        return False
    try:
        yr = 2000 + int(m.group(1))
        mon = _FYERS_MON_MAP.get(m.group(2))
        day = int(m.group(3))
        if not mon:
            return False
        exp_date = date(yr, mon, day)
        ref_today = today_ist or datetime.now(_IST).date()
        return exp_date < ref_today
    except ValueError:
        return False


class FyersWebSocketManager:
    """
    Single-owner FYERS v3 Data WebSocket Streamer.
    Disables FyersDataSocket's internal auto-reconnect so this manager alone owns
    socket lifecycle, eliminating dual-reconnect races and stale callback clobbering.
    """

    def __init__(self):
        self.ws: Optional[data_ws.FyersDataSocket] = None
        self.is_running: bool = False
        self.access_token: Optional[str] = None
        self.subscribed_symbols: List[str] = []
        self._lock = threading.Lock()
        self._subscribe_lock = threading.RLock()
        self._rest_sync_task: Optional[asyncio.Task] = None
        self._start_task: Optional[asyncio.Task] = None
        self._reconnecting: bool = False
        self._last_reconnect_at: float = 0.0
        self._last_quiet_sync_at: float = 0.0
        self._connecting_since: float = 0.0
        self._conn_seq: int = 0
        self._invalid_symbols: Set[str] = set()
        self._invalid_symbols_date: str = ""

    @staticmethod
    def _close_socket_nonblocking(ws_obj: Any, wait_seconds: float = 0.8) -> None:
        """Closes a FYERS socket without letting a stalled close_connection() hang or emit stale callbacks."""
        if not ws_obj:
            return
        for cb_attr in ("OnOpen", "OnClose", "OnError", "OnMessage"):
            if hasattr(ws_obj, cb_attr):
                try:
                    setattr(ws_obj, cb_attr, None)
                except Exception:
                    pass
        t = threading.Thread(target=lambda: _safe_close(ws_obj), daemon=True)
        t.start()
        t.join(timeout=wait_seconds)

    def start(self, token: Optional[str] = None, force: bool = False) -> bool:
        """Starts the FYERS WebSocket cleanly (single-owner, idempotent unless force=True)."""
        with self._lock:
            cached_token = token or auth_manager.access_token or auth_manager.load_cached_token()
            if not cached_token:
                feed_monitor.record_error("Cannot start FYERS WebSocket: No valid access token found.")
                return False

            if (
                not force
                and self.ws is not None
                and self.is_running
                and self.access_token == cached_token
                and feed_monitor.connection_status in ("CONNECTING", "CONNECTED")
            ):
                return True

            self.access_token = cached_token
            old_ws = self.ws
            self.ws = None
            self._conn_seq += 1
            conn_id = self._conn_seq

        if old_ws:
            self._close_socket_nonblocking(old_ws)

        self._connecting_since = time.time()
        feed_monitor.record_connection_status("CONNECTING", {"token_prefix": self.access_token[:15] + "...", "conn_id": conn_id})
        try:
            # Reset FyersDataSocket singleton so an old closing instance never clobbers this socket
            if hasattr(data_ws.FyersDataSocket, "_instance"):
                data_ws.FyersDataSocket._instance = None

            ws_obj = data_ws.FyersDataSocket(
                access_token=self.access_token,
                write_to_file=False,
                log_path="",
                litemode=False,
                reconnect=False,  # Single-owner: watchdog handles reconnects cleanly
                on_message=lambda msg, cid=conn_id: self._on_message(msg, cid),
                on_error=lambda msg, cid=conn_id: self._on_error(msg, cid),
                on_connect=lambda cid=conn_id: self._on_connect(cid),
                on_close=lambda msg, cid=conn_id: self._on_close(msg, cid),
                reconnect_retry=0,
            )

            with self._lock:
                if conn_id != self._conn_seq:
                    _safe_close(ws_obj)
                    return False
                self.ws = ws_obj
                self.is_running = True

            # connect() sleeps 2s internally in fyers_apiv3; keep it outside self._lock
            ws_obj.connect()
            print(f"[FYERS WS] Connection initiated (conn_id={conn_id}).")
            return True
        except Exception as e:
            with self._lock:
                if conn_id == self._conn_seq:
                    self.is_running = False
            feed_monitor.record_error(f"Failed to start FYERS WebSocket: {str(e)}")
            return False

    def _on_connect(self, conn_id: Optional[int] = None):
        """Called when WebSocket handshake finishes; waits briefly for socket readiness then subscribes."""
        if conn_id is not None and conn_id != self._conn_seq:
            return
        ws_obj = self.ws
        if not ws_obj:
            return

        # FyersDataSocket.connect() calls on_open after a fixed 2s sleep even if handshake is still finishing
        connected_ready = not hasattr(ws_obj, "is_connected")
        for _ in range(25):
            if conn_id is not None and conn_id != self._conn_seq:
                return
            try:
                if not hasattr(ws_obj, "is_connected") or ws_obj.is_connected():
                    connected_ready = True
                    break
            except Exception:
                break
            time.sleep(0.2)

        if conn_id is not None and conn_id != self._conn_seq:
            return
        if not connected_ready:
            with self._lock:
                if conn_id == self._conn_seq:
                    self.is_running = False
            feed_monitor.record_error("FYERS WS handshake did not complete within 5s (socket not ready).")
            feed_monitor.record_connection_status("DISCONNECTED", {"reason": "handshake_timeout", "conn_id": conn_id})
            print(f"[FYERS WS] Handshake timed out (conn_id={conn_id}); will retry via watchdog.")
            return
        feed_monitor.record_connection_status("CONNECTED", {"conn_id": conn_id})
        print(f"[FYERS WS] WebSocket Connected (conn_id={conn_id})! Subscribing to priority symbols...")
        self.subscribe_active_symbols(conn_id=conn_id)

    def _collect_position_fyers_symbols(self) -> List[str]:
        """Collects canonical FYERS symbols for all open Paper & Live XTS positions (including deep OTM hedges)."""
        pos_symbols = set()
        try:
            from execution_engine import execution_engine
            all_positions = list(execution_engine.paper_positions.values()) + list(execution_engine.get_positions(is_paper=False))
            for pos in all_positions:
                fyers_sym = option_chain_engine.resolve_fyers_symbol_for_position(
                    instrument=pos.instrument,
                    strike=pos.strike,
                    opt_type=pos.option_type,
                    raw_symbol=pos.symbol,
                )
                if fyers_sym and (fyers_sym.startswith("NSE:") or fyers_sym.startswith("BSE:")):
                    pos_symbols.add(fyers_sym)
        except Exception:
            pass
        try:
            from nifty_martingale_engine import nifty_martingale_engine
            for fs in nifty_martingale_engine.get_locked_fyers_symbols():
                pos_symbols.add(fs)
        except Exception:
            pass
        try:
            from delta_neutral_engine import delta_neutral_engines
            for dn_eng in delta_neutral_engines.values():
                for fs in dn_eng.get_locked_fyers_symbols():
                    pos_symbols.add(fs)
        except Exception:
            pass
        return list(pos_symbols)

    def _get_invalid_symbols_today(self) -> Set[str]:
        today_str = datetime.now(_IST).strftime("%Y-%m-%d")
        if self._invalid_symbols_date != today_str:
            self._invalid_symbols.clear()
            self._invalid_symbols_date = today_str
        return self._invalid_symbols

    def _record_invalid_symbols(self, symbols: List[str]) -> None:
        if not symbols:
            return
        invalid_set = self._get_invalid_symbols_today()
        added = [s for s in symbols if isinstance(s, str) and s not in invalid_set]
        if not added:
            return
        invalid_set.update(added)
        try:
            option_chain_engine.mark_fyers_symbols_invalid(added)
        except Exception:
            pass
        with self._subscribe_lock:
            self.subscribed_symbols = [s for s in self.subscribed_symbols if s not in invalid_set]
        print(f"[FYERS WS] Excluded {len(added)} invalid/expired symbol(s) from future WS subscriptions: {added}")

    def _collect_desired_symbols(self) -> List[str]:
        """Collects spot indices + active ATM +- range (default +-10) + all open valid live/paper position symbols."""
        symbols = set(option_chain_engine.get_ws_priority_symbols())
        if not symbols:
            symbols = {"NSE:NIFTY50-INDEX", "BSE:SENSEX-INDEX"}
        symbols.update(self._collect_position_fyers_symbols())
        # Add active near-month NIFTY Futures (Orderflow/CVD) + India VIX (2 single symbols)
        try:
            from market_bias_engine import market_bias_engine
            fut_sym = market_bias_engine.get_futures_symbol()
            if fut_sym:
                symbols.add(fut_sym)
            symbols.add("NSE:INDIAVIX-INDEX")
        except Exception:
            pass
        invalid_set = self._get_invalid_symbols_today()
        today_ist = datetime.now(_IST).date()
        return [
            s for s in symbols
            if s not in invalid_set and not _is_expired_fyers_symbol(s, today_ist=today_ist)
        ]

    def subscribe_active_symbols(self, conn_id: Optional[int] = None):
        """Subscribes priority symbols on FYERS channel 11."""
        ws_obj = self.ws
        if not ws_obj or (conn_id is not None and conn_id != self._conn_seq):
            return

        desired = self._collect_desired_symbols()
        with self._subscribe_lock:
            if conn_id is not None and conn_id != self._conn_seq:
                return
            self.subscribed_symbols = list(desired)
        feed_monitor.record_subscribed_symbols(desired)
        try:
            # Never hold _subscribe_lock across SDK subscribe(): it performs HTTP I/O
            # and may synchronously invoke on_error({"invalid_symbols": ...}).
            ws_obj.subscribe(symbols=desired, data_type="SymbolUpdate", channel=11)
            feed_monitor.record_event("SUBSCRIBE_SENT", {"symbol_count": len(desired)})
            print(f"[FYERS WS] Subscribed to {len(desired)} symbols on channel 11.")
        except Exception as e:
            feed_monitor.record_error(f"Error subscribing symbols: {str(e)}")

    def sync_new_symbols(self) -> int:
        """Subscribes newly opened positions or newly shifted ATM +- 20 strikes."""
        ws_obj = self.ws
        if not ws_obj or not self.is_running:
            return 0
        try:
            if hasattr(ws_obj, "is_connected") and not ws_obj.is_connected():
                return 0
        except Exception:
            return 0

        desired = set(self._collect_desired_symbols())
        with self._subscribe_lock:
            current_set = set(self.subscribed_symbols)
            new_syms = [s for s in desired if s not in current_set]
            if not new_syms:
                return 0
            # Reserve symbols before releasing lock so concurrent callers do not double-subscribe
            self.subscribed_symbols = list(current_set.union(new_syms))
        try:
            # Never hold _subscribe_lock across SDK subscribe(): it performs HTTP I/O
            # and may synchronously invoke on_error({"invalid_symbols": ...}).
            ws_obj.subscribe(symbols=new_syms, data_type="SymbolUpdate", channel=11)
            with self._subscribe_lock:
                invalid_set = self._get_invalid_symbols_today()
                self.subscribed_symbols = [s for s in self.subscribed_symbols if s not in invalid_set]
                subscribed_snapshot = list(self.subscribed_symbols)
                added_count = len([s for s in new_syms if s not in invalid_set])
            feed_monitor.record_subscribed_symbols(subscribed_snapshot)
            feed_monitor.record_event("DYNAMIC_SUBSCRIBE_ADDED", {"added": added_count, "total": len(subscribed_snapshot)})
            print(f"[FYERS WS] Dynamically subscribed {added_count} new symbols (total: {len(subscribed_snapshot)}).")
            return added_count
        except Exception as e:
            with self._subscribe_lock:
                rollback_set = set(new_syms)
                self.subscribed_symbols = [s for s in self.subscribed_symbols if s not in rollback_set]
            feed_monitor.record_error(f"Error in dynamic symbol subscribe: {str(e)}")
            return 0

    def _on_message(self, message: Any, conn_id: Optional[int] = None):
        """Callback for incoming WebSocket frames from FYERS."""
        if not message or (conn_id is not None and conn_id != self._conn_seq):
            return

        try:
            if isinstance(message, dict):
                if "code" in message and "s" in message:
                    code = message.get("code")
                    msg_text = message.get("message", "")
                    feed_monitor.record_event("CONTROL_MESSAGE", {"code": code, "msg": msg_text})
                    return

                symbol = message.get("symbol")
                ltp = message.get("ltp")
                if symbol and ltp is not None:
                    option_chain_engine.apply_symbol_tick(symbol, message)
                    feed_monitor.record_tick(
                        symbol=symbol,
                        ltp=float(ltp),
                        high=message.get("high_price"),
                        low=message.get("low_price"),
                        volume=message.get("vol_traded_today"),
                    )
        except Exception as e:
            feed_monitor.record_error("Exception in _on_message callback", exc_details=str(e))

    def _on_error(self, message: Any, conn_id: Optional[int] = None):
        """Callback for WebSocket errors."""
        if conn_id is not None and conn_id != self._conn_seq:
            return
        msg_dict = message if isinstance(message, dict) else None
        if msg_dict is None and isinstance(message, str) and "invalid_symbols" in message:
            try:
                parsed = ast.literal_eval(message)
                if isinstance(parsed, dict):
                    msg_dict = parsed
            except Exception:
                msg_dict = None
        err_str = str(message)
        feed_monitor.record_error(f"FYERS WS Error: {err_str}")
        print(f"[FYERS WS ERROR] {err_str}")
        if msg_dict and isinstance(msg_dict.get("invalid_symbols"), list):
            self._record_invalid_symbols(msg_dict["invalid_symbols"])

    def _on_close(self, message: Any, conn_id: Optional[int] = None):
        """Callback when WebSocket connection closes."""
        if conn_id is not None and conn_id != self._conn_seq:
            return
        self.is_running = False
        close_info = str(message)
        feed_monitor.record_connection_status("DISCONNECTED", {"reason": close_info, "conn_id": conn_id})
        print(f"[FYERS WS CLOSED] {close_info}")

    def stop(self):
        """Closes the WebSocket connection cleanly."""
        self.is_running = False
        with self._lock:
            self._conn_seq += 1
            old_ws = self.ws
            self.ws = None
        if old_ws:
            self._close_socket_nonblocking(old_ws)
        feed_monitor.record_connection_status("DISCONNECTED", {"manual": True})

    def trigger_reconnect(self):
        """Safely recycles and reconnects the WebSocket."""
        now = time.time()
        if self._reconnecting or (now - self._last_reconnect_at) < 8.0:
            return
        self._reconnecting = True
        self._last_reconnect_at = now
        feed_monitor.reconnect_count += 1
        feed_monitor.record_event("RECONNECT_TRIGGERED", {"attempt": feed_monitor.reconnect_count})
        print(f"[FYERS WS] Triggering auto-reconnect (attempt #{feed_monitor.reconnect_count})...")

        def _do_reconnect():
            try:
                self.stop()
                time.sleep(0.5)
                self.start(force=True)
            finally:
                self._reconnecting = False

        threading.Thread(target=_do_reconnect, daemon=True).start()

    def _trigger_rest_sync_if_due(self, now: float, min_interval: float = 2.0) -> None:
        """Triggers non-blocking REST option-chain fallback sync at most once per min_interval."""
        if (now - self._last_quiet_sync_at) < min_interval:
            return
        from fyers_client import fyers_client_wrapper
        if fyers_client_wrapper.is_connected and (self._rest_sync_task is None or self._rest_sync_task.done()):
            self._last_quiet_sync_at = now
            self._rest_sync_task = asyncio.create_task(
                asyncio.to_thread(option_chain_engine.sync_with_fyers, fyers_client_wrapper)
            )

    async def run_watchdog_loop(self):
        """
        Asynchronous Watchdog checking feed health every 1.5 seconds during market hours.
        Keeps prices live via REST fallback during quiet/disconnected periods and auto-recovers dropped sockets.
        """
        while True:
            try:
                await asyncio.sleep(1.5)
                if not option_chain_engine.is_market_open():
                    continue

                report = feed_monitor.get_health_report(market_open=True)
                tick_age = report.get("seconds_since_last_tick")
                conn_status = report.get("status")
                now = time.time()

                # 1. Disconnected / Error (or stuck CONNECTING > 25s) during market hours:
                #    keep REST sync alive AND auto-recover the WebSocket without being shadowed by tick_age.
                stuck_connecting = conn_status == "CONNECTING" and self._connecting_since > 0 and (now - self._connecting_since) > 25.0
                if (not report.get("is_connected") and conn_status != "CONNECTING") or stuck_connecting:
                    self._trigger_rest_sync_if_due(now)
                    token = auth_manager.access_token or auth_manager.load_cached_token()
                    if token and not self._reconnecting:
                        if (now - feed_monitor.last_disconnect_time) > 6.0 and (now - self._last_reconnect_at) > 8.0:
                            if self._start_task is None or self._start_task.done():
                                self._last_reconnect_at = now
                                feed_monitor.record_event("WATCHDOG_AUTO_START", {"reason": f"Status {conn_status} during market hours"})
                                self._start_task = asyncio.create_task(asyncio.to_thread(self.start, token, stuck_connecting))

                # 2. Full stall (>20s no WS tick while connected during market hours): single-owner reconnect + REST sync
                elif report.get("is_stalled"):
                    if not self._reconnecting:
                        elapsed = tick_age or 0
                        feed_monitor.record_stall_event(
                            elapsed_seconds=elapsed,
                            action_taken="Auto-reconnect triggered (>20s stall) & REST sync fallback",
                        )
                        self.trigger_reconnect()
                    self._trigger_rest_sync_if_due(now)

                # 3. Quiet feed (>2.5s no WS tick, <=20s while connected): fast REST sync WITHOUT tearing down socket
                elif report.get("is_quiet") or (tick_age is not None and tick_age > 2.5):
                    self._trigger_rest_sync_if_due(now)

            except Exception as e:
                feed_monitor.record_error(f"Exception in watchdog loop: {str(e)}")


def _safe_close(ws_obj: Any) -> None:
    try:
        if hasattr(ws_obj, "restart_flag"):
            ws_obj.restart_flag = False
        ws_obj.close_connection()
    except Exception:
        pass


# Global singleton
fyers_ws_manager = FyersWebSocketManager()
