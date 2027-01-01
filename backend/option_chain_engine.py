import json
import math
import random
import threading
import time
from collections import deque
from datetime import datetime, date, time as dt_time, timezone, timedelta
from pathlib import Path
from typing import List, Dict, Optional, Tuple, Any

from config import settings
from models import StrikeRow, MarketOverview

BASE_DIR = Path(__file__).resolve().parent
IST = timezone(timedelta(hours=5, minutes=30))

def is_market_open() -> bool:
    """Checks if Indian market (NSE/BSE) live feed window is open: Mon-Fri 09:00 (pre-open) to 15:45 IST."""
    now = datetime.now(IST)
    if now.weekday() >= 5:  # Saturday or Sunday
        return False
    return dt_time(9, 0) <= now.time() <= dt_time(15, 45)

def is_regular_trading_session() -> bool:
    """Checks if NSE/BSE regular trading session is open: Mon-Fri 09:15 to 15:30 IST."""
    now = datetime.now(IST)
    if now.weekday() >= 5:  # Saturday or Sunday
        return False
    return dt_time(9, 15) <= now.time() <= dt_time(15, 30)

class OptionChainEngine:
    def __init__(self):
        # Current realistic market state (aligned with official NSE/BSE closing numbers)
        self.spot_prices = {
            "NIFTY": 25819.25,
            "SENSEX": 83938.28
        }
        self.spot_metrics = {
            "NIFTY": {"change": 469.60, "change_pct": 1.85, "high": 25951.65, "low": 25619.00},
            "SENSEX": {"change": 1502.29, "change_pct": 1.82, "high": 84498.21, "low": 83380.75}
        }
        self.strike_steps = {
            "NIFTY": 50,
            "SENSEX": 100
        }
        # In-memory storage of strikes state
        # { "NIFTY": { strike: StrikeRow, ... }, "SENSEX": { ... } }
        self.chain_cache: Dict[str, Dict[int, StrikeRow]] = {
            "NIFTY": {},
            "SENSEX": {}
        }
        self.selected_expiries = {
            "NIFTY": "Current Weekly",
            "SENSEX": "Current Weekly"
        }
        self.active_strike_range: int = 10
        self.fetched_strike_range: int = 0
        # Fast lookup mapping: symbol -> {"instrument": str, "strike": int, "is_ce": bool}
        self._sync_lock = threading.RLock()
        self._save_lock = threading.Lock()
        self.symbol_to_strike: Dict[str, Dict] = {}
        self.extra_symbol_ltps: Dict[str, float] = {}
        self.extra_position_lookup: Dict[Tuple[str, int, str], str] = {}
        self.resolved_xts_to_fyers: Dict[str, str] = {}
        self._pending_symbol_candidates: Dict[str, Tuple[str, List[str]]] = {}
        self._invalid_fyers_symbols: set = set()
        self._last_ws_tick_at: Dict[str, float] = {}
        self._last_day_low_leg_tick_at: Dict[str, float] = {}
        self._last_ws_spot_at: Dict[str, float] = {}
        self._atp_seed_attempted_at: Dict[str, float] = {}
        self._atp_date: str = datetime.now(IST).strftime("%Y-%m-%d")
        self._straddle_history: Dict[Tuple[str, int], deque] = {}
        self._straddle_window_sec: float = 180.0  # 3-minute checkpoint interval
        self._straddle_checkpoints: Dict[Tuple[str, int], Dict[str, Any]] = {}
        self._straddle_checkpoints_date: str = datetime.now(IST).strftime("%Y-%m-%d")
        self._straddle_day_lows: Dict[str, Dict[str, Any]] = {}
        self._day_lows_dirty: bool = False
        self._last_day_lows_save_ts: float = 0.0
        self._last_live_option_tick_at: Dict[str, float] = {}
        self._checkpoints_dirty: bool = False
        self._last_checkpoints_save_ts: float = 0.0
        self._bucket_cache_id: int = -1
        self._bucket_cache_val: Tuple[str, str, float, bool] = ("", "", 0.0, False)
        self._hms_cache_sec: int = -1
        self._hms_cache_str: str = ""
        self._tick_seq: int = 0
        self._tick_loop = None
        self._tick_event = None
        self.symbol_to_spot: Dict[str, str] = {
            "NSE:NIFTY50-INDEX": "NIFTY",
            "BSE:SENSEX-INDEX": "SENSEX"
        }
        # Optional O(1) hook for MarketBiasEngine (receives NIFTY Futures + INDIAVIX ticks ONLY)
        self._futures_symbol: str = ""
        self._futures_tick_callback = None
        self._vix_tick_callback = None

        # Disk Persistence: Save market data snapshot every 5 min & load on project opening / hard refresh
        self.data_dir = BASE_DIR / "data"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.saved_market_file = self.data_dir / "last_saved_market_data.json"
        self.checkpoints_file = self.data_dir / "straddle_3m_checkpoints.json"
        self.day_lows_file = self.data_dir / "straddle_day_lows.json"
        self.last_saved_time: Optional[str] = None

        self._load_straddle_checkpoints()
        self._load_straddle_day_lows()
        # Attempt to load last saved market state from disk
        loaded = self.load_saved_market_state()
        if not loaded:
            print("[OptionChainEngine] No saved market data found on disk; initializing baseline chains.")
            self._init_default_chains()

    def save_market_state(self) -> bool:
        """
        Saves current option chain cache, spot prices, and metrics to disk every 5 minutes.
        Ensures that on project restart or browser hard refresh, the exact last saved
        market prices and straddle metrics are displayed instead of defaulting to last day closing prices.
        """
        try:
            now = datetime.now(IST)
            saved_time_str = now.strftime("%I:%M:%S %p")
            saved_date_str = now.strftime("%d-%b-%Y")
            display_str = f"{saved_time_str} ({saved_date_str})"

            with self._sync_lock:
                raw_chains = {
                    inst: list(self.chain_cache.get(inst, {}).items())
                    for inst in ["NIFTY", "SENSEX"]
                }
                spot_prices_copy = dict(self.spot_prices)
                spot_metrics_copy = {k: dict(v) for k, v in self.spot_metrics.items()}
                expiries_copy = dict(self.selected_expiries)
                extra_ltps_copy = dict(self.extra_symbol_ltps)
                resolved_xts_copy = dict(self.resolved_xts_to_fyers)

            chains_snapshot = {
                inst: {str(strike): row.dict() for strike, row in items}
                for inst, items in raw_chains.items()
            }
            data = {
                "saved_at": now.isoformat(),
                "saved_time_display": display_str,
                "spot_prices": spot_prices_copy,
                "spot_metrics": spot_metrics_copy,
                "selected_expiries": expiries_copy,
                "extra_symbol_ltps": extra_ltps_copy,
                "resolved_xts_to_fyers": resolved_xts_copy,
                "chains": chains_snapshot
            }

            with self._save_lock:
                temp_file = self.saved_market_file.with_suffix(".tmp")
                with open(temp_file, "w", encoding="utf-8") as f:
                    json.dump(data, f, indent=2)
                temp_file.replace(self.saved_market_file)

            self.last_saved_time = display_str
            self.save_straddle_checkpoints()
            n_count = len(data["chains"].get("NIFTY", {}))
            s_count = len(data["chains"].get("SENSEX", {}))
            print(f"[OptionChainEngine] 💾 Saved market data snapshot at {display_str} ({n_count} NIFTY strikes, {s_count} SENSEX strikes)")
            return True
        except Exception as e:
            print(f"[OptionChainEngine] ❌ Error saving market state: {e}")
            return False

    def load_saved_market_state(self) -> bool:
        """
        Loads the last saved market data from disk on project startup / restart.
        """
        if not self.saved_market_file.exists():
            return False

        try:
            with open(self.saved_market_file, "r", encoding="utf-8") as f:
                data = json.load(f)

            chains = data.get("chains", {})
            if not chains or not chains.get("NIFTY") or not chains.get("SENSEX"):
                return False

            self.spot_prices = data.get("spot_prices", self.spot_prices)
            self.spot_metrics = data.get("spot_metrics", self.spot_metrics)
            self.selected_expiries = data.get("selected_expiries", self.selected_expiries)
            self.last_saved_time = data.get("saved_time_display", "")
            loaded_extra = data.get("extra_symbol_ltps", {})
            if isinstance(loaded_extra, dict):
                self.extra_symbol_ltps = {
                    str(k): float(v) for k, v in loaded_extra.items()
                    if k and v is not None and float(v) > 0
                }
            loaded_resolved = data.get("resolved_xts_to_fyers", {})
            if isinstance(loaded_resolved, dict):
                self.resolved_xts_to_fyers = {
                    str(k): str(v) for k, v in loaded_resolved.items() if k and v
                }

            saved_at_str = str(data.get("saved_at") or "")
            saved_date_str = saved_at_str[:10] if len(saved_at_str) >= 10 else ""
            today_str = datetime.now(IST).strftime("%Y-%m-%d")
            keep_saved_atp = (saved_date_str == today_str) or (not is_regular_trading_session())

            for inst in ["NIFTY", "SENSEX"]:
                inst_chain = chains.get(inst, {})
                self.chain_cache[inst] = {}
                for strike_str, row_data in inst_chain.items():
                    strike = int(strike_str)
                    row_data["is_atm"] = False
                    row = StrikeRow(**row_data)
                    row.straddle_3m_change_pts = 0.0
                    row.straddle_3m_change_pct = 0.0
                    row.straddle_3m_ref_ltp = row.straddle_ltp
                    row.straddle_3m_ref_time = ""
                    row.straddle_3m_window_sec = 0
                    row.ce_3m_ref_ltp = row.ce_ltp
                    row.pe_3m_ref_ltp = row.pe_ltp
                    if not keep_saved_atp:
                        row.ce_atp = 0.0
                        row.pe_atp = 0.0
                    self._recompute_straddle_vwap(row)
                    self.chain_cache[inst][strike] = row
                    self._record_straddle_3m_sample(inst, row, record=False)
                    self.symbol_to_strike[row.ce_symbol] = {"instrument": inst, "strike": strike, "is_ce": True}
                    self.symbol_to_strike[row.pe_symbol] = {"instrument": inst, "strike": strike, "is_ce": False}
                atm = self.get_atm_strike(inst)
                for strike, row in self.chain_cache[inst].items():
                    row.is_atm = (strike == atm)

            print(f"[OptionChainEngine] ⚡ Successfully loaded last saved market data from disk! (Saved at: {self.last_saved_time})")
            return True
        except Exception as e:
            print(f"[OptionChainEngine] ⚠️ Error loading saved market state: {e}")
            return False

    @staticmethod
    def _is_dt_market_open(dt: datetime) -> bool:
        if dt.weekday() >= 5:
            return False
        return dt_time(9, 0) <= dt.time() <= dt_time(15, 45)

    def _get_3m_bucket_info(self, now_ts: float) -> Tuple[str, str, float, str, bool]:
        """Cached lookup returning (date_str, bucket_label 'HH:MM', bucket_ts, exact_hms 'HH:MM:SS', is_open)."""
        sec_i = int(now_ts)
        bucket_id = sec_i // 180
        if bucket_id != self._bucket_cache_id:
            dt = datetime.fromtimestamp(sec_i, IST)
            date_str = dt.strftime("%Y-%m-%d")
            bucket_minute = (dt.minute // 3) * 3
            bucket_dt = dt.replace(minute=bucket_minute, second=0, microsecond=0)
            is_open_val = self._is_dt_market_open(dt)
            self._bucket_cache_val = (date_str, bucket_dt.strftime("%H:%M"), bucket_dt.timestamp(), is_open_val)
            self._bucket_cache_id = bucket_id
        date_str, bucket_label, bucket_ts, is_open_val = self._bucket_cache_val
        if sec_i != self._hms_cache_sec:
            rem = (sec_i + 19800) % 86400  # IST (+05:30) seconds since midnight
            hh, r = divmod(rem, 3600)
            mm, ss = divmod(r, 60)
            self._hms_cache_str = f"{hh:02d}:{mm:02d}:{ss:02d}"
            self._hms_cache_sec = sec_i
        return date_str, bucket_label, bucket_ts, self._hms_cache_str, is_open_val

    def _load_straddle_checkpoints(self) -> None:
        if not self.checkpoints_file.exists():
            return
        try:
            with open(self.checkpoints_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            saved_date = str(data.get("date") or "")
            items = data.get("checkpoints") or {}
            restored: Dict[Tuple[str, int], Dict[str, Any]] = {}
            for k_str, val in items.items():
                if not isinstance(val, dict) or "|" not in str(k_str):
                    continue
                inst, stk_str = str(k_str).split("|", 1)
                try:
                    stk = int(stk_str)
                except ValueError:
                    continue
                restored[(inst.upper(), stk)] = val
            if restored:
                self._straddle_checkpoints = restored
                if saved_date:
                    self._straddle_checkpoints_date = saved_date
                print(f"[OptionChainEngine] Loaded {len(restored)} straddle 3m checkpoints for {self._straddle_checkpoints_date}")
            # Legacy migration fallback if dedicated straddle_day_lows.json does not exist yet
            if not self.day_lows_file.exists():
                saved_day_lows = data.get("day_lows") or {}
                if isinstance(saved_day_lows, dict) and saved_day_lows:
                    today_str = datetime.now(IST).strftime("%Y-%m-%d")
                    restored_lows: Dict[str, Dict[str, Any]] = {}
                    for k_inst, v in saved_day_lows.items():
                        if not isinstance(v, dict):
                            continue
                        try:
                            low_val = float(v.get("low") or 0.0)
                        except (TypeError, ValueError):
                            continue
                        if low_val <= 0:
                            continue
                        v_date = str(v.get("date") or saved_date or "")
                        if v_date == today_str or not is_regular_trading_session():
                            restored_lows[str(k_inst).upper()] = {
                                "low": round(low_val, 2),
                                "strike": int(v.get("strike") or 0),
                                "time": str(v.get("time") or ""),
                                "date": v_date,
                            }
                    if restored_lows:
                        self._straddle_day_lows = restored_lows
                        print(f"[OptionChainEngine] Migrated straddle day lows from checkpoints: { {k: v['low'] for k, v in restored_lows.items()} }")
        except Exception as e:
            print(f"[OptionChainEngine] Error loading straddle 3m checkpoints: {e}")

    def _load_straddle_day_lows(self) -> None:
        """Loads persisted Start-of-Day to EOD Lowest-ATM Straddle Day Lows from dedicated JSON."""
        if not self.day_lows_file.exists():
            if self._straddle_day_lows:
                self.save_straddle_day_lows(force=True)
            return
        try:
            with open(self.day_lows_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict):
                return
            today_str = datetime.now(IST).strftime("%Y-%m-%d")
            restored_lows: Dict[str, Dict[str, Any]] = {}
            for k_inst, v in data.items():
                if not isinstance(v, dict):
                    continue
                try:
                    low_val = float(v.get("low") or 0.0)
                except (TypeError, ValueError):
                    continue
                if low_val <= 0:
                    continue
                v_date = str(v.get("date") or "")
                # Keep today's saved Day Low across all restarts; keep last session's EOD low when outside 09:15-15:30
                if v_date == today_str or not is_regular_trading_session():
                    restored_lows[str(k_inst).upper()] = {
                        "low": round(low_val, 2),
                        "strike": int(v.get("strike") or 0),
                        "time": str(v.get("time") or ""),
                        "date": v_date,
                    }
            if restored_lows:
                self._straddle_day_lows = restored_lows
                print(f"[OptionChainEngine] Loaded straddle day lows from disk: { {k: v['low'] for k, v in restored_lows.items()} }")
        except Exception as e:
            print(f"[OptionChainEngine] Error loading straddle day lows: {e}")

    def save_straddle_day_lows(self, force: bool = False) -> bool:
        """Atomically saves straddle day lows to disk immediately on new low (1s throttle unless force=True)."""
        now_ts = time.time()
        if not force and (now_ts - self._last_day_lows_save_ts) < 1.0:
            self._day_lows_dirty = True
            return False
        try:
            with self._sync_lock:
                day_lows_copy = {
                    inst: dict(val)
                    for inst, val in self._straddle_day_lows.items()
                }
                self._day_lows_dirty = False
                self._last_day_lows_save_ts = now_ts
            with self._save_lock:
                temp_file = self.day_lows_file.with_suffix(".tmp")
                with open(temp_file, "w", encoding="utf-8") as f:
                    json.dump(day_lows_copy, f, indent=2)
                temp_file.replace(self.day_lows_file)
            return True
        except Exception as e:
            print(f"[OptionChainEngine] Error saving straddle day lows: {e}")
            return False

    def save_straddle_checkpoints(self) -> bool:
        try:
            with self._sync_lock:
                date_copy = self._straddle_checkpoints_date
                snapshot = {
                    f"{inst}|{strike}": dict(val)
                    for (inst, strike), val in self._straddle_checkpoints.items()
                }
                day_lows_copy = {
                    inst: dict(val)
                    for inst, val in self._straddle_day_lows.items()
                }
                self._checkpoints_dirty = False
                self._last_checkpoints_save_ts = time.time()
            with self._save_lock:
                temp_file = self.checkpoints_file.with_suffix(".tmp")
                with open(temp_file, "w", encoding="utf-8") as f:
                    json.dump({"date": date_copy, "checkpoints": snapshot, "day_lows": day_lows_copy}, f)
                temp_file.replace(self.checkpoints_file)
            return True
        except Exception as e:
            print(f"[OptionChainEngine] Error saving straddle 3m checkpoints: {e}")
            return False

    def flush_straddle_checkpoints_if_dirty(self) -> None:
        if self._day_lows_dirty and (time.time() - self._last_day_lows_save_ts) >= 1.0:
            self.save_straddle_day_lows(force=True)
        if self._checkpoints_dirty and (time.time() - self._last_checkpoints_save_ts) >= 60.0:
            self.save_straddle_checkpoints()

    def _record_straddle_3m_sample(self, instrument: str, row: StrikeRow, now_ts: Optional[float] = None, record: bool = True) -> None:
        """
        Saves straddle_ltp checkpoints at fixed 3-minute IST intervals (09:15, 09:18, 09:21, ...)
        and computes live change against the latest saved checkpoint level.
        """
        ltp = float(row.straddle_ltp or 0.0)
        ce_ltp = float(row.ce_ltp or 0.0)
        pe_ltp = float(row.pe_ltp or 0.0)
        if ltp <= 0:
            row.straddle_3m_change_pts = 0.0
            row.straddle_3m_change_pct = 0.0
            row.straddle_3m_ref_ltp = 0.0
            row.straddle_3m_ref_time = ""
            row.straddle_3m_window_sec = 0
            row.ce_3m_ref_ltp = 0.0
            row.pe_3m_ref_ltp = 0.0
            return

        now = float(now_ts if now_ts is not None else time.time())
        date_str, bucket_label, bucket_ts, exact_hms, is_open_at_ts = self._get_3m_bucket_info(now)

        if date_str != self._straddle_checkpoints_date and (record or is_open_at_ts):
            self._straddle_checkpoints.clear()
            self._straddle_checkpoints_date = date_str
            self._checkpoints_dirty = True

        key = (instrument.upper(), int(row.strike))
        entry = self._straddle_checkpoints.get(key)

        if entry is None:
            entry = {
                "latest_bucket": bucket_label,
                "latest_ts": bucket_ts,
                "latest_ltp": round(ltp, 2),
                "latest_ce_ltp": round(ce_ltp, 2),
                "latest_pe_ltp": round(pe_ltp, 2),
                "captured_time": exact_hms,
                "history": {
                    bucket_label: {
                        "ts": bucket_ts,
                        "ltp": round(ltp, 2),
                        "ce_ltp": round(ce_ltp, 2),
                        "pe_ltp": round(pe_ltp, 2),
                        "captured_time": exact_hms,
                    }
                },
            }
            self._straddle_checkpoints[key] = entry
            self._checkpoints_dirty = True
        elif entry.get("latest_bucket") != bucket_label and (record or is_open_at_ts):
            # Crossed into a new 3-minute mark (e.g. 09:15 -> 09:18 -> 09:21): save new anchor level
            entry["latest_bucket"] = bucket_label
            entry["latest_ts"] = bucket_ts
            entry["latest_ltp"] = round(ltp, 2)
            entry["latest_ce_ltp"] = round(ce_ltp, 2)
            entry["latest_pe_ltp"] = round(pe_ltp, 2)
            entry["captured_time"] = exact_hms
            hist = entry.setdefault("history", {})
            hist[bucket_label] = {
                "ts": bucket_ts,
                "ltp": round(ltp, 2),
                "ce_ltp": round(ce_ltp, 2),
                "pe_ltp": round(pe_ltp, 2),
                "captured_time": exact_hms,
            }
            self._checkpoints_dirty = True

        ref_ltp = float(entry.get("latest_ltp") or ltp)
        ref_ce = float(entry.get("latest_ce_ltp") or ce_ltp)
        ref_pe = float(entry.get("latest_pe_ltp") or pe_ltp)
        ref_ts = float(entry.get("latest_ts") or bucket_ts)
        ref_time = str(entry.get("latest_bucket") or bucket_label)
        diff_pts = round(ltp - ref_ltp, 2)
        diff_pct = round((diff_pts / ref_ltp) * 100.0, 2) if ref_ltp > 0 else 0.0
        win_sec = int(max(0, round(now - ref_ts)))

        row.straddle_3m_change_pts = diff_pts
        row.straddle_3m_change_pct = diff_pct
        row.straddle_3m_ref_ltp = round(ref_ltp, 2)
        row.straddle_3m_ref_time = ref_time
        row.straddle_3m_window_sec = win_sec
        row.ce_3m_ref_ltp = round(ref_ce, 2)
        row.pe_3m_ref_ltp = round(ref_pe, 2)

    def set_tick_notifier(self, loop, event) -> None:
        """Registers an asyncio Event notified thread-safely whenever new ticks arrive."""
        self._tick_loop = loop
        self._tick_event = event

    def _notify_tick(self) -> None:
        loop = self._tick_loop
        event = self._tick_event
        if loop is not None and event is not None and not loop.is_closed():
            try:
                if not event.is_set():
                    loop.call_soon_threadsafe(event.set)
            except Exception:
                pass

    def get_tick_seq(self) -> int:
        return self._tick_seq

    def get_ltp_for_symbol(self, symbol: str) -> Optional[float]:
        """O(1) lookup of current cached LTP for a spot or option symbol."""
        if not symbol:
            return None
        with self._sync_lock:
            if symbol in self.symbol_to_spot:
                return float(self.spot_prices.get(self.symbol_to_spot[symbol], 0.0))
            info = self.symbol_to_strike.get(symbol)
            if info:
                row = self.chain_cache.get(info["instrument"], {}).get(info["strike"])
                if row:
                    return float(row.ce_ltp if info["is_ce"] else row.pe_ltp)
            if symbol in self.extra_symbol_ltps:
                return float(self.extra_symbol_ltps[symbol])
        return None

    @staticmethod
    def _build_fyers_candidates(
        inst: str,
        strike: int,
        opt: str,
        raw_symbol: str,
    ) -> Optional[List[str]]:
        """
        Extracts expiry from XTS symbol (e.g. 'NIFTY 22DEC2026 CE 26000') and returns
        ordered FYERS candidate symbols [primary, fallback] covering weekly & monthly formats.
        """
        import re
        m_exp = re.search(r'(\d{2})([A-Z]{3})(\d{2,4})', (raw_symbol or "").upper())
        if not m_exp:
            return None
        dd, mon, yr_raw = m_exp.group(1), m_exp.group(2), m_exp.group(3)
        yr2 = yr_raw[-2:]
        yr4 = f"20{yr2}" if len(yr_raw) == 2 else yr_raw
        mon_map = {
            "JAN": "1", "FEB": "2", "MAR": "3", "APR": "4",
            "MAY": "5", "JUN": "6", "JUL": "7", "AUG": "8",
            "SEP": "9", "OCT": "O", "NOV": "N", "DEC": "D",
        }
        mon_num_map = {
            "JAN": "01", "FEB": "02", "MAR": "03", "APR": "04",
            "MAY": "05", "JUN": "06", "JUL": "07", "AUG": "08",
            "SEP": "09", "OCT": "10", "NOV": "11", "DEC": "12",
        }
        if mon not in mon_map:
            return None

        base_exch = "NSE:NIFTY" if inst == "NIFTY" else "BSE:SENSEX"
        weekly_sym = f"{base_exch}{yr2}{mon_map[mon]}{dd}{strike}{opt}"
        monthly_sym = f"{base_exch}{yr2}{mon}{strike}{opt}"

        # Check instrument_master (if loaded in memory) to guess whether this is the last expiry of its month
        prefer_monthly = False
        try:
            from instrument_master import instrument_master
            if instrument_master._is_loaded:
                iso_date = f"{yr4}-{mon_num_map[mon]}-{dd}"
                ym_prefix = f"{yr4}-{mon_num_map[mon]}-"
                series = instrument_master.catalog.get(f"{inst}_{strike}_{opt}", [])
                month_exps = [s.get("expiry", "") for s in series if str(s.get("expiry", "")).startswith(ym_prefix)]
                if month_exps and iso_date == max(month_exps):
                    prefer_monthly = True
        except Exception:
            pass

        return [monthly_sym, weekly_sym] if prefer_monthly else [weekly_sym, monthly_sym]

    def mark_fyers_symbols_invalid(self, symbols: List[str]) -> None:
        """Marks rejected FYERS symbols invalid and flips any pending XTS mapping to its alternate format."""
        if not symbols:
            return
        with self._sync_lock:
            for sym in symbols:
                if not sym:
                    continue
                self._invalid_fyers_symbols.add(sym)
                pending = self._pending_symbol_candidates.get(sym)
                if pending:
                    raw_key, candidates = pending
                    if self.resolved_xts_to_fyers.get(raw_key) == sym:
                        self.resolved_xts_to_fyers.pop(raw_key, None)
                    for alt in candidates:
                        if alt not in self._invalid_fyers_symbols:
                            self.resolved_xts_to_fyers[raw_key] = alt
                            break

    def resolve_fyers_symbol_for_position(
        self,
        instrument: str,
        strike: Optional[int],
        opt_type: str,
        raw_symbol: str = "",
    ) -> Optional[str]:
        """
        Resolves any Paper or Live XTS position symbol (including other expiries and deep OTM hedges)
        into its canonical FYERS symbol (e.g. NSE:NIFTY26D2226000CE / NSE:NIFTY26DEC26000CE / BSE:SENSEX26D1784500PE).
        Never maps an explicit non-current-weekly expiry onto the current weekly chain_cache symbol.
        """
        inst = (instrument or "NIFTY").upper()
        opt = (opt_type or "").upper()
        raw_clean = (raw_symbol or "").strip()
        if raw_clean and (raw_clean.startswith("NSE:") or raw_clean.startswith("BSE:")):
            return raw_clean

        if not strike or opt not in ("CE", "PE"):
            return None
        stk = int(strike)
        raw_key = raw_clean.upper()

        # 1. If raw_symbol carries an explicit expiry (e.g. 'NIFTY 22DEC2026 CE 26000'), resolve exact expiry first
        candidates = self._build_fyers_candidates(inst, stk, opt, raw_clean) if raw_clean else None

        with self._sync_lock:
            row = self.chain_cache.get(inst, {}).get(stk)

            if candidates:
                # If chain_cache at this strike happens to hold this exact expiry & strike, reuse it
                if row:
                    chain_sym = row.ce_symbol if opt == "CE" else row.pe_symbol
                    if chain_sym in candidates:
                        return chain_sym

                # Return confirmed/resolved mapping if still valid
                cached_exact = self.resolved_xts_to_fyers.get(raw_key)
                if cached_exact and cached_exact not in self._invalid_fyers_symbols:
                    return cached_exact

                valid_cands = [c for c in candidates if c not in self._invalid_fyers_symbols]
                chosen = valid_cands[0] if valid_cands else candidates[0]
                for c in candidates:
                    self._pending_symbol_candidates[c] = (raw_key, candidates)
                return chosen

            # 2. No explicit expiry in raw_symbol: resolve against active weekly chain_cache
            if row:
                sym = row.ce_symbol if opt == "CE" else row.pe_symbol
                if self.fetched_strike_range > 0:
                    self.extra_position_lookup[(inst, stk, opt)] = sym
                return sym
            cached = self.extra_position_lookup.get((inst, stk, opt))
            if cached:
                return cached

            for r in self.chain_cache.get(inst, {}).values():
                if r.ce_symbol and (r.ce_symbol.startswith("NSE:") or r.ce_symbol.startswith("BSE:")):
                    sample_sym = r.ce_symbol
                    sample_strike = str(r.strike)
                    if sample_strike in sample_sym:
                        prefix = sample_sym.split(sample_strike + "CE")[0]
                        sym = f"{prefix}{stk}{opt}"
                        if self.fetched_strike_range > 0:
                            self.extra_position_lookup[(inst, stk, opt)] = sym
                        return sym
                    break
        return None

    def get_position_ltp(
        self,
        instrument: str,
        strike: Optional[int],
        opt_type: str,
        symbol: str = "",
    ) -> Optional[float]:
        """
        Returns live FYERS LTP for any open position (exact expiry + strike),
        including non-weekly expiries and out-of-range OTM hedges.
        Never falls back to a different expiry's chain_cache row when symbol specifies an expiry.
        """
        inst = (instrument or "NIFTY").upper()
        opt = (opt_type or "").upper()
        sym_clean = (symbol or "").strip()

        if sym_clean:
            fyers_sym = self.resolve_fyers_symbol_for_position(inst, strike, opt, sym_clean)
            with self._sync_lock:
                # Direct match in chain_cache (exact symbol matches current weekly chain)
                for candidate_sym in (sym_clean, fyers_sym):
                    if not candidate_sym:
                        continue
                    info = self.symbol_to_strike.get(candidate_sym)
                    if info:
                        row = self.chain_cache.get(info["instrument"], {}).get(info["strike"])
                        if row:
                            val = float(row.ce_ltp if info["is_ce"] else row.pe_ltp)
                            if val > 0:
                                return val
                    if candidate_sym in self.extra_symbol_ltps:
                        val = float(self.extra_symbol_ltps[candidate_sym])
                        if val > 0:
                            return val
            return None

        with self._sync_lock:
            if strike:
                row = self.chain_cache.get(inst, {}).get(int(strike))
                if row:
                    val = float(row.ce_ltp if opt == "CE" else row.pe_ltp)
                    if val > 0:
                        return val
            if strike and opt in ("CE", "PE"):
                fyers_sym = self.extra_position_lookup.get((inst, int(strike), opt))
                if fyers_sym and fyers_sym in self.extra_symbol_ltps:
                    val = float(self.extra_symbol_ltps[fyers_sym])
                    if val > 0:
                        return val
        return None

    @staticmethod
    def _call_fyers_quotes(fyers_client_obj, symbols: List[str]) -> Dict:
        """Calls FYERS /quotes using either FyersClientWrapper or raw FyersModel."""
        if not fyers_client_obj or not symbols:
            return {}
        try:
            if hasattr(fyers_client_obj, "get_quotes"):
                if not getattr(fyers_client_obj, "is_connected", False):
                    return {}
                return fyers_client_obj.get_quotes(symbols) or {}
            if hasattr(fyers_client_obj, "quotes"):
                return fyers_client_obj.quotes(data={"symbols": ",".join(symbols)}) or {}
        except Exception as e:
            print(f"[OptionChainEngine] Error calling FYERS quotes: {e}")
        return {}

    @staticmethod
    def _recompute_straddle_vwap(row: StrikeRow) -> None:
        """Sets straddle_vwap = CE ATP + PE ATP when both legs have valid ATP (> 0)."""
        ce_atp = float(getattr(row, "ce_atp", 0.0) or 0.0)
        pe_atp = float(getattr(row, "pe_atp", 0.0) or 0.0)
        if ce_atp > 0 and pe_atp > 0:
            row.straddle_vwap = round(ce_atp + pe_atp, 2)
        else:
            row.straddle_vwap = 0.0

    @staticmethod
    def _extract_atp_from_dict(data: Dict[str, Any]) -> float:
        """Safely extracts Average Traded Price (ATP/VWAP) from FYERS WS or REST payloads."""
        raw = data.get("avg_trade_price")
        if raw is None:
            raw = data.get("atp")
        if raw is None:
            return 0.0
        try:
            val = float(raw)
            return round(val, 2) if val > 0 else 0.0
        except (TypeError, ValueError):
            return 0.0

    def _seed_missing_atp_quotes(self, fyers_client_wrapper, cooldown_sec: float = 300.0) -> int:
        """
        Seeds missing CE/PE ATP (VWAP) via batched FYERS /quotes calls (max 50 symbols/batch)
        for strikes within active ATM +- range. During live WS hours, SymbolUpdate keeps ATP
        updated on every tick so this only runs for symbols that do not yet have ATP.
        """
        if not fyers_client_wrapper or not getattr(fyers_client_wrapper, "is_connected", False):
            return 0

        now_ts = time.time()
        today_str = datetime.now(IST).strftime("%Y-%m-%d")
        effective_range = max(10, int(self.active_strike_range or 10))
        missing_symbols: List[str] = []

        with self._sync_lock:
            if self._atp_date != today_str:
                self._atp_date = today_str
                self._atp_seed_attempted_at.clear()
                for inst in ("NIFTY", "SENSEX"):
                    for row in self.chain_cache.get(inst, {}).values():
                        row.ce_atp = 0.0
                        row.pe_atp = 0.0
                        row.straddle_vwap = 0.0

            for inst in ("NIFTY", "SENSEX"):
                chain = self.chain_cache.get(inst, {})
                if not chain:
                    continue
                atm = self.get_atm_strike(inst)
                step = self.strike_steps.get(inst, 50)
                min_s = atm - (effective_range * step)
                max_s = atm + (effective_range * step)
                for strike, row in chain.items():
                    if not (min_s <= strike <= max_s):
                        continue
                    if (row.ce_atp or 0.0) <= 0 and row.ce_symbol:
                        if (now_ts - self._atp_seed_attempted_at.get(row.ce_symbol, 0.0)) >= cooldown_sec:
                            missing_symbols.append(row.ce_symbol)
                    if (row.pe_atp or 0.0) <= 0 and row.pe_symbol:
                        if (now_ts - self._atp_seed_attempted_at.get(row.pe_symbol, 0.0)) >= cooldown_sec:
                            missing_symbols.append(row.pe_symbol)

        missing_symbols = list(dict.fromkeys(missing_symbols))
        if not missing_symbols:
            return 0

        for sym in missing_symbols:
            self._atp_seed_attempted_at[sym] = now_ts

        updated = 0
        for i in range(0, len(missing_symbols), 50):
            chunk = missing_symbols[i:i + 50]
            res = self._call_fyers_quotes(fyers_client_wrapper, chunk)
            if not isinstance(res, dict) or res.get("s") != "ok":
                continue
            with self._sync_lock:
                for item in res.get("d", []):
                    v = item.get("v", {}) if isinstance(item, dict) else {}
                    sym = item.get("n") or v.get("symbol") or ""
                    if not sym or item.get("s", "ok") != "ok":
                        continue
                    atp_val = self._extract_atp_from_dict(v)
                    if atp_val <= 0:
                        continue
                    info = self.symbol_to_strike.get(sym)
                    if not info:
                        continue
                    row = self.chain_cache.get(info["instrument"], {}).get(info["strike"])
                    if not row:
                        continue
                    if info["is_ce"]:
                        row.ce_atp = atp_val
                    else:
                        row.pe_atp = atp_val
                    self._recompute_straddle_vwap(row)
                    updated += 1

        if updated > 0:
            self._tick_seq += 1
            self._notify_tick()
            print(f"[OptionChainEngine] Seeded ATP/VWAP for {updated} option legs via FYERS /quotes.")
        return updated

    def sync_extra_position_quotes(
        self,
        fyers_client_wrapper,
        fyers_symbols: List[str],
        include_in_chain: bool = False,
    ) -> int:
        """
        Fetches live FYERS /quotes for open position contracts (out-of-range OTM hedges and
        non-weekly expiries, or all provided symbols when include_in_chain=True).
        Automatically resolves weekly vs monthly symbol format.
        """
        if not fyers_symbols or not fyers_client_wrapper:
            return 0
        if hasattr(fyers_client_wrapper, "is_connected") and not getattr(fyers_client_wrapper, "is_connected", False):
            return 0

        with self._sync_lock:
            in_chain = set(self.symbol_to_strike.keys()) if (self.fetched_strike_range > 0 and not include_in_chain) else set()
        extra = [s for s in dict.fromkeys(fyers_symbols) if s and s not in in_chain and (s.startswith("NSE:") or s.startswith("BSE:"))]
        if not extra:
            return 0

        updated_count = 0
        confirmed_valid: set = set()
        now_ts = time.time()

        def _process_quotes_resp(res_obj: Dict) -> None:
            nonlocal updated_count
            if not isinstance(res_obj, dict) or res_obj.get("s") != "ok":
                return
            with self._sync_lock:
                for item in res_obj.get("d", []):
                    v = item.get("v", {}) if isinstance(item, dict) else {}
                    sym = item.get("n") or v.get("symbol") or ""
                    item_ok = (item.get("s", "ok") == "ok") and ("lp" in v)
                    lp = v.get("lp")
                    if sym and item_ok and lp is not None:
                        confirmed_valid.add(sym)
                        pending = self._pending_symbol_candidates.get(sym)
                        if pending:
                            self.resolved_xts_to_fyers[pending[0]] = sym
                        lp_val = float(lp)
                        if lp_val > 0:
                            info = self.symbol_to_strike.get(sym)
                            if info:
                                row = self.chain_cache.get(info["instrument"], {}).get(info["strike"])
                                if row:
                                    if info["is_ce"]:
                                        row.ce_ltp = lp_val
                                    else:
                                        row.pe_ltp = lp_val
                                    atp_val = self._extract_atp_from_dict(v)
                                    if atp_val > 0:
                                        if info["is_ce"]:
                                            row.ce_atp = atp_val
                                        else:
                                            row.pe_atp = atp_val
                                        self._recompute_straddle_vwap(row)
                                    row.straddle_ltp = round(row.ce_ltp + row.pe_ltp, 2)
                                    row.straddle_decay_pts = round(row.straddle_prev_close - row.straddle_ltp, 2)
                                    if row.straddle_prev_close > 0:
                                        row.straddle_decay_pct = round((row.straddle_decay_pts / row.straddle_prev_close) * 100, 2)
                                    self._last_ws_tick_at[sym] = now_ts
                            self.extra_symbol_ltps[sym] = lp_val
                            updated_count += 1

        try:
            for i in range(0, len(extra), 50):
                chunk = extra[i:i + 50]
                res = self._call_fyers_quotes(fyers_client_wrapper, chunk)
                if isinstance(res, dict) and res.get("s") == "ok":
                    _process_quotes_resp(res)
                elif len(chunk) > 1:
                    # If one invalid symbol poisoned the batch, query individually so valid symbols still update
                    for single_sym in chunk:
                        s_res = self._call_fyers_quotes(fyers_client_wrapper, [single_sym])
                        _process_quotes_resp(s_res)

            # Probe alternate candidate (e.g. monthly YYMMM vs weekly YY<M>DD) for any unconfirmed symbol
            unresolved = [s for s in extra if s not in confirmed_valid]
            for bad_sym in unresolved:
                with self._sync_lock:
                    pending = self._pending_symbol_candidates.get(bad_sym)
                if not pending:
                    continue
                raw_key, candidates = pending
                for alt_sym in candidates:
                    if alt_sym == bad_sym or alt_sym in self._invalid_fyers_symbols:
                        continue
                    alt_res = self._call_fyers_quotes(fyers_client_wrapper, [alt_sym])
                    _process_quotes_resp(alt_res)
                    if alt_sym in confirmed_valid:
                        with self._sync_lock:
                            self._invalid_fyers_symbols.add(bad_sym)
                            self.resolved_xts_to_fyers[raw_key] = alt_sym
                        break
        except Exception as e:
            print(f"[OptionChainEngine] Error syncing extra position quotes: {e}")

        if updated_count > 0:
            self._tick_seq += 1
            self._notify_tick()
        return updated_count

    def is_market_open(self) -> bool:
        return is_market_open()

    def get_spot_atm_strike(self, instrument: str, spot_override: Optional[float] = None) -> int:
        """Returns the spot-rounded strike (fallback when option chain CE/PE quotes are unavailable)."""
        inst = instrument.upper()
        spot = float(
            spot_override
            if spot_override is not None
            else self.spot_prices.get(inst, 25800.0 if inst == "NIFTY" else 83900.0)
        )
        step = self.strike_steps.get(inst, 50)
        return int(round(spot / step) * step) if spot > 0 else 0

    def _compute_synthetic_future_and_atm(
        self,
        instrument: str,
        chain_rows: Optional[Dict[int, StrikeRow]] = None,
        spot_override: Optional[float] = None,
    ) -> Tuple[Optional[float], int, Optional[StrikeRow]]:
        """
        Computes Synthetic Future and Lowest Straddle Price ATM strike:
        1. Candidate band: spot_atm +- 10 steps (falling back to all valid CE/PE rows).
        2. Synthetic Future (F_syn = K + CE - PE) using the candidate strike with smallest |CE - PE|.
        3. ATM Strike = strike with Lowest Straddle Price (CE + PE), tie-break closest to F_syn, then spot.
        Falls back to spot-rounded strike if no valid CE/PE quotes exist.
        """
        inst = instrument.upper()
        spot = float(
            spot_override
            if spot_override is not None
            else self.spot_prices.get(inst, 25800.0 if inst == "NIFTY" else 83900.0)
        )
        step = self.strike_steps.get(inst, 50)
        spot_atm = int(round(spot / step) * step) if spot > 0 else 0
        rows = chain_rows if chain_rows is not None else self.chain_cache.get(inst, {})
        if not rows:
            return None, spot_atm, None

        band_min = spot_atm - (10 * step)
        band_max = spot_atm + (10 * step)
        candidates = [
            r for s, r in rows.items()
            if band_min <= s <= band_max and (r.ce_ltp or 0) > 0 and (r.pe_ltp or 0) > 0
        ]
        if not candidates:
            candidates = [
                r for r in rows.values()
                if (r.ce_ltp or 0) > 0 and (r.pe_ltp or 0) > 0
            ]
        if not candidates:
            return None, spot_atm, None

        ref_row = min(
            candidates,
            key=lambda r: (abs(float(r.ce_ltp) - float(r.pe_ltp)), abs(r.strike - spot))
        )
        synthetic_future = round(float(ref_row.strike) + float(ref_row.ce_ltp) - float(ref_row.pe_ltp), 2)

        best_row = min(
            candidates,
            key=lambda r: (
                round(float(r.ce_ltp) + float(r.pe_ltp), 2),
                abs(r.strike - synthetic_future),
                abs(r.strike - spot),
            )
        )
        return synthetic_future, int(best_row.strike), best_row

    def _get_fresh_lowest_straddle_for_day_low(
        self,
        instrument: str,
        chain_rows: Dict[int, StrikeRow],
        spot: float,
        today_open_ts: float,
        now_ts: float,
        max_leg_skew_sec: float = 10.0,
        max_leg_age_sec: float = 30.0,
    ) -> Optional[StrikeRow]:
        """
        Returns the lowest-straddle strike among candidates in spot_atm +- 10 steps
        where BOTH CE and PE have received authentic post-open WS ticks today,
        within max_leg_skew_sec of each other and max_leg_age_sec of now_ts.
        Prevents stale previous-close or half-updated legs from poisoning Day Low.
        """
        if not chain_rows:
            return None
        step = self.strike_steps.get(instrument.upper(), 50)
        spot_atm = int(round(spot / step) * step) if spot > 0 else 0
        band_min = spot_atm - (10 * step)
        band_max = spot_atm + (10 * step)

        fresh_candidates = []
        for s, r in chain_rows.items():
            if not (band_min <= s <= band_max):
                continue
            if (r.ce_ltp or 0) <= 0 or (r.pe_ltp or 0) <= 0:
                continue
            ce_ts = self._last_day_low_leg_tick_at.get(r.ce_symbol, 0.0)
            pe_ts = self._last_day_low_leg_tick_at.get(r.pe_symbol, 0.0)
            if ce_ts < today_open_ts or pe_ts < today_open_ts:
                continue
            if abs(ce_ts - pe_ts) > max_leg_skew_sec:
                continue
            if (now_ts - min(ce_ts, pe_ts)) > max_leg_age_sec:
                continue
            fresh_candidates.append(r)

        if not fresh_candidates:
            return None

        return min(
            fresh_candidates,
            key=lambda r: (
                round(float(r.ce_ltp) + float(r.pe_ltp), 2),
                abs(r.strike - spot),
            )
        )

    def resolve_atm_from_chain(
        self,
        instrument: str,
        chain_rows: Dict[int, StrikeRow],
        spot: Optional[float] = None,
    ) -> int:
        """Public helper to compute Lowest Straddle Price ATM (with Synthetic Future tie-break) from a chain snapshot."""
        _, atm, _ = self._compute_synthetic_future_and_atm(instrument, chain_rows=chain_rows, spot_override=spot)
        return atm

    def get_synthetic_future(self, instrument: str) -> Optional[float]:
        """Returns current Synthetic Future price (K + CE - PE) for NIFTY or SENSEX."""
        with self._sync_lock:
            syn_fut, _, _ = self._compute_synthetic_future_and_atm(instrument)
            return syn_fut

    def get_atm_strike(self, instrument: str) -> int:
        """Returns Lowest Straddle Price ATM strike (tie-break by Synthetic Future), falling back to spot ATM."""
        with self._sync_lock:
            _, atm, _ = self._compute_synthetic_future_and_atm(instrument)
            return atm

    def set_requested_strike_range(self, strike_range: int) -> bool:
        """
        Records the requested UI strike range (clamped 5..35, floor 10 for baseline fetch).
        Returns True if we need to fetch wider strikes from FYERS than currently cached.
        """
        try:
            parsed = max(5, min(35, int(strike_range)))
        except (ValueError, TypeError):
            parsed = 10
        target = max(10, parsed)
        needs_expand = target > self.active_strike_range or target > self.fetched_strike_range
        self.active_strike_range = target
        return needs_expand

    def sync_with_fyers(self, fyers_client_wrapper, strikecount: Optional[int] = None) -> bool:
        """
        Fetches authentic market data & option chain directly from FYERS API.
        Fetches ATM +- 10 strikes by default (or wider if selected in UI dropdown).
        Runs NIFTY and SENSEX concurrently for maximum performance.
        """
        if not fyers_client_wrapper or not getattr(fyers_client_wrapper, "is_connected", False) or not fyers_client_wrapper.fyers:
            return False

        f = fyers_client_wrapper.fyers
        req_strikecount = max(20, min(35, int(strikecount or self.active_strike_range or 20)))

        def _sync_instrument(inst: str) -> bool:
            try:
                sync_started_at = time.time()
                symbol = "NSE:NIFTY50-INDEX" if inst == "NIFTY" else "BSE:SENSEX-INDEX"
                res = f.optionchain(data={"symbol": symbol, "strikecount": req_strikecount})
                if not isinstance(res, dict) or res.get("s") != "ok" or not res.get("data"):
                    return False

                chain_items = res["data"].get("optionsChain", [])
                if not chain_items:
                    return False

                # 1. Extract spot metrics from FYERS index quote
                spot_item = next((x for x in chain_items if x.get("strike_price") == -1), None)
                rest_spot_ltp = None
                rest_spot_metrics = None
                if spot_item:
                    rest_spot_ltp = float(spot_item.get("ltp", self.spot_prices[inst]))
                    rest_spot_metrics = {
                        "change": float(spot_item.get("ltpch", 0.0)),
                        "change_pct": float(spot_item.get("ltpchp", 0.0)),
                        "high": float(spot_item.get("fp", rest_spot_ltp * 1.004)),
                        "low": float(spot_item.get("fp", rest_spot_ltp * 0.996))
                    }

                expiry_data = res["data"].get("expiryData", [])
                rest_expiry = expiry_data[0].get("date", self.selected_expiries[inst]) if expiry_data else None

                # 2. Group CE & PE by strike
                strikes_data: Dict[int, Dict[str, Dict]] = {}
                for item in chain_items:
                    sp = item.get("strike_price", -1)
                    op_type = item.get("option_type")
                    if sp > 0 and op_type in ["CE", "PE"]:
                        strikes_data.setdefault(int(sp), {})[op_type] = item

                with self._sync_lock:
                    ws_fresh_cutoff = sync_started_at - 5.0
                    if rest_spot_ltp is not None and self._last_ws_spot_at.get(inst, 0.0) <= ws_fresh_cutoff:
                        self.spot_prices[inst] = rest_spot_ltp
                        if rest_spot_metrics is not None:
                            self.spot_metrics[inst] = rest_spot_metrics
                    if rest_expiry:
                        self.selected_expiries[inst] = rest_expiry

                    old_chain = self.chain_cache.get(inst, {})

                    new_chain = {}
                    new_symbol_map = {}
                    for strike, legs in strikes_data.items():
                        ce_leg = legs.get("CE", {})
                        pe_leg = legs.get("PE", {})
                        old_row = old_chain.get(strike)

                        ce_ltp = float(ce_leg.get("ltp", 0.0))
                        ce_ch = float(ce_leg.get("ltp_ch", ce_leg.get("ltpch", 0.0)))
                        ce_prev = round(ce_ltp - ce_ch, 2) if ce_ch != 0 else ce_ltp
                        ce_symbol = ce_leg.get("symbol", f"NSE:{inst}{strike}CE")
                        ce_atp = self._extract_atp_from_dict(ce_leg)
                        ce_vol = int(ce_leg.get("volume", 0))
                        ce_oi = int(ce_leg.get("oi", 0))

                        pe_ltp = float(pe_leg.get("ltp", 0.0))
                        pe_ch = float(pe_leg.get("ltp_ch", pe_leg.get("ltpch", 0.0)))
                        pe_prev = round(pe_ltp - pe_ch, 2) if pe_ch != 0 else pe_ltp
                        pe_symbol = pe_leg.get("symbol", f"NSE:{inst}{strike}PE")
                        pe_atp = self._extract_atp_from_dict(pe_leg)
                        pe_vol = int(pe_leg.get("volume", 0))
                        pe_oi = int(pe_leg.get("oi", 0))

                        # Preserve fresher live WebSocket ticks (including ticks within 5s before REST snapshot)
                        if old_row and self._last_ws_tick_at.get(ce_symbol, 0.0) > ws_fresh_cutoff and old_row.ce_ltp > 0:
                            ce_ltp = old_row.ce_ltp
                            ce_vol = max(ce_vol, old_row.ce_volume)
                            ce_oi = old_row.ce_oi or ce_oi
                        if old_row and self._last_ws_tick_at.get(pe_symbol, 0.0) > ws_fresh_cutoff and old_row.pe_ltp > 0:
                            pe_ltp = old_row.pe_ltp
                            pe_vol = max(pe_vol, old_row.pe_volume)
                            pe_oi = old_row.pe_oi or pe_oi
                        # Preserve existing ATP for the same contract when optionchain omits it
                        if old_row and old_row.ce_symbol == ce_symbol and (old_row.ce_atp or 0.0) > 0:
                            if ce_atp <= 0 or self._last_ws_tick_at.get(ce_symbol, 0.0) > ws_fresh_cutoff:
                                ce_atp = float(old_row.ce_atp)
                        if old_row and old_row.pe_symbol == pe_symbol and (old_row.pe_atp or 0.0) > 0:
                            if pe_atp <= 0 or self._last_ws_tick_at.get(pe_symbol, 0.0) > ws_fresh_cutoff:
                                pe_atp = float(old_row.pe_atp)

                        straddle_ltp = round(ce_ltp + pe_ltp, 2)
                        if ce_ltp > 0 and pe_ltp > 0:
                            self._last_live_option_tick_at[inst] = time.time()
                        straddle_prev = round(ce_prev + pe_prev, 2)
                        decay_pts = round(straddle_prev - straddle_ltp, 2)
                        decay_pct = round((decay_pts / straddle_prev * 100), 2) if straddle_prev > 0 else 0.0

                        ce_low_val = round(min(ce_ltp, ce_prev * 0.85) if ce_prev > 0 else ce_ltp * 0.85, 2)
                        ce_high_val = round(max(ce_ltp, ce_prev * 1.15) if ce_prev > 0 else ce_ltp * 1.15, 2)
                        pe_low_val = round(min(pe_ltp, pe_prev * 0.85) if pe_prev > 0 else pe_ltp * 0.85, 2)
                        pe_high_val = round(max(pe_ltp, pe_prev * 1.15) if pe_prev > 0 else pe_ltp * 1.15, 2)
                        if old_row:
                            if old_row.ce_low > 0:
                                ce_low_val = min(ce_low_val, old_row.ce_low, ce_ltp)
                            if old_row.ce_high > 0:
                                ce_high_val = max(ce_high_val, old_row.ce_high, ce_ltp)
                            if old_row.pe_low > 0:
                                pe_low_val = min(pe_low_val, old_row.pe_low, pe_ltp)
                            if old_row.pe_high > 0:
                                pe_high_val = max(pe_high_val, old_row.pe_high, pe_ltp)

                        row = StrikeRow(
                            strike=strike,
                            is_atm=False,
                            ce_symbol=ce_symbol,
                            ce_low=ce_low_val,
                            ce_high=ce_high_val,
                            ce_ltp=ce_ltp,
                            ce_prev_close=ce_prev,
                            ce_atp=ce_atp,
                            ce_volume=ce_vol,
                            ce_oi=ce_oi,
                            pe_symbol=pe_symbol,
                            pe_low=pe_low_val,
                            pe_high=pe_high_val,
                            pe_ltp=pe_ltp,
                            pe_prev_close=pe_prev,
                            pe_atp=pe_atp,
                            pe_volume=pe_vol,
                            pe_oi=pe_oi,
                            straddle_ltp=straddle_ltp,
                            straddle_vwap=round(ce_atp + pe_atp, 2) if (ce_atp > 0 and pe_atp > 0) else 0.0,
                            straddle_prev_close=straddle_prev,
                            straddle_decay_pts=decay_pts,
                            straddle_decay_pct=decay_pct
                        )
                        self._record_straddle_3m_sample(inst, row)
                        new_chain[strike] = row
                        new_symbol_map[ce_symbol] = {"instrument": inst, "strike": strike, "is_ce": True}
                        new_symbol_map[pe_symbol] = {"instrument": inst, "strike": strike, "is_ce": False}

                    _, atm, _ = self._compute_synthetic_future_and_atm(inst, new_chain)
                    for strike, row in new_chain.items():
                        row.is_atm = (strike == atm)

                    self.chain_cache[inst] = new_chain
                    stale_syms = [s for s, m in self.symbol_to_strike.items() if m.get("instrument") == inst]
                    for s in stale_syms:
                        del self.symbol_to_strike[s]
                    self.symbol_to_strike.update(new_symbol_map)
                return True

            except Exception as e:
                print(f"[OptionChainEngine] Error syncing {inst} with FYERS: {e}")
                return False

        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(_sync_instrument, ["NIFTY", "SENSEX"]))

        synced_any = any(results)
        if synced_any:
            self.fetched_strike_range = max(self.fetched_strike_range, req_strikecount)
            # Seed any missing CE/PE ATP values from FYERS /quotes so Straddle VWAP shows immediately
            try:
                self._seed_missing_atp_quotes(fyers_client_wrapper)
            except Exception as e:
                print(f"[OptionChainEngine] Error seeding ATP quotes: {e}")
            try:
                from feed_monitor import feed_monitor
                feed_monitor.record_rest_sync()
            except Exception:
                pass
            # Notify event-driven stream; disk persistence runs on the 5-min timer & shutdown
            self._tick_seq += 1
            self._notify_tick()

        return synced_any

    def _init_default_chains(self):
        """Initializes realistic baseline strikes for NIFTY and SENSEX."""
        for inst in ["NIFTY", "SENSEX"]:
            atm = self.get_atm_strike(inst)
            step = self.strike_steps[inst]
            self.chain_cache[inst] = {}
            
            # Generate 71 strikes (ATM +- 35) to support up to 20+ OTM hedges
            for i in range(-35, 36):
                strike = atm + (i * step)
                dist = abs(strike - atm)
                
                # Base premium calculation based on distance from ATM
                base_straddle = 440.0 if inst == "NIFTY" else 950.0
                ce_base = max(1.5, (base_straddle / 2.0) - (strike - atm) * 0.45)
                pe_base = max(1.5, (base_straddle / 2.0) + (strike - atm) * 0.45)
                
                ce_ltp = round(ce_base, 2)
                pe_ltp = round(pe_base, 2)
                
                ce_prev = round(ce_ltp * random.uniform(1.05, 1.15), 2)
                pe_prev = round(pe_ltp * random.uniform(1.05, 1.15), 2)
                
                straddle_ltp = round(ce_ltp + pe_ltp, 2)
                straddle_prev = round(ce_prev + pe_prev, 2)
                decay_pts = round(straddle_prev - straddle_ltp, 2)
                decay_pct = round((decay_pts / straddle_prev * 100), 2) if straddle_prev > 0 else 0.0

                sym_prefix = "NSE:NIFTY" if inst == "NIFTY" else "BSE:SENSEX"
                exp_code = "26D01" if inst == "NIFTY" else "26NOV"

                row = StrikeRow(
                    strike=strike,
                    is_atm=(strike == atm),
                    ce_symbol=f"{sym_prefix}{exp_code}{strike}CE",
                    ce_low=round(ce_ltp * 0.90, 2),
                    ce_high=round(ce_ltp * 1.25, 2),
                    ce_ltp=ce_ltp,
                    ce_prev_close=ce_prev,
                    ce_volume=random.randint(50000, 1500000),
                    ce_oi=random.randint(100000, 5000000),
                    pe_symbol=f"{sym_prefix}{exp_code}{strike}PE",
                    pe_low=round(pe_ltp * 0.88, 2),
                    pe_high=round(pe_ltp * 1.22, 2),
                    pe_ltp=pe_ltp,
                    pe_prev_close=pe_prev,
                    pe_volume=random.randint(50000, 1500000),
                    pe_oi=random.randint(100000, 5000000),
                    straddle_ltp=straddle_ltp,
                    straddle_prev_close=straddle_prev,
                    straddle_decay_pts=decay_pts,
                    straddle_decay_pct=decay_pct
                )
                self._record_straddle_3m_sample(inst, row)
                self.chain_cache[inst][strike] = row
                self.symbol_to_strike[row.ce_symbol] = {"instrument": inst, "strike": strike, "is_ce": True}
                self.symbol_to_strike[row.pe_symbol] = {"instrument": inst, "strike": strike, "is_ce": False}

    def get_strikes(self, instrument: str, strike_range: int = 5, include_strikes: Optional[set] = None) -> List[StrikeRow]:
        """
        Returns filtered list of strikes centered on current ATM:
        - strike_range = 5: returns ATM +- 5 (11 strikes)
        - strike_range = 10: returns ATM +- 10 (21 strikes)
        - strike_range = 15: returns ATM +- 15 (31 strikes)
        - strike_range = 20: returns ATM +- 20 (41 strikes)
        """
        inst = instrument.upper()
        try:
            strike_range = int(strike_range)
        except (ValueError, TypeError):
            strike_range = 5

        with self._sync_lock:
            if inst not in self.chain_cache or not self.chain_cache[inst]:
                self._init_default_chains()

            atm = self.get_atm_strike(inst)
            step = self.strike_steps.get(inst, 50)
            min_strike = atm - (strike_range * step)
            max_strike = atm + (strike_range * step)

            now_ts = time.time()
            result = []
            for strike in sorted(self.chain_cache[inst].keys()):
                if (min_strike <= strike <= max_strike) or (include_strikes and strike in include_strikes):
                    row = self.chain_cache[inst][strike]
                    row.is_atm = (strike == atm)
                    self._record_straddle_3m_sample(inst, row, now_ts=now_ts, record=False)
                    result.append(row)
            return result

    def get_market_overview(self, instrument: str) -> MarketOverview:
        inst = instrument.upper()
        with self._sync_lock:
            if inst not in self.chain_cache or not self.chain_cache[inst]:
                self._init_default_chains()
            spot = self.spot_prices.get(inst, 25819.25 if inst == "NIFTY" else 83938.28)
            spot_atm = self.get_spot_atm_strike(inst, spot_override=spot)
            metrics = dict(self.spot_metrics.get(inst, {}))
            expiry = self.selected_expiries.get(inst, "Current Weekly")
            last_saved = getattr(self, "last_saved_time", None)

            # Synthetic Future & Lowest Straddle Price ATM (CE + PE minimum, tie-break closest to Synthetic Future)
            chain_rows = self.chain_cache.get(inst, {})
            synthetic_future, atm, best_row = self._compute_synthetic_future_and_atm(
                inst, chain_rows=chain_rows, spot_override=spot
            )

            if best_row:
                self._record_straddle_3m_sample(inst, best_row, record=False)
                lowest_atm_strike = best_row.strike
                lowest_atm_straddle_ltp = round(float(best_row.ce_ltp) + float(best_row.pe_ltp), 2)
                lowest_atm_ce_ltp = round(float(best_row.ce_ltp), 2)
                lowest_atm_pe_ltp = round(float(best_row.pe_ltp), 2)
                lowest_atm_3m_pts = round(float(best_row.straddle_3m_change_pts or 0.0), 2)
                lowest_atm_3m_pct = round(float(best_row.straddle_3m_change_pct or 0.0), 2)
                lowest_atm_3m_ref_ltp = round(float(best_row.straddle_3m_ref_ltp or 0.0), 2)
                lowest_atm_3m_ref_time = str(best_row.straddle_3m_ref_time or "")
                lowest_atm_3m_win = int(best_row.straddle_3m_window_sec or 0)
                atm_straddle_ltp = lowest_atm_straddle_ltp
                atm_ce_ltp = lowest_atm_ce_ltp
                atm_pe_ltp = lowest_atm_pe_ltp
            else:
                atm_row = chain_rows.get(atm)
                atm_straddle_ltp = round(atm_row.straddle_ltp, 2) if atm_row else None
                atm_ce_ltp = round(atm_row.ce_ltp, 2) if atm_row else None
                atm_pe_ltp = round(atm_row.pe_ltp, 2) if atm_row else None
                lowest_atm_strike = atm
                lowest_atm_straddle_ltp = atm_straddle_ltp
                lowest_atm_ce_ltp = atm_ce_ltp
                lowest_atm_pe_ltp = atm_pe_ltp
                lowest_atm_3m_pts = 0.0
                lowest_atm_3m_pct = 0.0
                lowest_atm_3m_ref_ltp = 0.0
                lowest_atm_3m_ref_time = ""
                lowest_atm_3m_win = 0

            # Track intraday Lowest-ATM Straddle Day Low strictly from 09:15:05 to 15:45:00 IST.
            # Requires BOTH CE and PE legs on the strike to have fresh post-09:15:00 WS ticks
            # so stale previous-close / half-updated legs can never poison the Day Low.
            # Persists immediately to dedicated backend/data/straddle_day_lows.json so restarts never lose the true Day Low.
            now_dt = datetime.now(IST)
            now_ts_dl = now_dt.timestamp()
            today_str = now_dt.strftime("%Y-%m-%d")
            now_hms = now_dt.strftime("%H:%M:%S")
            today_open_ts = now_dt.replace(hour=9, minute=15, second=0, microsecond=0).timestamp()
            in_regular_session = is_regular_trading_session()
            in_day_low_window = (now_dt.weekday() < 5) and (dt_time(9, 15, 5) <= now_dt.time() <= dt_time(15, 45))
            day_low_updated = False

            cur_day_low = self._straddle_day_lows.get(inst)
            if cur_day_low and (in_regular_session or in_day_low_window) and cur_day_low.get("date") != today_str:
                cur_day_low = None
                self._straddle_day_lows.pop(inst, None)
                self._day_lows_dirty = True
                self._checkpoints_dirty = True

            if in_day_low_window:
                dl_row = self._get_fresh_lowest_straddle_for_day_low(
                    inst,
                    chain_rows=chain_rows,
                    spot=spot,
                    today_open_ts=today_open_ts,
                    now_ts=now_ts_dl,
                )
                if dl_row is not None:
                    dl_candidate_ltp = round(float(dl_row.ce_ltp) + float(dl_row.pe_ltp), 2)
                    prev_low_val = float(cur_day_low["low"]) if cur_day_low else None
                    if dl_candidate_ltp > 0 and (prev_low_val is None or dl_candidate_ltp < (prev_low_val - 0.005)):
                        cur_day_low = {
                            "low": dl_candidate_ltp,
                            "strike": int(dl_row.strike),
                            "time": now_hms,
                            "date": today_str,
                        }
                        self._straddle_day_lows[inst] = cur_day_low
                        self._day_lows_dirty = True
                        self._checkpoints_dirty = True
                        day_low_updated = True

            if cur_day_low:
                day_low_val = round(float(cur_day_low["low"]), 2)
                day_low_strike = int(cur_day_low.get("strike") or 0) or None
                day_low_time = str(cur_day_low.get("time") or "")
                is_at_day_low = (
                    lowest_atm_straddle_ltp is not None
                    and lowest_atm_straddle_ltp > 0
                    and lowest_atm_straddle_ltp <= (day_low_val + 0.05)
                )
            else:
                day_low_val = None
                day_low_strike = None
                day_low_time = ""
                is_at_day_low = False

        if day_low_updated:
            self.save_straddle_day_lows()

        change = metrics.get("change", 469.60 if inst == "NIFTY" else 1502.29)
        pct = metrics.get("change_pct", round((change / (spot - change)) * 100, 2) if (spot - change) != 0 else 0.0)
        high = metrics.get("high", spot + 130.0)
        low = metrics.get("low", spot - 180.0)
        is_closed = not self.is_market_open()
        
        return MarketOverview(
            instrument=inst,
            spot_symbol="NSE:NIFTY50-INDEX" if inst == "NIFTY" else "BSE:SENSEX-INDEX",
            spot_ltp=spot,
            spot_change=change,
            spot_change_pct=pct,
            spot_high=high,
            spot_low=low,
            atm_strike=atm,
            spot_atm_strike=spot_atm,
            synthetic_future=synthetic_future,
            atm_straddle_ltp=atm_straddle_ltp,
            atm_ce_ltp=atm_ce_ltp,
            atm_pe_ltp=atm_pe_ltp,
            lowest_atm_strike=lowest_atm_strike,
            lowest_atm_straddle_ltp=lowest_atm_straddle_ltp,
            lowest_atm_ce_ltp=lowest_atm_ce_ltp,
            lowest_atm_pe_ltp=lowest_atm_pe_ltp,
            lowest_atm_straddle_3m_change_pts=lowest_atm_3m_pts,
            lowest_atm_straddle_3m_change_pct=lowest_atm_3m_pct,
            lowest_atm_straddle_3m_ref_ltp=lowest_atm_3m_ref_ltp,
            lowest_atm_straddle_3m_ref_time=lowest_atm_3m_ref_time,
            lowest_atm_straddle_3m_window_sec=lowest_atm_3m_win,
            lowest_atm_straddle_day_low=day_low_val,
            lowest_atm_straddle_day_low_strike=day_low_strike,
            lowest_atm_straddle_day_low_time=day_low_time,
            lowest_atm_straddle_is_day_low=is_at_day_low,
            expiry=expiry,
            available_expiries=["Current Weekly", "Next Weekly", "Monthly"],
            is_market_closed=is_closed,
            last_saved_time=last_saved
        )

    def apply_symbol_tick(self, symbol: str, tick: Dict) -> bool:
        """
        Processes an authentic incoming WebSocket tick from FYERS.
        Updates spot or option contract in O(1) time complexity.
        """
        if not symbol or not isinstance(tick, dict):
            return False
            
        ltp = tick.get("ltp")
        if ltp is None:
            return False
            
        try:
            ltp = float(ltp)
        except (ValueError, TypeError):
            return False

        now = time.time()
        # O(1) passive hook for NIFTY Futures Orderflow & India VIX (runs outside _sync_lock)
        fut_cb = self._futures_tick_callback
        if fut_cb is not None and symbol == self._futures_symbol:
            try:
                fut_cb(tick)
            except Exception:
                pass
        elif self._vix_tick_callback is not None and symbol == "NSE:INDIAVIX-INDEX":
            try:
                self._vix_tick_callback(tick)
            except Exception:
                pass
        updated = False
        with self._sync_lock:
            # 1. Spot Index Update
            if symbol in self.symbol_to_spot:
                inst = self.symbol_to_spot[symbol]
                self.spot_prices[inst] = ltp
                self._last_ws_spot_at[inst] = now
                metrics = self.spot_metrics[inst]
                if "high_price" in tick and tick["high_price"]:
                    metrics["high"] = float(tick["high_price"])
                if "low_price" in tick and tick["low_price"]:
                    metrics["low"] = float(tick["low_price"])
                if "ch" in tick:
                    metrics["change"] = float(tick["ch"])
                if "chp" in tick:
                    metrics["change_pct"] = float(tick["chp"])
                self._tick_seq += 1
                updated = True

            # 2. Option Strike Update
            elif symbol in self.symbol_to_strike:
                info = self.symbol_to_strike[symbol]
                inst = info["instrument"]
                strike = info["strike"]
                is_ce = info["is_ce"]

                row = self.chain_cache.get(inst, {}).get(strike)
                if not row:
                    return False

                self._last_ws_tick_at[symbol] = now
                self._last_live_option_tick_at[inst] = now
                high_val = float(tick["high_price"]) if tick.get("high_price") else None
                low_val = float(tick["low_price"]) if tick.get("low_price") else None
                vol_val = int(tick["vol_traded_today"]) if tick.get("vol_traded_today") is not None else None
                oi_val = int(tick["oi"]) if tick.get("oi") is not None else None
                atp_val = self._extract_atp_from_dict(tick)
                prev_leg_ltp = row.ce_ltp if is_ce else row.pe_ltp
                if ltp > 0 and (
                    (vol_val is not None and vol_val > 0)
                    or (vol_val is None and ltp != prev_leg_ltp)
                ):
                    self._last_day_low_leg_tick_at[symbol] = now

                if is_ce:
                    row.ce_ltp = ltp
                    if high_val: row.ce_high = max(row.ce_high, high_val)
                    if low_val: row.ce_low = min(row.ce_low, low_val)
                    if vol_val: row.ce_volume = vol_val
                    if oi_val: row.ce_oi = oi_val
                    if atp_val > 0: row.ce_atp = atp_val
                else:
                    row.pe_ltp = ltp
                    if high_val: row.pe_high = max(row.pe_high, high_val)
                    if low_val: row.pe_low = min(row.pe_low, low_val)
                    if vol_val: row.pe_volume = vol_val
                    if oi_val: row.pe_oi = oi_val
                    if atp_val > 0: row.pe_atp = atp_val

                # Recompute straddle metrics
                row.straddle_ltp = round(row.ce_ltp + row.pe_ltp, 2)
                if atp_val > 0:
                    self._recompute_straddle_vwap(row)
                row.straddle_decay_pts = round(row.straddle_prev_close - row.straddle_ltp, 2)
                if row.straddle_prev_close > 0:
                    row.straddle_decay_pct = round((row.straddle_decay_pts / row.straddle_prev_close) * 100, 2)
                self._record_straddle_3m_sample(inst, row, now_ts=now)
                self._tick_seq += 1
                updated = True

            # 3. Extra Position / Hedge Symbols Outside Active Chain Cache
            else:
                self._last_ws_tick_at[symbol] = now
                self.extra_symbol_ltps[symbol] = ltp
                self._tick_seq += 1
                updated = True

        if updated:
            self._notify_tick()
        return updated

    def get_all_active_symbols(self) -> List[str]:
        """Returns all spot symbols and cached strike symbols for subscription."""
        with self._sync_lock:
            symbols = list(self.symbol_to_spot.keys())
            symbols.extend(list(self.symbol_to_strike.keys()))
            return list(set(symbols))

    def get_ws_priority_symbols(self, strike_range: Optional[int] = None) -> List[str]:
        """
        Returns spot indices + ATM +- strike_range CE/PE symbols (default ATM +- 10,
        expanding dynamically when user selects a wider range in the dropdown).
        """
        effective_range = max(10, strike_range if strike_range is not None else self.active_strike_range)
        with self._sync_lock:
            symbols = set(self.symbol_to_spot.keys())
            for inst in ("NIFTY", "SENSEX"):
                chain = self.chain_cache.get(inst, {})
                if not chain:
                    continue
                atm = self.get_atm_strike(inst)
                step = self.strike_steps.get(inst, 50)
                min_s = atm - (effective_range * step)
                max_s = atm + (effective_range * step)
                for strike, row in chain.items():
                    if min_s <= strike <= max_s:
                        if row.ce_symbol:
                            symbols.add(row.ce_symbol)
                        if row.pe_symbol:
                            symbols.add(row.pe_symbol)
            return list(symbols)

    def apply_tick_update(self, instrument: str, strike: int, is_ce: bool, ltp: float, high: Optional[float] = None, low: Optional[float] = None):
        """Updates strike cache with live incoming WebSocket tick."""
        inst = instrument.upper()
        if inst in self.chain_cache and strike in self.chain_cache[inst]:
            self._last_live_option_tick_at[inst] = time.time()
            row = self.chain_cache[inst][strike]
            if is_ce:
                row.ce_ltp = ltp
                if high is not None: row.ce_high = high
                if low is not None: row.ce_low = low
            else:
                row.pe_ltp = ltp
                if high is not None: row.pe_high = high
                if low is not None: row.pe_low = low
            
            # Recalculate straddle values
            row.straddle_ltp = round(row.ce_ltp + row.pe_ltp, 2)
            row.straddle_decay_pts = round(row.straddle_prev_close - row.straddle_ltp, 2)
            if row.straddle_prev_close > 0:
                row.straddle_decay_pct = round((row.straddle_decay_pts / row.straddle_prev_close) * 100, 2)
            self._record_straddle_3m_sample(inst, row)

    def simulate_tick_drift(self, instrument: str, fyers_connected: bool = False):
        """
        Simulates micro-ticks drift ONLY when market is open AND live broker is not connected.
        NEVER drifts when market is closed or when authentic FYERS feed is active!
        """
        if not self.is_market_open() or fyers_connected:
            return
        
        inst = instrument.upper()
        if inst not in self.chain_cache:
            return
        
        # Micro drift spot
        drift = random.choice([-2.5, -1.0, 0, 1.0, 2.5])
        self.spot_prices[inst] = round(self.spot_prices[inst] + drift, 2)
        
        for strike, row in self.chain_cache[inst].items():
            if random.random() < 0.35: # update some strikes
                ce_delta = random.choice([-0.4, -0.2, 0.1, 0.2, 0.5])
                pe_delta = random.choice([-0.5, -0.2, 0.05, 0.2, 0.4])
                
                new_ce = max(0.5, round(row.ce_ltp + ce_delta, 2))
                new_pe = max(0.5, round(row.pe_ltp + pe_delta, 2))
                
                row.ce_ltp = new_ce
                row.ce_high = max(row.ce_high, new_ce)
                row.ce_low = min(row.ce_low, new_ce)
                
                row.pe_ltp = new_pe
                row.pe_high = max(row.pe_high, new_pe)
                row.pe_low = min(row.pe_low, new_pe)
                
                row.straddle_ltp = round(new_ce + new_pe, 2)
                row.straddle_decay_pts = round(row.straddle_prev_close - row.straddle_ltp, 2)
                if row.straddle_prev_close > 0:
                    row.straddle_decay_pct = round((row.straddle_decay_pts / row.straddle_prev_close) * 100, 2)
                self._record_straddle_3m_sample(inst, row)

    def get_hedge_strike(self, instrument: str, strike: int, action: str, offset_strikes: int = 5) -> Tuple[int, int]:
        """
        Returns (CE_Hedge_Strike, PE_Hedge_Strike):
        - For CE short: Hedge is further OTM call (strike + offset)
        - For PE short: Hedge is further OTM put (strike - offset)
        """
        step = self.strike_steps.get(instrument.upper(), 50)
        ce_hedge = strike + (offset_strikes * step)
        pe_hedge = strike - (offset_strikes * step)
        return ce_hedge, pe_hedge

option_chain_engine = OptionChainEngine()
