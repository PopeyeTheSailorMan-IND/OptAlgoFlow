import asyncio
import csv
import io
import json
import time
from datetime import datetime, date, timezone, timedelta
from pathlib import Path
from typing import Dict, List, Optional, Any, Tuple

from config import settings, BASE_DIR
from models import OrderRequest
from instrument_master import instrument_master
from execution_engine import execution_engine
from option_chain_engine import option_chain_engine
from telegram_notifier import telegram_notifier

IST = timezone(timedelta(hours=5, minutes=30))

# Default weekday schedule: Mon/Tue/Fri -> NIFTY (50 pts), Wed/Thu -> SENSEX (100 pts)
RS555_WEEKDAY_RULES: Dict[int, Dict[str, Any]] = {
    0: {"day": "Monday", "instrument": "NIFTY", "step": 50, "fyers_symbol": "NSE:NIFTY50-INDEX"},
    1: {"day": "Tuesday", "instrument": "NIFTY", "step": 50, "fyers_symbol": "NSE:NIFTY50-INDEX"},
    2: {"day": "Wednesday", "instrument": "SENSEX", "step": 100, "fyers_symbol": "BSE:SENSEX-INDEX"},
    3: {"day": "Thursday", "instrument": "SENSEX", "step": 100, "fyers_symbol": "BSE:SENSEX-INDEX"},
    4: {"day": "Friday", "instrument": "NIFTY", "step": 50, "fyers_symbol": "NSE:NIFTY50-INDEX"},
}

RS555_INSTRUMENT_META: Dict[str, Dict[str, Any]] = {
    "NIFTY": {"step": 50, "fyers_symbol": "NSE:NIFTY50-INDEX", "default_lot_size": 65},
    "SENSEX": {"step": 100, "fyers_symbol": "BSE:SENSEX-INDEX", "default_lot_size": 20},
}

TRADE_LOG_CSV_COLUMNS: List[Tuple[str, str]] = [
    ("trade_id", "Trade ID"),
    ("date", "Date"),
    ("time", "Time"),
    ("instrument", "Instrument"),
    ("action_type", "Action Type"),
    ("strike", "Strike"),
    ("opt_type", "Option Type"),
    ("symbol", "Symbol"),
    ("side", "Side"),
    ("lots", "Lots"),
    ("qty", "Qty"),
    ("price", "Price (INR)"),
    ("turnover", "Turnover (INR)"),
    ("expense", "Expense (INR)"),
    ("gross_pnl", "Gross P&L (INR)"),
    ("net_pnl", "Net P&L (INR)"),
    ("spot", "Spot"),
    ("ema_50", "1m 50 EMA"),
    ("mode", "Mode"),
    ("tag", "Tag"),
]


