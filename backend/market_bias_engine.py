"""
Market Bias Engine for OptAlgoFlow (Phase 1)
--------------------------------------------
Zero-LLM, zero-REST-polling, deterministic market direction & regime engine for
NIFTY and SENSEX built around:
  1. 1-minute 9 / 21 / 50 / 200 EMA stack + in-RAM 5-minute trend filter
  2. VWAP (NIFTY Futures ATP) / Intraday Anchor (SENSEX Open, Mid, ORB)
  3. ATM +- 5 Option Chain OI Change, Short-Covering/Unwinding Velocity & PCR Delta
  4. ATM Straddle 3-min Expansion / Decay Modifier
  5. NIFTY Near-Month Futures Smart Proxy Orderflow (CVD, Divergence, Vol Burst, Basis)
     - Used directly for NIFTY (20% weight)
     - Shown as tagged informational proxy for SENSEX (0% default; optional toggle)

Hot-path safety:
  - Only NIFTY Futures ticks hit `ingest_futures_tick()` (O(1), lock-tiny deque push).
  - Spot/Option data is read passively from `option_chain_engine` cache every ~1.5s.
  - FYERS history() is called ONCE during warmup/manual refresh (never in a loop).
"""

import json
import math
import os
import threading
import time
from collections import deque
from datetime import datetime, date, time as dt_time, timezone, timedelta
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional, Tuple

IST = timezone(timedelta(hours=5, minutes=30))
BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)
OI_BASELINE_FILE = DATA_DIR / "bias_oi_baseline.json"
SIGNAL_HISTORY_FILE = DATA_DIR / "bias_signal_history.json"
_MONTH_ABBR = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]


def _fmt_duration(seconds: float) -> str:
    """Formats elapsed duration cleanly, e.g. '45s', '12m 08s', '1h 05m 12s'."""
    s = max(0, int(round(seconds)))
    if s < 60:
        return f"{s}s"
    m, rem_s = divmod(s, 60)
    if m < 60:
        return f"{m}m {rem_s:02d}s"
    h, rem_m = divmod(m, 60)
    return f"{h}h {rem_m:02d}m {rem_s:02d}s"


def _clamp(val: float, lo: float = -100.0, hi: float = 100.0) -> float:
    return max(lo, min(hi, val))


def _compute_ema_series(closes: List[float], period: int) -> List[Optional[float]]:
    """Standard EMA seeded with SMA of first `period` closes. Returns list same length as `closes`."""
    n = len(closes)
    if n == 0 or period <= 0:
        return []
    out: List[Optional[float]] = [None] * n
    if n < period:
        return out
    k = 2.0 / (period + 1.0)
    ema = sum(closes[:period]) / period
    out[period - 1] = ema
    for i in range(period, n):
        ema = (closes[i] - ema) * k + ema
        out[i] = ema
    return out


def _compute_last_ema(closes: List[float], period: int) -> Optional[float]:
    series = _compute_ema_series(closes, period)
    return series[-1] if series else None


def _compute_ema_prev(closes: List[float], period: int, bars_ago: int = 5) -> Optional[float]:
    series = _compute_ema_series(closes, period)
    if len(series) <= bars_ago:
        return None
    return series[-1 - bars_ago]


def _last_weekday_of_month(year: int, month: int, weekday: int) -> date:
    """Returns last occurrence of `weekday` (0=Mon..6=Sun) in (year, month)."""
    if month == 12:
        nxt = date(year + 1, 1, 1)
    else:
        nxt = date(year, month + 1, 1)
    d = nxt - timedelta(days=1)
    while d.weekday() != weekday:
        d -= timedelta(days=1)
    return d


def build_nifty_futures_candidates(ref_date: Optional[date] = None) -> List[str]:
    """
    Returns ordered candidate near-month & next-month FYERS NIFTY Futures symbols:
    e.g. ['NSE:NIFTY26DECFUT', 'NSE:NIFTY27JANFUT'].
    """
    today = ref_date or datetime.now(IST).date()
    candidates: List[str] = []
    y, m = today.year, today.month
    for offset in range(3):
        mm = m + offset
        yy = y + (mm - 1) // 12
        mm = ((mm - 1) % 12) + 1
        sym = f"NSE:NIFTY{str(yy)[-2:]}{_MONTH_ABBR[mm - 1]}FUT"
        # Skip current month once past its expiry (NSE monthly expiry is last Tuesday since Sep 2025;
        # holiday shifts only move expiry earlier, never later than the last Tuesday).
        if offset == 0:
            last_tue = _last_weekday_of_month(yy, mm, 1)
            if today > last_tue:
                continue
        if sym not in candidates:
            candidates.append(sym)
    return candidates