class RS555Engine:
    """
    RS555 — Rolling Straddle 5-5-5 Strategy Engine (SEMI-AUTO / FULL-AUTO, PAPER / LIVE)

    Confirmed Rules:
    1. Weekday Schedule:
       - Mon, Tue, Fri: NIFTY  (step = 50 pts)
       - Wed, Thu:      SENSEX (step = 100 pts)
    2. 09:15:20 Opening Basket (15 lots = 3 straddles x 5 lots):
       - Sell ATM - step, ATM, ATM + step (CE + PE each).
    3. 09:20:00 Directional Add (20 lots = 4 straddles x 5 lots):
       - Check Spot (latest closed 1m candle) vs 1-min 50 EMA:
         * Above EMA (Bullish): Sell ATM + 2*step straddle (5 lots)
         * Below EMA (Bearish): Sell ATM - 2*step straddle (5 lots)
    4. Rolling Rule (Option 3 — evaluated on every 1-min candle close):
       - Keep anchor = True Center Midpoint of active straddles (mean of active strikes).
       - Roll UP when BOTH: close > 1m 50 EMA (+buffer) AND close >= anchor + step
         -> Sell next higher straddle (5 lots), then book lowest straddle (5 lots).
       - Roll DOWN when BOTH: close < 1m 50 EMA (-buffer) AND close <= anchor - step
         -> Sell next lower straddle (5 lots), then book highest straddle (5 lots).
       - Above EMA never rolls down; below EMA never rolls up.
       - Always keeps 20 lots (4 active straddles) after 09:20.
    5. Default Mode: SEMI-AUTO (prompts 1-click Approve/Skip + Telegram alert).
       Supports PAPER (default safe) and LIVE (XTS) execution.
    6. Default EOD Exit: 15:15:00 IST mandatory square-off.
    """

    def __init__(self):
        self.data_dir = BASE_DIR / "data"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.state_file = self.data_dir / "rs555_state.json"
        self.trade_log_csv = self.data_dir / "rs555_trade_logs.csv"

        # Configuration (editable from UI)
        self.is_active: bool = False
        self.auto_mode: str = "SEMI_AUTO"  # "SEMI_AUTO" | "FULL_AUTO"
        self.is_paper: bool = True         # Safe default: PAPER until user switches to LIVE
        self.instrument_override: str = "AUTO"  # "AUTO" | "NIFTY" | "SENSEX"
        self.lots_per_straddle: int = 5
        self.ema_period: int = 50
        self.ema_timeframe_minutes: int = 1
        self.ema_buffer_pts: float = 0.0
        self.entry_time: str = "09:15:20"
        self.bias_time: str = "09:20:00"
        self.eod_exit_time: str = "15:15:00"
        self.max_rolls_per_day: int = 0  # 0 = Unlimited (∞)
        self.cooldown_seconds: int = 0
        self.roll_sequence: str = "ADD_FIRST"  # "ADD_FIRST" | "BOOK_ITM_FIRST"
        self.kill_switch_enabled: bool = True  # Separate ON/OFF toggle; keeps SL amount saved
        self.kill_switch_sl_mtm: Optional[float] = None  # e.g. -60000
        self.auto_hedge_enabled: bool = True   # Always buy far OTM hedges for margin relief, hold till EOD
        self.hedge_distance_pts: int = 1500    # Points away from opening ATM on both CE and PE sides
        self.expense_rate_pct: float = 0.13935

        # Session State
        self.session_date: str = self._today_str()
        self.state: str = "IDLE"
        # IDLE | WAITING_ENTRY | OPENING_BASKET_ACTIVE | ACTIVE_BULLISH | ACTIVE_BEARISH | EOD_SQUARED_OFF
        self.bias_mode: Optional[str] = None  # "BULLISH" | "BEARISH" | None
        self.entry_done: bool = False
        self.bias_add_done: bool = False
        self.eod_done: bool = False
        self.initial_atm: int = 0
        self.anchor_spot: float = 0.0
        self.rolls_today: int = 0
        self.last_roll_ts: float = 0.0
        self.last_evaluated_candle_ts: int = 0
        self.last_skipped_candle_ts: int = 0
        self.last_status_message: str = "RS555 ready. Click Start to arm strategy."

        # Active straddles: Dict[str(strike), straddle_dict]
        self.active_straddles: Dict[str, Dict[str, Any]] = {}
        # Active far-OTM margin hedges: Dict["CE"|"PE", hedge_dict] — bought at open, held till EOD
        self.active_hedges: Dict[str, Dict[str, Any]] = {}
        # Pending Semi-Auto action dict or None
        self.pending_action: Optional[Dict[str, Any]] = None

        # P&L & History
        self.realized_pnl: float = 0.0
        self.total_expenses: float = 0.0
        self.total_turnover: float = 0.0
        self.trade_count: int = 0
        self.roll_history: List[Dict[str, Any]] = []
        self.trade_logs: List[Dict[str, Any]] = []
        self.closed_straddles: List[Dict[str, Any]] = []
        self.session_history: List[Dict[str, Any]] = []

        # Live 1-min Candle & EMA cache (not all persisted to disk)
        self.closed_candles_by_inst: Dict[str, List[Dict[str, Any]]] = {"NIFTY": [], "SENSEX": []}
        self.forming_candle_by_inst: Dict[str, Optional[Dict[str, Any]]] = {"NIFTY": None, "SENSEX": None}
        self.ema_50_by_inst: Dict[str, float] = {"NIFTY": 0.0, "SENSEX": 0.0}
        self.last_ema_sync_ts: Dict[str, float] = {"NIFTY": 0.0, "SENSEX": 0.0}
        self.ema_source_by_inst: Dict[str, str] = {"NIFTY": "NONE", "SENSEX": "NONE"}
        self.last_spot_by_inst: Dict[str, float] = {"NIFTY": 0.0, "SENSEX": 0.0}
        self.last_spot_ts_by_inst: Dict[str, float] = {"NIFTY": 0.0, "SENSEX": 0.0}

        # Runtime lock
        self._action_lock = asyncio.Lock()

        self._load_persisted_state()

    # ------------------------------------------------------------------
    # Date / Schedule Helpers
    # ------------------------------------------------------------------
    def _now_ist(self) -> datetime:
        return datetime.now(IST)

    def _today_str(self) -> str:
        return self._now_ist().strftime("%Y-%m-%d")

    def _time_hms(self) -> str:
        return self._now_ist().strftime("%H:%M:%S")

    def get_active_schedule(self) -> Dict[str, Any]:
        wd = self._now_ist().weekday()
        day_rule = RS555_WEEKDAY_RULES.get(wd)
        if self.instrument_override in ("NIFTY", "SENSEX"):
            inst = self.instrument_override
            meta = RS555_INSTRUMENT_META[inst]
            day_name = self._now_ist().strftime("%A")
            is_scheduled_day = bool(day_rule and day_rule["instrument"] == inst)
        elif day_rule:
            inst = day_rule["instrument"]
            meta = RS555_INSTRUMENT_META[inst]
            day_name = day_rule["day"]
            is_scheduled_day = True
        else:
            # Weekend fallback (display only)
            inst = "NIFTY"
            meta = RS555_INSTRUMENT_META[inst]
            day_name = self._now_ist().strftime("%A")
            is_scheduled_day = False

        lot_size = self._get_lot_size(inst)
        return {
            "day": day_name,
            "instrument": inst,
            "step": meta["step"],
            "fyers_symbol": meta["fyers_symbol"],
            "lot_size": lot_size,
            "is_scheduled_day": is_scheduled_day,
            "override_active": self.instrument_override != "AUTO",
        }

    def _get_lot_size(self, inst: str) -> int:
        try:
            ls = execution_engine.get_lot_size(inst)
            if ls and ls > 0:
                return int(ls)
        except Exception:
            pass
        return int(settings.LOT_SIZES.get(inst, RS555_INSTRUMENT_META.get(inst, {}).get("default_lot_size", 65)))

    def _round_to_step(self, price: float, step: int) -> int:
        if step <= 0:
            return int(round(price))
        return int(round(price / step) * step)

    def _basket_center(self) -> float:
        """True geometric midpoint (mean strike) of all currently active straddles."""
        if not self.active_straddles:
            return self.anchor_spot
        strikes = [int(k) for k in self.active_straddles.keys()]
        return round(sum(strikes) / len(strikes), 2)

    def _maybe_rollover_day(self):
        today = self._today_str()
        if self.session_date != today:
            # Only auto-archive & reset if no open legs or hedges remain
            if not self.active_straddles and not self.active_hedges:
                self._archive_current_session()
                self._reset_day_fields(today)
                self._save_state()

    def _archive_current_session(self):
        if not (self.trade_logs or self.roll_history or self.closed_straddles):
            return
        net_pnl = round(self.realized_pnl - self.total_expenses, 2)
        sched = self.get_active_schedule()
        entry = {
            "date": self.session_date,
            "instrument": sched["instrument"],
            "rolls": self.rolls_today,
            "trades": self.trade_count,
            "turnover": round(self.total_turnover, 2),
            "gross_pnl": round(self.realized_pnl, 2),
            "expenses": round(self.total_expenses, 2),
            "net_pnl": net_pnl,
            "is_paper": self.is_paper,
        }
        # Replace same date entry if already exists
        self.session_history = [s for s in self.session_history if s.get("date") != self.session_date]
        self.session_history.append(entry)
        self.session_history = self.session_history[-90:]

    def _reset_day_fields(self, new_date: Optional[str] = None):
        self.session_date = new_date or self._today_str()
        self.state = "WAITING_ENTRY" if self.is_active else "IDLE"
        self.bias_mode = None
        self.entry_done = False
        self.bias_add_done = False
        self.eod_done = False
        self.initial_atm = 0
        self.anchor_spot = 0.0
        self.rolls_today = 0
        self.last_roll_ts = 0.0
        self.last_evaluated_candle_ts = 0
        self.last_skipped_candle_ts = 0
        self.active_straddles = {}
        self.active_hedges = {}
        self.pending_action = None
        self.realized_pnl = 0.0
        self.total_expenses = 0.0
        self.total_turnover = 0.0
        self.trade_count = 0
        self.roll_history = []
        self.trade_logs = []
        self.closed_straddles = []
        self.last_status_message = "RS555 day reset. Ready for 09:15:20 entry."

    # ------------------------------------------------------------------
    # Persistence
    # ------------------------------------------------------------------
    def _load_persisted_state(self):
        if not self.state_file.exists():
            return
        try:
            with open(self.state_file, "r", encoding="utf-8") as f:
                data = json.load(f)
            cfg = data.get("config", {})
            self.auto_mode = cfg.get("auto_mode", self.auto_mode)
            if self.auto_mode not in ("SEMI_AUTO", "FULL_AUTO"):
                self.auto_mode = "SEMI_AUTO"
            self.is_paper = bool(cfg.get("is_paper", self.is_paper))
            self.instrument_override = cfg.get("instrument_override", self.instrument_override)
            self.lots_per_straddle = max(1, int(cfg.get("lots_per_straddle", self.lots_per_straddle)))
            self.ema_buffer_pts = max(0.0, float(cfg.get("ema_buffer_pts", self.ema_buffer_pts)))
            self.entry_time = str(cfg.get("entry_time", self.entry_time))
            self.bias_time = str(cfg.get("bias_time", self.bias_time))
            self.eod_exit_time = str(cfg.get("eod_exit_time", self.eod_exit_time))
            self.max_rolls_per_day = max(0, int(cfg.get("max_rolls_per_day", self.max_rolls_per_day)))
            self.cooldown_seconds = max(0, int(cfg.get("cooldown_seconds", self.cooldown_seconds)))
            self.roll_sequence = cfg.get("roll_sequence", self.roll_sequence)
            if self.roll_sequence not in ("ADD_FIRST", "BOOK_ITM_FIRST"):
                self.roll_sequence = "ADD_FIRST"
            ks = cfg.get("kill_switch_sl_mtm", None)
            self.kill_switch_sl_mtm = float(ks) if (ks is not None and ks != "") else None
            self.kill_switch_enabled = bool(cfg.get("kill_switch_enabled", self.kill_switch_enabled))
            self.auto_hedge_enabled = bool(cfg.get("auto_hedge_enabled", self.auto_hedge_enabled))
            self.hedge_distance_pts = max(100, int(cfg.get("hedge_distance_pts", self.hedge_distance_pts)))
            self.expense_rate_pct = max(0.0, float(cfg.get("expense_rate_pct", self.expense_rate_pct)))

            self.session_history = data.get("session_history", [])
            saved_date = data.get("session_date", "")
            saved_straddles = data.get("active_straddles", {})
            saved_hedges = data.get("active_hedges", {})
            if saved_date == self._today_str() or saved_straddles or saved_hedges:
                self.session_date = saved_date or self._today_str()
                self.is_active = bool(data.get("is_active", False))
                self.state = str(data.get("state", "IDLE"))
                self.bias_mode = data.get("bias_mode")
                self.entry_done = bool(data.get("entry_done", False))
                self.bias_add_done = bool(data.get("bias_add_done", False))
                self.eod_done = bool(data.get("eod_done", False))
                self.initial_atm = int(data.get("initial_atm", 0))
                self.anchor_spot = float(data.get("anchor_spot", 0.0))
                self.rolls_today = int(data.get("rolls_today", 0))
                self.last_roll_ts = float(data.get("last_roll_ts", 0.0))
                self.last_evaluated_candle_ts = int(data.get("last_evaluated_candle_ts", 0))
                self.last_skipped_candle_ts = int(data.get("last_skipped_candle_ts", 0))
                self.active_straddles = saved_straddles if isinstance(saved_straddles, dict) else {}
                self.active_hedges = saved_hedges if isinstance(saved_hedges, dict) else {}
                self.pending_action = data.get("pending_action")
                self.realized_pnl = float(data.get("realized_pnl", 0.0))
                self.total_expenses = float(data.get("total_expenses", 0.0))
                self.total_turnover = float(data.get("total_turnover", 0.0))
                self.trade_count = int(data.get("trade_count", 0))
                self.roll_history = data.get("roll_history", [])
                self.trade_logs = data.get("trade_logs", [])
                self.closed_straddles = data.get("closed_straddles", [])
                self.last_status_message = data.get("last_status_message", self.last_status_message)
        except Exception as e:
            print(f"[RS555] Error loading state: {e}")

    def _save_state(self):
        try:
            payload = {
                "session_date": self.session_date,
                "is_active": self.is_active,
                "state": self.state,
                "bias_mode": self.bias_mode,
                "entry_done": self.entry_done,
                "bias_add_done": self.bias_add_done,
                "eod_done": self.eod_done,
                "initial_atm": self.initial_atm,
                "anchor_spot": self.anchor_spot,
                "rolls_today": self.rolls_today,
                "last_roll_ts": self.last_roll_ts,
                "last_evaluated_candle_ts": self.last_evaluated_candle_ts,
                "last_skipped_candle_ts": self.last_skipped_candle_ts,
                "active_straddles": self.active_straddles,
                "active_hedges": self.active_hedges,
                "pending_action": self.pending_action,
                "realized_pnl": round(self.realized_pnl, 2),
                "total_expenses": round(self.total_expenses, 2),
                "total_turnover": round(self.total_turnover, 2),
                "trade_count": self.trade_count,
                "roll_history": self.roll_history[-100:],
                "trade_logs": self.trade_logs[-300:],
                "closed_straddles": self.closed_straddles[-100:],
                "session_history": self.session_history[-90:],
                "last_status_message": self.last_status_message,
                "config": {
                    "auto_mode": self.auto_mode,
                    "is_paper": self.is_paper,
                    "instrument_override": self.instrument_override,
                    "lots_per_straddle": self.lots_per_straddle,
                    "ema_period": self.ema_period,
                    "ema_timeframe_minutes": self.ema_timeframe_minutes,
                    "ema_buffer_pts": self.ema_buffer_pts,
                    "entry_time": self.entry_time,
                    "bias_time": self.bias_time,
                    "eod_exit_time": self.eod_exit_time,
                    "max_rolls_per_day": self.max_rolls_per_day,
                    "cooldown_seconds": self.cooldown_seconds,
                    "roll_sequence": self.roll_sequence,
                    "kill_switch_enabled": self.kill_switch_enabled,
                    "kill_switch_sl_mtm": self.kill_switch_sl_mtm,
                    "auto_hedge_enabled": self.auto_hedge_enabled,
                    "hedge_distance_pts": self.hedge_distance_pts,
                    "expense_rate_pct": self.expense_rate_pct,
                },
                "updated_at": self._now_ist().isoformat(),
            }
            tmp_path = self.state_file.with_suffix(".tmp")
            with open(tmp_path, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2)
            tmp_path.replace(self.state_file)
        except Exception as e:
            print(f"[RS555] Error saving state: {e}")

    def _append_trade_csv(self, row: Dict[str, Any]):
        try:
            file_exists = self.trade_log_csv.exists() and self.trade_log_csv.stat().st_size > 0
            with open(self.trade_log_csv, "a", newline="", encoding="utf-8") as f:
                writer = csv.writer(f)
                if not file_exists:
                    writer.writerow([label for _, label in TRADE_LOG_CSV_COLUMNS])
                writer.writerow([row.get(key, "") for key, _ in TRADE_LOG_CSV_COLUMNS])
        except Exception as e:
            print(f"[RS555] Error writing CSV trade log: {e}")

    def export_trade_logs_csv(self) -> str:
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow([label for _, label in TRADE_LOG_CSV_COLUMNS])
        for row in self.trade_logs:
            writer.writerow([row.get(key, "") for key, _ in TRADE_LOG_CSV_COLUMNS])
        return buf.getvalue()

    # ------------------------------------------------------------------
    # 1-Min Candle & 50 EMA Engine
    # ------------------------------------------------------------------
    @staticmethod
    def _compute_ema_series(closes: List[float], period: int) -> List[float]:
        if not closes:
            return []
        if len(closes) < period:
            # Fallback running EMA seeded from first close if warmup is short
            k = 2.0 / (period + 1.0)
            ema_vals = [closes[0]]
            for price in closes[1:]:
                ema_vals.append(price * k + ema_vals[-1] * (1.0 - k))
            return ema_vals
        k = 2.0 / (period + 1.0)
        sma = sum(closes[:period]) / period
        ema_vals = [sma] * period
        prev = sma
        for price in closes[period:]:
            curr = price * k + prev * (1.0 - k)
            ema_vals.append(curr)
            prev = curr
        return ema_vals

    def sync_with_fyers(self, fyers_wrapper, instrument: Optional[str] = None) -> bool:
        """
        Fetches last 5 calendar days of 1-minute candles from FYERS to keep
        the 50 EMA accurately warmed up right from 09:15 AM (matches charting platforms).
        """
        if not fyers_wrapper or not getattr(fyers_wrapper, "is_connected", False) or not getattr(fyers_wrapper, "fyers", None):
            return False

        targets = [instrument.upper()] if instrument else ["NIFTY", "SENSEX"]
        any_ok = False
        now_ist = self._now_ist()
        range_to = now_ist.strftime("%Y-%m-%d")
        range_from = (now_ist - timedelta(days=5)).strftime("%Y-%m-%d")
        current_min_epoch = int(now_ist.replace(second=0, microsecond=0).timestamp())

        for inst in targets:
            meta = RS555_INSTRUMENT_META.get(inst)
            if not meta:
                continue
            try:
                res = fyers_wrapper.fyers.history(data={
                    "symbol": meta["fyers_symbol"],
                    "resolution": "1",
                    "date_format": "1",
                    "range_from": range_from,
                    "range_to": range_to,
                    "cont_flag": "1",
                })
                if res.get("s") != "ok" or not res.get("candles"):
                    continue

                raw = res.get("candles", [])
                closed: List[Dict[str, Any]] = []
                forming: Optional[Dict[str, Any]] = None
                for c in raw:
                    ts = int(c[0])
                    dt = datetime.fromtimestamp(ts, IST)
                    item = {
                        "ts": ts,
                        "time": dt.strftime("%H:%M"),
                        "date": dt.strftime("%Y-%m-%d"),
                        "open": round(float(c[1]), 2),
                        "high": round(float(c[2]), 2),
                        "low": round(float(c[3]), 2),
                        "close": round(float(c[4]), 2),
                    }
                    # Treat the currently-open minute bar as forming
                    if ts >= current_min_epoch:
                        forming = item
                    else:
                        closed.append(item)

                if closed:
                    closes = [x["close"] for x in closed]
                    ema_vals = self._compute_ema_series(closes, self.ema_period)
                    for i, ema_v in enumerate(ema_vals):
                        closed[i]["ema_50"] = round(ema_v, 2)
                    # Keep last 200 closed bars in memory (sufficient for EMA stability & chart)
                    self.closed_candles_by_inst[inst] = closed[-200:]
                    self.ema_50_by_inst[inst] = round(ema_vals[-1], 2)
                    self.ema_source_by_inst[inst] = "FYERS_1M"
                    self.last_ema_sync_ts[inst] = time.time()
                    if forming is not None:
                        self.forming_candle_by_inst[inst] = forming
                    any_ok = True
            except Exception as e:
                print(f"[RS555] Error syncing 1m candles ({inst}): {e}")
        return any_ok

    def _update_forming_candle(self, inst: str, spot: float) -> Optional[Dict[str, Any]]:
        """
        Updates the in-memory 1-min forming candle from live ticks.
        Returns the newly closed candle dict when a minute boundary rolls over.
        """
        if not spot or spot <= 0:
            return None
        now_ist = self._now_ist()
        minute_ts = int(now_ist.replace(second=0, microsecond=0).timestamp())
        self.last_spot_by_inst[inst] = round(float(spot), 2)
        self.last_spot_ts_by_inst[inst] = time.time()

        forming = self.forming_candle_by_inst.get(inst)
        if forming is None:
            self.forming_candle_by_inst[inst] = {
                "ts": minute_ts,
                "time": now_ist.strftime("%H:%M"),
                "date": now_ist.strftime("%Y-%m-%d"),
                "open": round(spot, 2),
                "high": round(spot, 2),
                "low": round(spot, 2),
                "close": round(spot, 2),
            }
            return None

        if minute_ts > int(forming["ts"]):
            # Minute closed! Finalize candle & update running EMA
            closed_bar = dict(forming)
            existing = self.closed_candles_by_inst.setdefault(inst, [])
            if existing and int(existing[-1]["ts"]) == int(closed_bar["ts"]):
                existing[-1] = closed_bar
            else:
                existing.append(closed_bar)
                if len(existing) > 200:
                    del existing[:-200]

            prev_ema = self.ema_50_by_inst.get(inst, 0.0)
            k = 2.0 / (self.ema_period + 1.0)
            if prev_ema > 0 and len(existing) >= self.ema_period:
                new_ema = closed_bar["close"] * k + prev_ema * (1.0 - k)
            else:
                ema_vals = self._compute_ema_series([x["close"] for x in existing], self.ema_period)
                new_ema = ema_vals[-1] if ema_vals else closed_bar["close"]
            new_ema = round(new_ema, 2)
            closed_bar["ema_50"] = new_ema
            existing[-1]["ema_50"] = new_ema
            self.ema_50_by_inst[inst] = new_ema
            if self.ema_source_by_inst.get(inst) == "NONE":
                self.ema_source_by_inst[inst] = "LIVE_TICKS"

            # Start new forming candle
            self.forming_candle_by_inst[inst] = {
                "ts": minute_ts,
                "time": now_ist.strftime("%H:%M"),
                "date": now_ist.strftime("%Y-%m-%d"),
                "open": round(spot, 2),
                "high": round(spot, 2),
                "low": round(spot, 2),
                "close": round(spot, 2),
            }
            return closed_bar

        # Same minute: update OHLC
        forming["high"] = round(max(float(forming["high"]), spot), 2)
        forming["low"] = round(min(float(forming["low"]), spot), 2)
        forming["close"] = round(float(spot), 2)
        return None

    # ------------------------------------------------------------------
    # Option Chain Lookup Helper
    # ------------------------------------------------------------------
    def _lookup_strike_quotes(self, inst: str, strike: int) -> Tuple[str, str, float, float]:
        """Returns (ce_symbol, pe_symbol, ce_ltp, pe_ltp) for given instrument & strike."""
        chain = option_chain_engine.chain_cache.get(inst, {})
        row = chain.get(int(strike))
        if row is not None:
            ce_sym = getattr(row, "ce_symbol", "") or ""
            pe_sym = getattr(row, "pe_symbol", "") or ""
            ce_ltp = float(getattr(row, "ce_ltp", 0.0) or 0.0)
            pe_ltp = float(getattr(row, "pe_ltp", 0.0) or 0.0)
            return ce_sym, pe_sym, ce_ltp, pe_ltp

        # Fallback: lookup nearest weekly contract from instrument_master
        try:
            ce_c = instrument_master.find_contract(inst, int(strike), "CE")
            pe_c = instrument_master.find_contract(inst, int(strike), "PE")
            ce_sym = (ce_c.get("TradingSymbol") or ce_c.get("tsym") or "") if ce_c else ""
            pe_sym = (pe_c.get("TradingSymbol") or pe_c.get("tsym") or "") if pe_c else ""
            ce_ltp = float(option_chain_engine.get_ltp_for_symbol(ce_sym) or 0.0) if ce_sym else 0.0
            pe_ltp = float(option_chain_engine.get_ltp_for_symbol(pe_sym) or 0.0) if pe_sym else 0.0
            return ce_sym, pe_sym, ce_ltp, pe_ltp
        except Exception:
            return "", "", 0.0, 0.0

    def _get_live_option_ltp(self, symbol: str, inst: str, strike: int, opt_type: str, fallback: float) -> float:
        if symbol:
            ltp = option_chain_engine.get_ltp_for_symbol(symbol)
            if ltp and ltp > 0:
                return round(float(ltp), 2)
        chain = option_chain_engine.chain_cache.get(inst, {})
        row = chain.get(int(strike))
        if row is not None:
            val = float(getattr(row, "ce_ltp" if opt_type == "CE" else "pe_ltp", 0.0) or 0.0)
            if val > 0:
                return round(val, 2)
        return round(float(fallback or 0.0), 2)

    # ------------------------------------------------------------------
    # Order Execution Helpers
    # ------------------------------------------------------------------
    def _record_trade_leg(
        self,
        inst: str,
        action_type: str,
        strike: int,
        opt_type: str,
        symbol: str,
        side: str,
        lots: int,
        qty: int,
        price: float,
        gross_pnl: float,
        spot: float,
        ema_50: float,
        tag: str,
    ):
        turnover = round(qty * price, 2)
        expense = round(turnover * (self.expense_rate_pct / 100.0), 2)
        net_pnl = round(gross_pnl - expense, 2)
        self.total_turnover = round(self.total_turnover + turnover, 2)
        self.total_expenses = round(self.total_expenses + expense, 2)
        self.trade_count += 1
        row = {
            "trade_id": f"RS555-{self.trade_count:04d}",
            "date": self.session_date,
            "time": self._time_hms(),
            "instrument": inst,
            "action_type": action_type,
            "strike": int(strike),
            "opt_type": opt_type,
            "symbol": symbol,
            "side": side,
            "lots": int(lots),
            "qty": int(qty),
            "price": round(float(price), 2),
            "turnover": turnover,
            "expense": expense,
            "gross_pnl": round(float(gross_pnl), 2),
            "net_pnl": net_pnl,
            "spot": round(float(spot), 2),
            "ema_50": round(float(ema_50), 2),
            "mode": "PAPER" if self.is_paper else "LIVE",
            "tag": tag,
        }
        self.trade_logs.append(row)
        self._append_trade_csv(row)

    async def _place_leg(
        self,
        inst: str,
        strike: int,
        opt_type: str,
        symbol: str,
        action: str,
        lots: int,
        ltp: float,
        tag: str,
    ) -> Tuple[bool, float, str]:
        """Places a single CE/PE leg through execution_engine (Paper or Live XTS)."""
        lot_size = self._get_lot_size(inst)
        qty = lots * lot_size
        req = OrderRequest(
            symbol=symbol,
            action=action.upper(),
            qty=qty,
            lots=lots,
            order_type="LIMIT",
            current_ltp=max(0.5, float(ltp or 0.5)),
            instrument=inst,
            is_paper=self.is_paper,
            tag=tag,
            use_hedge=False,
            strike=int(strike),
            opt_type=opt_type,
        )
        res = await execution_engine.execute_order(req)
        ok = bool(res.get("success"))
        fill_price = float(ltp or 0.0)
        slices = res.get("slices") or []
        if ok and isinstance(slices, list) and slices:
            # Resolve actual broker average traded price (XTS OrderAverageTradedPrice) — never use ±15% mpo_price
            try:
                fill_info = await execution_engine.resolve_order_fills(
                    slices=slices,
                    fallback_ltp=float(ltp or 0.0),
                    is_paper=self.is_paper,
                    wait_seconds=2.0,
                )
                afp = fill_info.get("avg_fill_price")
                if afp and float(afp) > 0:
                    fill_price = float(afp)
            except Exception as e:
                print(f"[RS555] Fill price lookup failed for {symbol}, using LTP: {e}")
                fp = slices[0].get("avg_price") or slices[0].get("filled_price") or slices[0].get("fill_price")
                if fp and float(fp) > 0:
                    fill_price = float(fp)
        elif res.get("price") and float(res.get("price")) > 0:
            fill_price = float(res.get("price"))
        msg = str(res.get("message") or ("OK" if ok else "Order failed"))
        return ok, round(fill_price, 2), msg

    async def _sell_straddle(
        self,
        inst: str,
        strike: int,
        lots: int,
        action_type: str,
        spot: float,
        ema_50: float,
    ) -> Tuple[bool, str]:
        strike_key = str(int(strike))
        if strike_key in self.active_straddles:
            return False, f"Strike {strike} already active."

        ce_sym, pe_sym, ce_ltp, pe_ltp = self._lookup_strike_quotes(inst, strike)
        if not ce_sym or not pe_sym:
            return False, f"Missing option symbols for {inst} {strike}."
        if ce_ltp <= 0 or pe_ltp <= 0:
            return False, f"Invalid LTP for {inst} {strike} (CE={ce_ltp}, PE={pe_ltp})."

        tag = f"RS555_{action_type}"
        ce_ok, ce_fill, ce_msg = await self._place_leg(inst, strike, "CE", ce_sym, "SELL", lots, ce_ltp, tag)
        pe_ok, pe_fill, pe_msg = await self._place_leg(inst, strike, "PE", pe_sym, "SELL", lots, pe_ltp, tag)
        if not (ce_ok and pe_ok):
            # Roll back partially filled leg in LIVE/PAPER so we never leave an accidental single leg
            lot_size = self._get_lot_size(inst)
            if ce_ok and not pe_ok:
                await self._place_leg(inst, strike, "CE", ce_sym, "BUY", lots, ce_fill, "RS555_ROLLBACK")
                return False, f"PE failed ({pe_msg}); rolled back CE {strike}."
            if pe_ok and not ce_ok:
                await self._place_leg(inst, strike, "PE", pe_sym, "BUY", lots, pe_fill, "RS555_ROLLBACK")
                return False, f"CE failed ({ce_msg}); rolled back PE {strike}."
            return False, f"Both legs failed for {strike}: CE={ce_msg} | PE={pe_msg}"

        lot_size = self._get_lot_size(inst)
        qty = lots * lot_size
        self.active_straddles[strike_key] = {
            "instrument": inst,
            "strike": int(strike),
            "lots": int(lots),
            "qty": qty,
            "lot_size": lot_size,
            "ce_symbol": ce_sym,
            "pe_symbol": pe_sym,
            "ce_entry": ce_fill,
            "pe_entry": pe_fill,
            "entry_combined": round(ce_fill + pe_fill, 2),
            "entry_time": self._time_hms(),
            "entry_spot": round(spot, 2),
            "entry_reason": action_type,
        }
        self._record_trade_leg(inst, action_type, strike, "CE", ce_sym, "SELL", lots, qty, ce_fill, 0.0, spot, ema_50, tag)
        self._record_trade_leg(inst, action_type, strike, "PE", pe_sym, "SELL", lots, qty, pe_fill, 0.0, spot, ema_50, tag)
        return True, f"Sold {strike} straddle ({lots}L) @ CE {ce_fill} / PE {pe_fill}"

    async def _close_straddle_leg(
        self,
        straddle: Dict[str, Any],
        opt_type: str,
        action_type: str,
        spot: float,
        ema_50: float,
    ) -> Tuple[bool, float, float, str]:
        inst = straddle["instrument"]
        strike = int(straddle["strike"])
        lots = int(straddle["lots"])
        qty = int(straddle["qty"])
        sym = straddle["ce_symbol"] if opt_type == "CE" else straddle["pe_symbol"]
        entry_p = float(straddle["ce_entry"] if opt_type == "CE" else straddle["pe_entry"])
        ltp = self._get_live_option_ltp(sym, inst, strike, opt_type, entry_p)
        tag = f"RS555_{action_type}_EXIT"
        ok, fill, msg = await self._place_leg(inst, strike, opt_type, sym, "BUY", lots, ltp, tag)
        if not ok:
            return False, 0.0, 0.0, msg
        leg_pnl = round((entry_p - fill) * qty, 2)
        self.realized_pnl = round(self.realized_pnl + leg_pnl, 2)
        self._record_trade_leg(inst, action_type, strike, opt_type, sym, "BUY", lots, qty, fill, leg_pnl, spot, ema_50, tag)
        return True, fill, leg_pnl, "OK"

    async def _book_straddle(
        self,
        strike: int,
        action_type: str,
        spot: float,
        ema_50: float,
    ) -> Tuple[bool, float, str]:
        strike_key = str(int(strike))
        straddle = self.active_straddles.get(strike_key)
        if not straddle:
            return False, 0.0, f"Strike {strike} not open."

        ce_ok, ce_fill, ce_pnl, ce_msg = await self._close_straddle_leg(straddle, "CE", action_type, spot, ema_50)
        pe_ok, pe_fill, pe_pnl, pe_msg = await self._close_straddle_leg(straddle, "PE", action_type, spot, ema_50)
        if not (ce_ok and pe_ok):
            return False, round(ce_pnl + pe_pnl, 2), f"Partial exit on {strike}: CE={ce_msg} | PE={pe_msg}"

        total_pnl = round(ce_pnl + pe_pnl, 2)
        self.closed_straddles.append({
            **straddle,
            "exit_time": self._time_hms(),
            "ce_exit": ce_fill,
            "pe_exit": pe_fill,
            "exit_combined": round(ce_fill + pe_fill, 2),
            "exit_spot": round(spot, 2),
            "exit_reason": action_type,
            "booked_pnl": total_pnl,
        })
        self.active_straddles.pop(strike_key, None)
        return True, total_pnl, f"Booked {strike} straddle (P&L ₹{total_pnl:,.0f})"

    # ------------------------------------------------------------------
    # Trigger / Action Execution
    # ------------------------------------------------------------------
    def _notify(self, title: str, msg: str, kind: str = "RS555_INFO", details: Optional[Dict[str, Any]] = None):
        self.last_status_message = msg
        try:
            execution_engine.record_ui_order_event({
                "kind": kind,
                "strategy": "RS555",
                "title": title,
                "message": msg,
                "is_paper": self.is_paper,
            })
        except Exception:
            pass
        if details is not None:
            telegram_notifier.notify_trade_event(f"RS555 · {title}", details)

    def _queue_or_execute(self, action_payload: Dict[str, Any]):
        """Sets pending action in SEMI_AUTO mode (caller executes directly in FULL_AUTO)."""
        self.pending_action = action_payload
        self._save_state()
        self._notify(
            title=f"Action Ready: {action_payload['type']}",
            msg=action_payload["summary"],
            kind="RS555_PENDING",
            details={
                "Mode": "SEMI-AUTO (" + ("PAPER" if self.is_paper else "LIVE") + ")",
                "Index": action_payload["instrument"],
                "Action": action_payload["summary"],
                "Spot": action_payload["spot"],
                "1m 50 EMA": action_payload["ema_50"],
            },
        )

    async def _buy_opening_hedges(
        self,
        inst: str,
        atm: int,
        step: int,
        spot: float,
        ema_50: float,
    ) -> Tuple[bool, str]:
        """
        Automatically buys ±hedge_distance_pts (default 1500 pts) far OTM CE & PE hedges
        for margin relief BEFORE selling the opening straddle basket.
        Quantity = 4 * lots_per_straddle (covers all 4 active straddles after 09:20:00).
        Held untouched through all rolls and closed ONLY at EOD / Hard SL / Exit All.
        """
        if not self.auto_hedge_enabled:
            return True, "Auto-hedge disabled."
        if len(self.active_hedges) >= 2:
            return True, "Hedges already active."

        hedge_lots = self.lots_per_straddle * 4
        lot_size = self._get_lot_size(inst)
        qty = hedge_lots * lot_size
        ce_strike = self._round_to_step(atm + self.hedge_distance_pts, step)
        pe_strike = self._round_to_step(atm - self.hedge_distance_pts, step)
        results = []

        for opt_type, strike in (("CE", ce_strike), ("PE", pe_strike)):
            if opt_type in self.active_hedges:
                continue
            ce_sym, pe_sym, ce_ltp, pe_ltp = self._lookup_strike_quotes(inst, strike)
            sym = ce_sym if opt_type == "CE" else pe_sym
            ltp = ce_ltp if opt_type == "CE" else pe_ltp
            if not sym or ltp <= 0:
                return False, f"Missing quote/LTP for {inst} {strike} {opt_type} hedge (LTP={ltp})."
            tag = "RS555_HEDGE_BUY"
            ok, fill, msg = await self._place_leg(inst, strike, opt_type, sym, "BUY", hedge_lots, ltp, tag)
            if not ok:
                return False, f"Hedge BUY failed for {strike} {opt_type}: {msg}"
            self.active_hedges[opt_type] = {
                "instrument": inst,
                "strike": int(strike),
                "opt_type": opt_type,
                "lots": int(hedge_lots),
                "qty": int(qty),
                "lot_size": int(lot_size),
                "symbol": sym,
                "entry_price": fill,
                "entry_time": self._time_hms(),
                "entry_spot": round(spot, 2),
                "distance_pts": int(self.hedge_distance_pts),
                "reason": "EOD_MARGIN_HEDGE",
            }
            self._record_trade_leg(inst, "HEDGE_BUY", strike, opt_type, sym, "BUY", hedge_lots, qty, fill, 0.0, spot, ema_50, tag)
            results.append(f"{strike}{opt_type} @ {fill}")

        summary = f"Bought ±{self.hedge_distance_pts}pt EOD hedges ({hedge_lots}L each): " + ", ".join(results)
        self._notify("Auto Hedges Bought", summary, "RS555_HEDGE", {
            "Index": inst,
            "Hedges": ", ".join(results),
            "Lots": f"{hedge_lots}L each (Hold till EOD)",
            "Spot": round(spot, 2),
            "Mode": "PAPER" if self.is_paper else "LIVE",
        })
        self._save_state()
        return True, summary

    async def _close_hedges(self, action_type: str, spot: float, ema_50: float) -> Tuple[bool, float, str]:
        """Closes all active EOD margin hedges (SELL) — called only during square_off_all."""
        if not self.active_hedges:
            return True, 0.0, "No active hedges."
        total_pnl = 0.0
        errors = []
        closed_cnt = 0
        for opt_type in list(self.active_hedges.keys()):
            h = self.active_hedges[opt_type]
            inst = h["instrument"]
            strike = int(h["strike"])
            lots = int(h["lots"])
            qty = int(h["qty"])
            sym = h["symbol"]
            entry_p = float(h["entry_price"])
            ltp = self._get_live_option_ltp(sym, inst, strike, opt_type, entry_p)
            tag = f"RS555_{action_type}_HEDGE_EXIT"
            ok, fill, msg = await self._place_leg(inst, strike, opt_type, sym, "SELL", lots, ltp, tag)
            if not ok:
                errors.append(f"{strike}{opt_type}: {msg}")
                continue
            pnl_val = round((fill - entry_p) * qty, 2)
            self.realized_pnl = round(self.realized_pnl + pnl_val, 2)
            total_pnl = round(total_pnl + pnl_val, 2)
            self._record_trade_leg(inst, "HEDGE_EXIT", strike, opt_type, sym, "SELL", lots, qty, fill, pnl_val, spot, ema_50, tag)
            self.active_hedges.pop(opt_type, None)
            closed_cnt += 1
        return len(errors) == 0, total_pnl, f"Closed {closed_cnt} hedges (P&L ₹{total_pnl:,.0f})" + (f" | Errors: {'; '.join(errors)}" if errors else "")

    async def _execute_open_basket(self, inst: str, step: int, spot: float, ema_50: float, atm_override: Optional[int] = None) -> Dict[str, Any]:
        atm = int(atm_override) if atm_override else self._round_to_step(spot, step)
        strikes = [atm - step, atm, atm + step]
        lots = self.lots_per_straddle

        # Always buy ±hedge_distance_pts far hedges FIRST (no prompt) for immediate margin relief
        if self.auto_hedge_enabled and len(self.active_hedges) < 2:
            h_ok, h_msg = await self._buy_opening_hedges(inst, atm, step, spot, ema_50)
            if not h_ok:
                self._notify("Hedge Buy Failed (Safe Abort)", f"{h_msg}. Short straddles NOT sold.", "RS555_ERROR")
                return {"success": False, "message": f"Auto-hedge failed: {h_msg}. Aborted naked straddle entry.", "results": []}

        results = []
        ok_all = True
        for stk in strikes:
            ok, msg = await self._sell_straddle(inst, stk, lots, "ENTRY", spot, ema_50)
            results.append({"strike": stk, "ok": ok, "message": msg})
            if not ok:
                ok_all = False

        if self.active_straddles:
            self.entry_done = True
            self.initial_atm = atm
            self.anchor_spot = self._basket_center()
            self.state = "OPENING_BASKET_ACTIVE"
            self.pending_action = None
            summary = f"RS555 09:15:20 Entry: Sold {strikes} ({lots}L each = {len(self.active_straddles) * lots}L)"
            self._notify("Opening Basket Executed", summary, "RS555_ENTRY", {
                "Index": inst,
                "Strikes": str(strikes),
                "Lots": f"{lots}L × {len(self.active_straddles)}",
                "Spot": round(spot, 2),
                "Mode": "PAPER" if self.is_paper else "LIVE",
            })
            self._save_state()
            return {"success": ok_all, "message": summary, "results": results}
        return {"success": False, "message": "Opening basket failed: " + "; ".join(r["message"] for r in results), "results": results}

    async def _execute_bias_add(self, inst: str, step: int, direction: str, spot: float, ema_50: float, strike_override: Optional[int] = None) -> Dict[str, Any]:
        base_atm = self.initial_atm or self._round_to_step(spot, step)
        new_strike = int(strike_override) if strike_override else (base_atm + 2 * step if direction == "BULLISH" else base_atm - 2 * step)
        lots = self.lots_per_straddle
        ok, msg = await self._sell_straddle(inst, new_strike, lots, f"BIAS_{direction}", spot, ema_50)
        if not ok:
            return {"success": False, "message": msg}
        self.bias_add_done = True
        self.bias_mode = direction
        self.state = "ACTIVE_BULLISH" if direction == "BULLISH" else "ACTIVE_BEARISH"
        self.anchor_spot = self._basket_center()
        self.pending_action = None
        summary = f"RS555 09:20 Bias ({direction}): Added {new_strike} ({lots}L). Active: 20L ({sorted(int(k) for k in self.active_straddles.keys())})."
        self.roll_history.append({
            "time": self._time_hms(),
            "type": f"BIAS_{direction}",
            "added_strike": new_strike,
            "booked_strike": None,
            "booked_pnl": 0.0,
            "spot": round(spot, 2),
            "ema_50": round(ema_50, 2),
            "anchor_after": self.anchor_spot,
            "status": "EXECUTED",
            "mode": "PAPER" if self.is_paper else "LIVE",
        })
        self._notify(f"09:20 Bias Add ({direction})", summary, "RS555_BIAS", {
            "Index": inst,
            "Added": str(new_strike),
            "Spot": round(spot, 2),
            "1m 50 EMA": round(ema_50, 2),
            "Mode": "PAPER" if self.is_paper else "LIVE",
        })
        self._save_state()
        return {"success": True, "message": summary}

    async def _execute_roll(
        self,
        inst: str,
        step: int,
        direction: str,  # "UP" | "DOWN"
        spot: float,
        ema_50: float,
        reason: str = "RULE_ROLL",
        add_strike_override: Optional[int] = None,
        book_strike_override: Optional[int] = None,
    ) -> Dict[str, Any]:
        if not self.active_straddles:
            return {"success": False, "message": "No active straddles to roll."}

        sorted_strikes = sorted(int(k) for k in self.active_straddles.keys())
        if direction == "UP":
            add_strike = int(add_strike_override) if add_strike_override else sorted_strikes[-1] + step
            book_strike = int(book_strike_override) if book_strike_override else sorted_strikes[0]
            new_bias = "BULLISH"
        else:
            add_strike = int(add_strike_override) if add_strike_override else sorted_strikes[0] - step
            book_strike = int(book_strike_override) if book_strike_override else sorted_strikes[-1]
            new_bias = "BEARISH"

        lots = self.lots_per_straddle
        booked_pnl = 0.0

        if self.roll_sequence == "BOOK_ITM_FIRST":
            old = self.active_straddles.get(str(book_strike))
            if not old:
                return {"success": False, "message": f"Lagging strike {book_strike} not found."}
            itm_leg = "CE" if direction == "UP" else "PE"
            otm_leg = "PE" if direction == "UP" else "CE"
            ok_itm, itm_fill, itm_pnl, msg_itm = await self._close_straddle_leg(old, itm_leg, f"ROLL_{direction}_ITM", spot, ema_50)
            if not ok_itm:
                return {"success": False, "message": f"Failed to close {book_strike} {itm_leg}: {msg_itm}"}
            ok_add, msg_add = await self._sell_straddle(inst, add_strike, lots, f"ROLL_{direction}", spot, ema_50)
            if not ok_add:
                return {"success": False, "message": f"Closed {book_strike} {itm_leg} but new {add_strike} failed: {msg_add}"}
            ok_otm, otm_fill, otm_pnl, msg_otm = await self._close_straddle_leg(old, otm_leg, f"ROLL_{direction}_OTM", spot, ema_50)
            booked_pnl = round(itm_pnl + otm_pnl, 2)
            if ok_otm:
                self.closed_straddles.append({
                    **old,
                    "exit_time": self._time_hms(),
                    "ce_exit": itm_fill if itm_leg == "CE" else otm_fill,
                    "pe_exit": otm_fill if itm_leg == "CE" else itm_fill,
                    "exit_combined": round(itm_fill + otm_fill, 2),
                    "exit_spot": round(spot, 2),
                    "exit_reason": f"ROLL_{direction}",
                    "booked_pnl": booked_pnl,
                })
                self.active_straddles.pop(str(book_strike), None)
        else:
            # Default: ADD_FIRST (Sell new straddle -> Book old straddle; peak 25 lots momentarily)
            ok_add, msg_add = await self._sell_straddle(inst, add_strike, lots, f"ROLL_{direction}", spot, ema_50)
            if not ok_add:
                self._notify("Roll Failed (Safe Abort)", f"Could not add {add_strike}: {msg_add}. Kept {book_strike} open.", "RS555_ERROR")
                return {"success": False, "message": f"Add {add_strike} failed: {msg_add}"}
            ok_book, booked_pnl, msg_book = await self._book_straddle(book_strike, f"ROLL_{direction}_BOOK", spot, ema_50)
            if not ok_book:
                self._notify("Partial Roll Warning", f"Added {add_strike}, but booking {book_strike} failed: {msg_book}", "RS555_ERROR")

        self.rolls_today += 1
        self.last_roll_ts = time.time()
        self.bias_mode = new_bias
        self.state = "ACTIVE_BULLISH" if new_bias == "BULLISH" else "ACTIVE_BEARISH"
        self.anchor_spot = self._basket_center()
        self.pending_action = None

        self.roll_history.append({
            "time": self._time_hms(),
            "type": f"ROLL_{direction}" if reason == "RULE_ROLL" else f"MANUAL_ROLL_{direction}",
            "added_strike": add_strike,
            "booked_strike": book_strike,
            "booked_pnl": booked_pnl,
            "spot": round(spot, 2),
            "ema_50": round(ema_50, 2),
            "anchor_after": self.anchor_spot,
            "status": "EXECUTED",
            "mode": "PAPER" if self.is_paper else "LIVE",
        })
        summary = f"RS555 Roll {direction}: +{add_strike} / -{book_strike} (Booked ₹{booked_pnl:,.0f}) | New Anchor: {self.anchor_spot:.0f}"
        self._notify(f"Roll {direction} Executed", summary, "RS555_ROLL", {
            "Index": inst,
            "Added": str(add_strike),
            "Booked": f"{book_strike} (₹{booked_pnl:,.0f})",
            "Anchor": f"{self.anchor_spot:.0f}",
            "Spot": round(spot, 2),
            "1m 50 EMA": round(ema_50, 2),
            "Rolls": f"{self.rolls_today}/{self.max_rolls_per_day or '∞'}",
        })
        self._save_state()
        return {"success": True, "message": summary, "booked_pnl": booked_pnl}

    async def square_off_all(self, reason: str = "MANUAL_SQUARE_OFF", mark_eod: bool = False) -> Dict[str, Any]:
        async with self._action_lock:
            sched = self.get_active_schedule()
            inst = sched["instrument"]
            spot = self.last_spot_by_inst.get(inst, 0.0) or float(option_chain_engine.spot_prices.get(inst, 0.0) or 0.0)
            ema_50 = self.ema_50_by_inst.get(inst, 0.0)
            keys = list(self.active_straddles.keys())
            total_booked = 0.0
            errors = []
            for k in keys:
                ok, pnl_val, msg = await self._book_straddle(int(k), reason, spot, ema_50)
                total_booked = round(total_booked + pnl_val, 2)
                if not ok:
                    errors.append(msg)

            # Close EOD hedges AFTER short straddles are squared off (preserves margin during exit)
            hedge_booked = 0.0
            hedge_msg = ""
            if self.active_hedges:
                h_ok, hedge_booked, hedge_msg = await self._close_hedges(reason, spot, ema_50)
                total_booked = round(total_booked + hedge_booked, 2)
                if not h_ok:
                    errors.append(hedge_msg)

            self.pending_action = None
            if mark_eod:
                self.eod_done = True
                self.is_active = False
                self.state = "EOD_SQUARED_OFF"
            else:
                self.is_active = False
                self.state = "IDLE"
            summary = f"RS555 Squared Off ({reason}): Closed {len(keys)} straddles" + (f" + {hedge_msg}" if hedge_msg else "") + f" | Exit P&L ₹{total_booked:,.0f}"
            self._notify("Squared Off All", summary, "RS555_EXIT", {
                "Reason": reason,
                "Straddles Closed": str(len(keys)),
                "Day Net P&L": f"₹{self.realized_pnl - self.total_expenses:,.0f}",
            })
            self._save_state()
            return {"success": len(errors) == 0, "message": summary, "errors": errors}

    async def book_single_strike(self, strike: int) -> Dict[str, Any]:
        async with self._action_lock:
            sched = self.get_active_schedule()
            inst = sched["instrument"]
            spot = self.last_spot_by_inst.get(inst, 0.0) or float(option_chain_engine.spot_prices.get(inst, 0.0) or 0.0)
            ema_50 = self.ema_50_by_inst.get(inst, 0.0)
            ok, pnl_val, msg = await self._book_straddle(int(strike), "MANUAL_BOOK", spot, ema_50)
            if ok:
                self.anchor_spot = self._basket_center() if self.active_straddles else 0.0
                self.roll_history.append({
                    "time": self._time_hms(),
                    "type": "MANUAL_BOOK",
                    "added_strike": None,
                    "booked_strike": int(strike),
                    "booked_pnl": pnl_val,
                    "spot": round(spot, 2),
                    "ema_50": round(ema_50, 2),
                    "anchor_after": self.anchor_spot,
                    "status": "EXECUTED",
                    "mode": "PAPER" if self.is_paper else "LIVE",
                })
                self._notify("Strike Booked", msg, "RS555_BOOK")
                self._save_state()
            return {"success": ok, "message": msg, "booked_pnl": pnl_val}

    # ------------------------------------------------------------------
    # Tick & 1-Min Candle Close Evaluation Loop
    # ------------------------------------------------------------------
    async def on_spot_tick(self, inst: str, spot: float):
        if not spot or spot <= 0:
            return
        self._maybe_rollover_day()
        closed_bar = self._update_forming_candle(inst, spot)

        sched = self.get_active_schedule()
        if inst != sched["instrument"]:
            return
        if not self.is_active:
            return

        now_hms = self._time_hms()

        # 1. Mandatory EOD Exit (always runs automatically for safety, covers straddles & hedges)
        if not self.eod_done and (self.active_straddles or self.active_hedges) and now_hms >= self.eod_exit_time:
            await self.square_off_all(reason="EOD_1515", mark_eod=True)
            return

        # 2. Hard SL / Kill-Switch MTM Stop-Loss (runs automatically when ON)
        if self.kill_switch_enabled and self.kill_switch_sl_mtm is not None and (self.active_straddles or self.active_hedges):
            pnl = self._compute_pnl()
            if pnl["net_after_expenses"] <= float(self.kill_switch_sl_mtm):
                await self.square_off_all(reason="KILL_SWITCH_SL", mark_eod=True)
                return

        if not sched["is_scheduled_day"] and self.instrument_override == "AUTO":
            return

        # Skip any new entries/rolls if already past EOD cutoff
        if now_hms >= self.eod_exit_time or self.eod_done:
            return

        step = sched["step"]
        ema_50 = self.ema_50_by_inst.get(inst, 0.0)

        # 3. 09:15:20 Opening Basket (3 straddles = 15 lots)
        if not self.entry_done and now_hms >= self.entry_time:
            async with self._action_lock:
                if self.entry_done or self.pending_action:
                    return
                atm = self._round_to_step(spot, step)
                strikes = [atm - step, atm, atm + step]
                if self.auto_mode == "FULL_AUTO":
                    await self._execute_open_basket(inst, step, spot, ema_50, atm_override=atm)
                else:
                    self._queue_or_execute({
                        "id": f"OPEN-{int(time.time())}",
                        "type": "OPEN_BASKET",
                        "instrument": inst,
                        "step": step,
                        "atm": atm,
                        "strikes": strikes,
                        "lots": self.lots_per_straddle,
                        "spot": round(spot, 2),
                        "ema_50": round(ema_50, 2),
                        "time": now_hms,
                        "summary": (
                            (f"Auto-buy ±{self.hedge_distance_pts}pt hedges ({self.lots_per_straddle * 4}L CE+PE) → " if self.auto_hedge_enabled else "")
                            + f"Sell opening basket {strikes} ({self.lots_per_straddle}L each = {3 * self.lots_per_straddle}L)"
                        ),
                    })
            return

        # 4. 09:20:00 Bias Add (4th straddle -> 20 lots)
        if self.entry_done and not self.bias_add_done and now_hms >= self.bias_time:
            if ema_50 <= 0:
                self.last_status_message = "Waiting for 1m 50 EMA to sync before 09:20 bias add."
                return
            async with self._action_lock:
                if self.bias_add_done or self.pending_action:
                    return
                ref_price = spot
                # Use latest closed 1m candle close if available & from today
                closed_list = self.closed_candles_by_inst.get(inst, [])
                if closed_list and closed_list[-1].get("date") == self._today_str():
                    ref_price = float(closed_list[-1]["close"])
                direction = "BULLISH" if ref_price >= ema_50 else "BEARISH"
                base_atm = self.initial_atm or self._round_to_step(spot, step)
                new_strike = base_atm + 2 * step if direction == "BULLISH" else base_atm - 2 * step
                if self.auto_mode == "FULL_AUTO":
                    await self._execute_bias_add(inst, step, direction, ref_price, ema_50, strike_override=new_strike)
                else:
                    self._queue_or_execute({
                        "id": f"BIAS-{int(time.time())}",
                        "type": "BIAS_ADD",
                        "instrument": inst,
                        "step": step,
                        "direction": direction,
                        "add_strike": new_strike,
                        "lots": self.lots_per_straddle,
                        "spot": round(ref_price, 2),
                        "ema_50": round(ema_50, 2),
                        "time": now_hms,
                        "summary": f"{direction} Bias (Spot {ref_price:.1f} vs EMA {ema_50:.1f}) → Sell {new_strike} straddle ({self.lots_per_straddle}L)",
                    })
            return

        # 5. Option 3 Rolling Evaluation — strictly on 1-min CANDLE CLOSE
        if closed_bar is not None and self.entry_done and self.bias_add_done and len(self.active_straddles) > 0:
            await self._evaluate_candle_close(inst, step, closed_bar)

    async def _evaluate_candle_close(self, inst: str, step: int, bar: Dict[str, Any]):
        bar_ts = int(bar.get("ts", 0))
        if bar_ts <= self.last_evaluated_candle_ts or bar_ts == self.last_skipped_candle_ts:
            return
        self.last_evaluated_candle_ts = bar_ts

        ema_50 = float(bar.get("ema_50") or self.ema_50_by_inst.get(inst, 0.0))
        close_p = float(bar.get("close", 0.0))
        if ema_50 <= 0 or close_p <= 0:
            return

        # Track live EMA bias status for UI display even when no roll triggers
        if close_p > ema_50 + self.ema_buffer_pts:
            self.bias_mode = "BULLISH"
            self.state = "ACTIVE_BULLISH"
        elif close_p < ema_50 - self.ema_buffer_pts:
            self.bias_mode = "BEARISH"
            self.state = "ACTIVE_BEARISH"

        if self.pending_action:
            return
        if self.max_rolls_per_day > 0 and self.rolls_today >= self.max_rolls_per_day:
            self.last_status_message = f"Max rolls ({self.max_rolls_per_day}) reached for today. Holding basket."
            self._save_state()
            return
        if self.cooldown_seconds > 0 and (time.time() - self.last_roll_ts) < self.cooldown_seconds:
            return

        # Option 3: BOTH conditions must be true (anchor = true basket midpoint)
        anchor = self._basket_center()
        self.anchor_spot = anchor
        roll_dir: Optional[str] = None
        if close_p > (ema_50 + self.ema_buffer_pts) and close_p >= (anchor + step):
            roll_dir = "UP"
        elif close_p < (ema_50 - self.ema_buffer_pts) and close_p <= (anchor - step):
            roll_dir = "DOWN"

        if not roll_dir:
            self._save_state()
            return

        sorted_strikes = sorted(int(k) for k in self.active_straddles.keys())
        if roll_dir == "UP":
            add_strike = sorted_strikes[-1] + step
            book_strike = sorted_strikes[0]
        else:
            add_strike = sorted_strikes[0] - step
            book_strike = sorted_strikes[-1]

        async with self._action_lock:
            if self.pending_action:
                return
            if self.auto_mode == "FULL_AUTO":
                await self._execute_roll(inst, step, roll_dir, close_p, ema_50, reason="RULE_ROLL",
                                         add_strike_override=add_strike, book_strike_override=book_strike)
            else:
                self._queue_or_execute({
                    "id": f"ROLL-{roll_dir}-{bar_ts}",
                    "type": f"ROLL_{roll_dir}",
                    "candle_ts": bar_ts,
                    "instrument": inst,
                    "step": step,
                    "direction": roll_dir,
                    "add_strike": add_strike,
                    "book_strike": book_strike,
                    "lots": self.lots_per_straddle,
                    "spot": round(close_p, 2),
                    "ema_50": round(ema_50, 2),
                    "anchor_before": self.anchor_spot,
                    "anchor_after": round(self.anchor_spot + step if roll_dir == "UP" else self.anchor_spot - step, 2),
                    "time": self._time_hms(),
                    "summary": f"Roll {roll_dir}: Sell {add_strike} ({self.lots_per_straddle}L), Book {book_strike} ({self.lots_per_straddle}L) | Close {close_p:.1f} vs EMA {ema_50:.1f}",
                })

    # ------------------------------------------------------------------
    # Control Actions (called from REST API)
    # ------------------------------------------------------------------
    def start(self, config_updates: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        if config_updates:
            self.update_config(config_updates)
        self._maybe_rollover_day()
        self.is_active = True
        self.eod_done = False if not self.active_straddles else self.eod_done
        if not self.entry_done:
            self.state = "WAITING_ENTRY"
            self.last_status_message = f"RS555 Armed ({self.auto_mode} · {'PAPER' if self.is_paper else 'LIVE'}). Waiting for {self.entry_time}."
        elif not self.bias_add_done:
            self.state = "OPENING_BASKET_ACTIVE"
            self.last_status_message = f"Opening basket open. Waiting for {self.bias_time} 50 EMA bias add."
        else:
            self.state = "ACTIVE_BULLISH" if self.bias_mode == "BULLISH" else "ACTIVE_BEARISH"
            self.last_status_message = f"RS555 Active ({self.bias_mode or 'NEUTRAL'})."
        self._save_state()
        return {"success": True, "message": self.last_status_message, "status": self.get_status()}

    def stop(self) -> Dict[str, Any]:
        self.is_active = False
        if not self.active_straddles:
            self.state = "IDLE"
        self.last_status_message = "RS555 Paused (open positions untouched)."
        self._save_state()
        return {"success": True, "message": self.last_status_message, "status": self.get_status()}

    def update_config(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        if "auto_mode" in payload and payload["auto_mode"] in ("SEMI_AUTO", "FULL_AUTO"):
            self.auto_mode = payload["auto_mode"]
        if "is_paper" in payload:
            # Guard: don't allow flipping PAPER <-> LIVE while positions are open
            req_paper = bool(payload["is_paper"])
            if req_paper != self.is_paper and self.active_straddles:
                return {"success": False, "message": "Close open RS555 positions before switching PAPER / LIVE mode.", "status": self.get_status()}
            self.is_paper = req_paper
        if "instrument_override" in payload and payload["instrument_override"] in ("AUTO", "NIFTY", "SENSEX"):
            if payload["instrument_override"] != self.instrument_override and self.active_straddles:
                return {"success": False, "message": "Close open positions before changing index override.", "status": self.get_status()}
            self.instrument_override = payload["instrument_override"]
        if "lots_per_straddle" in payload:
            req_lots = max(1, min(100, int(payload["lots_per_straddle"])))
            if req_lots != self.lots_per_straddle and self.active_straddles:
                return {"success": False, "message": "Close open RS555 positions before changing lots per straddle.", "status": self.get_status()}
            self.lots_per_straddle = req_lots
        if "ema_buffer_pts" in payload:
            self.ema_buffer_pts = max(0.0, float(payload["ema_buffer_pts"]))
        if "entry_time" in payload and payload["entry_time"]:
            self.entry_time = str(payload["entry_time"])
        if "bias_time" in payload and payload["bias_time"]:
            self.bias_time = str(payload["bias_time"])
        if "eod_exit_time" in payload and payload["eod_exit_time"]:
            self.eod_exit_time = str(payload["eod_exit_time"])
        if "max_rolls_per_day" in payload:
            self.max_rolls_per_day = max(0, int(payload["max_rolls_per_day"]))
        if "cooldown_seconds" in payload:
            self.cooldown_seconds = max(0, int(payload["cooldown_seconds"]))
        if "roll_sequence" in payload and payload["roll_sequence"] in ("ADD_FIRST", "BOOK_ITM_FIRST"):
            self.roll_sequence = payload["roll_sequence"]
        if "kill_switch_enabled" in payload:
            self.kill_switch_enabled = bool(payload["kill_switch_enabled"])
        if "kill_switch_sl_mtm" in payload:
            val = payload["kill_switch_sl_mtm"]
            self.kill_switch_sl_mtm = None if (val is None or val == "" or float(val) == 0) else -abs(float(val))
        if "auto_hedge_enabled" in payload:
            self.auto_hedge_enabled = bool(payload["auto_hedge_enabled"])
        if "hedge_distance_pts" in payload:
            self.hedge_distance_pts = max(100, int(payload["hedge_distance_pts"]))
        if "expense_rate_pct" in payload:
            self.expense_rate_pct = max(0.0, float(payload["expense_rate_pct"]))
        self._save_state()
        return {"success": True, "message": "RS555 config updated.", "status": self.get_status()}

    async def approve_pending_action(self) -> Dict[str, Any]:
        async with self._action_lock:
            pa = self.pending_action
            if not pa:
                return {"success": False, "message": "No pending action to approve."}
            inst = pa["instrument"]
            step = int(pa["step"])
            spot = float(self.last_spot_by_inst.get(inst, 0.0) or pa.get("spot", 0.0))
            ema_50 = float(self.ema_50_by_inst.get(inst, 0.0) or pa.get("ema_50", 0.0))
            pa_type = pa["type"]
            if pa_type == "OPEN_BASKET":
                return await self._execute_open_basket(inst, step, spot, ema_50, atm_override=pa.get("atm"))
            if pa_type == "BIAS_ADD":
                return await self._execute_bias_add(inst, step, pa["direction"], spot, ema_50, strike_override=pa.get("add_strike"))
            if pa_type in ("ROLL_UP", "ROLL_DOWN"):
                return await self._execute_roll(
                    inst, step, pa["direction"], spot, ema_50, reason="RULE_ROLL",
                    add_strike_override=pa.get("add_strike"),
                    book_strike_override=pa.get("book_strike"),
                )
            return {"success": False, "message": f"Unknown pending action type: {pa_type}"}

    def skip_pending_action(self) -> Dict[str, Any]:
        pa = self.pending_action
        if not pa:
            return {"success": False, "message": "No pending action to skip."}
        if pa.get("candle_ts"):
            self.last_skipped_candle_ts = int(pa["candle_ts"])
        self.roll_history.append({
            "time": self._time_hms(),
            "type": f"{pa['type']}_SKIPPED",
            "added_strike": pa.get("add_strike"),
            "booked_strike": pa.get("book_strike"),
            "booked_pnl": 0.0,
            "spot": pa.get("spot", 0.0),
            "ema_50": pa.get("ema_50", 0.0),
            "anchor_after": self.anchor_spot,
            "status": "SKIPPED",
            "mode": "PAPER" if self.is_paper else "LIVE",
        })
        self.pending_action = None
        self.last_status_message = f"Skipped {pa['type']}."
        self._save_state()
        return {"success": True, "message": self.last_status_message, "status": self.get_status()}

    async def manual_roll(self, direction: str) -> Dict[str, Any]:
        direction = direction.upper()
        if direction not in ("UP", "DOWN"):
            return {"success": False, "message": "Direction must be UP or DOWN."}
        async with self._action_lock:
            sched = self.get_active_schedule()
            inst = sched["instrument"]
            step = sched["step"]
            spot = self.last_spot_by_inst.get(inst, 0.0) or float(option_chain_engine.spot_prices.get(inst, 0.0) or 0.0)
            ema_50 = self.ema_50_by_inst.get(inst, 0.0)
            return await self._execute_roll(inst, step, direction, spot, ema_50, reason="MANUAL_ROLL")

    def reset_day(self) -> Dict[str, Any]:
        if self.active_straddles or self.active_hedges:
            return {"success": False, "message": "Square off open straddles and hedges before resetting the day."}
        self._archive_current_session()
        self._reset_day_fields(self._today_str())
        self._save_state()
        return {"success": True, "message": "RS555 reset for today.", "status": self.get_status()}

    # ------------------------------------------------------------------
    # Status / P&L Computation for Dashboard
    # ------------------------------------------------------------------
    def _compute_pnl(self) -> Dict[str, Any]:
        unrealized = 0.0
        for s in self.active_straddles.values():
            inst = s["instrument"]
            stk = int(s["strike"])
            qty = int(s["qty"])
            ce_ltp = self._get_live_option_ltp(s["ce_symbol"], inst, stk, "CE", s["ce_entry"])
            pe_ltp = self._get_live_option_ltp(s["pe_symbol"], inst, stk, "PE", s["pe_entry"])
            unrealized += (float(s["ce_entry"]) - ce_ltp) * qty + (float(s["pe_entry"]) - pe_ltp) * qty
        for h in self.active_hedges.values():
            ltp = self._get_live_option_ltp(h["symbol"], h["instrument"], int(h["strike"]), h["opt_type"], h["entry_price"])
            unrealized += (ltp - float(h["entry_price"])) * int(h["qty"])
        unrealized = round(unrealized, 2)
        gross_day = round(self.realized_pnl + unrealized, 2)
        net_after_exp = round(gross_day - self.total_expenses, 2)
        return {
            "realized_pnl": round(self.realized_pnl, 2),
            "unrealized_pnl": unrealized,
            "gross_day_pnl": gross_day,
            "total_expenses": round(self.total_expenses, 2),
            "net_after_expenses": net_after_exp,
            "total_turnover": round(self.total_turnover, 2),
        }

    def get_status(self) -> Dict[str, Any]:
        sched = self.get_active_schedule()
        inst = sched["instrument"]
        step = sched["step"]
        spot = self.last_spot_by_inst.get(inst, 0.0) or float(option_chain_engine.spot_prices.get(inst, 0.0) or 0.0)
        ema_50 = self.ema_50_by_inst.get(inst, 0.0)
        closed_list = self.closed_candles_by_inst.get(inst, [])
        last_closed = closed_list[-1] if closed_list else None
        ref_close = float(last_closed["close"]) if last_closed else spot
        ema_dist = round(ref_close - ema_50, 2) if (ema_50 > 0 and ref_close > 0) else 0.0
        ema_relation = "ABOVE" if ema_dist > self.ema_buffer_pts else ("BELOW" if ema_dist < -self.ema_buffer_pts else "FLAT")

        # Build live straddle rows sorted by strike
        rows = []
        sorted_strikes = sorted(int(k) for k in self.active_straddles.keys())
        next_book_strike = None
        if len(sorted_strikes) >= 4:
            if ema_relation == "ABOVE":
                next_book_strike = sorted_strikes[0]
            elif ema_relation == "BELOW":
                next_book_strike = sorted_strikes[-1]

        total_open_lots = 0
        for stk in sorted_strikes:
            s = self.active_straddles[str(stk)]
            qty = int(s["qty"])
            total_open_lots += int(s["lots"])
            ce_ltp = self._get_live_option_ltp(s["ce_symbol"], inst, stk, "CE", s["ce_entry"])
            pe_ltp = self._get_live_option_ltp(s["pe_symbol"], inst, stk, "PE", s["pe_entry"])
            ce_pnl = round((float(s["ce_entry"]) - ce_ltp) * qty, 2)
            pe_pnl = round((float(s["pe_entry"]) - pe_ltp) * qty, 2)
            rows.append({
                **s,
                "ce_ltp": ce_ltp,
                "pe_ltp": pe_ltp,
                "current_combined": round(ce_ltp + pe_ltp, 2),
                "ce_pnl": ce_pnl,
                "pe_pnl": pe_pnl,
                "total_pnl": round(ce_pnl + pe_pnl, 2),
                "distance_from_spot": round(stk - spot, 1) if spot > 0 else 0,
                "is_next_to_book": stk == next_book_strike,
            })

        active_anchor = self._basket_center() if self.active_straddles else self.anchor_spot
        next_up_trigger = round(active_anchor + step, 2) if active_anchor > 0 else 0.0
        next_down_trigger = round(active_anchor - step, 2) if active_anchor > 0 else 0.0
        next_up_add = (sorted_strikes[-1] + step) if sorted_strikes else 0
        next_up_book = sorted_strikes[0] if sorted_strikes else 0
        next_down_add = (sorted_strikes[0] - step) if sorted_strikes else 0
        next_down_book = sorted_strikes[-1] if sorted_strikes else 0

        hedge_rows = []
        total_hedge_lots = 0
        for opt_type in ("CE", "PE"):
            h = self.active_hedges.get(opt_type)
            if not h:
                continue
            ltp = self._get_live_option_ltp(h["symbol"], h["instrument"], int(h["strike"]), opt_type, h["entry_price"])
            pnl_val = round((ltp - float(h["entry_price"])) * int(h["qty"]), 2)
            total_hedge_lots += int(h["lots"])
            hedge_rows.append({**h, "ltp": ltp, "pnl": pnl_val})

        spot_age = round(time.time() - self.last_spot_ts_by_inst.get(inst, 0.0), 1) if self.last_spot_ts_by_inst.get(inst, 0.0) > 0 else None

        return {
            "name": "RS555",
            "session_date": self.session_date,
            "is_active": self.is_active,
            "state": self.state,
            "bias_mode": self.bias_mode,
            "entry_done": self.entry_done,
            "bias_add_done": self.bias_add_done,
            "eod_done": self.eod_done,
            "initial_atm": self.initial_atm,
            "anchor_spot": active_anchor,
            "rolls_today": self.rolls_today,
            "open_lots": total_open_lots,
            "hedge_lots": total_hedge_lots,
            "last_status_message": self.last_status_message,
            "schedule": sched,
            "config": {
                "auto_mode": self.auto_mode,
                "is_paper": self.is_paper,
                "instrument_override": self.instrument_override,
                "lots_per_straddle": self.lots_per_straddle,
                "ema_period": self.ema_period,
                "ema_timeframe_minutes": self.ema_timeframe_minutes,
                "ema_buffer_pts": self.ema_buffer_pts,
                "entry_time": self.entry_time,
                "bias_time": self.bias_time,
                "eod_exit_time": self.eod_exit_time,
                "max_rolls_per_day": self.max_rolls_per_day,
                "cooldown_seconds": self.cooldown_seconds,
                "roll_sequence": self.roll_sequence,
                "kill_switch_enabled": self.kill_switch_enabled,
                "kill_switch_sl_mtm": self.kill_switch_sl_mtm,
                "auto_hedge_enabled": self.auto_hedge_enabled,
                "hedge_distance_pts": self.hedge_distance_pts,
                "expense_rate_pct": self.expense_rate_pct,
            },
            "market": {
                "spot": round(spot, 2),
                "spot_age_sec": spot_age,
                "ema_50": ema_50,
                "ema_source": self.ema_source_by_inst.get(inst, "NONE"),
                "ema_dist": ema_dist,
                "ema_relation": ema_relation,
                "last_closed_candle": last_closed,
                "forming_candle": self.forming_candle_by_inst.get(inst),
                "candle_count": len(closed_list),
            },
            "triggers": {
                "next_up_level": next_up_trigger,
                "next_up_add": next_up_add,
                "next_up_book": next_up_book,
                "up_allowed": ema_relation == "ABOVE",
                "next_down_level": next_down_trigger,
                "next_down_add": next_down_add,
                "next_down_book": next_down_book,
                "down_allowed": ema_relation == "BELOW",
            },
            "pending_action": self.pending_action,
            "active_straddles": rows,
            "active_hedges": hedge_rows,
            "pnl": self._compute_pnl(),
            "roll_history": list(reversed(self.roll_history[-50:])),
            "closed_straddles": list(reversed(self.closed_straddles[-50:])),
            "trade_logs": list(reversed(self.trade_logs[-100:])),
            "session_history": list(reversed(self.session_history[-30:])),
            "recent_candles": closed_list[-20:],
        }


rs555_engine = RS555Engine()