class MarketBiasEngine:
    """Computes live deterministic market direction (-100..+100) and regime for NIFTY & SENSEX."""

    SPOT_SYMBOLS = {
        "NIFTY": "NSE:NIFTY50-INDEX",
        "SENSEX": "BSE:SENSEX-INDEX",
    }

    def __init__(self):
        self._lock = threading.RLock()

        # NIFTY near-month Futures symbol (resolved dynamically on warmup/startup)
        self.nifty_fut_symbol: str = build_nifty_futures_candidates()[0]
        self.fut_symbol_resolved: bool = False
        self.fut_override_symbol: str = ""

        # 1-minute candle buffers: list of dicts {t: int_minute_epoch, o, h, l, c, v}
        # Kept at 1500 unique 09:15-15:29 bars (4 full trading sessions) to match TradingView EMAs exactly
        self._candles_1m: Dict[str, Deque[Dict[str, float]]] = {
            "NIFTY": deque(maxlen=1500),
            "SENSEX": deque(maxlen=1500),
        }
        self._warmup_done: Dict[str, bool] = {"NIFTY": False, "SENSEX": False}
        self._warmup_source: Dict[str, str] = {"NIFTY": "PENDING", "SENSEX": "PENDING"}
        self._last_warmup_at: Dict[str, float] = {"NIFTY": 0.0, "SENSEX": 0.0}

        # Intraday option chain OI baseline & rolling 3m/5m snapshots (per instrument)
        self._session_date: str = datetime.now(IST).strftime("%Y-%m-%d")
        self._oi_baseline: Dict[str, Dict[int, Tuple[int, int]]] = {"NIFTY": {}, "SENSEX": {}}
        self._oi_baseline_loaded: bool = False
        self._oi_baseline_dirty: bool = False
        self._last_oi_save_at: float = 0.0
        self._oi_history: Dict[str, Deque[Dict[str, Any]]] = {
            "NIFTY": deque(maxlen=400),
            "SENSEX": deque(maxlen=400),
        }
        self._load_oi_baseline()

        # NIFTY Futures Orderflow ring state (updated via O(1) ingest_futures_tick)
        self._fut_last_ltp: float = 0.0
        self._fut_last_vol: int = 0
        self._fut_last_oi: int = 0
        self._fut_last_atp: float = 0.0
        self._fut_last_bid: float = 0.0
        self._fut_last_ask: float = 0.0
        self._fut_last_tick_at: float = 0.0
        self._fut_session_cvd: float = 0.0
        self._fut_prev_dir: int = 0  # +1 buy, -1 sell for tick-rule tie-break
        self._fut_cvd_buckets: Deque[Dict[str, float]] = deque(maxlen=240)  # 1-min buckets {t, delta, vol, oi, close}
        self._fut_basis_history: Deque[Tuple[float, float]] = deque(maxlen=300)  # (ts, basis)
        self._fut_raw_ticks: Deque[Tuple[float, float, float, float]] = deque(maxlen=8000)  # (ts, ltp, dvol, delta)
        self._fut_quote_hits: int = 0
        self._fut_tick_hits: int = 0

        # Latest computed snapshot (safe to read anytime without locking WS path)
        self._latest_status: Dict[str, Any] = {
            "updated_at": None,
            "session_date": self._session_date,
            "nifty_fut_symbol": self.nifty_fut_symbol,
            "fut_symbol_resolved": False,
            "instruments": {
                "NIFTY": self._empty_verdict("NIFTY"),
                "SENSEX": self._empty_verdict("SENSEX"),
            },
            "orderflow": self._empty_orderflow(),
            "recent_flips": [],
            "signal_history": [],
            "signal_counts": {"today_total": 0, "today_nifty": 0, "today_sensex": 0, "all_total": 0},
        }

        # Regime flip history + Hysteresis / Fast Spike Override tracking
        self._prev_regime_band: Dict[str, str] = {"NIFTY": "NEUTRAL", "SENSEX": "NEUTRAL"}
        self._stable_regime: Dict[str, str] = {"NIFTY": "INITIALIZING", "SENSEX": "INITIALIZING"}
        self._score_history: Dict[str, Deque[Tuple[float, float]]] = {
            "NIFTY": deque(maxlen=60),
            "SENSEX": deque(maxlen=60),
        }
        self._fast_override_until: Dict[str, float] = {"NIFTY": 0.0, "SENSEX": 0.0}
        self._fast_override_reason: Dict[str, str] = {"NIFTY": "", "SENSEX": ""}
        self._recent_flips: Deque[Dict[str, Any]] = deque(maxlen=40)

        # Persistent full-timing Signal Change History (every displayed signal change)
        self._signal_history: Deque[Dict[str, Any]] = deque(maxlen=1000)
        self._active_signal: Dict[str, Optional[Dict[str, Any]]] = {"NIFTY": None, "SENSEX": None}
        self._load_signal_history()

        # Previous-day OHLC levels (extracted directly from startup history warmup — 0 extra REST calls!)
        self._prev_day_levels: Dict[str, Dict[str, float]] = {"NIFTY": {}, "SENSEX": {}}

        # India VIX live state (1 single WS symbol: NSE:INDIAVIX-INDEX)
        self._vix_ltp: float = 0.0
        self._vix_change: float = 0.0
        self._vix_change_pct: float = 0.0
        self._vix_prev_close: float = 0.0
        self._vix_last_tick_at: float = 0.0

        # Optional proxy weight for SENSEX (0.0 default = pure SENSEX, 0.10 if toggled ON)
        self.sensex_proxy_weight: float = 0.0

        # Track whether today's history warmup succeeded after market open
        self._last_eval_ts: float = 0.0

    def _empty_orderflow(self) -> Dict[str, Any]:
        return {
            "symbol": self.nifty_fut_symbol,
            "available": False,
            "ltp": 0.0,
            "vwap": 0.0,
            "vol_today": 0,
            "oi": 0,
            "basis": 0.0,
            "basis_shift_3m": 0.0,
            "session_cvd": 0.0,
            "cvd_3m": 0.0,
            "cvd_5m": 0.0,
            "bar_3m_label": "",
            "bar_3m_delta": 0.0,
            "bar_3m_vol": 0.0,
            "prev_bar_3m_label": "",
            "prev_bar_3m_delta": 0.0,
            "bar_5m_label": "",
            "bar_5m_delta": 0.0,
            "bar_5m_vol": 0.0,
            "prev_bar_5m_label": "",
            "prev_bar_5m_delta": 0.0,
            "quote_rule_pct": 0.0,
            "cvd_score": 0.0,
            "vol_ratio_1m": 1.0,
            "institutional_burst": False,
            "divergence": None,
            "seconds_since_tick": None,
        }

    def _empty_verdict(self, inst: str) -> Dict[str, Any]:
        return {
            "instrument": inst,
            "spot_ltp": 0.0,
            "score": 0.0,
            "regime": "INITIALIZING",
            "regime_label": "Initializing",
            "bias_direction": "NEUTRAL",  # BULLISH | BEARISH | NEUTRAL
            "strength": "LOW",            # STRONG | MILD | LOW
            "headline": f"{inst}: Waiting for live data warmup...",
            "conflicts": [],
            "pillars": {
                "ema": {"score": 0.0, "weight": 0.0, "available": False, "details": {}},
                "anchor": {"score": 0.0, "weight": 0.0, "available": False, "details": {}},
                "oi_pcr": {"score": 0.0, "weight": 0.0, "available": False, "details": {}},
                "straddle": {"score": 0.0, "weight": 0.0, "available": False, "details": {}},
                "orderflow": {"score": 0.0, "weight": 0.0, "available": False, "details": {}},
            },
            "emas": {"ema9": None, "ema21": None, "ema50": None, "ema200": None, "ema50_slope": 0.0, "tf5m_trend": "FLAT"},
            "warmup_done": False,
            "warmup_source": "PENDING",
            "candles_count": 0,
            "proxy_orderflow_note": None,
        }

    def _load_oi_baseline(self) -> None:
        """Restores today's first-seen OI baseline so mid-day restarts preserve intraday OI change."""
        if not OI_BASELINE_FILE.exists():
            return
        try:
            with open(OI_BASELINE_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            if str(data.get("date") or "") != self._session_date:
                return
            for inst in ("NIFTY", "SENSEX"):
                raw = data.get(inst) or {}
                for k, v in raw.items():
                    if isinstance(v, list) and len(v) == 2:
                        self._oi_baseline[inst][int(k)] = (int(v[0]), int(v[1]))
            self._oi_baseline_loaded = any(bool(self._oi_baseline[i]) for i in ("NIFTY", "SENSEX"))
        except Exception as e:
            print(f"[MarketBias] Failed loading OI baseline: {e}")

    def _save_oi_baseline_if_due(self, force: bool = False) -> None:
        now = time.time()
        if not self._oi_baseline_dirty and not force:
            return
        if not force and (now - self._last_oi_save_at) < 30.0:
            return
        try:
            with self._lock:
                payload = {
                    "date": self._session_date,
                    "saved_at": datetime.now(IST).isoformat(),
                    "NIFTY": {str(k): [v[0], v[1]] for k, v in self._oi_baseline["NIFTY"].items()},
                    "SENSEX": {str(k): [v[0], v[1]] for k, v in self._oi_baseline["SENSEX"].items()},
                }
                self._oi_baseline_dirty = False
                self._last_oi_save_at = now
            tmp = OI_BASELINE_FILE.with_suffix(".tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(payload, f)
            os.replace(tmp, OI_BASELINE_FILE)
        except Exception as e:
            print(f"[MarketBias] Failed saving OI baseline: {e}")

    def _load_signal_history(self) -> None:
        """Restores persisted Signal Change History across backend restarts."""
        if not SIGNAL_HISTORY_FILE.exists():
            return
        try:
            with open(SIGNAL_HISTORY_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            entries = data.get("signals") if isinstance(data, dict) else []
            if not isinstance(entries, list):
                return
            with self._lock:
                self._signal_history.clear()
                self._active_signal = {"NIFTY": None, "SENSEX": None}
                for raw in entries[:1000]:
                    if not isinstance(raw, dict):
                        continue
                    rec = dict(raw)
                    # Only resume an active signal if it belongs to today's session
                    if rec.get("date") != self._session_date:
                        rec["is_active"] = False
                    elif rec.get("is_active"):
                        inst = str(rec.get("instrument") or "").upper()
                        if inst in ("NIFTY", "SENSEX") and self._active_signal[inst] is None:
                            self._active_signal[inst] = rec
                        else:
                            rec["is_active"] = False
                    self._signal_history.append(rec)
        except Exception as e:
            print(f"[MarketBias] Failed loading signal history: {e}")

    def _save_signal_history(self) -> None:
        """Atomically persists Signal Change History to disk."""
        try:
            with self._lock:
                payload = {
                    "updated_at": datetime.now(IST).isoformat(),
                    "session_date": self._session_date,
                    "signals": list(self._signal_history)[:1000],
                }
            tmp = SIGNAL_HISTORY_FILE.with_suffix(".tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2)
            os.replace(tmp, SIGNAL_HISTORY_FILE)
        except Exception as e:
            print(f"[MarketBias] Failed saving signal history: {e}")

    def _record_signal_state(
        self,
        inst: str,
        now_ts: float,
        now_dt: datetime,
        regime: str,
        regime_label: str,
        bias_dir: str,
        master_cmd: Dict[str, str],
        score: float,
        spot: float,
        is_fast_move: bool,
        fast_reason: str,
        headline: str,
    ) -> bool:
        """
        Records EVERY change of the displayed Bias Coach signal with full start/end timing,
        duration, score range, spot move, and reason. Returns True if disk save is needed.
        """
        if regime == "INITIALIZING" or spot <= 0:
            return False

        in_live = self._is_market_session(now_ts)
        cmd_code = str(master_cmd.get("code") or "WAIT_HEDGE")
        cmd_label = str(master_cmd.get("label") or regime_label)
        cmd_emoji = str(master_cmd.get("emoji") or "")
        sig_key = f"{cmd_code}|{cmd_label}|{regime}"
        today_str = now_dt.strftime("%Y-%m-%d")

        with self._lock:
            active = self._active_signal.get(inst)
            if active and active.get("date") != today_str:
                active["is_active"] = False
                active = None
                self._active_signal[inst] = None

            # Same signal still active — update live duration & exit snapshot in memory
            if active and active.get("signal_key") == sig_key:
                if in_live:
                    start_ts = float(active.get("start_ts") or now_ts)
                    dur_sec = max(0, int(round(now_ts - start_ts)))
                    entry_spot = float(active.get("entry_spot") or spot)
                    active["duration_sec"] = dur_sec
                    active["duration_label"] = _fmt_duration(dur_sec)
                    active["exit_score"] = score
                    active["exit_spot"] = round(spot, 2)
                    active["spot_change"] = round(spot - entry_spot, 2)
                return False

            # Outside live session: do not manufacture fake after-hours transitions
            if not in_live:
                return False

            from_label = "START"
            from_regime = ""
            if active:
                start_ts = float(active.get("start_ts") or now_ts)
                dur_sec = max(0, int(round(now_ts - start_ts)))
                entry_spot = float(active.get("entry_spot") or spot)
                active["is_active"] = False
                active["end_ts"] = now_ts
                active["end_time"] = now_dt.strftime("%H:%M:%S")
                active["end_iso"] = now_dt.isoformat()
                active["duration_sec"] = dur_sec
                active["duration_label"] = _fmt_duration(dur_sec)
                active["exit_score"] = score
                active["exit_spot"] = round(spot, 2)
                active["spot_change"] = round(spot - entry_spot, 2)
                from_label = str(active.get("command_label") or active.get("regime_label") or "PREV")
                from_regime = str(active.get("regime") or "")

            new_rec = {
                "id": f"{inst}_{int(now_ts * 1000)}",
                "date": today_str,
                "instrument": inst,
                "signal_key": sig_key,
                "command_code": cmd_code,
                "command_label": cmd_label,
                "command_emoji": cmd_emoji,
                "regime": regime,
                "regime_label": regime_label,
                "bias_direction": bias_dir,
                "from_label": from_label,
                "from_regime": from_regime,
                "start_ts": now_ts,
                "start_time": now_dt.strftime("%H:%M:%S"),
                "start_iso": now_dt.isoformat(),
                "end_ts": None,
                "end_time": None,
                "end_iso": None,
                "duration_sec": 0,
                "duration_label": "0s",
                "entry_score": score,
                "exit_score": score,
                "entry_spot": round(spot, 2),
                "exit_spot": round(spot, 2),
                "spot_change": 0.0,
                "fast_move": bool(is_fast_move),
                "fast_reason": str(fast_reason or ""),
                "headline": headline,
                "is_active": True,
            }
            self._signal_history.appendleft(new_rec)
            self._active_signal[inst] = new_rec
            return True

    def _build_signal_summary(self, limit_today: int = 120) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
        """Returns compact snapshot of signal history & counts for WS stream."""
        with self._lock:
            today_str = self._session_date
            all_rows = list(self._signal_history)
            today_rows = [r for r in all_rows if r.get("date") == today_str]
            today_nifty = sum(1 for r in today_rows if r.get("instrument") == "NIFTY")
            today_sensex = sum(1 for r in today_rows if r.get("instrument") == "SENSEX")
            selected = today_rows[:limit_today] if today_rows else all_rows[:60]
            # Snapshot shallow copies to avoid concurrent mutation during json.dumps
            copied = [dict(r) for r in selected]
            counts = {
                "today_total": len(today_rows),
                "today_nifty": today_nifty,
                "today_sensex": today_sensex,
                "all_total": len(all_rows),
            }
        return copied, counts

    def get_signal_history_payload(
        self, date_filter: Optional[str] = None, instrument: Optional[str] = None
    ) -> Dict[str, Any]:
        """Full persisted signal change log payload for GET /api/bias/signals."""
        inst_f = (instrument or "").strip().upper()
        date_f = (date_filter or "").strip()
        with self._lock:
            all_rows = [dict(r) for r in self._signal_history]
            active_map = {
                k: (dict(v) if v else None)
                for k, v in self._active_signal.items()
            }
            session_date = self._session_date

        dates = sorted({str(r.get("date") or "") for r in all_rows if r.get("date")}, reverse=True)
        if session_date not in dates:
            dates.insert(0, session_date)

        rows = all_rows
        if date_f and date_f.upper() != "ALL":
            rows = [r for r in rows if r.get("date") == date_f]
        if inst_f in ("NIFTY", "SENSEX"):
            rows = [r for r in rows if r.get("instrument") == inst_f]

        today_rows = [r for r in all_rows if r.get("date") == session_date]
        return {
            "session_date": session_date,
            "available_dates": dates,
            "active": active_map,
            "counts": {
                "today_total": len(today_rows),
                "today_nifty": sum(1 for r in today_rows if r.get("instrument") == "NIFTY"),
                "today_sensex": sum(1 for r in today_rows if r.get("instrument") == "SENSEX"),
                "all_total": len(all_rows),
                "filtered_total": len(rows),
            },
            "signals": rows[:500],
        }

    def _reset_session_if_new_day(self, now_dt: Optional[datetime] = None) -> None:
        dt = now_dt or datetime.now(IST)
        today_str = dt.strftime("%Y-%m-%d")
        if today_str != self._session_date:
            with self._lock:
                self._session_date = today_str
                self._oi_baseline = {"NIFTY": {}, "SENSEX": {}}
                self._oi_baseline_dirty = False
                self._oi_history = {"NIFTY": deque(maxlen=400), "SENSEX": deque(maxlen=400)}
                self._fut_session_cvd = 0.0
                self._fut_last_vol = 0
                self._fut_last_ltp = 0.0
                self._fut_last_atp = 0.0
                self._fut_last_oi = 0
                self._fut_last_tick_at = 0.0
                self._fut_cvd_buckets.clear()
                self._fut_basis_history.clear()
                self._fut_raw_ticks.clear()
                self._fut_quote_hits = 0
                self._fut_tick_hits = 0
                self._recent_flips.clear()
                self._prev_regime_band = {"NIFTY": "NEUTRAL", "SENSEX": "NEUTRAL"}
                self._warmup_done = {"NIFTY": False, "SENSEX": False}
                for r in self._signal_history:
                    if r.get("is_active") and r.get("date") != today_str:
                        r["is_active"] = False
                self._active_signal = {"NIFTY": None, "SENSEX": None}

    def get_futures_symbol(self) -> str:
        return self.fut_override_symbol.strip().upper() or self.nifty_fut_symbol

    def set_sensex_proxy_weight(self, weight: float) -> None:
        self.sensex_proxy_weight = max(0.0, min(0.20, float(weight)))

    def set_futures_override(self, symbol: str) -> None:
        sym = (symbol or "").strip().upper()
        with self._lock:
            if sym != self.fut_override_symbol:
                self.fut_override_symbol = sym
                if sym:
                    self.nifty_fut_symbol = sym
                    self.fut_symbol_resolved = True

    def resolve_active_nifty_futures(self, fyers_wrapper: Any) -> str:
        """
        Probes FYERS quotes once at startup/login to pick the live near-month NIFTY Futures symbol.
        Falls back cleanly to calendar-generated symbol if FYERS REST isn't ready.
        """
        if self.fut_override_symbol:
            self.nifty_fut_symbol = self.fut_override_symbol
            self.fut_symbol_resolved = True
            return self.nifty_fut_symbol

        candidates = build_nifty_futures_candidates()
        if not fyers_wrapper or not getattr(fyers_wrapper, "is_connected", False) or not getattr(fyers_wrapper, "fyers", None):
            self.nifty_fut_symbol = candidates[0]
            return self.nifty_fut_symbol

        try:
            # Piggyback India VIX into the exact same single quotes() call (0 extra REST calls!)
            quote_syms = list(candidates) + ["NSE:INDIAVIX-INDEX"]
            res = fyers_wrapper.fyers.quotes(data={"symbols": ",".join(quote_syms)})
            if isinstance(res, dict) and res.get("s") == "ok":
                valid: List[Tuple[str, float, int, float]] = []
                for item in res.get("d", []) or []:
                    sym = str(item.get("n") or "")
                    v = item.get("v") or {}
                    if sym == "NSE:INDIAVIX-INDEX":
                        vlp = float(v.get("lp") or v.get("ltp") or 0.0)
                        if vlp > 0:
                            with self._lock:
                                self._vix_ltp = vlp
                                self._vix_change = float(v.get("ch") or 0.0)
                                self._vix_change_pct = float(v.get("chp") or 0.0)
                                self._vix_prev_close = float(v.get("prev_close_price") or (vlp - self._vix_change))
                        continue
                    ltp = float(v.get("lp") or v.get("ltp") or 0.0)
                    vol = int(v.get("volume") or v.get("vol_traded_today") or 0)
                    atp = float(v.get("atp") or v.get("avg_trade_price") or 0.0)
                    if sym and ltp > 0:
                        valid.append((sym, ltp, vol, atp))
                if valid:
                    # Pick the first candidate with active volume, else first valid quoted contract
                    with_vol = [x for x in valid if x[2] > 0]
                    chosen = with_vol[0] if with_vol else valid[0]
                    # Prefer near-month from candidates order unless it has zero volume & next month has big volume
                    cand_order = {c: i for i, c in enumerate(candidates)}
                    if len(with_vol) >= 2:
                        with_vol.sort(key=lambda x: cand_order.get(x[0], 99))
                        # On expiry day after liquidity migrates, choose next month if > 3x current volume
                        first, second = with_vol[0], with_vol[1]
                        if second[2] > first[2] * 3 and first[2] > 0:
                            chosen = second
                        else:
                            chosen = first
                    with self._lock:
                        self.nifty_fut_symbol = chosen[0]
                        self.fut_symbol_resolved = True
                        if self._fut_last_ltp <= 0:
                            self._fut_last_ltp = chosen[1]
                        if chosen[2] > 0 and self._fut_last_vol == 0:
                            self._fut_last_vol = chosen[2]
                        if chosen[3] > 0 and self._fut_last_atp <= 0:
                            self._fut_last_atp = chosen[3]
                    print(f"[MarketBias] Resolved active NIFTY Futures: {self.nifty_fut_symbol} (LTP={chosen[1]}, ATP/VWAP={chosen[3]}, Vol={chosen[2]})")
                    return self.nifty_fut_symbol
        except Exception as e:
            print(f"[MarketBias] Futures quote resolution fallback ({candidates[0]}): {e}")

        with self._lock:
            self.nifty_fut_symbol = candidates[0]
        return self.nifty_fut_symbol

    def warmup_from_fyers(self, fyers_wrapper: Any) -> Dict[str, Any]:
        """
        ONE-TIME history warmup (never looped during market hours).
        Fetches last 5 calendar days of 1-minute candles so 200 EMA is accurate from 9:15 AM.
        Also resolves the active near-month NIFTY Futures contract and seeds its 1-min VWAP/volume baseline.
        """
        summary: Dict[str, Any] = {"ok": False, "futures_symbol": self.get_futures_symbol(), "instruments": {}}
        if not fyers_wrapper or not getattr(fyers_wrapper, "is_connected", False) or not getattr(fyers_wrapper, "fyers", None):
            return summary

        self._reset_session_if_new_day()
        fut_sym = self.resolve_active_nifty_futures(fyers_wrapper)
        summary["futures_symbol"] = fut_sym

        now_dt = datetime.now(IST)
        range_to = now_dt.strftime("%Y-%m-%d")
        range_from = (now_dt - timedelta(days=5)).strftime("%Y-%m-%d")

        for inst, spot_sym in self.SPOT_SYMBOLS.items():
            try:
                res = fyers_wrapper.fyers.history(data={
                    "symbol": spot_sym,
                    "resolution": "1",
                    "date_format": "1",
                    "range_from": range_from,
                    "range_to": range_to,
                    "cont_flag": "1",
                })
                raw_candles = res.get("candles", []) if isinstance(res, dict) and res.get("s") == "ok" else []
                parsed: List[Dict[str, float]] = []
                for c in raw_candles:
                    if isinstance(c, (list, tuple)) and len(c) >= 5:
                        ts = int(c[0])
                        bar_t = datetime.fromtimestamp(ts, IST).time()
                        # Keep ONLY continuous NSE/BSE session bars (09:15..15:29 IST)
                        # Excluding FYERS' 15:30-15:39 post-close auction bars matches TradingView EMAs to 0.01 pt!
                        if not (dt_time(9, 15) <= bar_t <= dt_time(15, 29)):
                            continue
                        minute_ts = (ts // 60) * 60
                        parsed.append({
                            "t": float(minute_ts),
                            "o": float(c[1]),
                            "h": float(c[2]),
                            "l": float(c[3]),
                            "c": float(c[4]),
                            "v": float(c[5]) if len(c) >= 6 else 0.0,
                        })
                if parsed:
                    parsed.sort(key=lambda x: x["t"])
                    # Deduplicate by minute timestamp keeping latest
                    dedup: Dict[float, Dict[str, float]] = {}
                    for bar in parsed:
                        dedup[bar["t"]] = bar
                    ordered = sorted(dedup.values(), key=lambda x: x["t"])
                    # Extract Previous Trading Day High / Low / Close (PDH / PDL / PDC) from already-fetched bars
                    by_day: Dict[str, List[Dict[str, float]]] = {}
                    for bar in ordered:
                        d_str = datetime.fromtimestamp(bar["t"], IST).strftime("%Y-%m-%d")
                        by_day.setdefault(d_str, []).append(bar)
                    prior_days = sorted(d for d in by_day.keys() if d < self._session_date)
                    if prior_days:
                        prev_bars = by_day[prior_days[-1]]
                        pdh = round(max(b["h"] for b in prev_bars), 2)
                        pdl = round(min(b["l"] for b in prev_bars), 2)
                        pdc = round(prev_bars[-1]["c"], 2)
                        with self._lock:
                            self._prev_day_levels[inst] = {"pdh": pdh, "pdl": pdl, "pdc": pdc, "date": prior_days[-1]}

                    with self._lock:
                        buf = self._candles_1m[inst]
                        buf.clear()
                        for bar in ordered[-1500:]:
                            buf.append(bar)
                        self._warmup_done[inst] = True
                        self._warmup_source[inst] = "FYERS_HISTORY"
                        self._last_warmup_at[inst] = time.time()
                    summary["instruments"][inst] = {"ok": True, "candles": len(ordered)}
                    print(f"[MarketBias] Warmed up {inst} with {min(len(ordered), 1500)} unique 09:15-15:29 1-min candles (EMA200 ready).")
                else:
                    summary["instruments"][inst] = {"ok": False, "candles": 0}
            except Exception as e:
                summary["instruments"][inst] = {"ok": False, "error": str(e)}
                print(f"[MarketBias] Warmup failed for {inst}: {e}")

        # Optional one-time Futures 1-min history seed for volume baseline (1 single call)
        try:
            fres = fyers_wrapper.fyers.history(data={
                "symbol": fut_sym,
                "resolution": "1",
                "date_format": "1",
                "range_from": now_dt.strftime("%Y-%m-%d"),
                "range_to": now_dt.strftime("%Y-%m-%d"),
                "cont_flag": "1",
            })
            fcandles = fres.get("candles", []) if isinstance(fres, dict) and fres.get("s") == "ok" else []
            if fcandles:
                with self._lock:
                    existing_ts = {int(b["t"]) for b in self._fut_cvd_buckets}
                    for c in fcandles[-120:]:
                        if len(c) >= 6:
                            m_ts = (int(c[0]) // 60) * 60
                            if m_ts not in existing_ts:
                                # Approximate delta direction from candle body only for cold-start seed
                                o, h, l, cl, v = float(c[1]), float(c[2]), float(c[3]), float(c[4]), float(c[5])
                                rng = max(h - l, 0.01)
                                body_frac = _clamp((cl - o) / rng, -1.0, 1.0)
                                self._fut_cvd_buckets.append({
                                    "t": float(m_ts),
                                    "delta": round(v * body_frac * 0.45, 2),
                                    "vol": v,
                                    "oi": float(self._fut_last_oi),
                                    "close": cl,
                                })
                    # Sort buckets chronologically
                    sorted_b = sorted(self._fut_cvd_buckets, key=lambda x: x["t"])
                    self._fut_cvd_buckets.clear()
                    for b in sorted_b[-240:]:
                        self._fut_cvd_buckets.append(b)
                    # Keep session_cvd consistent with seeded bars when no live tick CVD has arrived yet
                    if self._fut_session_cvd == 0.0:
                        self._fut_session_cvd = round(sum(b["delta"] for b in self._fut_cvd_buckets), 2)
                summary["futures_seed_bars"] = len(fcandles)
                print(f"[MarketBias] Seeded {len(fcandles)} NIFTY Futures 1-min volume bars ({fut_sym}).")
        except Exception as e:
            print(f"[MarketBias] Futures history seed skipped: {e}")

        summary["ok"] = any(v.get("ok") for v in summary["instruments"].values())
        return summary

    def ingest_vix_tick(self, tick: Dict[str, Any]) -> None:
        """HOT-PATH SAFE: Called ONLY for NSE:INDIAVIX-INDEX ticks."""
        ltp_raw = tick.get("ltp")
        if ltp_raw is None:
            return
        try:
            ltp = float(ltp_raw)
        except (TypeError, ValueError):
            return
        if ltp <= 0:
            return
        with self._lock:
            self._vix_ltp = ltp
            self._vix_last_tick_at = time.time()
            if "ch" in tick and tick["ch"] is not None:
                try:
                    self._vix_change = float(tick["ch"])
                except (TypeError, ValueError):
                    pass
            if "chp" in tick and tick["chp"] is not None:
                try:
                    self._vix_change_pct = float(tick["chp"])
                except (TypeError, ValueError):
                    pass
            if "prev_close_price" in tick and tick["prev_close_price"]:
                try:
                    self._vix_prev_close = float(tick["prev_close_price"])
                except (TypeError, ValueError):
                    pass

    def _get_vix_snapshot(self, now_ts: float) -> Dict[str, Any]:
        with self._lock:
            ltp = self._vix_ltp
            ch = self._vix_change
            chp = self._vix_change_pct
            pc = self._vix_prev_close
            ts = self._vix_last_tick_at
        if ltp <= 0:
            return {"available": False, "ltp": 0.0, "change": 0.0, "change_pct": 0.0, "prev_close": 0.0, "state": "OFFLINE", "is_live": False}
        if chp >= 4.0:
            state = "SURGING"
        elif chp >= 1.5:
            state = "ELEVATED"
        elif chp <= -3.0:
            state = "CRUSHING"
        elif chp <= -1.0:
            state = "COOLING"
        else:
            state = "CALM"
        return {
            "available": True,
            "ltp": round(ltp, 2),
            "change": round(ch, 2),
            "change_pct": round(chp, 2),
            "prev_close": round(pc, 2),
            "state": state,
            "is_live": ts > 0 and (now_ts - ts) < 120.0,
        }

    def _compute_key_levels(self, inst: str, spot: float, chain: Dict[int, Any], atm: int) -> Tuple[Dict[str, Any], List[str]]:
        """Computes PDH/PDL/PDC, Call/Put OI Walls, Max Pain, and Expected Intraday Range from RAM."""
        with self._lock:
            pd = dict(self._prev_day_levels.get(inst) or {})
        pdh = float(pd.get("pdh") or 0.0)
        pdl = float(pd.get("pdl") or 0.0)
        pdc = float(pd.get("pdc") or 0.0)

        ce_wall = 0
        ce_wall_oi = 0
        pe_wall = 0
        pe_wall_oi = 0
        strike_oi_rows: List[Tuple[int, int, int]] = []
        atm_straddle = 0.0

        for strike, row in (chain or {}).items():
            coi = int(getattr(row, "ce_oi", 0) or 0)
            poi = int(getattr(row, "pe_oi", 0) or 0)
            if coi > ce_wall_oi:
                ce_wall_oi = coi
                ce_wall = int(strike)
            if poi > pe_wall_oi:
                pe_wall_oi = poi
                pe_wall = int(strike)
            if coi > 0 or poi > 0:
                strike_oi_rows.append((int(strike), coi, poi))
            if int(strike) == atm:
                atm_straddle = float(getattr(row, "straddle_ltp", 0.0) or 0.0)

        # Max Pain (fast O(K^2) over ~21-41 cached strikes < 0.05ms)
        max_pain = 0
        if len(strike_oi_rows) >= 3:
            best_pain = None
            for test_s, _, _ in strike_oi_rows:
                pain = 0
                for k, coi, poi in strike_oi_rows:
                    if test_s > k:
                        pain += (test_s - k) * coi
                    elif test_s < k:
                        pain += (k - test_s) * poi
                if best_pain is None or pain < best_pain:
                    best_pain = pain
                    max_pain = test_s

        exp_half = round(atm_straddle * 0.85, 1) if atm_straddle > 0 else 0.0
        exp_high = round(spot + exp_half, 1) if (spot > 0 and exp_half > 0) else 0.0
        exp_low = round(spot - exp_half, 1) if (spot > 0 and exp_half > 0) else 0.0

        # Proximity warnings (within 0.18% of spot: ~45 pts NIFTY / ~150 pts SENSEX)
        proximity_alerts: List[str] = []
        if spot > 0:
            near_thr = spot * 0.0018
            if pdh > 0 and abs(pdh - spot) <= near_thr:
                proximity_alerts.append(f"Spot right at PDH resistance ({pdh:.0f}) — breakout or rejection zone.")
            if pdl > 0 and abs(spot - pdl) <= near_thr:
                proximity_alerts.append(f"Spot right at PDL support ({pdl:.0f}) — bounce or breakdown zone.")
            if ce_wall > 0 and ce_wall >= spot and (ce_wall - spot) <= near_thr:
                proximity_alerts.append(f"Heavy Call OI Wall overhead at {ce_wall} ({ce_wall - spot:.0f} pts away).")
            if pe_wall > 0 and pe_wall <= spot and (spot - pe_wall) <= near_thr:
                proximity_alerts.append(f"Heavy Put OI Wall below at {pe_wall} ({spot - pe_wall:.0f} pts away).")

        levels = {
            "pdh": pdh,
            "pdl": pdl,
            "pdc": pdc,
            "ce_wall": ce_wall,
            "ce_wall_oi": ce_wall_oi,
            "pe_wall": pe_wall,
            "pe_wall_oi": pe_wall_oi,
            "max_pain": max_pain,
            "exp_high": exp_high,
            "exp_low": exp_low,
            "exp_half": exp_half,
        }
        return levels, proximity_alerts

    @staticmethod
    def _compute_master_command(
        regime: str, score: float, vix_state: str, str_state: str, conflicts_count: int
    ) -> Dict[str, str]:
        """1-glance unmistakable trading directive (zero mental math!)."""
        if regime == "STRONG_BULLISH":
            return {"code": "GO_BULLISH", "emoji": "🟢", "label": "GO BULLISH", "sub": "Favor short PE / bullish spreads · Avoid naked CE"}
        if regime == "STRONG_BEARISH":
            return {"code": "GO_BEARISH", "emoji": "🔴", "label": "GO BEARISH", "sub": "Favor short CE / bearish spreads · Avoid naked PE"}
        if regime == "MILD_BULLISH":
            if vix_state == "SURGING":
                return {"code": "WAIT_HEDGE", "emoji": "⛔", "label": "WAIT / HEDGE", "sub": "Mild UP, but India VIX surging — keep defined risk"}
            return {"code": "GO_BULLISH", "emoji": "🟢", "label": "LEAN BULLISH", "sub": "Mild uptrend — prefer PE side, careful with CE"}
        if regime == "MILD_BEARISH":
            if vix_state == "SURGING":
                return {"code": "WAIT_HEDGE", "emoji": "⛔", "label": "WAIT / HEDGE", "sub": "Mild DOWN, but India VIX surging — keep defined risk"}
            return {"code": "GO_BEARISH", "emoji": "🔴", "label": "LEAN BEARISH", "sub": "Mild downtrend — prefer CE side, careful with PE"}
        if regime == "CHOPPY_VOLATILE" or vix_state == "SURGING" or str_state == "EXPANDING" or conflicts_count >= 2:
            return {"code": "WAIT_HEDGE", "emoji": "⛔", "label": "WAIT / HEDGE", "sub": "Volatility/conflicts elevated — do NOT force naked strangle"}
        if regime == "RANGE_BOUND":
            return {"code": "KEEP_BALANCE", "emoji": "⚖️", "label": "KEEP BALANCE", "sub": "Quiet range — Strangle / Straddle OK (stay Δ-neutral)"}
        return {"code": "WAIT_HEDGE", "emoji": "⚪", "label": "WAIT — INIT", "sub": "Waiting for complete live signals"}

    def _apply_smart_hysteresis(
        self,
        inst: str,
        score: float,
        ema_ok: bool,
        oi_ok: bool,
        str_state: str,
        conflicts_len: int,
        inst_burst: bool,
        now_ts: float,
    ) -> Tuple[str, bool, str]:
        """
        Schmitt-Trigger Hysteresis + Instant Fast Spike Override:
          - Kills 54.8 <-> 55.3 flickering (enter STRONG at ±55, stay until cooled inside ±45)
          - Bypasses hysteresis INSTANTLY (0s delay!) if |Δscore| >= 20 in 15s OR 1m Vol Burst >= 2×
        """
        if not ema_ok and not oi_ok:
            self._stable_regime[inst] = "INITIALIZING"
            return "INITIALIZING", False, ""

        hist = self._score_history[inst]
        hist.append((now_ts, score))
        score_15s_ago = score
        for ts_h, sc_h in hist:
            if (now_ts - ts_h) >= 12.0:
                score_15s_ago = sc_h
        delta_15s = score - score_15s_ago

        fast_reason = ""
        if abs(delta_15s) >= 20.0:
            fast_reason = f"Fast move ({delta_15s:+.0f} pts in ~15s)"
        elif inst_burst and abs(score) >= 35.0:
            fast_reason = "Volume burst (≥2× avg)"

        if fast_reason:
            self._fast_override_until[inst] = now_ts + 25.0
            self._fast_override_reason[inst] = fast_reason
        is_fast_active = now_ts <= self._fast_override_until[inst]
        active_reason = self._fast_override_reason[inst] if is_fast_active else ""

        prev = self._stable_regime.get(inst, "INITIALIZING")

        # Raw classification (used directly on FAST OVERRIDE or first init)
        def _raw_classify(s: float) -> str:
            if s >= 55: return "STRONG_BULLISH"
            if s >= 35: return "MILD_BULLISH"
            if s <= -55: return "STRONG_BEARISH"
            if s <= -35: return "MILD_BEARISH"
            if str_state == "EXPANDING" or conflicts_len >= 2: return "CHOPPY_VOLATILE"
            return "RANGE_BOUND"

        if fast_reason or prev == "INITIALIZING":
            nxt = _raw_classify(score)
        else:
            # Hysteresis bands: stay in STRONG until cooled past ±45; stay in MILD until cooled past ±25
            if prev == "STRONG_BULLISH":
                nxt = "STRONG_BULLISH" if score >= 45 else _raw_classify(score)
            elif prev == "STRONG_BEARISH":
                nxt = "STRONG_BEARISH" if score <= -45 else _raw_classify(score)
            elif prev == "MILD_BULLISH":
                if score >= 55: nxt = "STRONG_BULLISH"
                elif score >= 25: nxt = "MILD_BULLISH"
                else: nxt = _raw_classify(score)
            elif prev == "MILD_BEARISH":
                if score <= -55: nxt = "STRONG_BEARISH"
                elif score <= -25: nxt = "MILD_BEARISH"
                else: nxt = _raw_classify(score)
            else:
                nxt = _raw_classify(score)

        self._stable_regime[inst] = nxt
        return nxt, is_fast_active, active_reason

    def ingest_futures_tick(self, tick: Dict[str, Any]) -> None:
        """
        HOT-PATH SAFE: Called ONLY for NIFTY Futures ticks from OptionChainEngine.apply_symbol_tick().
        Must stay O(1) and sub-millisecond — zero I/O, zero heavy math.
        """
        ltp_raw = tick.get("ltp")
        if ltp_raw is None:
            return
        try:
            ltp = float(ltp_raw)
        except (TypeError, ValueError):
            return
        if ltp <= 0:
            return

        now = time.time()
        vol_raw = tick.get("vol_traded_today")
        oi_raw = tick.get("oi")
        atp_raw = tick.get("avg_trade_price")
        bid_raw = tick.get("bid_price")
        ask_raw = tick.get("ask_price")

        try:
            vol = int(vol_raw) if vol_raw is not None else -1
        except (TypeError, ValueError):
            vol = -1
        try:
            oi = int(oi_raw) if oi_raw is not None else -1
        except (TypeError, ValueError):
            oi = -1
        try:
            atp = float(atp_raw) if atp_raw is not None and float(atp_raw) > 0 else 0.0
        except (TypeError, ValueError):
            atp = 0.0
        try:
            bid = float(bid_raw) if bid_raw is not None and float(bid_raw) > 0 else 0.0
        except (TypeError, ValueError):
            bid = 0.0
        try:
            ask = float(ask_raw) if ask_raw is not None and float(ask_raw) > 0 else 0.0
        except (TypeError, ValueError):
            ask = 0.0

        minute_ts = float((int(now) // 60) * 60)

        with self._lock:
            prev_ltp = self._fut_last_ltp
            prev_vol = self._fut_last_vol

            dvol = 0
            if vol >= 0:
                if prev_vol > 0 and vol >= prev_vol:
                    dvol = vol - prev_vol
                self._fut_last_vol = vol

            # Quote-rule first (using latest known ask/bid from current or immediately preceding WS frame)
            eff_bid = bid if bid > 0 else self._fut_last_bid
            eff_ask = ask if ask > 0 else self._fut_last_ask
            direction = 0
            used_quote = False
            if eff_ask > 0 and eff_bid > 0 and eff_ask >= eff_bid:
                if ltp >= eff_ask:
                    direction = 1
                    used_quote = True
                elif ltp <= eff_bid:
                    direction = -1
                    used_quote = True
            if direction == 0 and prev_ltp > 0:
                if ltp > prev_ltp:
                    direction = 1
                elif ltp < prev_ltp:
                    direction = -1
                else:
                    direction = self._fut_prev_dir

            if direction != 0:
                self._fut_prev_dir = direction
                if dvol > 0:
                    if used_quote:
                        self._fut_quote_hits += 1
                    else:
                        self._fut_tick_hits += 1

            delta = float(dvol * direction) if dvol > 0 else 0.0
            if delta != 0.0:
                self._fut_session_cvd += delta

            self._fut_last_ltp = ltp
            self._fut_last_tick_at = now
            if oi >= 0:
                self._fut_last_oi = oi
            if atp > 0:
                self._fut_last_atp = atp
            if bid > 0:
                self._fut_last_bid = bid
            if ask > 0:
                self._fut_last_ask = ask

            if dvol > 0 or not self._fut_cvd_buckets or self._fut_cvd_buckets[-1]["t"] != minute_ts:
                if self._fut_cvd_buckets and self._fut_cvd_buckets[-1]["t"] == minute_ts:
                    b = self._fut_cvd_buckets[-1]
                    b["delta"] += delta
                    b["vol"] += float(dvol)
                    b["oi"] = float(self._fut_last_oi)
                    b["close"] = ltp
                else:
                    self._fut_cvd_buckets.append({
                        "t": minute_ts,
                        "delta": delta,
                        "vol": float(dvol),
                        "oi": float(self._fut_last_oi),
                        "close": ltp,
                    })

            if dvol > 0:
                self._fut_raw_ticks.append((now, ltp, float(dvol), delta))

    @staticmethod
    def _is_market_session(now_ts: float) -> bool:
        """True ONLY during live NSE/BSE continuous market hours (Mon-Fri 09:15-15:29 IST)."""
        dt = datetime.fromtimestamp(now_ts, IST)
        if dt.weekday() >= 5:
            return False
        return dt_time(9, 15) <= dt.time() <= dt_time(15, 29, 59)

    def _update_spot_candle_from_cache(self, inst: str, spot_ltp: float, now_ts: float) -> None:
        """
        Rolls live spot LTP into the current 1-minute candle in RAM.
        CRITICAL: Never append fake flat candles outside 09:15-15:40 IST (prevents EMA distortion).
        """
        if spot_ltp <= 0 or not self._is_market_session(now_ts):
            return
        minute_ts = float((int(now_ts) // 60) * 60)
        buf = self._candles_1m[inst]
        if not buf or buf[-1]["t"] < minute_ts:
            buf.append({
                "t": minute_ts,
                "o": spot_ltp,
                "h": spot_ltp,
                "l": spot_ltp,
                "c": spot_ltp,
                "v": 0.0,
            })
        elif buf[-1]["t"] == minute_ts:
            bar = buf[-1]
            if spot_ltp > bar["h"]:
                bar["h"] = spot_ltp
            if spot_ltp < bar["l"]:
                bar["l"] = spot_ltp
            bar["c"] = spot_ltp

    def _build_5m_closes(self, bars_1m: List[Dict[str, float]]) -> List[float]:
        """Aggregates 1-minute bars into 5-minute closes in RAM for higher-TF noise filtering."""
        if not bars_1m:
            return []
        buckets: Dict[int, float] = {}
        for b in bars_1m:
            b5 = int(b["t"] // 300) * 300
            buckets[b5] = b["c"]
        return [buckets[k] for k in sorted(buckets.keys())]

    def _score_ema_pillar(self, inst: str, spot_ltp: float) -> Tuple[float, bool, Dict[str, Any], Dict[str, Any], List[str]]:
        """
        Pillar 1: 1-Min EMA Stack (9 / 21 / 50 / 200 EMA) + 5-min aggregate filter.
        Returns: (score, available, details, emas_payload, conflict_notes)
        """
        with self._lock:
            bars = list(self._candles_1m[inst])
        closes = [b["c"] for b in bars]
        n = len(closes)
        conflicts: List[str] = []

        ema9 = _compute_last_ema(closes, 9)
        ema21 = _compute_last_ema(closes, 21)
        ema50 = _compute_last_ema(closes, 50)
        ema200 = _compute_last_ema(closes, 200)
        ema50_prev = _compute_ema_prev(closes, 50, bars_ago=5)

        if ema9 is None or ema21 is None or spot_ltp <= 0:
            return 0.0, False, {"candles": n, "note": "Need >=21 1m candles"}, {
                "ema9": ema9, "ema21": ema21, "ema50": ema50, "ema200": ema200,
                "ema50_slope": 0.0, "tf5m_trend": "FLAT",
            }, conflicts

        # Scale threshold using avg 1m range (fallback to % of spot so NIFTY & SENSEX normalize identically)
        recent = bars[-20:] if len(bars) >= 20 else bars
        avg_range = sum(max(b["h"] - b["l"], 0.0) for b in recent) / max(len(recent), 1)
        scale = max(avg_range * 1.8, spot_ltp * 0.0005)  # ~12-15 pts NIFTY, ~40-50 pts SENSEX

        score = 0.0

        # 1. Spot vs 50 EMA (Primary anchor — max ±35)
        ema50_pts = 0.0
        ema50_slope = 0.0
        if ema50 is not None:
            dist50 = spot_ltp - ema50
            ema50_pts = 35.0 * math.tanh(dist50 / (scale * 1.2))
            score += ema50_pts
            if ema50_prev is not None:
                ema50_slope = ema50 - ema50_prev
                # 4. 50 EMA Slope (max ±15)
                score += 15.0 * math.tanh(ema50_slope / (scale * 0.45))

        # 2. 9 vs 21 EMA (Momentum alignment — max ±20)
        diff_9_21 = ema9 - ema21
        score += 20.0 * math.tanh(diff_9_21 / (scale * 0.55))

        # 3. Spot vs 200 EMA (Higher wall — max ±20)
        if ema200 is not None:
            dist200 = spot_ltp - ema200
            score += 20.0 * math.tanh(dist200 / (scale * 2.5))
            # Conflict check: below 50 but right above 200 (potential support) or vice versa
            if ema50 is not None:
                if spot_ltp < ema50 and dist200 > 0 and dist200 < scale * 0.8:
                    conflicts.append(f"Near 200 EMA support ({ema200:.1f}) despite trading below 50 EMA.")
                elif spot_ltp > ema50 and dist200 < 0 and abs(dist200) < scale * 0.8:
                    conflicts.append(f"Approaching 200 EMA resistance ({ema200:.1f}) while above 50 EMA.")

        # 5. Derived 5-min trend filter (9 vs 21 EMA of 5m closes — max ±10)
        closes_5m = self._build_5m_closes(bars)
        tf5m_trend = "FLAT"
        tf5m_pts = 0.0
        if len(closes_5m) >= 21:
            e9_5m = _compute_last_ema(closes_5m, 9)
            e21_5m = _compute_last_ema(closes_5m, 21)
            if e9_5m is not None and e21_5m is not None:
                diff_5m = e9_5m - e21_5m
                tf5m_pts = 10.0 * math.tanh(diff_5m / (scale * 1.1))
                score += tf5m_pts
                tf5m_trend = "UP" if diff_5m > scale * 0.08 else ("DOWN" if diff_5m < -scale * 0.08 else "FLAT")
                # Warn if 1m and 5m disagree sharply
                if ema50 is not None and spot_ltp > ema50 and tf5m_trend == "DOWN":
                    conflicts.append("1m bounce is fighting the 5m downtrend (9<21 on 5m).")
                elif ema50 is not None and spot_ltp < ema50 and tf5m_trend == "UP":
                    conflicts.append("1m dip is fighting the 5m uptrend (9>21 on 5m).")

        # If EMA200 not warmed yet, rescale proportionally so score still spans [-100, +100]
        max_possible = 100.0
        if ema50 is None:
            max_possible -= 50.0
        if ema200 is None:
            max_possible -= 20.0
        if len(closes_5m) < 21:
            max_possible -= 10.0
        if max_possible > 0 and max_possible < 100.0:
            score = score * (100.0 / max_possible)

        score = round(_clamp(score), 1)
        emas_payload = {
            "ema9": round(ema9, 2),
            "ema21": round(ema21, 2),
            "ema50": round(ema50, 2) if ema50 is not None else None,
            "ema200": round(ema200, 2) if ema200 is not None else None,
            "ema50_slope": round(ema50_slope, 2),
            "tf5m_trend": tf5m_trend,
        }
        details = {
            "candles": n,
            "vs_50ema": round(spot_ltp - ema50, 2) if ema50 is not None else None,
            "vs_200ema": round(spot_ltp - ema200, 2) if ema200 is not None else None,
            "spread_9_21": round(diff_9_21, 2),
            "tf5m_trend": tf5m_trend,
            "avg_1m_range": round(avg_range, 2),
        }
        return score, True, details, emas_payload, conflicts

    def _score_anchor_pillar(
        self, inst: str, spot_ltp: float, spot_metrics: Dict[str, Any]
    ) -> Tuple[float, bool, Dict[str, Any]]:
        """
        Pillar 2:
          - NIFTY: Real NIFTY Futures ATP/VWAP vs Futures LTP (with slope fallback).
          - SENSEX: Intraday anchor (Day Midpoint + Opening Range 09:15-09:30 Breakout).
        """
        if spot_ltp <= 0:
            return 0.0, False, {}

        if inst == "NIFTY":
            with self._lock:
                fut_ltp = self._fut_last_ltp
                fut_vwap = self._fut_last_atp
            # Use real FYERS Futures ATP/VWAP whenever both values are valid (live or closing session print)
            if fut_ltp > 0 and fut_vwap > 0:
                dist = fut_ltp - fut_vwap
                scale = max(fut_ltp * 0.0012, 18.0)
                score = _clamp(100.0 * math.tanh(dist / scale))
                return round(score, 1), True, {
                    "type": "FUTURES_VWAP",
                    "fut_ltp": round(fut_ltp, 2),
                    "vwap": round(fut_vwap, 2),
                    "diff_pts": round(dist, 2),
                }

        # Fallback (and primary for SENSEX): Day Midpoint + ORB (9:15-9:30)
        day_high = float(spot_metrics.get("high") or 0.0)
        day_low = float(spot_metrics.get("low") or 0.0)
        score = 0.0
        parts = 0
        details: Dict[str, Any] = {"type": "DAY_ANCHOR_ORB"}

        if day_high > day_low > 0:
            mid = (day_high + day_low) / 2.0
            half_rng = max((day_high - day_low) / 2.0, spot_ltp * 0.001)
            mid_score = 55.0 * _clamp((spot_ltp - mid) / half_rng, -1.0, 1.0)
            score += mid_score
            parts += 1
            details["day_mid"] = round(mid, 2)
            details["vs_mid_pts"] = round(spot_ltp - mid, 2)

        # Compute today's 9:15-9:30 ORB from 1-min candles
        with self._lock:
            today_bars = [
                b for b in self._candles_1m[inst]
                if datetime.fromtimestamp(b["t"], IST).strftime("%Y-%m-%d") == self._session_date
            ]
        orb_bars = [
            b for b in today_bars
            if dt_time(9, 15) <= datetime.fromtimestamp(b["t"], IST).time() < dt_time(9, 30)
        ]
        if len(orb_bars) >= 5:
            orb_high = max(b["h"] for b in orb_bars)
            orb_low = min(b["l"] for b in orb_bars)
            orb_rng = max(orb_high - orb_low, spot_ltp * 0.0015)
            details["orb_high"] = round(orb_high, 2)
            details["orb_low"] = round(orb_low, 2)
            # Smooth tanh scaling so a 3-point touch below ORB low doesn't trigger a binary -45 cliff!
            if spot_ltp > orb_high:
                breakout_pts = spot_ltp - orb_high
                score += 20.0 + 25.0 * math.tanh(breakout_pts / (orb_rng * 0.35))
                details["orb_state"] = "BREAKOUT_UP" if breakout_pts > orb_rng * 0.05 else "TESTING_HIGH"
            elif spot_ltp < orb_low:
                break_pts = orb_low - spot_ltp
                score -= 20.0 + 25.0 * math.tanh(break_pts / (orb_rng * 0.35))
                details["orb_state"] = "BREAKDOWN_DOWN" if break_pts > orb_rng * 0.05 else "TESTING_LOW"
            else:
                orb_mid = (orb_high + orb_low) / 2.0
                orb_half = max((orb_high - orb_low) / 2.0, 1.0)
                score += 20.0 * _clamp((spot_ltp - orb_mid) / orb_half, -1.0, 1.0)
                details["orb_state"] = "INSIDE_RANGE"
            parts += 1
        elif parts > 0:
            # Rescale mid_score if ORB isn't ready yet
            score = score * (100.0 / 55.0)

        if parts == 0:
            return 0.0, False, details
        return round(_clamp(score), 1), True, details

    def _score_oi_pcr_pillar(
        self, inst: str, spot_ltp: float, chain: Dict[int, Any], atm: int, step: int, now_ts: float
    ) -> Tuple[float, bool, Dict[str, Any], List[str]]:
        """
        Pillar 3: ATM +- 5 Strikes Option Chain Positioning (OI Change, PCR Velocity, Unwinding).
        """
        conflicts: List[str] = []
        if not chain or atm <= 0 or spot_ltp <= 0:
            return 0.0, False, {"note": "No chain data"}, conflicts

        min_s = atm - 5 * step
        max_s = atm + 5 * step
        ce_oi_total = 0
        pe_oi_total = 0
        d_ce_oi = 0
        d_pe_oi = 0
        strikes_seen = 0

        baseline = self._oi_baseline[inst]
        in_live_session = self._is_market_session(now_ts)
        for strike, row in chain.items():
            if not (min_s <= strike <= max_s):
                continue
            ce_oi = int(getattr(row, "ce_oi", 0) or 0)
            pe_oi = int(getattr(row, "pe_oi", 0) or 0)
            if ce_oi <= 0 and pe_oi <= 0:
                continue
            strikes_seen += 1
            ce_oi_total += ce_oi
            pe_oi_total += pe_oi
            if strike not in baseline:
                if in_live_session:
                    baseline[strike] = (ce_oi, pe_oi)
                    self._oi_baseline_dirty = True
                else:
                    continue
            b_ce, b_pe = baseline[strike]
            d_ce_oi += (ce_oi - b_ce)
            d_pe_oi += (pe_oi - b_pe)

        self._save_oi_baseline_if_due()

        if strikes_seen == 0 or (ce_oi_total + pe_oi_total) == 0:
            return 0.0, False, {"note": "OI data pending"}, conflicts

        pcr = pe_oi_total / max(ce_oi_total, 1)
        hist = self._oi_history[inst]
        if not hist or (now_ts - hist[-1]["ts"]) >= 5.0:
            hist.append({
                "ts": now_ts,
                "spot": spot_ltp,
                "ce_oi": ce_oi_total,
                "pe_oi": pe_oi_total,
                "pcr": pcr,
            })

        # 1. Raw PCR bias around 1.0 (gentle weight ±25)
        pcr_raw_pts = 25.0 * math.tanh((pcr - 1.0) / 0.35)

        # 2. Session OI buildup imbalance (max ±40)
        total_abs_chg = abs(d_ce_oi) + abs(d_pe_oi)
        oi_buildup_pts = 0.0
        if total_abs_chg > 0:
            oi_ratio = (d_pe_oi - d_ce_oi) / total_abs_chg
            oi_buildup_pts = 40.0 * _clamp(oi_ratio, -1.0, 1.0)

        # 3. 3-5 min PCR velocity + short-covering / unwinding boost (max ±35)
        vel_pts = 0.0
        pcr_5m_delta = 0.0
        ce_3m_chg = 0
        pe_3m_chg = 0
        ref_5m = None
        ref_3m = None
        for snap in hist:
            age = now_ts - snap["ts"]
            if age >= 240:
                ref_5m = snap
            if age >= 150:
                ref_3m = snap

        if ref_5m is not None:
            pcr_5m_delta = pcr - ref_5m["pcr"]
            vel_pts += 20.0 * math.tanh(pcr_5m_delta / 0.08)
        if ref_3m is not None:
            ce_3m_chg = ce_oi_total - ref_3m["ce_oi"]
            pe_3m_chg = pe_oi_total - ref_3m["pe_oi"]
            spot_3m_chg = spot_ltp - ref_3m["spot"]
            # Short covering / unwinding detection
            denom = max(ce_oi_total + pe_oi_total, 1)
            ce_pct = ce_3m_chg / denom * 100.0
            pe_pct = pe_3m_chg / denom * 100.0
            if spot_3m_chg > 0 and ce_pct < -0.5:
                vel_pts += 15.0  # Call writers covering → bullish squeeze
            elif spot_3m_chg < 0 and pe_pct < -0.5:
                vel_pts -= 15.0  # Put writers unwinding → bearish pressure
            else:
                vel_pts += 15.0 * math.tanh((pe_pct - ce_pct) / 2.0)

        score = round(_clamp(pcr_raw_pts + oi_buildup_pts + vel_pts), 1)
        details = {
            "pcr": round(pcr, 3),
            "pcr_5m_delta": round(pcr_5m_delta, 4),
            "ce_oi": ce_oi_total,
            "pe_oi": pe_oi_total,
            "d_ce_oi": d_ce_oi,
            "d_pe_oi": d_pe_oi,
            "ce_3m_chg": ce_3m_chg,
            "pe_3m_chg": pe_3m_chg,
            "strikes_used": strikes_seen,
        }
        return score, True, details, conflicts

    def _score_straddle_pillar(
        self, chain: Dict[int, Any], atm: int
    ) -> Tuple[float, bool, Dict[str, Any]]:
        """
        Pillar 4: ATM Straddle 3-min Expansion / Decay.
        Returns a volatility state score (+ = expanding/trending hazard, - = decaying/range safe)
        plus exact 3-min change metrics already tracked by OptionChainEngine.
        """
        row = chain.get(atm) if chain else None
        if not row:
            return 0.0, False, {}
        ltp = float(getattr(row, "straddle_ltp", 0.0) or 0.0)
        chg_pct = float(getattr(row, "straddle_3m_change_pct", 0.0) or 0.0)
        chg_pts = float(getattr(row, "straddle_3m_change_pts", 0.0) or 0.0)
        decay_pct = float(getattr(row, "straddle_decay_pct", 0.0) or 0.0)
        if ltp <= 0:
            return 0.0, False, {}

        state = "FLAT"
        if chg_pct >= 2.0:
            state = "EXPANDING"
        elif chg_pct <= -1.0:
            state = "DECAYING"

        return 0.0, True, {
            "atm_strike": atm,
            "straddle_ltp": round(ltp, 2),
            "chg_3m_pts": round(chg_pts, 2),
            "chg_3m_pct": round(chg_pct, 2),
            "day_decay_pct": round(decay_pct, 2),
            "state": state,
        }

    def _compute_orderflow_snapshot(self, nifty_spot: float, now_ts: float) -> Tuple[Dict[str, Any], List[str]]:
        """Pillar 5: NIFTY Near-Month Futures Smart Proxy Orderflow."""
        conflicts: List[str] = []
        with self._lock:
            fut_ltp = self._fut_last_ltp
            fut_vwap = self._fut_last_atp
            fut_vol = self._fut_last_vol
            fut_oi = self._fut_last_oi
            last_ts = self._fut_last_tick_at
            sess_cvd = self._fut_session_cvd
            buckets = list(self._fut_cvd_buckets)
            raw_ticks = list(self._fut_raw_ticks)
            basis_hist = list(self._fut_basis_history)
            q_hits = self._fut_quote_hits
            t_hits = self._fut_tick_hits
            sym = self.get_futures_symbol()

        tick_age = (now_ts - last_ts) if last_ts > 0 else None
        is_live = fut_ltp > 0 and tick_age is not None and tick_age < 180.0

        basis = round(fut_ltp - nifty_spot, 2) if (fut_ltp > 0 and nifty_spot > 0) else 0.0
        if is_live and nifty_spot > 0:
            with self._lock:
                if not self._fut_basis_history or (now_ts - self._fut_basis_history[-1][0]) >= 5.0:
                    self._fut_basis_history.append((now_ts, basis))
                basis_hist = list(self._fut_basis_history)

        basis_shift_3m = 0.0
        for bts, bval in basis_hist:
            if (now_ts - bts) >= 150:
                basis_shift_3m = round(basis - bval, 2)

        if not buckets:
            snap = self._empty_orderflow()
            snap["symbol"] = sym
            snap["seconds_since_tick"] = round(tick_age, 1) if tick_age is not None else None
            return snap, conflicts

        # True sliding 180s / 300s windows from raw WS ticks (no :01 minute-boundary drop!)
        cutoff_3m = now_ts - 180.0
        cutoff_5m = now_ts - 300.0
        ticks_5m = [tk for tk in raw_ticks if tk[0] >= cutoff_5m]
        ticks_3m = [tk for tk in ticks_5m if tk[0] >= cutoff_3m]

        if ticks_3m:
            cvd_3m = sum(tk[3] for tk in ticks_3m)
            vol_3m = sum(tk[2] for tk in ticks_3m)
        else:
            recent_3 = buckets[-3:]
            cvd_3m = sum(b["delta"] for b in recent_3)
            vol_3m = sum(b["vol"] for b in recent_3)

        if ticks_5m:
            cvd_5m = sum(tk[3] for tk in ticks_5m)
            vol_5m = sum(tk[2] for tk in ticks_5m)
        else:
            recent_5 = buckets[-5:]
            cvd_5m = sum(b["delta"] for b in recent_5)
            vol_5m = sum(b["vol"] for b in recent_5)

        # Fixed exchange clock-aligned 3m & 5m bars (09:15-09:18, 09:18-09:21... matching Dhan DEXT T3!)
        def _fixed_bar_stats(period_min: int):
            p_sec = period_min * 60
            grouped: Dict[int, List[float]] = {}
            for b in buckets:
                bt = int(b["t"] // p_sec) * p_sec
                if bt not in grouped:
                    grouped[bt] = [0.0, 0.0]
                grouped[bt][0] += b["delta"]
                grouped[bt][1] += b["vol"]
            keys = sorted(grouped.keys())
            if not keys:
                return "", 0.0, 0.0, "", 0.0
            def _lbl(ts_val: int) -> str:
                d0 = datetime.fromtimestamp(ts_val, IST)
                d1 = datetime.fromtimestamp(ts_val + p_sec, IST)
                return f"{d0.strftime('%H:%M')}–{d1.strftime('%H:%M')}"
            cur_k = keys[-1]
            cur_d, cur_v = grouped[cur_k]
            prev_l, prev_d = ("", 0.0)
            if len(keys) >= 2:
                pk = keys[-2]
                prev_l, prev_d = _lbl(pk), grouped[pk][0]
            return _lbl(cur_k), round(cur_d, 0), round(cur_v, 0), prev_l, round(prev_d, 0)

        b3_lbl, b3_d, b3_v, pb3_lbl, pb3_d = _fixed_bar_stats(3)
        b5_lbl, b5_d, b5_v, pb5_lbl, pb5_d = _fixed_bar_stats(5)
        total_cls = q_hits + t_hits
        quote_rule_pct = round((q_hits / total_cls) * 100.0, 1) if total_cls > 0 else 0.0
        # Use completed/non-zero volume buckets so a brand-new empty minute never crushes vol_ratio to 0.0
        non_empty = [b for b in buckets if b["vol"] > 0]
        vol_window = non_empty[-15:] if non_empty else buckets[-15:]
        avg_vol_1m = sum(b["vol"] for b in vol_window) / max(len(vol_window), 1)
        cur_vol_1m = non_empty[-1]["vol"] if non_empty else 0.0
        vol_ratio_1m = (cur_vol_1m / avg_vol_1m) if avg_vol_1m > 0 else 1.0
        institutional_burst = vol_ratio_1m >= 2.0 and cur_vol_1m > 0

        # Normalize delta by volume traded (orderflow imbalance ratio in [-1, +1])
        imb_3m = (cvd_3m / vol_3m) if vol_3m > 0 else 0.0
        imb_5m = (cvd_5m / vol_5m) if vol_5m > 0 else 0.0
        basis_pts = 20.0 * math.tanh(basis_shift_3m / 10.0)
        cvd_score = _clamp((imb_3m * 55.0 + imb_5m * 35.0) * 1.45 + basis_pts)

        # Divergence check across last 10 1-min buckets
        divergence = None
        if len(buckets) >= 10:
            w = buckets[-10:]
            first_half = w[:5]
            second_half = w[5:]
            p_lo_1 = min(b["close"] for b in first_half if b["close"] > 0) if any(b["close"] > 0 for b in first_half) else 0
            p_lo_2 = min(b["close"] for b in second_half if b["close"] > 0) if any(b["close"] > 0 for b in second_half) else 0
            p_hi_1 = max(b["close"] for b in first_half)
            p_hi_2 = max(b["close"] for b in second_half)
            d_1 = sum(b["delta"] for b in first_half)
            d_2 = sum(b["delta"] for b in second_half)
            if p_lo_1 > 0 and p_lo_2 < p_lo_1 and d_2 > max(d_1, 0) and d_2 > 0:
                divergence = "BULLISH_ABSORPTION"
                conflicts.append("Bullish CVD divergence: Futures price made a lower low, but CVD turned positive (absorption).")
            elif p_hi_1 > 0 and p_hi_2 > p_hi_1 and d_2 < min(d_1, 0) and d_2 < 0:
                divergence = "BEARISH_EXHAUSTION"
                conflicts.append("Bearish CVD divergence: Futures price made a higher high, but CVD turned negative (exhaustion).")

        available = is_live or (len(buckets) >= 3 and vol_5m > 0)
        snap = {
            "symbol": sym,
            "available": available,
            "is_live_tick": is_live,
            "ltp": round(fut_ltp, 2),
            "vwap": round(fut_vwap, 2),
            "vol_today": fut_vol,
            "oi": fut_oi,
            "basis": basis,
            "basis_shift_3m": basis_shift_3m,
            "session_cvd": round(sess_cvd, 0),
            "cvd_3m": round(cvd_3m, 0),
            "cvd_5m": round(cvd_5m, 0),
            "bar_3m_label": b3_lbl,
            "bar_3m_delta": b3_d,
            "bar_3m_vol": b3_v,
            "prev_bar_3m_label": pb3_lbl,
            "prev_bar_3m_delta": pb3_d,
            "bar_5m_label": b5_lbl,
            "bar_5m_delta": b5_d,
            "bar_5m_vol": b5_v,
            "prev_bar_5m_label": pb5_lbl,
            "prev_bar_5m_delta": pb5_d,
            "quote_rule_pct": quote_rule_pct,
            "cvd_score": round(cvd_score, 1),
            "vol_ratio_1m": round(vol_ratio_1m, 2),
            "institutional_burst": institutional_burst,
            "divergence": divergence,
            "seconds_since_tick": round(tick_age, 1) if tick_age is not None else None,
        }
        return snap, conflicts

    def compute_snapshot(self, option_chain_engine: Any, defer_save: bool = False) -> Dict[str, Any]:
        """
        Reads passive snapshots from `option_chain_engine` and computes live verdicts
        for NIFTY & SENSEX. Safe to run every 1.5s in a background asyncio task.
        """
        now_ts = time.time()
        now_dt = datetime.fromtimestamp(now_ts, IST)
        self._reset_session_if_new_day(now_dt)

        # Grab lightweight copies from OptionChainEngine
        with option_chain_engine._sync_lock:
            spots = dict(option_chain_engine.spot_prices)
            metrics = {k: dict(v) for k, v in option_chain_engine.spot_metrics.items()}
            chains = {
                inst: dict(option_chain_engine.chain_cache.get(inst, {}))
                for inst in ("NIFTY", "SENSEX")
            }
            steps = dict(option_chain_engine.strike_steps)

        # Roll live spot ticks into 1-min candles in RAM
        for inst in ("NIFTY", "SENSEX"):
            self._update_spot_candle_from_cache(inst, float(spots.get(inst) or 0.0), now_ts)

        # Compute shared NIFTY Futures Orderflow & India VIX snapshots once
        nifty_spot = float(spots.get("NIFTY") or 0.0)
        orderflow_snap, of_conflicts = self._compute_orderflow_snapshot(nifty_spot, now_ts)
        vix_snap = self._get_vix_snapshot(now_ts)

        verdicts: Dict[str, Any] = {}
        new_flips: List[Dict[str, Any]] = []
        signal_history_dirty = False

        for inst in ("NIFTY", "SENSEX"):
            spot = float(spots.get(inst) or 0.0)
            step = int(steps.get(inst, 50))
            chain = chains.get(inst, {})
            if spot > 0 and hasattr(option_chain_engine, "resolve_atm_from_chain"):
                atm = option_chain_engine.resolve_atm_from_chain(inst, chain, spot=spot)
            else:
                atm = round(spot / step) * step if spot > 0 else 0

            ema_score, ema_ok, ema_det, emas_payload, ema_conflicts = self._score_ema_pillar(inst, spot)
            anc_score, anc_ok, anc_det = self._score_anchor_pillar(inst, spot, metrics.get(inst, {}))
            oi_score, oi_ok, oi_det, oi_conflicts = self._score_oi_pcr_pillar(inst, spot, chain, atm, step, now_ts)
            str_score, str_ok, str_det = self._score_straddle_pillar(chain, atm)
            key_levels, level_conflicts = self._compute_key_levels(inst, spot, chain, atm)

            # Configure pillar base weights (excluding straddle modifier which scales conviction)
            if inst == "NIFTY":
                base_weights = {"ema": 0.30, "anchor": 0.15, "oi_pcr": 0.25, "orderflow": 0.20, "straddle": 0.10}
                of_ok = bool(orderflow_snap.get("available"))
                of_score = float(orderflow_snap.get("cvd_score") or 0.0)
                proxy_note = None
            else:
                proxy_w = self.sensex_proxy_weight
                base_weights = {
                    "ema": 0.38 - (proxy_w * 0.4),
                    "anchor": 0.17 - (proxy_w * 0.2),
                    "oi_pcr": 0.30 - (proxy_w * 0.4),
                    "orderflow": proxy_w,
                    "straddle": 0.15,
                }
                of_ok = bool(orderflow_snap.get("available")) and proxy_w > 0
                of_score = float(orderflow_snap.get("cvd_score") or 0.0)
                proxy_note = (
                    f"NIFTY Futures CVD Proxy: {of_score:+.0f} ({'LIVE' if orderflow_snap.get('is_live_tick') else 'OFFLINE'})"
                    if orderflow_snap.get("available") else "NIFTY Futures Proxy offline"
                )

            dir_pillars = [
                ("ema", ema_score, ema_ok, base_weights["ema"]),
                ("anchor", anc_score, anc_ok, base_weights["anchor"]),
                ("oi_pcr", oi_score, oi_ok, base_weights["oi_pcr"]),
                ("orderflow", of_score, of_ok, base_weights["orderflow"]),
            ]

            active_w_sum = sum(w for _, _, ok, w in dir_pillars if ok and w > 0)
            if active_w_sum > 0:
                raw_score = sum(s * w for _, s, ok, w in dir_pillars if ok and w > 0) / active_w_sum
            else:
                raw_score = 0.0

            # Straddle Expansion/Decay modifier: amplifies trends when expanding, dampens slightly when decaying
            str_state = str_det.get("state", "FLAT")
            if str_ok:
                if str_state == "EXPANDING":
                    raw_score *= 1.12
                elif str_state == "DECAYING":
                    raw_score *= 0.88

            final_score = round(_clamp(raw_score), 1)

            # Conflicts list (including PDH/PDL/OI Wall proximity warnings & India VIX surge)
            conflicts: List[str] = []
            conflicts.extend(level_conflicts)
            if vix_snap.get("state") == "SURGING":
                conflicts.append(f"India VIX surging {vix_snap['change_pct']:+.2f}% ({vix_snap['ltp']:.2f}) — volatility hazard.")
            conflicts.extend(ema_conflicts)
            conflicts.extend(oi_conflicts)
            if inst == "NIFTY":
                conflicts.extend(of_conflicts)
            # Cross-pillar conflict check: EMA vs OI disagreement
            if ema_ok and oi_ok and (ema_score * oi_score < 0) and abs(ema_score) >= 30 and abs(oi_score) >= 30:
                if ema_score > 0:
                    conflicts.append(f"Price/EMA bullish ({ema_score:+.0f}), but Option OI positioning is bearish ({oi_score:+.0f}).")
                else:
                    conflicts.append(f"Price/EMA bearish ({ema_score:+.0f}), but Option OI positioning is bullish ({oi_score:+.0f}).")

            # Classify regime with Smart Hysteresis + Instant Fast Spike Override
            regime, is_fast_move, fast_reason = self._apply_smart_hysteresis(
                inst=inst,
                score=final_score,
                ema_ok=ema_ok,
                oi_ok=oi_ok,
                str_state=str_state,
                conflicts_len=len(conflicts),
                inst_burst=bool(orderflow_snap.get("institutional_burst")),
                now_ts=now_ts,
            )
            regime_labels = {
                "INITIALIZING": ("Initializing", "NEUTRAL", "LOW"),
                "STRONG_BULLISH": ("Strong Bullish", "BULLISH", "STRONG"),
                "MILD_BULLISH": ("Mild Bullish", "BULLISH", "MILD"),
                "STRONG_BEARISH": ("Strong Bearish", "BEARISH", "STRONG"),
                "MILD_BEARISH": ("Mild Bearish", "BEARISH", "MILD"),
                "CHOPPY_VOLATILE": ("Choppy / Expanding", "NEUTRAL", "LOW"),
                "RANGE_BOUND": ("Range-Bound", "NEUTRAL", "LOW"),
            }
            label, bias_dir, strength = regime_labels.get(regime, ("Initializing", "NEUTRAL", "LOW"))
            master_cmd = self._compute_master_command(regime, final_score, vix_snap.get("state", "CALM"), str_state, len(conflicts))

            headline = self._build_headline(
                inst, regime, final_score, spot, emas_payload, anc_det, oi_det, str_det,
                orderflow_snap if inst == "NIFTY" else None, conflicts,
            )

            # Record EVERY displayed signal change with full timing (persisted to disk)
            if self._record_signal_state(
                inst=inst,
                now_ts=now_ts,
                now_dt=now_dt,
                regime=regime,
                regime_label=label,
                bias_dir=bias_dir,
                master_cmd=master_cmd,
                score=final_score,
                spot=spot,
                is_fast_move=is_fast_move,
                fast_reason=fast_reason,
                headline=headline,
            ):
                signal_history_dirty = True

            # Detect major stabilized regime flips (eliminates 54.8 <-> 55.3 spam flips!)
            band = "STRONG_BULL" if regime == "STRONG_BULLISH" else ("STRONG_BEAR" if regime == "STRONG_BEARISH" else "NEUTRAL")
            prev_band = self._prev_regime_band[inst]
            if band != prev_band and band != "NEUTRAL":
                flip_event = {
                    "ts": now_ts,
                    "time": now_dt.strftime("%H:%M:%S"),
                    "instrument": inst,
                    "from_band": prev_band,
                    "to_band": band,
                    "score": final_score,
                    "regime": regime,
                    "fast_move": is_fast_move,
                    "headline": headline,
                }
                self._recent_flips.appendleft(flip_event)
                new_flips.append(flip_event)
            self._prev_regime_band[inst] = band

            verdicts[inst] = {
                "instrument": inst,
                "spot_ltp": round(spot, 2),
                "score": final_score,
                "regime": regime,
                "regime_label": label,
                "bias_direction": bias_dir,
                "strength": strength,
                "master_command": master_cmd,
                "fast_reversal": is_fast_move,
                "fast_reason": fast_reason,
                "key_levels": key_levels,
                "headline": headline,
                "conflicts": conflicts[:5],
                "pillars": {
                    "ema": {"score": ema_score, "weight": round(base_weights["ema"] * 100, 1), "available": ema_ok, "details": ema_det},
                    "anchor": {"score": anc_score, "weight": round(base_weights["anchor"] * 100, 1), "available": anc_ok, "details": anc_det},
                    "oi_pcr": {"score": oi_score, "weight": round(base_weights["oi_pcr"] * 100, 1), "available": oi_ok, "details": oi_det},
                    "straddle": {"score": str_score, "weight": round(base_weights["straddle"] * 100, 1), "available": str_ok, "details": str_det},
                    "orderflow": {"score": of_score, "weight": round(base_weights["orderflow"] * 100, 1), "available": of_ok, "details": orderflow_snap if inst == "NIFTY" else {"proxy_only": True, "cvd_score": orderflow_snap.get("cvd_score", 0.0)}},
                },
                "emas": emas_payload,
                "warmup_done": self._warmup_done[inst],
                "warmup_source": self._warmup_source[inst],
                "candles_count": len(self._candles_1m[inst]),
                "proxy_orderflow_note": proxy_note,
            }

        if signal_history_dirty and not defer_save:
            self._save_signal_history()

        sig_rows, sig_counts = self._build_signal_summary()
        self._last_eval_ts = now_ts
        status = {
            "updated_at": now_dt.isoformat(),
            "updated_time": now_dt.strftime("%H:%M:%S"),
            "session_date": self._session_date,
            "is_market_live": self._is_market_session(now_ts),
            "nifty_fut_symbol": self.get_futures_symbol(),
            "fut_symbol_resolved": self.fut_symbol_resolved,
            "sensex_proxy_weight": self.sensex_proxy_weight,
            "instruments": verdicts,
            "orderflow": orderflow_snap,
            "india_vix": vix_snap,
            "recent_flips": list(self._recent_flips)[:15],
            "signal_history": sig_rows,
            "signal_counts": sig_counts,
            "_signal_history_dirty": signal_history_dirty,
            "_new_flips": new_flips,
        }
        with self._lock:
            self._latest_status = status
        return status

    @staticmethod
    def _build_headline(
        inst: str,
        regime: str,
        score: float,
        spot: float,
        emas: Dict[str, Any],
        anc: Dict[str, Any],
        oi: Dict[str, Any],
        straddle: Dict[str, Any],
        orderflow: Optional[Dict[str, Any]],
        conflicts: List[str],
    ) -> str:
        parts: List[str] = []
        ema50 = emas.get("ema50")
        if ema50 is not None and spot > 0:
            side = "above" if spot >= ema50 else "below"
            parts.append(f"{side} 50 EMA")
        if anc.get("type") == "FUTURES_VWAP":
            parts.append(f"{'above' if anc.get('diff_pts', 0) >= 0 else 'below'} VWAP")
        elif anc.get("orb_state") in ("BREAKOUT_UP", "BREAKDOWN_DOWN"):
            parts.append("ORB breakout up" if anc["orb_state"] == "BREAKOUT_UP" else "ORB breakdown")
        if oi.get("d_pe_oi", 0) or oi.get("d_ce_oi", 0):
            if oi["d_pe_oi"] > oi["d_ce_oi"] * 1.15:
                parts.append("PE writing leading")
            elif oi["d_ce_oi"] > oi["d_pe_oi"] * 1.15:
                parts.append("CE writing leading")
        if orderflow and orderflow.get("available"):
            cvd3 = float(orderflow.get("cvd_3m") or 0.0)
            if abs(cvd3) > 0:
                parts.append(f"CVD {'+' if cvd3 > 0 else ''}{cvd3/1000:.1f}k")
        if straddle.get("state") == "EXPANDING":
            parts.append("straddle expanding")
        elif straddle.get("state") == "DECAYING":
            parts.append("theta decaying")

        summary = " · ".join(parts) if parts else "collecting market signals"
        if conflicts:
            return f"{inst} {regime.replace('_', ' ')} ({score:+.0f}): {summary} [⚠ {len(conflicts)} conflict]"
        return f"{inst} {regime.replace('_', ' ')} ({score:+.0f}): {summary}"

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            out = dict(self._latest_status)
        out.pop("_new_flips", None)
        out.pop("_signal_history_dirty", None)
        return out

    def get_ws_status(self) -> Dict[str, Any]:
        """Compact live status for WebSocket tick stream (excludes bulky signal_history served by /api/bias/signals)."""
        with self._lock:
            out = dict(self._latest_status)
        out.pop("_new_flips", None)
        out.pop("_signal_history_dirty", None)
        out.pop("signal_history", None)
        flips = out.get("recent_flips")
        if isinstance(flips, list) and len(flips) > 10:
            out["recent_flips"] = flips[:10]
        return out


# Global singleton
market_bias_engine = MarketBiasEngine()
