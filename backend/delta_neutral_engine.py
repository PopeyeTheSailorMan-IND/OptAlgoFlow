import asyncio
import csv
import io
import json
import math
import time
from datetime import datetime, date, timezone, timedelta
from typing import Dict, List, Optional, Any, Tuple

from config import settings, BASE_DIR
from models import OrderRequest
from instrument_master import instrument_master
from execution_engine import execution_engine
from option_chain_engine import option_chain_engine
from xts_client import xts_client

IST = timezone(timedelta(hours=5, minutes=30))

# Official NSE/BSE Weekday Trading Holidays for 2026 (YYYY-MM-DD)
DEFAULT_NSE_HOLIDAYS: List[str] = [
    "2026-01-26",  # Republic Day (Mon)
    "2026-03-03",  # Holi (Tue)
    "2026-03-26",  # Shri Ram Navami (Thu)
    "2026-03-31",  # Shri Mahavir Jayanti (Tue)
    "2026-04-03",  # Good Friday (Fri)
    "2026-04-14",  # Dr. Baba Saheb Ambedkar Jayanti (Tue)
    "2026-05-01",  # Maharashtra Day (Fri)
    "2026-05-28",  # Bakri Id (Thu)
    "2026-06-26",  # Muharram (Fri)
    "2026-09-14",  # Ganesh Chaturthi (Mon)
    "2026-10-02",  # Mahatma Gandhi Jayanti (Fri)
    "2026-10-20",  # Dussehra (Tue)
    "2026-11-10",  # Diwali-Balipratipada (Tue)
    "2026-11-24",  # Prakash Gurpurb Sri Guru Nanak Dev (Tue)
    "2026-12-25",  # Christmas (Fri)
]

# Plain-Vanilla Weekday Rules (Legacy combined mode: Mon/Tue/Fri NIFTY, Wed/Thu SENSEX)
WEEKDAY_RULES: Dict[int, Dict[str, Any]] = {
    0: {"day": "Monday", "instrument": "NIFTY", "min_p": 15.0, "max_p": 18.0, "hedge_offset": 600, "step": 50},
    1: {"day": "Tuesday", "instrument": "NIFTY", "min_p": 10.0, "max_p": 12.0, "hedge_offset": 600, "step": 50},
    2: {"day": "Wednesday", "instrument": "SENSEX", "min_p": 30.0, "max_p": 36.0, "hedge_offset": 1500, "step": 100},
    3: {"day": "Thursday", "instrument": "SENSEX", "min_p": 20.0, "max_p": 24.0, "hedge_offset": 1500, "step": 100},
    4: {"day": "Friday", "instrument": "NIFTY", "min_p": 20.0, "max_p": 24.0, "hedge_offset": 600, "step": 50},
}

# Independent Per-Instrument Weekday Rules (allows running NIFTY & SENSEX separately on any trading day)
INSTRUMENT_WEEKDAY_RULES: Dict[str, Dict[int, Dict[str, Any]]] = {
    "NIFTY": {
        0: {"day": "Monday", "instrument": "NIFTY", "min_p": 15.0, "max_p": 18.0, "hedge_offset": 600, "step": 50},
        1: {"day": "Tuesday", "instrument": "NIFTY", "min_p": 10.0, "max_p": 12.0, "hedge_offset": 600, "step": 50},
        2: {"day": "Wednesday", "instrument": "NIFTY", "min_p": 30.0, "max_p": 36.0, "hedge_offset": 600, "step": 50},
        3: {"day": "Thursday", "instrument": "NIFTY", "min_p": 25.0, "max_p": 30.0, "hedge_offset": 600, "step": 50},
        4: {"day": "Friday", "instrument": "NIFTY", "min_p": 20.0, "max_p": 24.0, "hedge_offset": 600, "step": 50},
    },
    "SENSEX": {
        0: {"day": "Monday", "instrument": "SENSEX", "min_p": 50.0, "max_p": 60.0, "hedge_offset": 1500, "step": 100},
        1: {"day": "Tuesday", "instrument": "SENSEX", "min_p": 40.0, "max_p": 48.0, "hedge_offset": 1500, "step": 100},
        2: {"day": "Wednesday", "instrument": "SENSEX", "min_p": 30.0, "max_p": 36.0, "hedge_offset": 1500, "step": 100},
        3: {"day": "Thursday", "instrument": "SENSEX", "min_p": 20.0, "max_p": 24.0, "hedge_offset": 1500, "step": 100},
        4: {"day": "Friday", "instrument": "SENSEX", "min_p": 60.0, "max_p": 72.0, "hedge_offset": 1500, "step": 100},
    },
}


TRADE_LOG_CSV_COLUMNS: List[Tuple[str, str]] = [
    ("trade_id", "Trade ID"),
    ("date", "Date"),
    ("time", "Time"),
    ("instrument", "Instrument"),
    ("symbol", "Symbol"),
    ("strike", "Strike"),
    ("opt_type", "Option Type"),
    ("role", "Role"),
    ("side", "Side"),
    ("action_type", "Action Type"),
    ("lots", "Lots"),
    ("qty", "Qty"),
    ("price", "Price (INR)"),
    ("turnover", "Turnover (INR)"),
    ("order_count", "Orders"),
    ("expense_rate_pct", "Expense Rate (%)"),
    ("total_expense", "Expenses (INR)"),
    ("gross_pnl", "Gross P&L (INR)"),
    ("net_pnl", "Net P&L (INR)"),
    ("spot", "Spot"),
    ("tag", "Tag"),
    ("order_ids", "Order IDs"),
]


class DeltaNeutralStrangleEngine:
    """
    Delta Neutral Strangle — Pure XTS Live Execution Engine

    Confirmed Rules:
    1. Plain-Vanilla Weekday Schedule (with Compulsory Index & Prev-Day Holiday Shift):
       - Monday:    NIFTY  ₹15–₹18 (±600)  [shifts to ₹10–₹12 if Tuesday is Holiday]
       - Tuesday:   NIFTY  ₹10–₹12 (±600)  [compulsory NIFTY even if Wednesday is Holiday]
       - Wednesday: SENSEX ₹30–₹36 (±1500) [shifts to ₹20–₹24 if Thursday is Holiday]
       - Thursday:  SENSEX ₹20–₹24 (±1500) [compulsory SENSEX even if Friday is Holiday]
       - Friday:    NIFTY  ₹20–₹24 (±600)  [shifts to ₹15–₹18 if Monday is Holiday]
    2. Entry (09:16:00 IST, or immediately anytime between 09:16–15:20 IST; re-entry allowed on Start):
       - Strictly OTM strikes with LTP > 0: highest LTP inside [min_p, max_p] (tie: closest to Spot),
         else minimum distance to range boundaries.
       - Buy fixed CE & PE outer hedges FIRST (snap to nearest listed strike, further OTM on tie).
       - Sell initial CE & PE short legs SECOND, and record initial_credit = (short_ce + short_pe) * qty.
    3. Fixed All-Day Hedges & No Exclusion & No Cooldown:
       - Morning hedges stay untouched all day until Profit-Lock, 15:20:00 IST, or Square Off All
         (unless a rolled short leg reaches its hedge strike, in which case hedge shifts 1 strike OTM first).
       - No strike exclusion and no 60s cooldown.
    4. Live Trigger & Adjustment State Machine (09:16 – 15:19 IST):
       - H = max(Sell_CE_LTP, Sell_PE_LTP), L = min(Sell_CE_LTP, Sell_PE_LTP)
       - Scaled Micro-Premium Floor: floor = 0.30 * min_p (e.g. ₹3.00 on Tue NIFTY, ₹4.50 Mon, ₹6.00 Fri/Thu, ₹9.00 Wed).
         If H < floor or L <= 0, skip new adjustments and let remaining theta decay.
       - Trigger when H >= floor and ((H - L) / L) * 100 >= 90.0%.
       - Adjustment #1 (AGGRESSIVE): Close lower short leg, sell fresh OTM short leg on that side closest to H
         (skip if new strike == current strike).
       - Adjustments #2, #3... (CONSERVATIVE): Step Higher side 1 strike further OTM -> new_high_ltp;
         pick Lower-side OTM short leg closest to new_high_ltp (tie: higher premium).
         Skip Same Lower Strike: if new_low_strike == old_low_strike, keep existing Lower leg open and only roll Higher leg.
    5. Daily 0.75% Margin Profit-Lock & 15:20:00 EOD Exit:
       - Margin per lot = ₹1,00,000. Target = 0.75% of deployed margin (₹750/lot).
       - If day_net_pnl >= profit_lock_target: Square Off All immediately (shorts first, then hedges) and stop for day.
       - At 15:20:00 IST: unconditionally square off Short legs FIRST, then Buy Hedges.
    """

    def __init__(self, fixed_instrument: Optional[str] = None):
        self.fixed_instrument: Optional[str] = (
            fixed_instrument.strip().upper() if fixed_instrument and fixed_instrument.strip() else None
        )
        self.strategy_name: str = (
            f"{self.fixed_instrument} Delta Neutral Strangle"
            if self.fixed_instrument
            else "Delta Neutral Strangle"
        )
        self.is_active: bool = False
        self.lots: int = 1
        self.tomorrow_is_holiday: bool = False
        self.custom_holidays: List[str] = []

        self.entry_time: str = "09:16:00"
        self.eod_exit_time: str = "15:20:00"
        self.trigger_pct: float = 90.0
        self.floor_pct_of_min_p: float = 0.30
        self.hybrid_morning_end: str = "11:00:00"
        self.hybrid_midday_end: str = "13:00:00"
        self.morning_ceiling_mult: float = 1.40
        self.midday_ceiling_mult: float = 1.10
        self.margin_per_lot: float = 100000.0
        self.profit_lock_margin_pct: float = 0.75  # 0.75% of deployed margin (₹750 per ₹1,00,000 lot)
        self.expense_rate_pct: float = 0.13935  # Total expenses = Turnover * 0.13935%

        # State: IDLE, ARMED_WAITING_0916, IN_TRADE, PAUSED, PROFIT_LOCKED, EOD_SQUARED_OFF, SQUARED_OFF
        self.state: str = "IDLE"
        self.last_status_message: str = f"{self.strategy_name} ready in Standby (Pure XTS Live)."
        self.last_error: Optional[str] = None

        self.session_date: str = datetime.now(IST).strftime("%Y-%m-%d")
        self.entry_done_today: bool = False
        self.adjustment_count: int = 0
        self.last_adjustment_time: str = ""
        self.entry_spot: Optional[float] = None
        self.current_spot: float = 0.0
        self.active_instrument: Optional[str] = self.fixed_instrument
        self.entry_lots: int = 0
        self.active_lots: int = 1
        self.active_lot_size: int = 20 if self.fixed_instrument == "SENSEX" else 65
        self.active_qty: int = self.active_lot_size
        self.active_min_p: float = 0.0
        self.initial_credit: float = 0.0
        self.profit_lock_target: float = 0.0
        self.profit_lock_baseline: float = 0.0

        # Active 4 legs: short_ce, short_pe, hedge_ce, hedge_pe
        self.legs: Dict[str, Optional[Dict[str, Any]]] = {
            "short_ce": None,
            "short_pe": None,
            "hedge_ce": None,
            "hedge_pe": None,
        }

        # Live Trigger Metrics
        self.higher_side: Optional[str] = None
        self.lower_side: Optional[str] = None
        self.h_ltp: float = 0.0
        self.l_ltp: float = 0.0
        self.delta_diff_pct: float = 0.0

        # P&L, Expenses & History
        self.realized_pnl: float = 0.0
        self.unrealized_pnl: float = 0.0
        self.day_net_pnl: float = 0.0
        self.net_pnl_after_expenses: float = 0.0
        self.day_max_profit: Optional[float] = None
        self.day_max_loss: Optional[float] = None
        self.day_max_profit_time: str = ""
        self.day_max_loss_time: str = ""
        self._last_extrema_save_ts: float = 0.0
        self.expense_summary: Dict[str, Any] = self._empty_expense_summary()
        self.closed_legs: List[Dict[str, Any]] = []
        self.trade_logs: List[Dict[str, Any]] = []
        self.adjustment_history: List[Dict[str, Any]] = []
        self.session_history: List[Dict[str, Any]] = []
        self.calendar_history: Dict[str, Dict[str, Any]] = {}

        self._lock = asyncio.Lock()
        self._busy: bool = False
        self._last_ws_sync_syms: Tuple[str, ...] = ()
        self.profit_lock_confirm_seconds: float = 3.0
        self._profit_lock_candidate_since: Optional[float] = None
        self._pending_ltp_jumps: Dict[str, Tuple[float, float]] = {}

        if self.fixed_instrument:
            suffix = self.fixed_instrument.lower()
            self.state_file = BASE_DIR / "data" / f"delta_neutral_{suffix}_state.json"
            self.calendar_file = BASE_DIR / "data" / f"delta_neutral_{suffix}_calendar.json"
            self.trade_logs_csv_file = BASE_DIR / "data" / f"delta_neutral_{suffix}_trade_logs.csv"
            self._migrate_legacy_files_if_needed()
        else:
            self.state_file = BASE_DIR / "data" / "delta_neutral_state.json"
            self.calendar_file = BASE_DIR / "data" / "delta_neutral_calendar.json"
            self.trade_logs_csv_file = BASE_DIR / "data" / "delta_neutral_trade_logs.csv"
        self.config_updated_at: str = datetime.now(IST).isoformat()
        self._load_persisted_state()
        self._load_calendar_history()
        self._ensure_today_trade_logs_populated()
        self._refresh_saved_today_expenses()

    def _migrate_legacy_files_if_needed(self):
        """Seeds per-instrument state, calendar & CSV from legacy single-engine files on first run."""
        if not self.fixed_instrument:
            return
        inst = self.fixed_instrument

        legacy_state = BASE_DIR / "data" / "delta_neutral_state.json"
        if not self.state_file.exists() and legacy_state.exists():
            try:
                with open(legacy_state, "r", encoding="utf-8") as f:
                    data = json.load(f)
                legacy_inst = str(data.get("active_instrument") or "").upper()
                if legacy_inst == inst:
                    self.state_file.parent.mkdir(parents=True, exist_ok=True)
                    with open(self.state_file, "w", encoding="utf-8") as out:
                        json.dump(data, out, indent=2)
            except Exception as e:
                print(f"[DeltaNeutral:{inst}] Legacy state migration skipped: {e}")

        legacy_cal = BASE_DIR / "data" / "delta_neutral_calendar.json"
        if not self.calendar_file.exists() and legacy_cal.exists():
            try:
                with open(legacy_cal, "r", encoding="utf-8") as f:
                    cal_data = json.load(f)
                entries = cal_data.get("entries", cal_data) if isinstance(cal_data, dict) else {}
                if isinstance(entries, dict):
                    filtered = {
                        k: v for k, v in entries.items()
                        if isinstance(v, dict) and str(v.get("instrument") or "NIFTY").upper() == inst
                    }
                    self.calendar_file.parent.mkdir(parents=True, exist_ok=True)
                    with open(self.calendar_file, "w", encoding="utf-8") as out:
                        json.dump({"version": 1, "entries": filtered}, out, indent=2)
            except Exception as e:
                print(f"[DeltaNeutral:{inst}] Legacy calendar migration skipped: {e}")

        legacy_csv = BASE_DIR / "data" / "delta_neutral_trade_logs.csv"
        if not self.trade_logs_csv_file.exists() and legacy_csv.exists():
            try:
                orig_path = self.trade_logs_csv_file
                self.trade_logs_csv_file = legacy_csv
                all_rows = self._read_csv_trade_logs()
                self.trade_logs_csv_file = orig_path
                filtered_rows = [r for r in all_rows if str(r.get("instrument") or "NIFTY").upper() == inst]
                if filtered_rows:
                    self._write_csv_trade_logs(filtered_rows)
            except Exception as e:
                self.trade_logs_csv_file = BASE_DIR / "data" / f"delta_neutral_{inst.lower()}_trade_logs.csv"
                print(f"[DeltaNeutral:{inst}] Legacy CSV migration skipped: {e}")

    # ------------------------------------------------------------------
    # Schedule & Holiday Resolution
    # ------------------------------------------------------------------
    def _all_holidays(self) -> set:
        return set(DEFAULT_NSE_HOLIDAYS) | set(self.custom_holidays or [])

    def resolve_schedule(self, ref_dt: Optional[datetime] = None) -> Dict[str, Any]:
        now = ref_dt or datetime.now(IST)
        today_d = now.date()
        today_str = today_d.strftime("%Y-%m-%d")
        wd = today_d.weekday()
        holidays = self._all_holidays()

        is_weekend = wd >= 5
        is_today_holiday = today_str in holidays

        if is_weekend or is_today_holiday:
            # Preview upcoming trading day's rule for display
            probe = today_d + timedelta(days=1)
            while probe.weekday() >= 5 or probe.strftime("%Y-%m-%d") in holidays:
                probe += timedelta(days=1)
            next_rule = self._compute_trading_day_rule(probe, holidays, override_tomorrow=False)
            reason = "Weekend (Market Closed)" if is_weekend else f"Market Holiday ({today_str})"
            return {
                **next_rule,
                "date": today_str,
                "is_trading_day": False,
                "is_holiday_today": is_today_holiday,
                "is_weekend": is_weekend,
                "holiday_shifted": False,
                "rule_reason": f"{reason} · Previewing {next_rule['day']}",
            }

        rule = self._compute_trading_day_rule(today_d, holidays, override_tomorrow=self.tomorrow_is_holiday)
        return {
            **rule,
            "date": today_str,
            "is_trading_day": True,
            "is_holiday_today": False,
            "is_weekend": False,
        }

    def _compute_trading_day_rule(
        self,
        target_d: date,
        holidays: set,
        override_tomorrow: bool = False,
    ) -> Dict[str, Any]:
        wd = target_d.weekday()
        if self.fixed_instrument and self.fixed_instrument in INSTRUMENT_WEEKDAY_RULES:
            inst_rules = INSTRUMENT_WEEKDAY_RULES[self.fixed_instrument]
            base = dict(inst_rules[wd])
        else:
            inst_rules = None
            base = dict(WEEKDAY_RULES[wd])

        # Next calendar weekday to check for holiday shift
        days_to_next_wd = 3 if wd == 4 else 1
        next_wd_date = target_d + timedelta(days=days_to_next_wd)
        next_wd_str = next_wd_date.strftime("%Y-%m-%d")
        next_is_holiday = override_tomorrow or (next_wd_str in holidays)

        holiday_shifted = False
        rule_reason = f"{base['day']} Standard ({base['instrument']} ₹{int(base['min_p'])}–₹{int(base['max_p'])})"

        if next_is_holiday:
            if inst_rules is not None:
                expiry_wd = 1 if self.fixed_instrument == "NIFTY" else 3
                if wd == expiry_wd:
                    rule_reason = f"{base['day']} Expiry {self.fixed_instrument} (Next Holiday Ignored)"
                else:
                    next_wd_idx = (wd + 1) % 5
                    nxt = inst_rules[next_wd_idx]
                    base["min_p"] = nxt["min_p"]
                    base["max_p"] = nxt["max_p"]
                    holiday_shifted = True
                    rule_reason = (
                        f"{base['day']} → {nxt['day']} Holiday Shift "
                        f"({self.fixed_instrument} ₹{int(nxt['min_p'])}–₹{int(nxt['max_p'])})"
                    )
            elif wd == 0:  # Mon -> Tue rule (NIFTY ₹10-12)
                tue = WEEKDAY_RULES[1]
                base["min_p"] = tue["min_p"]
                base["max_p"] = tue["max_p"]
                holiday_shifted = True
                rule_reason = f"Monday → Tuesday Holiday Shift (NIFTY ₹10–₹12)"
            elif wd == 1:  # Tue -> Compulsory NIFTY even if Wed is holiday
                rule_reason = "Tuesday Compulsory NIFTY (Wed Holiday Ignored)"
            elif wd == 2:  # Wed -> Thu rule (SENSEX ₹20-24)
                thu = WEEKDAY_RULES[3]
                base["min_p"] = thu["min_p"]
                base["max_p"] = thu["max_p"]
                holiday_shifted = True
                rule_reason = "Wednesday → Thursday Holiday Shift (SENSEX ₹20–₹24)"
            elif wd == 3:  # Thu -> Compulsory SENSEX even if Fri is holiday
                rule_reason = "Thursday Compulsory SENSEX (Fri Holiday Ignored)"
            elif wd == 4:  # Fri -> Mon rule (NIFTY ₹15-18)
                mon = WEEKDAY_RULES[0]
                base["min_p"] = mon["min_p"]
                base["max_p"] = mon["max_p"]
                holiday_shifted = True
                rule_reason = "Friday → Monday Holiday Shift (NIFTY ₹15–₹18)"

        inst = base["instrument"]
        lot_size = int(settings.LOT_SIZES.get(inst, 65 if inst == "NIFTY" else 20))
        return {
            **base,
            "lot_size": lot_size,
            "holiday_shifted": holiday_shifted,
            "next_weekday_date": next_wd_str,
            "next_weekday_is_holiday": next_is_holiday,
            "rule_reason": rule_reason,
        }

    # ------------------------------------------------------------------
    # Expenses, Trade Logs, Calendar & CSV Persistence
    # ------------------------------------------------------------------
    @staticmethod
    def _empty_expense_summary() -> Dict[str, Any]:
        return {
            "total_expenses": 0.0,
            "order_count": 0,
            "trade_count": 0,
            "total_turnover": 0.0,
            "expense_rate_pct": 0.13935,
        }

    def _compute_trade_expense_dict(
        self,
        instrument: str,
        side: str,
        qty: int,
        price: float,
        order_count: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        Computes execution expenses strictly as: Turnover * 0.13935% (configurable expense_rate_pct).
        """
        inst = (instrument or "NIFTY").upper()
        q = max(0, int(qty or 0))
        p = max(0.0, float(price or 0.0))
        freeze = int(settings.FREEZE_LIMITS.get(inst, 1625 if inst == "NIFTY" else 1000))
        orders = (
            int(order_count)
            if order_count and int(order_count) > 0
            else (max(1, math.ceil(q / freeze)) if q > 0 else 0)
        )
        turnover = round(p * q, 2)
        rate_pct = float(self.expense_rate_pct)
        total_expense = round(turnover * (rate_pct / 100.0), 2)
        return {
            "turnover": turnover,
            "order_count": orders,
            "expense_rate_pct": round(rate_pct, 5),
            "total_expense": total_expense,
        }

    def _compute_day_expense_summary(self, trades: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
        rows = self.trade_logs if trades is None else trades
        rate_pct = round(float(self.expense_rate_pct), 5)
        summary = self._empty_expense_summary()
        summary["expense_rate_pct"] = rate_pct
        if not rows:
            return summary

        order_count = 0
        total_turnover = 0.0

        for r in rows:
            order_count += int(r.get("order_count") or 0)
            total_turnover += float(r.get("turnover") or 0.0)

        total_turnover = round(total_turnover, 2)
        total_expenses = round(total_turnover * (rate_pct / 100.0), 2)

        summary.update({
            "total_expenses": total_expenses,
            "order_count": order_count,
            "trade_count": len(rows),
            "total_turnover": total_turnover,
            "expense_rate_pct": rate_pct,
        })
        return summary

    def _refresh_saved_today_expenses(self):
        """Ensures today's trade logs & saved calendar entry reflect current Turnover * 0.13935% rule."""
        if self.trade_logs:
            self._recompute_trade_log_expenses()
            self._recompute_metrics()
            self._save_persisted_state()
            self._sync_trade_logs_csv()
        if self.session_date in self.calendar_history:
            saved = self.calendar_history[self.session_date]
            if (
                float(saved.get("expenses") or 0.0) != float(self.expense_summary.get("total_expenses") or 0.0)
                or float((saved.get("expense_breakdown") or {}).get("expense_rate_pct") or 0.0) != round(float(self.expense_rate_pct), 5)
            ):
                self.save_day_to_calendar({"date": self.session_date, "notes": saved.get("notes", "")})

    def _recompute_trade_log_expenses(self):
        for tr in self.trade_logs:
            exp = self._compute_trade_expense_dict(
                instrument=tr.get("instrument", "NIFTY"),
                side=tr.get("side", "BUY"),
                qty=int(tr.get("qty") or 0),
                price=float(tr.get("price") or 0.0),
                order_count=int(tr.get("order_count") or 1),
            )
            tr.update(exp)
            gross_pnl = float(tr.get("gross_pnl") or 0.0)
            tr["net_pnl"] = round(gross_pnl - exp["total_expense"], 2)

    def _record_trade_log(
        self,
        instrument: str,
        symbol: str,
        strike: int,
        opt_type: str,
        role: str,
        side: str,
        action_type: str,
        lots: int,
        qty: int,
        price: float,
        gross_pnl: float = 0.0,
        spot: Optional[float] = None,
        tag: str = "",
        order_ids: Optional[List[str]] = None,
        order_count: Optional[int] = None,
        trade_time: Optional[str] = None,
        trade_date: Optional[str] = None,
    ) -> Dict[str, Any]:
        t_date = trade_date or self.session_date
        t_time = trade_time or datetime.now(IST).strftime("%H:%M:%S")
        seq = len(self.trade_logs) + 1
        trade_id = f"DN-{t_date}-{seq:04d}"
        exp = self._compute_trade_expense_dict(
            instrument=instrument,
            side=side,
            qty=qty,
            price=price,
            order_count=order_count,
        )
        g_pnl = round(float(gross_pnl or 0.0), 2)
        n_pnl = round(g_pnl - exp["total_expense"], 2)
        spot_val = round(float(spot if spot is not None else (self.current_spot or 0.0)), 2)
        rec = {
            "trade_id": trade_id,
            "date": t_date,
            "time": t_time,
            "instrument": (instrument or "NIFTY").upper(),
            "symbol": symbol,
            "strike": int(strike),
            "opt_type": (opt_type or "CE").upper(),
            "role": (role or "SHORT").upper(),
            "side": (side or "BUY").upper(),
            "action_type": action_type,
            "lots": int(lots),
            "qty": int(qty),
            "price": round(float(price or 0.0), 2),
            **exp,
            "gross_pnl": g_pnl,
            "net_pnl": n_pnl,
            "spot": spot_val,
            "tag": tag or action_type,
            "order_ids": ",".join(str(x) for x in (order_ids or []) if x),
        }
        self.trade_logs.append(rec)
        return rec

    def _find_adj_context(self, t_str: str) -> Tuple[str, float]:
        """Matches a timestamp against adjustment_history to enrich reconstructed trades."""
        if not t_str or not self.adjustment_history:
            return "ENTRY", float(self.entry_spot or self.current_spot or 0.0)
        try:
            hh, mm, ss = (int(x) for x in t_str.split(":")[:3])
            target_sec = hh * 3600 + mm * 60 + ss
        except Exception:
            return "ENTRY", float(self.entry_spot or self.current_spot or 0.0)

        best = None
        best_diff = 999999
        for item in self.adjustment_history:
            it_time = str(item.get("time") or "")
            try:
                ih, im, isec = (int(x) for x in it_time.split(":")[:3])
                item_sec = ih * 3600 + im * 60 + isec
            except Exception:
                continue
            diff = abs(item_sec - target_sec)
            if diff < best_diff:
                best_diff = diff
                best = item
        if best and best_diff <= 10:
            step = int(best.get("step") or 0)
            typ = str(best.get("type") or "")
            spot = float(best.get("spot") or self.entry_spot or 0.0)
            if typ == "INITIAL_ENTRY":
                return "INITIAL_ENTRY", spot
            if "AGGRESSIVE" in typ:
                return f"ADJ_{step}_AGGRESSIVE", spot
            if "CONSERVATIVE" in typ:
                return f"ADJ_{step}_CONSERVATIVE", spot
            return typ or "ENTRY", spot
        return "ENTRY", float(self.entry_spot or self.current_spot or 0.0)

    def _ensure_today_trade_logs_populated(self):
        """Backfills today's trade_logs from closed_legs & open legs if not yet recorded."""
        if self.trade_logs or (not self.closed_legs and not self.has_open_legs()):
            self._recompute_metrics()
            return

        reconstructed: List[Dict[str, Any]] = []
        lot_size = int(self.active_lot_size or (20 if self.active_instrument == "SENSEX" else 65))

        # Reconstruct from closed_legs (oldest first)
        for cl in reversed(self.closed_legs):
            qty = int(cl.get("qty") or 0)
            inst = str(cl.get("instrument") or self.active_instrument or "NIFTY")
            l_size = int(settings.LOT_SIZES.get(inst, lot_size))
            lots = max(1, round(qty / l_size)) if l_size > 0 else 1
            open_side = str(cl.get("side") or "SELL").upper()
            close_side = "BUY" if open_side == "SELL" else "SELL"
            entry_time = str(cl.get("entry_time") or "09:16:00")
            exit_time = str(cl.get("exit_time") or entry_time)
            open_action, open_spot = self._find_adj_context(entry_time)
            close_action = str(cl.get("reason") or "EXIT")
            _, close_spot = self._find_adj_context(exit_time)

            reconstructed.append({
                "date": self.session_date,
                "time": entry_time,
                "instrument": inst,
                "symbol": str(cl.get("symbol") or ""),
                "strike": int(cl.get("strike") or 0),
                "opt_type": str(cl.get("opt_type") or "CE"),
                "role": str(cl.get("role") or "SHORT"),
                "side": open_side,
                "action_type": open_action,
                "lots": lots,
                "qty": qty,
                "price": float(cl.get("entry_price") or 0.0),
                "gross_pnl": 0.0,
                "spot": open_spot,
                "tag": f"DELTA_NEUTRAL_{open_action}",
            })
            reconstructed.append({
                "date": self.session_date,
                "time": exit_time,
                "instrument": inst,
                "symbol": str(cl.get("symbol") or ""),
                "strike": int(cl.get("strike") or 0),
                "opt_type": str(cl.get("opt_type") or "CE"),
                "role": str(cl.get("role") or "SHORT"),
                "side": close_side,
                "action_type": close_action,
                "lots": lots,
                "qty": qty,
                "price": float(cl.get("exit_price") or 0.0),
                "gross_pnl": float(cl.get("pnl") or 0.0),
                "spot": close_spot,
                "tag": f"DELTA_NEUTRAL_{close_action}",
            })

        # Add opening trades for currently open legs
        for k in ("hedge_ce", "hedge_pe", "short_ce", "short_pe"):
            leg = self.legs.get(k)
            if not leg:
                continue
            entry_time = str(leg.get("entry_time") or "09:16:00")
            open_action, open_spot = self._find_adj_context(entry_time)
            reconstructed.append({
                "date": self.session_date,
                "time": entry_time,
                "instrument": str(leg.get("instrument") or self.active_instrument or "NIFTY"),
                "symbol": str(leg.get("symbol") or ""),
                "strike": int(leg.get("strike") or 0),
                "opt_type": str(leg.get("opt_type") or "CE"),
                "role": str(leg.get("role") or "SHORT"),
                "side": str(leg.get("side") or "SELL"),
                "action_type": open_action,
                "lots": int(leg.get("lots") or 1),
                "qty": int(leg.get("qty") or 0),
                "price": float(leg.get("entry_price") or 0.0),
                "gross_pnl": 0.0,
                "spot": open_spot,
                "tag": f"DELTA_NEUTRAL_{open_action}",
            })

        reconstructed.sort(key=lambda r: (r["time"], 0 if "EXIT" not in r["action_type"] and "SQUARE_OFF" not in r["action_type"] else 1, r["symbol"]))
        self.trade_logs = []
        for item in reconstructed:
            self._record_trade_log(
                instrument=item["instrument"],
                symbol=item["symbol"],
                strike=item["strike"],
                opt_type=item["opt_type"],
                role=item["role"],
                side=item["side"],
                action_type=item["action_type"],
                lots=item["lots"],
                qty=item["qty"],
                price=item["price"],
                gross_pnl=item["gross_pnl"],
                spot=item["spot"],
                tag=item["tag"],
                trade_time=item["time"],
                trade_date=item["date"],
            )
        self._recompute_metrics()
        self._save_persisted_state()
        self._sync_trade_logs_csv()

    def _read_csv_trade_logs(self) -> List[Dict[str, Any]]:
        if not self.trade_logs_csv_file.exists():
            return []
        header_to_key = {hdr: key for key, hdr in TRADE_LOG_CSV_COLUMNS}
        for key, _ in TRADE_LOG_CSV_COLUMNS:
            header_to_key[key] = key

        rows: List[Dict[str, Any]] = []
        try:
            with open(self.trade_logs_csv_file, "r", encoding="utf-8-sig", newline="") as f:
                reader = csv.DictReader(f)
                for raw in reader:
                    rec: Dict[str, Any] = {}
                    for col_name, val in raw.items():
                        key = header_to_key.get(str(col_name).strip())
                        if not key:
                            continue
                        rec[key] = val
                    if not rec.get("date") or not rec.get("symbol"):
                        continue
                    for int_k in ("strike", "lots", "qty", "order_count"):
                        try:
                            rec[int_k] = int(float(rec.get(int_k) or 0))
                        except Exception:
                            rec[int_k] = 0
                    for flt_k in (
                        "price", "turnover", "expense_rate_pct", "total_expense",
                        "gross_pnl", "net_pnl", "spot",
                    ):
                        try:
                            rec[flt_k] = round(float(rec.get(flt_k) or 0.0), 5 if flt_k == "expense_rate_pct" else 2)
                        except Exception:
                            rec[flt_k] = 0.0
                    rec.setdefault("trade_id", "")
                    rec.setdefault("time", "")
                    rec.setdefault("instrument", "NIFTY")
                    rec.setdefault("opt_type", "CE")
                    rec.setdefault("role", "SHORT")
                    rec.setdefault("side", "BUY")
                    rec.setdefault("action_type", "")
                    rec.setdefault("tag", "")
                    rec.setdefault("order_ids", "")
                    rows.append(rec)
        except Exception as e:
            print(f"[DeltaNeutral] Error reading trade logs CSV: {e}")
        return rows

    def _write_csv_trade_logs(self, rows: List[Dict[str, Any]]) -> None:
        self.trade_logs_csv_file.parent.mkdir(parents=True, exist_ok=True)
        sorted_rows = sorted(
            rows,
            key=lambda r: (str(r.get("date") or ""), str(r.get("time") or ""), str(r.get("trade_id") or "")),
        )
        with open(self.trade_logs_csv_file, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow([hdr for _, hdr in TRADE_LOG_CSV_COLUMNS])
            for r in sorted_rows:
                writer.writerow([r.get(key, "") for key, _ in TRADE_LOG_CSV_COLUMNS])

    def _sync_trade_logs_csv(self, target_date: Optional[str] = None, rows_for_date: Optional[List[Dict[str, Any]]] = None) -> int:
        """Upserts target_date's trades into persistent delta_neutral_trade_logs.csv without disturbing other dates."""
        t_date = target_date or self.session_date
        t_rows = self.trade_logs if rows_for_date is None else rows_for_date
        try:
            existing = self._read_csv_trade_logs()
            preserved = [r for r in existing if r.get("date") != t_date]
            combined = preserved + list(t_rows)
            self._write_csv_trade_logs(combined)
            return len(combined)
        except Exception as e:
            print(f"[DeltaNeutral] Error syncing trade logs CSV: {e}")
            return 0

    def save_trade_logs_csv(self) -> Dict[str, Any]:
        total = self._sync_trade_logs_csv()
        return {
            "success": True,
            "date": self.session_date,
            "today_count": len(self.trade_logs),
            "total_historical_count": total,
            "file_path": str(self.trade_logs_csv_file),
        }

    def get_historical_trade_logs(self, date_filter: Optional[str] = None) -> Dict[str, Any]:
        existing = self._read_csv_trade_logs()
        # Overlay current in-memory today's trades so live unsaved ticks are always visible
        merged = [r for r in existing if r.get("date") != self.session_date] + list(self.trade_logs)
        dates = sorted({str(r.get("date")) for r in merged if r.get("date")}, reverse=True)

        if date_filter and date_filter not in ("ALL", ""):
            filtered = [r for r in merged if r.get("date") == date_filter]
        else:
            filtered = merged

        filtered.sort(key=lambda r: (str(r.get("date") or ""), str(r.get("time") or ""), str(r.get("trade_id") or "")), reverse=True)
        summary = self._compute_day_expense_summary(filtered)
        gross_pnl = round(sum(float(r.get("gross_pnl") or 0.0) for r in filtered), 2)
        summary["gross_pnl"] = gross_pnl
        summary["net_pnl_after_expenses"] = round(gross_pnl - summary["total_expenses"], 2)
        return {
            "trades": filtered,
            "dates": dates,
            "summary": summary,
            "csv_path": str(self.trade_logs_csv_file),
        }

    def export_trade_logs_csv_text(self, scope: str = "all", date_str: Optional[str] = None) -> Tuple[str, str]:
        existing = self._read_csv_trade_logs()
        merged = [r for r in existing if r.get("date") != self.session_date] + list(self.trade_logs)

        prefix = f"delta_neutral_{self.fixed_instrument.lower()}_trade_logs" if self.fixed_instrument else "delta_neutral_trade_logs"
        if date_str:
            rows = [r for r in merged if r.get("date") == date_str]
            filename = f"{prefix}_{date_str}.csv"
        elif str(scope).lower() == "today":
            rows = list(self.trade_logs)
            filename = f"{prefix}_{self.session_date}.csv"
        else:
            rows = merged
            filename = f"{prefix}_all.csv"

        rows.sort(key=lambda r: (str(r.get("date") or ""), str(r.get("time") or ""), str(r.get("trade_id") or "")))
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow([hdr for _, hdr in TRADE_LOG_CSV_COLUMNS])
        for r in rows:
            writer.writerow([r.get(key, "") for key, _ in TRADE_LOG_CSV_COLUMNS])
        return buf.getvalue(), filename

    def _load_calendar_history(self):
        try:
            if self.calendar_file.exists():
                with open(self.calendar_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                entries = data.get("entries", data) if isinstance(data, dict) else {}
                if isinstance(entries, dict):
                    self.calendar_history = {str(k): v for k, v in entries.items() if isinstance(v, dict)}
                elif isinstance(entries, list):
                    self.calendar_history = {str(item["date"]): item for item in entries if isinstance(item, dict) and item.get("date")}
                return

            # First-time initialization: seed past completed session_history dates (excluding today)
            seeded: Dict[str, Dict[str, Any]] = {}
            for s in self.session_history:
                d = str(s.get("date") or "")
                if not d or d == self.session_date:
                    continue
                gross = round(float(s.get("net_pnl") or 0.0), 2)
                seeded[d] = {
                    "date": d,
                    "instrument": s.get("instrument") or "NIFTY",
                    "lots": int(s.get("lots") or 1),
                    "qty": int(s.get("qty") or 0),
                    "entry_spot": None,
                    "initial_credit": 0.0,
                    "adjustments": int(s.get("adjustments") or 0),
                    "trade_count": 0,
                    "order_count": 0,
                    "gross_pnl": gross,
                    "realized_pnl": gross,
                    "unrealized_pnl": 0.0,
                    "max_profit": None,
                    "max_loss": None,
                    "max_profit_time": "",
                    "max_loss_time": "",
                    "expenses": 0.0,
                    "expense_breakdown": self._empty_expense_summary(),
                    "net_pnl_after_expenses": gross,
                    "exit_reason": s.get("exit_reason") or "SESSION_CLOSED",
                    "exit_time": s.get("exit_time") or "",
                    "notes": "Imported from session history (expenses not logged pre-upgrade)",
                    "saved_at": datetime.now(IST).isoformat(),
                }
            if seeded:
                self.calendar_history = seeded
                self._save_calendar_history()
        except Exception as e:
            print(f"[DeltaNeutral] Error loading calendar history: {e}")

    def _save_calendar_history(self):
        try:
            self.calendar_file.parent.mkdir(parents=True, exist_ok=True)
            ordered = dict(sorted(self.calendar_history.items(), key=lambda kv: kv[0], reverse=True))
            with open(self.calendar_file, "w", encoding="utf-8") as f:
                json.dump({"version": 1, "entries": ordered}, f, indent=2)
        except Exception as e:
            print(f"[DeltaNeutral] Error saving calendar history: {e}")

    def _compute_calendar_summary(self) -> Dict[str, Any]:
        entries = list(self.calendar_history.values())
        total_days = len(entries)
        total_gross = round(sum(float(e.get("gross_pnl") or 0.0) for e in entries), 2)
        total_exp = round(sum(float(e.get("expenses") or 0.0) for e in entries), 2)
        total_net = round(sum(float(e.get("net_pnl_after_expenses") if e.get("net_pnl_after_expenses") is not None else (float(e.get("gross_pnl") or 0.0) - float(e.get("expenses") or 0.0))) for e in entries), 2)
        win_days = sum(1 for e in entries if float(e.get("net_pnl_after_expenses") or 0.0) > 0)
        loss_days = sum(1 for e in entries if float(e.get("net_pnl_after_expenses") or 0.0) < 0)
        total_trades = sum(int(e.get("trade_count") or 0) for e in entries)
        win_rate = round((win_days / total_days) * 100.0, 1) if total_days > 0 else 0.0

        best_day = None
        worst_day = None
        peak_intraday_day = None
        worst_intraday_day = None
        if entries:
            best_e = max(entries, key=lambda e: float(e.get("net_pnl_after_expenses") or 0.0))
            worst_e = min(entries, key=lambda e: float(e.get("net_pnl_after_expenses") or 0.0))
            best_day = {"date": best_e["date"], "net_pnl": round(float(best_e.get("net_pnl_after_expenses") or 0.0), 2)}
            worst_day = {"date": worst_e["date"], "net_pnl": round(float(worst_e.get("net_pnl_after_expenses") or 0.0), 2)}

            with_max_p = [e for e in entries if e.get("max_profit") is not None]
            if with_max_p:
                pk = max(with_max_p, key=lambda e: float(e.get("max_profit")))
                peak_intraday_day = {"date": pk["date"], "max_profit": round(float(pk["max_profit"]), 2)}
            with_max_l = [e for e in entries if e.get("max_loss") is not None]
            if with_max_l:
                tr = min(with_max_l, key=lambda e: float(e.get("max_loss")))
                worst_intraday_day = {"date": tr["date"], "max_loss": round(float(tr["max_loss"]), 2)}

        today_entry = self.calendar_history.get(self.session_date)
        return {
            "total_days": total_days,
            "win_days": win_days,
            "loss_days": loss_days,
            "win_rate_pct": win_rate,
            "total_gross_pnl": total_gross,
            "total_expenses": total_exp,
            "total_net_pnl": total_net,
            "total_trades": total_trades,
            "best_day": best_day,
            "worst_day": worst_day,
            "peak_intraday_day": peak_intraday_day,
            "worst_intraday_day": worst_intraday_day,
            "today_saved": today_entry is not None,
            "today_saved_at": today_entry.get("saved_at") if today_entry else None,
        }

    def save_day_to_calendar(self, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        body = payload or {}
        target_date = str(body.get("date") or self.session_date).strip()
        is_manual_override = bool(body.get("manual")) or (target_date != self.session_date)

        if not is_manual_override:
            self._recompute_metrics()
            schedule = self.resolve_schedule()
            exp_sum = dict(self.expense_summary)
            gross_pnl = round(float(self.day_net_pnl), 2)
            expenses = round(float(exp_sum.get("total_expenses") or 0.0), 2)
            net_after = round(gross_pnl - expenses, 2)
            exit_reason = self.state
            exit_time = ""
            if self.adjustment_history:
                latest = self.adjustment_history[0]
                if latest.get("type") in ("MANUAL_SQUARE_OFF", "PROFIT_LOCK_MARGIN", "PROFIT_LOCK_75", "EOD_1520", "PARTIAL_BOOK"):
                    exit_reason = str(latest.get("type"))
                    exit_time = str(latest.get("time") or "")
            if not exit_time:
                exit_time = datetime.now(IST).strftime("%H:%M:%S")

            inst_name = self.active_instrument or schedule.get("instrument") or "NIFTY"
            cal_lots = int(self.entry_lots or self.active_lots or self.lots)
            lot_size_val = int(self.active_lot_size or schedule.get("lot_size") or (20 if inst_name == "SENSEX" else 65))
            cal_qty = cal_lots * lot_size_val
            hist_adj_count = sum(
                1 for a in self.adjustment_history
                if a.get("type") in ("AGGRESSIVE_ROLL_LOWER", "CONSERVATIVE_STEP_1_OTM", "CONSERVATIVE_STEP_H_ONLY")
            )
            total_adj = max(int(self.adjustment_count), hist_adj_count)

            existing_today = self.calendar_history.get(target_date, {})
            max_profit_val = (
                round(float(self.day_max_profit), 2)
                if self.day_max_profit is not None
                else existing_today.get("max_profit")
            )
            max_loss_val = (
                round(float(self.day_max_loss), 2)
                if self.day_max_loss is not None
                else existing_today.get("max_loss")
            )
            max_profit_time_val = (
                self.day_max_profit_time
                if self.day_max_profit is not None
                else str(existing_today.get("max_profit_time") or "")
            )
            max_loss_time_val = (
                self.day_max_loss_time
                if self.day_max_loss is not None
                else str(existing_today.get("max_loss_time") or "")
            )

            entry = {
                "date": target_date,
                "instrument": inst_name,
                "lots": cal_lots,
                "qty": cal_qty,
                "entry_spot": self.entry_spot,
                "initial_credit": round(float(self.initial_credit), 2),
                "adjustments": total_adj,
                "trade_count": int(exp_sum.get("trade_count") or len(self.trade_logs)),
                "order_count": int(exp_sum.get("order_count") or 0),
                "gross_pnl": gross_pnl,
                "realized_pnl": round(float(self.realized_pnl), 2),
                "unrealized_pnl": round(float(self.unrealized_pnl), 2),
                "max_profit": max_profit_val,
                "max_loss": max_loss_val,
                "max_profit_time": max_profit_time_val,
                "max_loss_time": max_loss_time_val,
                "expenses": expenses,
                "expense_breakdown": exp_sum,
                "net_pnl_after_expenses": net_after,
                "exit_reason": exit_reason,
                "exit_time": exit_time,
                "notes": str(body.get("notes") or existing_today.get("notes") or ""),
                "saved_at": datetime.now(IST).isoformat(),
            }
            self.calendar_history[target_date] = entry
            self._save_calendar_history()
            self._sync_trade_logs_csv()
            return {
                "success": True,
                "message": f"Saved {target_date} Delta Neutral P&L (Net ₹{net_after:+,.2f}) to Calendar & synced CSV.",
                "entry": entry,
                "calendar": self.get_calendar_data(),
            }

        # Manual / past date save or note edit
        existing = dict(self.calendar_history.get(target_date, {}))
        gross_pnl = round(float(body.get("gross_pnl", existing.get("gross_pnl", 0.0))), 2)
        expenses = round(float(body.get("expenses", existing.get("expenses", 0.0))), 2)
        net_after = round(gross_pnl - expenses, 2)

        def _parse_opt_float(val, fallback):
            if val is None or val == "":
                return None if val == "" else fallback
            try:
                return round(float(val), 2)
            except (TypeError, ValueError):
                return fallback

        max_profit_val = (
            _parse_opt_float(body.get("max_profit"), existing.get("max_profit"))
            if "max_profit" in body
            else existing.get("max_profit")
        )
        max_loss_val = (
            _parse_opt_float(body.get("max_loss"), existing.get("max_loss"))
            if "max_loss" in body
            else existing.get("max_loss")
        )
        max_profit_time_val = str(
            body.get("max_profit_time") if "max_profit_time" in body else existing.get("max_profit_time") or ""
        )
        max_loss_time_val = str(
            body.get("max_loss_time") if "max_loss_time" in body else existing.get("max_loss_time") or ""
        )

        entry = {
            "date": target_date,
            "instrument": str(body.get("instrument") or existing.get("instrument") or "NIFTY").upper(),
            "lots": int(body.get("lots", existing.get("lots", 1))),
            "qty": int(body.get("qty", existing.get("qty", 0))),
            "entry_spot": body.get("entry_spot", existing.get("entry_spot")),
            "initial_credit": round(float(body.get("initial_credit", existing.get("initial_credit", 0.0))), 2),
            "adjustments": int(body.get("adjustments", existing.get("adjustments", 0))),
            "trade_count": int(body.get("trade_count", existing.get("trade_count", 0))),
            "order_count": int(body.get("order_count", existing.get("order_count", 0))),
            "gross_pnl": gross_pnl,
            "realized_pnl": round(float(body.get("realized_pnl", gross_pnl)), 2),
            "unrealized_pnl": 0.0,
            "max_profit": max_profit_val,
            "max_loss": max_loss_val,
            "max_profit_time": max_profit_time_val,
            "max_loss_time": max_loss_time_val,
            "expenses": expenses,
            "expense_breakdown": existing.get("expense_breakdown") or self._empty_expense_summary(),
            "net_pnl_after_expenses": net_after,
            "exit_reason": str(body.get("exit_reason") or existing.get("exit_reason") or "MANUAL_LOG"),
            "exit_time": str(body.get("exit_time") or existing.get("exit_time") or ""),
            "notes": str(body.get("notes", existing.get("notes", ""))),
            "saved_at": datetime.now(IST).isoformat(),
        }
        self.calendar_history[target_date] = entry
        self._save_calendar_history()
        return {
            "success": True,
            "message": f"Saved {target_date} P&L entry to Calendar.",
            "entry": entry,
            "calendar": self.get_calendar_data(),
        }

    def delete_calendar_entry(self, date_str: str) -> Dict[str, Any]:
        removed = self.calendar_history.pop(date_str, None)
        if removed:
            self._save_calendar_history()
        return {
            "success": bool(removed),
            "message": f"Deleted {date_str} from calendar." if removed else f"No calendar entry for {date_str}.",
            "calendar": self.get_calendar_data(),
        }

    def get_calendar_data(self) -> Dict[str, Any]:
        entries = sorted(self.calendar_history.values(), key=lambda e: str(e.get("date") or ""), reverse=True)
        return {
            "entries": entries,
            "summary": self._compute_calendar_summary(),
        }

    # ------------------------------------------------------------------
    # Persistence
    # ------------------------------------------------------------------
    def _save_persisted_state(self):
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "version": 1,
                "session_date": self.session_date,
                "is_active": self.is_active,
                "lots": self.lots,
                "margin_per_lot": self.margin_per_lot,
                "expense_rate_pct": self.expense_rate_pct,
                "profit_lock_margin_pct": self.profit_lock_margin_pct,
                "tomorrow_is_holiday": self.tomorrow_is_holiday,
                "custom_holidays": self.custom_holidays,
                "state": self.state,
                "last_status_message": self.last_status_message,
                "last_error": self.last_error,
                "entry_done_today": self.entry_done_today,
                "adjustment_count": self.adjustment_count,
                "last_adjustment_time": self.last_adjustment_time,
                "entry_spot": self.entry_spot,
                "active_instrument": self.active_instrument,
                "entry_lots": self.entry_lots,
                "active_lots": self.active_lots,
                "active_lot_size": self.active_lot_size,
                "active_qty": self.active_qty,
                "active_min_p": self.active_min_p,
                "initial_credit": self.initial_credit,
                "profit_lock_target": self.profit_lock_target,
                "profit_lock_baseline": self.profit_lock_baseline,
                "legs": self.legs,
                "realized_pnl": self.realized_pnl,
                "unrealized_pnl": self.unrealized_pnl,
                "day_net_pnl": self.day_net_pnl,
                "day_max_profit": self.day_max_profit,
                "day_max_loss": self.day_max_loss,
                "day_max_profit_time": self.day_max_profit_time,
                "day_max_loss_time": self.day_max_loss_time,
                "closed_legs": self.closed_legs,
                "trade_logs": self.trade_logs,
                "adjustment_history": self.adjustment_history,
                "session_history": self.session_history[:50],
                "config_updated_at": self.config_updated_at,
            }
            with open(self.state_file, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2)
        except Exception as e:
            print(f"[DeltaNeutral] Error saving state: {e}")

    def _load_persisted_state(self):
        try:
            if not self.state_file.exists():
                return
            with open(self.state_file, "r", encoding="utf-8") as f:
                data = json.load(f)

            self.lots = max(1, int(data.get("lots", 1)))
            if "margin_per_lot" in data:
                try:
                    mpl_val = float(data.get("margin_per_lot", 100000.0))
                    if mpl_val > 0:
                        self.margin_per_lot = round(mpl_val, 6)
                except Exception:
                    pass
            if "expense_rate_pct" in data:
                self.expense_rate_pct = max(0.0, float(data.get("expense_rate_pct", 0.13935)))
            if "profit_lock_margin_pct" in data:
                try:
                    self.profit_lock_margin_pct = max(0.01, min(100.0, round(float(data.get("profit_lock_margin_pct", 0.75)), 4)))
                except Exception:
                    pass
            self.tomorrow_is_holiday = bool(data.get("tomorrow_is_holiday", False))
            self.custom_holidays = list(data.get("custom_holidays", []))
            self.session_history = list(data.get("session_history", []))

            today_str = datetime.now(IST).strftime("%Y-%m-%d")
            if data.get("session_date") == today_str:
                self.session_date = today_str
                self.is_active = bool(data.get("is_active", False))
                self.state = data.get("state", "IDLE")
                self.last_status_message = data.get("last_status_message", self.last_status_message)
                self.last_error = data.get("last_error")
                self.entry_done_today = bool(data.get("entry_done_today", False))
                self.adjustment_count = int(data.get("adjustment_count", 0))
                self.last_adjustment_time = str(data.get("last_adjustment_time") or "")
                self.entry_spot = data.get("entry_spot")
                self.active_instrument = self.fixed_instrument or data.get("active_instrument")
                self.active_lots = max(0, int(data.get("active_lots", self.lots)))
                self.entry_lots = max(0, int(data.get("entry_lots", self.active_lots if (data.get("entry_done_today") or data.get("legs")) else 0)))
                self.active_lot_size = int(data.get("active_lot_size", 20 if self.active_instrument == "SENSEX" else 65))
                self.active_qty = int(data.get("active_qty", self.active_lots * self.active_lot_size))
                self.active_min_p = float(data.get("active_min_p", 0.0))
                self.initial_credit = float(data.get("initial_credit", 0.0))
                self.profit_lock_target = float(data.get("profit_lock_target", 0.0))
                self.profit_lock_baseline = float(data.get("profit_lock_baseline", 0.0))
                loaded_legs = data.get("legs", {})
                for k in ("short_ce", "short_pe", "hedge_ce", "hedge_pe"):
                    self.legs[k] = loaded_legs.get(k)
                if self.has_open_legs() or self.entry_done_today:
                    self.profit_lock_target = self._compute_profit_lock_target()
                self.realized_pnl = float(data.get("realized_pnl", 0.0))
                self.unrealized_pnl = float(data.get("unrealized_pnl", 0.0))
                self.day_net_pnl = float(data.get("day_net_pnl", 0.0))
                self.day_max_profit = (
                    float(data["day_max_profit"]) if data.get("day_max_profit") is not None else None
                )
                self.day_max_loss = (
                    float(data["day_max_loss"]) if data.get("day_max_loss") is not None else None
                )
                self.day_max_profit_time = str(data.get("day_max_profit_time") or "")
                self.day_max_loss_time = str(data.get("day_max_loss_time") or "")
                self.closed_legs = list(data.get("closed_legs", []))
                self.trade_logs = list(data.get("trade_logs", []))
                self.adjustment_history = list(data.get("adjustment_history", []))
                if not self.last_adjustment_time:
                    self.last_adjustment_time = self._infer_last_adjustment_time()
                self._recompute_metrics()
                print(
                    f"[DeltaNeutral] Restored today's session ({today_str}): state={self.state}, "
                    f"active={self.is_active}, adjustments={self.adjustment_count}"
                )
        except Exception as e:
            print(f"[DeltaNeutral] Error loading persisted state: {e}")

    def _roll_new_day_if_needed(self):
        today_str = datetime.now(IST).strftime("%Y-%m-%d")
        if self.session_date == today_str:
            return
        # Archive previous day's trades & P&L before resetting counters
        if self.trade_logs or self.entry_done_today:
            self._sync_trade_logs_csv(target_date=self.session_date, rows_for_date=self.trade_logs)
            if self.session_date not in self.calendar_history:
                self.save_day_to_calendar({"date": self.session_date})
        # Reset day-specific counters on date rollover; preserve user lots & holidays
        self.session_date = today_str
        self.entry_done_today = False
        self.adjustment_count = 0
        self.last_adjustment_time = ""
        self.entry_spot = None
        self.active_instrument = self.fixed_instrument
        self.entry_lots = 0
        self.active_lots = self.lots
        self.active_lot_size = 20 if self.fixed_instrument == "SENSEX" else 65
        self.active_qty = self.lots * self.active_lot_size
        self.active_min_p = 0.0
        self.initial_credit = 0.0
        self.profit_lock_target = 0.0
        self.profit_lock_baseline = 0.0
        self.legs = {"short_ce": None, "short_pe": None, "hedge_ce": None, "hedge_pe": None}
        self.higher_side = None
        self.lower_side = None
        self.h_ltp = 0.0
        self.l_ltp = 0.0
        self.delta_diff_pct = 0.0
        self.realized_pnl = 0.0
        self.unrealized_pnl = 0.0
        self.day_net_pnl = 0.0
        self.net_pnl_after_expenses = 0.0
        self.day_max_profit = None
        self.day_max_loss = None
        self.day_max_profit_time = ""
        self.day_max_loss_time = ""
        self._last_extrema_save_ts = 0.0
        self._profit_lock_candidate_since = None
        self._pending_ltp_jumps.clear()
        self.expense_summary = self._empty_expense_summary()
        self.closed_legs = []
        self.trade_logs = []
        self.adjustment_history = []
        self.last_error = None
        if self.is_active:
            self.state = "ARMED_WAITING_0916"
            self.last_status_message = "New trading day detected. Armed and waiting for 09:16:00 IST entry."
        else:
            self.state = "IDLE"
            self.last_status_message = "New trading day initialized in Standby."
        self._save_persisted_state()

    # ------------------------------------------------------------------
    # Symbol / Chain / Contract Helpers
    # ------------------------------------------------------------------
    def _effective_lots(self, lots: Optional[int] = None) -> int:
        peak_lots = max(self.entry_lots, self.active_lots)
        return max(
            1,
            int(lots if lots is not None else (peak_lots if (self.has_open_legs() or self.entry_done_today) else self.lots)),
        )

    def _infer_last_adjustment_time(self) -> str:
        if self.last_adjustment_time:
            return self.last_adjustment_time
        if self.adjustment_count <= 0 or not self.adjustment_history:
            return ""
        non_adj_types = {
            "INITIAL_ENTRY",
            "PARTIAL_BOOK",
            "MANUAL_SQUARE_OFF",
            "PROFIT_LOCK_MARGIN",
            "PROFIT_LOCK_75",
            "EOD_1520",
        }
        for item in self.adjustment_history:
            typ = str(item.get("type") or "")
            step = int(item.get("step") or 0)
            if typ not in non_adj_types and step > 0 and item.get("time"):
                return str(item.get("time"))
        return ""

    def _compute_profit_lock_target(self, lots: Optional[int] = None) -> float:
        effective_lots = self._effective_lots(lots)
        return round(effective_lots * float(self.margin_per_lot) * (float(self.profit_lock_margin_pct) / 100.0), 2)

    def seconds_until_next_boundary(self, ref_dt: Optional[datetime] = None) -> Optional[float]:
        """Returns seconds until next scheduled 09:16:00 entry or 15:20:00 EOD exit if active today."""
        if not self.is_active:
            return None
        now = ref_dt or datetime.now(IST)
        target_str = None
        if not self.entry_done_today and not self.has_open_legs():
            target_str = self.entry_time
        elif self.has_open_legs():
            target_str = self.eod_exit_time
        if not target_str:
            return None
        hh, mm, ss = (int(x) for x in target_str.split(":"))
        target_dt = now.replace(hour=hh, minute=mm, second=ss, microsecond=0)
        diff = (target_dt - now).total_seconds()
        return diff if diff > 0 else 0.0

    def has_open_legs(self) -> bool:
        return any(self.legs.get(k) is not None for k in ("short_ce", "short_pe", "hedge_ce", "hedge_pe"))

    def get_locked_fyers_symbols(self) -> List[str]:
        syms = []
        for k in ("short_ce", "short_pe", "hedge_ce", "hedge_pe"):
            leg = self.legs.get(k)
            if leg and leg.get("fyers_symbol"):
                syms.append(leg["fyers_symbol"])
        return syms

    def _ensure_ws_subscribed(self):
        syms = tuple(sorted(self.get_locked_fyers_symbols()))
        if syms and syms != self._last_ws_sync_syms:
            self._last_ws_sync_syms = syms
            try:
                from fyers_ws_manager import fyers_ws_manager
                if fyers_ws_manager.is_running:
                    fyers_ws_manager.sync_new_symbols()
            except Exception:
                pass

    def _get_live_leg_ltp(
        self,
        leg: Dict[str, Any],
        leg_key: Optional[str] = None,
        bypass_spike_guard: bool = False,
    ) -> float:
        inst = leg.get("instrument", self.active_instrument or "NIFTY")
        strike = leg.get("strike")
        opt_type = leg.get("opt_type", "CE")
        fyers_sym = leg.get("fyers_symbol", "")
        symbol = leg.get("symbol", "")

        raw_ltp = option_chain_engine.get_position_ltp(inst, strike, opt_type, fyers_sym or symbol)
        prev_ltp = float(leg.get("current_ltp") or leg.get("entry_price") or 0.0)
        if raw_ltp is not None and raw_ltp > 0:
            ltp_val = float(raw_ltp)
            if not bypass_spike_guard and leg_key and prev_ltp > 0:
                jump_thresh = max(50.0, prev_ltp * 4.0)
                if ltp_val > jump_thresh:
                    now_ts = time.time()
                    pending = self._pending_ltp_jumps.get(leg_key)
                    if pending is None or (now_ts - pending[1]) > 10.0:
                        self._pending_ltp_jumps[leg_key] = (ltp_val, now_ts)
                        return prev_ltp
                    if (now_ts - pending[1]) < 1.0:
                        return prev_ltp
                self._pending_ltp_jumps.pop(leg_key, None)
            elif leg_key:
                self._pending_ltp_jumps.pop(leg_key, None)
            return ltp_val
        return prev_ltp

    def _resolve_fyers_and_xts(self, inst: str, strike: int, opt_type: str, chain: Dict[int, Any]) -> Dict[str, Any]:
        """Resolves both XTS TradingSymbol/token and FYERS symbol/LTP for a given strike."""
        contract = instrument_master.find_contract(inst, strike, opt_type)
        xts_symbol = contract.get("TradingSymbol") if contract else f"{inst} {strike} {opt_type}"
        token = int(contract.get("token", 0)) if contract else 0
        segment = contract.get("segment", "BSEFO" if inst == "SENSEX" else "NSEFO") if contract else ("BSEFO" if inst == "SENSEX" else "NSEFO")

        row = chain.get(strike)
        fyers_sym = ""
        ltp = 0.0
        if row:
            fyers_sym = row.ce_symbol if opt_type == "CE" else row.pe_symbol
            ltp = float(row.ce_ltp if opt_type == "CE" else row.pe_ltp)

        if not fyers_sym:
            fyers_sym = option_chain_engine.resolve_fyers_symbol_for_position(inst, strike, opt_type, xts_symbol) or ""

        if ltp <= 0 and fyers_sym:
            ltp = float(option_chain_engine.extra_symbol_ltps.get(fyers_sym, 0.0) or 0.0)

        return {
            "instrument": inst,
            "strike": int(strike),
            "opt_type": opt_type,
            "symbol": xts_symbol,
            "fyers_symbol": fyers_sym,
            "token": token,
            "segment": segment,
            "ltp": ltp,
            "has_contract": bool(contract and token > 0),
        }

    def _list_listed_strikes(self, inst: str, opt_type: str, chain: Dict[int, Any]) -> List[int]:
        """Lists available strikes from instrument_master (nearest active expiry) or chain fallback."""
        instrument_master.ensure_loaded()
        und = inst.upper()
        opt = opt_type.upper()
        today_str = datetime.now(IST).strftime("%Y-%m-%d")

        # Find nearest expiry in catalog for this underlying
        expiries = set()
        strike_exp_map: Dict[int, set] = {}
        prefix = f"{und}_"
        suffix = f"_{opt}"
        for key, series in instrument_master.catalog.items():
            if key.startswith(prefix) and key.endswith(suffix) and series:
                try:
                    stk = int(key[len(prefix):-len(suffix)])
                except ValueError:
                    continue
                for s in series:
                    exp = s.get("expiry", "")
                    if exp >= today_str:
                        expiries.add(exp)
                        strike_exp_map.setdefault(stk, set()).add(exp)

        if expiries:
            nearest_exp = sorted(expiries)[0]
            listed = sorted([stk for stk, exps in strike_exp_map.items() if nearest_exp in exps])
            if listed:
                return listed

        return sorted(int(k) for k in chain.keys())

    # ------------------------------------------------------------------
    # Strike Selection Algorithms (Confirmed Rules)
    # ------------------------------------------------------------------
    def _select_entry_short_strike(
        self,
        inst: str,
        opt_type: str,
        spot: float,
        min_p: float,
        max_p: float,
        chain: Dict[int, Any],
    ) -> Optional[Dict[str, Any]]:
        """
        09:16 Short Strike Selection:
        - Strictly OTM with LTP > 0 (CE > Spot, PE < Spot)
        - Filter min_p <= LTP <= max_p -> pick highest LTP (tie: closest to Spot)
        - Fallback if none in range -> pick OTM strike with minimum distance to [min_p, max_p]
        """
        candidates: List[Dict[str, Any]] = []
        for strike, row in chain.items():
            if opt_type == "CE" and strike <= spot:
                continue
            if opt_type == "PE" and strike >= spot:
                continue
            ltp = float(row.ce_ltp if opt_type == "CE" else row.pe_ltp)
            if ltp <= 0:
                continue
            info = self._resolve_fyers_and_xts(inst, int(strike), opt_type, chain)
            if not info["has_contract"]:
                continue
            info["ltp"] = ltp
            candidates.append(info)

        if not candidates:
            return None

        in_range = [c for c in candidates if min_p <= c["ltp"] <= max_p]
        if in_range:
            in_range.sort(key=lambda c: (c["ltp"], -abs(c["strike"] - spot)), reverse=True)
            return in_range[0]

        # Fallback: minimum distance to range boundaries [min_p, max_p]
        candidates.sort(
            key=lambda c: (
                min(abs(c["ltp"] - min_p), abs(c["ltp"] - max_p)),
                -c["ltp"],
                abs(c["strike"] - spot),
            )
        )
        return candidates[0]

    def _select_entry_hedge_strike(
        self,
        inst: str,
        opt_type: str,
        sell_strike: int,
        hedge_offset: int,
        chain: Dict[int, Any],
    ) -> Optional[Dict[str, Any]]:
        """
        09:16 Fixed Hedge Selection:
        - Target = sell_strike + hedge_offset (CE) or sell_strike - hedge_offset (PE)
        - Snap to nearest listed strike in instrument_master (tie-break: further OTM).
        """
        target_strike = sell_strike + hedge_offset if opt_type == "CE" else sell_strike - hedge_offset
        listed = self._list_listed_strikes(inst, opt_type, chain)
        if listed:
            # Further OTM tie-break: higher strike for CE (-s), lower strike for PE (+s)
            listed_sorted = sorted(
                listed,
                key=lambda s: (abs(s - target_strike), -s if opt_type == "CE" else s),
            )
            chosen_strike = int(listed_sorted[0])
        else:
            chosen_strike = int(target_strike)

        info = self._resolve_fyers_and_xts(inst, chosen_strike, opt_type, chain)
        if not info["has_contract"]:
            return None
        return info

    def _step_one_strike_further_otm(
        self,
        inst: str,
        opt_type: str,
        current_strike: int,
        chain: Dict[int, Any],
    ) -> Optional[Dict[str, Any]]:
        """
        Conservative Higher-Side Step:
        Literally steps 1 strike further OTM from current_strike:
          - CE: current_strike + step (+50 NIFTY / +100 SENSEX)
          - PE: current_strike - step (-50 NIFTY / -100 SENSEX)
        Falls back to nearest listed strike strictly further OTM if exact step isn't listed.
        """
        step = 50 if inst == "NIFTY" else 100
        target_strike = current_strike + step if opt_type == "CE" else current_strike - step
        listed = self._list_listed_strikes(inst, opt_type, chain)

        chosen_strike = int(target_strike)
        if listed:
            if opt_type == "CE":
                further = [s for s in listed if s > current_strike]
                if target_strike in further:
                    chosen_strike = int(target_strike)
                elif further:
                    chosen_strike = int(min(further))
            else:
                further = [s for s in listed if s < current_strike]
                if target_strike in further:
                    chosen_strike = int(target_strike)
                elif further:
                    chosen_strike = int(max(further))

        info = self._resolve_fyers_and_xts(inst, chosen_strike, opt_type, chain)
        if not info["has_contract"]:
            return None
        return info

    def _select_adjustment_short_strike(
        self,
        inst: str,
        opt_type: str,
        spot: float,
        target_premium: float,
        morning_hedge_strike: int,
        chain: Dict[int, Any],
    ) -> Optional[Dict[str, Any]]:
        """
        Adjustment Short Strike Selection (#1 Aggressive & #2+ Conservative):
        - Strictly OTM AND strictly inside fixed morning hedge strike:
            CE: spot < strike < morning_hedge_strike
            PE: morning_hedge_strike < strike < spot
        - Valid quote (LTP > 0) and valid contract.
        - NO strike exclusion.
        - Closest to target_premium; tie-break: HIGHER premium (-ltp), then closest to Spot.
        """
        candidates: List[Dict[str, Any]] = []
        for strike, row in chain.items():
            stk = int(strike)
            if opt_type == "CE":
                if not (spot < stk < morning_hedge_strike):
                    continue
                ltp = float(row.ce_ltp)
            else:
                if not (morning_hedge_strike < stk < spot):
                    continue
                ltp = float(row.pe_ltp)

            if ltp <= 0:
                continue
            info = self._resolve_fyers_and_xts(inst, stk, opt_type, chain)
            if not info["has_contract"]:
                continue
            info["ltp"] = ltp
            candidates.append(info)

        if not candidates:
            return None

        candidates.sort(
            key=lambda c: (
                round(abs(c["ltp"] - target_premium), 4),
                -c["ltp"],
                abs(c["strike"] - spot),
            )
        )
        return candidates[0]

    # ------------------------------------------------------------------
    # Pure XTS Execution Helpers
    # ------------------------------------------------------------------
    async def _ensure_xts_connected(self) -> Tuple[bool, str]:
        if xts_client.is_connected:
            return True, "Connected"
        if xts_client.app_key and xts_client.secret_key:
            res = await xts_client.login()
            if res.get("success") or xts_client.is_connected:
                return True, "Reconnected"
            return False, res.get("message", "XTS login failed")
        return False, "XTS credentials not configured"

    async def _ensure_hedge_quotes_loaded(self, hedge_infos: List[Dict[str, Any]]) -> None:
        """Fetches live LTP for deep OTM hedges via FYERS REST if missing from chain_cache."""
        missing_syms = [h["fyers_symbol"] for h in hedge_infos if h.get("fyers_symbol") and float(h.get("ltp") or 0) <= 0]
        if not missing_syms:
            return
        try:
            from fyers_client import fyers_client_wrapper
            if fyers_client_wrapper.is_connected:
                await asyncio.to_thread(
                    option_chain_engine.sync_extra_position_quotes,
                    fyers_client_wrapper,
                    missing_syms,
                )
                for h in hedge_infos:
                    fs = h.get("fyers_symbol")
                    if fs and float(h.get("ltp") or 0) <= 0:
                        q_ltp = float(option_chain_engine.extra_symbol_ltps.get(fs, 0.0) or 0.0)
                        if q_ltp > 0:
                            h["ltp"] = q_ltp
        except Exception as e:
            print(f"[DeltaNeutral] Extra hedge quote fetch warning: {e}")

    async def _place_xts_leg_fast(
        self,
        info: Dict[str, Any],
        action: str,
        qty: int,
        lots: int,
        tag: str,
        fallback_ltp: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Places a pure XTS live order (`is_paper=False`) immediately without waiting for orderbook polling."""
        ltp_ref = float(fallback_ltp if fallback_ltp is not None else info.get("ltp") or 1.0)
        ltp_ref = max(0.5, round(ltp_ref, 2))
        req = OrderRequest(
            symbol=info["symbol"],
            action=action.upper(),
            qty=qty,
            lots=lots,
            current_ltp=ltp_ref,
            instrument=info["instrument"],
            is_paper=False,
            use_hedge=False,
            strike=info["strike"],
            opt_type=info["opt_type"],
            tag=tag,
        )
        res = await execution_engine.execute_order(req)
        if not res.get("success"):
            return {
                "success": False,
                "message": res.get("message", "XTS order rejected"),
                "fill_price": ltp_ref,
                "filled_qty": 0,
                "order_count": 0,
                "order_ids": [],
                "slices": [],
                "qty": qty,
                "ltp_ref": ltp_ref,
                "raw": res,
            }

        slices = res.get("slices") or []
        order_ids = [str(s.get("order_id")) for s in slices if isinstance(s, dict) and s.get("order_id")]
        order_count = max(1, len(slices)) if slices else 1
        return {
            "success": True,
            "message": res.get("message", "Order placed"),
            "fill_price": round(ltp_ref, 2),
            "filled_qty": qty,
            "order_count": order_count,
            "order_ids": order_ids,
            "slices": slices,
            "qty": qty,
            "ltp_ref": ltp_ref,
            "raw": res,
        }

    async def _resolve_leg_fill(
        self,
        dispatch_res: Dict[str, Any],
        wait_seconds: float = 2.0,
    ) -> Dict[str, Any]:
        """Resolves actual XTS average fill price after orders have already been dispatched."""
        if not dispatch_res.get("success"):
            return dispatch_res
        ltp_ref = float(dispatch_res.get("ltp_ref") or dispatch_res.get("fill_price") or 1.0)
        slices = dispatch_res.get("slices") or []
        fill_info = await execution_engine.resolve_order_fills(
            slices,
            fallback_ltp=ltp_ref,
            is_paper=False,
            wait_seconds=wait_seconds,
        )
        filled_qty = int(fill_info.get("filled_qty") or dispatch_res.get("qty") or 0)
        fill_price = float(fill_info.get("avg_fill_price") or ltp_ref)
        if fill_price <= 0:
            fill_price = ltp_ref
        return {
            **dispatch_res,
            "fill_price": round(fill_price, 2),
            "filled_qty": filled_qty,
        }

    async def _place_xts_leg_and_resolve(
        self,
        info: Dict[str, Any],
        action: str,
        qty: int,
        lots: int,
        tag: str,
        fallback_ltp: Optional[float] = None,
        wait_seconds: float = 2.5,
    ) -> Dict[str, Any]:
        """Places a pure XTS live order (`is_paper=False`) and resolves actual fill price."""
        dispatch_res = await self._place_xts_leg_fast(info, action, qty, lots, tag, fallback_ltp=fallback_ltp)
        return await self._resolve_leg_fill(dispatch_res, wait_seconds=wait_seconds)

    def _build_leg_record(
        self,
        info: Dict[str, Any],
        role: str,
        side: str,
        qty: int,
        lots: int,
        entry_price: float,
    ) -> Dict[str, Any]:
        return {
            "role": role,  # SHORT | HEDGE
            "side": side,  # SELL | BUY
            "instrument": info["instrument"],
            "strike": int(info["strike"]),
            "opt_type": info["opt_type"],
            "symbol": info["symbol"],
            "fyers_symbol": info.get("fyers_symbol", ""),
            "token": int(info.get("token", 0)),
            "qty": int(qty),
            "lots": int(lots),
            "entry_price": round(float(entry_price), 2),
            "current_ltp": round(float(info.get("ltp") or entry_price), 2),
            "entry_time": datetime.now(IST).strftime("%H:%M:%S"),
            "pnl": 0.0,
        }

    def _record_closed_leg(self, leg: Dict[str, Any], exit_price: float, reason: str, qty_override: Optional[int] = None) -> float:
        qty = int(qty_override if qty_override is not None else leg["qty"])
        entry_p = float(leg["entry_price"])
        exit_p = float(exit_price)
        if leg["side"] == "SELL":
            pnl = round((entry_p - exit_p) * qty, 2)
        else:
            pnl = round((exit_p - entry_p) * qty, 2)

        self.realized_pnl = round(self.realized_pnl + pnl, 2)
        self.closed_legs.insert(0, {
            "role": leg["role"],
            "side": leg["side"],
            "instrument": leg["instrument"],
            "strike": leg["strike"],
            "opt_type": leg["opt_type"],
            "symbol": leg["symbol"],
            "qty": qty,
            "entry_price": entry_p,
            "exit_price": round(exit_p, 2),
            "entry_time": leg.get("entry_time"),
            "exit_time": datetime.now(IST).strftime("%H:%M:%S"),
            "pnl": pnl,
            "reason": reason,
        })
        return pnl

    def _recompute_metrics(self, record_extrema: Optional[bool] = None, bypass_spike_guard: bool = False):
        unrl = 0.0
        for k in ("short_ce", "short_pe", "hedge_ce", "hedge_pe"):
            leg = self.legs.get(k)
            if not leg:
                continue
            ltp = self._get_live_leg_ltp(leg, leg_key=k, bypass_spike_guard=bypass_spike_guard)
            leg["current_ltp"] = round(ltp, 2)
            qty = int(leg["qty"])
            entry_p = float(leg["entry_price"])
            if leg["side"] == "SELL":
                leg["pnl"] = round((entry_p - ltp) * qty, 2)
            else:
                leg["pnl"] = round((ltp - entry_p) * qty, 2)
            unrl += leg["pnl"]

        self.unrealized_pnl = round(unrl, 2)
        self.day_net_pnl = round(self.realized_pnl + self.unrealized_pnl, 2)
        self.expense_summary = self._compute_day_expense_summary()
        self.net_pnl_after_expenses = round(
            self.day_net_pnl - float(self.expense_summary.get("total_expenses") or 0.0), 2
        )

        should_record_extrema = self.has_open_legs() if record_extrema is None else bool(record_extrema)
        if should_record_extrema:
            gross_now = round(float(self.day_net_pnl), 2)
            now_hms = datetime.now(IST).strftime("%H:%M:%S")
            extrema_updated = False
            if self.day_max_profit is None or gross_now > self.day_max_profit:
                self.day_max_profit = gross_now
                self.day_max_profit_time = now_hms
                extrema_updated = True
            if self.day_max_loss is None or gross_now < self.day_max_loss:
                self.day_max_loss = gross_now
                self.day_max_loss_time = now_hms
                extrema_updated = True
            if extrema_updated and (time.time() - self._last_extrema_save_ts) >= 5.0:
                self._last_extrema_save_ts = time.time()
                self._save_persisted_state()

        sce = self.legs.get("short_ce")
        spe = self.legs.get("short_pe")
        if sce and spe:
            ce_ltp = float(sce.get("current_ltp") or 0.0)
            pe_ltp = float(spe.get("current_ltp") or 0.0)
            if ce_ltp >= pe_ltp:
                self.h_ltp = ce_ltp
                self.l_ltp = pe_ltp
                self.higher_side = "CE"
                self.lower_side = "PE"
            else:
                self.h_ltp = pe_ltp
                self.l_ltp = ce_ltp
                self.higher_side = "PE"
                self.lower_side = "CE"

            if self.l_ltp > 0:
                self.delta_diff_pct = round(((self.h_ltp - self.l_ltp) / self.l_ltp) * 100.0, 2)
            else:
                self.delta_diff_pct = 0.0
        else:
            self.h_ltp = 0.0
            self.l_ltp = 0.0
            self.higher_side = None
            self.lower_side = None
            self.delta_diff_pct = 0.0

    # ------------------------------------------------------------------
    # Core Lifecycle Actions: Entry, Adjustments, Square Off
    # ------------------------------------------------------------------
    async def _execute_initial_entry(self, schedule: Dict[str, Any], chain: Dict[int, Any], spot: float):
        if self.entry_done_today or self.has_open_legs():
            return

        inst = schedule["instrument"]
        min_p = float(schedule["min_p"])
        max_p = float(schedule["max_p"])
        hedge_offset = int(schedule["hedge_offset"])
        lots = max(1, int(self.lots))
        lot_size = int(schedule["lot_size"])
        qty = lots * lot_size

        xts_ok, xts_msg = await self._ensure_xts_connected()
        if not xts_ok:
            self.last_error = f"Entry blocked — XTS not connected: {xts_msg}"
            self.last_status_message = self.last_error
            self._save_persisted_state()
            return

        short_ce_info = self._select_entry_short_strike(inst, "CE", spot, min_p, max_p, chain)
        short_pe_info = self._select_entry_short_strike(inst, "PE", spot, min_p, max_p, chain)
        if not short_ce_info or not short_pe_info:
            self.last_error = f"Could not resolve valid OTM CE/PE entry strikes for {inst} at spot {spot:.2f}."
            self.last_status_message = self.last_error
            self._save_persisted_state()
            return

        hedge_ce_info = self._select_entry_hedge_strike(inst, "CE", short_ce_info["strike"], hedge_offset, chain)
        hedge_pe_info = self._select_entry_hedge_strike(inst, "PE", short_pe_info["strike"], hedge_offset, chain)
        if not hedge_ce_info or not hedge_pe_info:
            self.last_error = f"Could not resolve valid listed hedge contracts (±{hedge_offset}) in InstrumentMaster."
            self.last_status_message = self.last_error
            self._save_persisted_state()
            return

        await self._ensure_hedge_quotes_loaded([hedge_ce_info, hedge_pe_info])

        # 1. BUY BOTH FIXED HEDGES FIRST (Fast millisecond dispatch — NO orderbook polling in between)
        self.last_status_message = (
            f"Firing BUY hedges first, then selling short strangle: {hedge_ce_info['strike']} CE & {hedge_pe_info['strike']} PE..."
        )
        hce_fast, hpe_fast = await asyncio.gather(
            self._place_xts_leg_fast(hedge_ce_info, "BUY", qty, lots, "DELTA_NEUTRAL_HEDGE_BUY"),
            self._place_xts_leg_fast(hedge_pe_info, "BUY", qty, lots, "DELTA_NEUTRAL_HEDGE_BUY"),
        )

        # Rollback if one hedge failed
        if not hce_fast["success"] or not hpe_fast["success"]:
            hce_res, hpe_res = await asyncio.gather(
                self._resolve_leg_fill(hce_fast),
                self._resolve_leg_fill(hpe_fast),
            )
            err_parts = []
            if hce_res["success"]:
                self._record_trade_log(
                    inst, hedge_ce_info["symbol"], hedge_ce_info["strike"], "CE", "HEDGE", "BUY",
                    "INITIAL_ENTRY_HEDGE", lots, qty, hce_res["fill_price"], spot=spot,
                    tag="DELTA_NEUTRAL_HEDGE_BUY", order_ids=hce_res.get("order_ids"), order_count=hce_res.get("order_count"),
                )
                rb_ce = await self._place_xts_leg_and_resolve(
                    hedge_ce_info, "SELL", qty, lots, "DELTA_NEUTRAL_HEDGE_ROLLBACK_EXIT", hce_res["fill_price"]
                )
                if rb_ce.get("success"):
                    rb_pnl = round((rb_ce["fill_price"] - hce_res["fill_price"]) * qty, 2)
                    self.realized_pnl = round(self.realized_pnl + rb_pnl, 2)
                    self._record_trade_log(
                        inst, hedge_ce_info["symbol"], hedge_ce_info["strike"], "CE", "HEDGE", "SELL",
                        "HEDGE_ROLLBACK_EXIT", lots, qty, rb_ce["fill_price"], gross_pnl=rb_pnl, spot=spot,
                        tag="DELTA_NEUTRAL_HEDGE_ROLLBACK_EXIT", order_ids=rb_ce.get("order_ids"), order_count=rb_ce.get("order_count"),
                    )
            else:
                err_parts.append(f"CE Hedge: {hce_res['message']}")
            if hpe_res["success"]:
                self._record_trade_log(
                    inst, hedge_pe_info["symbol"], hedge_pe_info["strike"], "PE", "HEDGE", "BUY",
                    "INITIAL_ENTRY_HEDGE", lots, qty, hpe_res["fill_price"], spot=spot,
                    tag="DELTA_NEUTRAL_HEDGE_BUY", order_ids=hpe_res.get("order_ids"), order_count=hpe_res.get("order_count"),
                )
                rb_pe = await self._place_xts_leg_and_resolve(
                    hedge_pe_info, "SELL", qty, lots, "DELTA_NEUTRAL_HEDGE_ROLLBACK_EXIT", hpe_res["fill_price"]
                )
                if rb_pe.get("success"):
                    rb_pnl = round((rb_pe["fill_price"] - hpe_res["fill_price"]) * qty, 2)
                    self.realized_pnl = round(self.realized_pnl + rb_pnl, 2)
                    self._record_trade_log(
                        inst, hedge_pe_info["symbol"], hedge_pe_info["strike"], "PE", "HEDGE", "SELL",
                        "HEDGE_ROLLBACK_EXIT", lots, qty, rb_pe["fill_price"], gross_pnl=rb_pnl, spot=spot,
                        tag="DELTA_NEUTRAL_HEDGE_ROLLBACK_EXIT", order_ids=rb_pe.get("order_ids"), order_count=rb_pe.get("order_count"),
                    )
            else:
                err_parts.append(f"PE Hedge: {hpe_res['message']}")

            self.last_error = f"Hedge entry failed ({' | '.join(err_parts)}). Short strangle aborted."
            self.last_status_message = self.last_error
            self.is_active = False
            self.state = "PAUSED"
            self._recompute_metrics()
            self._save_persisted_state()
            self._sync_trade_logs_csv()
            return

        # 2. IMMEDIATELY SELL INITIAL CE & PE SHORT LEGS (~20ms after hedges leave socket, NO fill polling wait!)
        await asyncio.sleep(0.02)
        sce_fast, spe_fast = await asyncio.gather(
            self._place_xts_leg_fast(short_ce_info, "SELL", qty, lots, "DELTA_NEUTRAL_SHORT_SELL"),
            self._place_xts_leg_fast(short_pe_info, "SELL", qty, lots, "DELTA_NEUTRAL_SHORT_SELL"),
        )

        # 3. Resolve actual fill prices for all 4 legs concurrently AFTER all orders are already live
        hce_res, hpe_res, sce_res, spe_res = await asyncio.gather(
            self._resolve_leg_fill(hce_fast),
            self._resolve_leg_fill(hpe_fast),
            self._resolve_leg_fill(sce_fast),
            self._resolve_leg_fill(spe_fast),
        )

        # Record all opened legs cleanly (even if one short fails, track what opened so Square Off All works)
        self.active_instrument = inst
        self.entry_lots = lots
        self.active_lots = lots
        self.active_lot_size = lot_size
        self.active_qty = qty
        self.active_min_p = min_p
        self.entry_spot = round(spot, 2)
        self.entry_done_today = True
        self.adjustment_count = 0
        self.last_adjustment_time = ""

        self.legs["hedge_ce"] = self._build_leg_record(hedge_ce_info, "HEDGE", "BUY", qty, lots, hce_res["fill_price"])
        self.legs["hedge_pe"] = self._build_leg_record(hedge_pe_info, "HEDGE", "BUY", qty, lots, hpe_res["fill_price"])
        self._record_trade_log(
            inst, hedge_ce_info["symbol"], hedge_ce_info["strike"], "CE", "HEDGE", "BUY",
            "INITIAL_ENTRY", lots, qty, hce_res["fill_price"], spot=spot,
            tag="DELTA_NEUTRAL_HEDGE_BUY", order_ids=hce_res.get("order_ids"), order_count=hce_res.get("order_count"),
        )
        self._record_trade_log(
            inst, hedge_pe_info["symbol"], hedge_pe_info["strike"], "PE", "HEDGE", "BUY",
            "INITIAL_ENTRY", lots, qty, hpe_res["fill_price"], spot=spot,
            tag="DELTA_NEUTRAL_HEDGE_BUY", order_ids=hpe_res.get("order_ids"), order_count=hpe_res.get("order_count"),
        )

        if sce_res["success"]:
            self.legs["short_ce"] = self._build_leg_record(short_ce_info, "SHORT", "SELL", qty, lots, sce_res["fill_price"])
            self._record_trade_log(
                inst, short_ce_info["symbol"], short_ce_info["strike"], "CE", "SHORT", "SELL",
                "INITIAL_ENTRY", lots, qty, sce_res["fill_price"], spot=spot,
                tag="DELTA_NEUTRAL_SHORT_SELL", order_ids=sce_res.get("order_ids"), order_count=sce_res.get("order_count"),
            )
        if spe_res["success"]:
            self.legs["short_pe"] = self._build_leg_record(short_pe_info, "SHORT", "SELL", qty, lots, spe_res["fill_price"])
            self._record_trade_log(
                inst, short_pe_info["symbol"], short_pe_info["strike"], "PE", "SHORT", "SELL",
                "INITIAL_ENTRY", lots, qty, spe_res["fill_price"], spot=spot,
                tag="DELTA_NEUTRAL_SHORT_SELL", order_ids=spe_res.get("order_ids"), order_count=spe_res.get("order_count"),
            )

        if not sce_res["success"] or not spe_res["success"]:
            errs = []
            if not sce_res["success"]:
                errs.append(f"Short CE: {sce_res['message']}")
            if not spe_res["success"]:
                errs.append(f"Short PE: {spe_res['message']}")
            self.last_error = f"Partial entry alert ({' | '.join(errs)}). Automation paused — review & Square Off if needed."
            self.last_status_message = self.last_error
            self.is_active = False
            self.state = "PAUSED"
            self._recompute_metrics()
            self._ensure_ws_subscribed()
            self._save_persisted_state()
            self._sync_trade_logs_csv()
            return

        self.initial_credit = round((sce_res["fill_price"] + spe_res["fill_price"]) * qty, 2)
        self.profit_lock_target = self._compute_profit_lock_target(lots)

        self.last_error = None
        self.state = "IN_TRADE"
        self.last_status_message = (
            f"Entered {inst} Strangle ({lots}L={qty}q) @ Spot {spot:.2f}: "
            f"SELL {short_ce_info['strike']}CE ₹{sce_res['fill_price']:.2f} & "
            f"{short_pe_info['strike']}PE ₹{spe_res['fill_price']:.2f} | "
            f"Credit ₹{self.initial_credit:,.2f} ({self.profit_lock_margin_pct:g}% Margin Lock ₹{self.profit_lock_target:,.2f}) | "
            f"Hedges {hedge_ce_info['strike']}CE / {hedge_pe_info['strike']}PE."
        )
        self.adjustment_history.insert(0, {
            "step": 0,
            "type": "INITIAL_ENTRY",
            "time": datetime.now(IST).strftime("%H:%M:%S"),
            "spot": round(spot, 2),
            "actions": [
                {"side": "BUY", "text": f"BUY {hedge_ce_info['strike']}CE (Hedge) @ ₹{hce_res['fill_price']:.2f}"},
                {"side": "BUY", "text": f"BUY {hedge_pe_info['strike']}PE (Hedge) @ ₹{hpe_res['fill_price']:.2f}"},
                {"side": "SELL", "text": f"SELL {short_ce_info['strike']}CE @ ₹{sce_res['fill_price']:.2f}"},
                {"side": "SELL", "text": f"SELL {short_pe_info['strike']}PE @ ₹{spe_res['fill_price']:.2f}"},
            ],
            "details": self.last_status_message,
            "realized_pnl_after": self.realized_pnl,
        })
        self._profit_lock_candidate_since = None
        self._pending_ltp_jumps.clear()
        self._recompute_metrics()
        self._ensure_ws_subscribed()
        self._save_persisted_state()
        self._sync_trade_logs_csv()

    def _resolve_hybrid_band(self, active_min_p: float, now_hms: Optional[str] = None) -> Dict[str, Any]:
        """
        Time-Band Hybrid Switching:
        - 09:16–11:00 IST: Ceiling = 1.40 × min_p -> Aggressive if H <= Ceiling, else Conservative
        - 11:00–13:00 IST: Ceiling = 1.10 × min_p -> Aggressive if H <= Ceiling, else Conservative
        - 13:00–15:20 IST: Always Conservative (after Adj #1)
        """
        hms = now_hms or datetime.now(IST).strftime("%H:%M:%S")
        min_p = float(active_min_p or 0.0)
        if hms < self.hybrid_morning_end:
            window = "MORNING"
            window_label = "09:16–11:00"
            ceiling = round(min_p * self.morning_ceiling_mult, 2) if min_p > 0 else 0.0
            allow_hybrid = True
        elif hms < self.hybrid_midday_end:
            window = "MIDDAY"
            window_label = "11:00–13:00"
            ceiling = round(min_p * self.midday_ceiling_mult, 2) if min_p > 0 else 0.0
            allow_hybrid = True
        else:
            window = "AFTERNOON"
            window_label = "13:00–15:20"
            ceiling = 0.0
            allow_hybrid = False

        if self.adjustment_count == 0:
            next_mode = "AGGRESSIVE"
            reason = "FIRST_ADJ"
        elif allow_hybrid and ceiling > 0 and (self.h_ltp <= 0 or self.h_ltp <= ceiling):
            next_mode = "AGGRESSIVE"
            reason = "H_BELOW_CEILING"
        elif allow_hybrid:
            next_mode = "CONSERVATIVE"
            reason = "CEILING_BREACHED"
        else:
            next_mode = "CONSERVATIVE"
            reason = "AFTERNOON_CONSERVATIVE"

        return {
            "window": window,
            "window_label": window_label,
            "ceiling": ceiling,
            "allow_hybrid": allow_hybrid,
            "next_mode": next_mode,
            "reason": reason,
        }

    async def _execute_aggressive_adjustment(self, chain: Dict[int, Any], spot: float, mode_note: str = ""):
        """AGGRESSIVE adjustment: Close lower short leg, roll to OTM strike closest to H (inside morning hedge)."""
        inst = self.active_instrument
        lower_side = self.lower_side  # "CE" or "PE"
        higher_side = self.higher_side
        if not inst or lower_side not in ("CE", "PE"):
            return

        next_step = self.adjustment_count + 1
        lower_key = "short_ce" if lower_side == "CE" else "short_pe"
        hedge_key = "hedge_ce" if lower_side == "CE" else "hedge_pe"
        old_lower_leg = self.legs.get(lower_key)
        morning_hedge = self.legs.get(hedge_key)
        if not old_lower_leg or not morning_hedge:
            return

        target_premium = self.h_ltp
        new_short_info = self._select_adjustment_short_strike(
            inst=inst,
            opt_type=lower_side,
            spot=spot,
            target_premium=target_premium,
            morning_hedge_strike=int(morning_hedge["strike"]),
            chain=chain,
        )
        if not new_short_info:
            self.last_error = (
                f"Aggressive Adj #{next_step} skipped: No OTM {lower_side} strike strictly inside "
                f"morning hedge {morning_hedge['strike']} {lower_side} (Spot={spot:.2f})."
            )
            self.last_status_message = self.last_error
            self._save_persisted_state()
            return

        if int(new_short_info["strike"]) == int(old_lower_leg["strike"]):
            return

        qty = int(old_lower_leg["qty"])
        lots = int(old_lower_leg["lots"])
        old_ltp = float(old_lower_leg.get("current_ltp") or old_lower_leg["entry_price"])

        # 1. Close ONLY lower short leg FIRST (fast dispatch), wait 20ms, then sell new short leg immediately
        close_fast = await self._place_xts_leg_fast(
            {
                "instrument": inst,
                "strike": old_lower_leg["strike"],
                "opt_type": lower_side,
                "symbol": old_lower_leg["symbol"],
                "ltp": old_ltp,
            },
            action="BUY",
            qty=qty,
            lots=lots,
            tag=f"DELTA_NEUTRAL_ADJ{next_step}_EXIT_{lower_side}",
            fallback_ltp=old_ltp,
        )
        if not close_fast["success"]:
            self.last_error = f"Adj #{next_step} exit {old_lower_leg['strike']}{lower_side} failed: {close_fast['message']}"
            self.last_status_message = self.last_error
            self._save_persisted_state()
            return

        # 2. Immediately sell fresh lower-side OTM short leg closest to H (20ms yield, no polling delay)
        await asyncio.sleep(0.02)
        open_fast = await self._place_xts_leg_fast(
            new_short_info,
            action="SELL",
            qty=qty,
            lots=lots,
            tag=f"DELTA_NEUTRAL_ADJ{next_step}_SELL_{lower_side}",
        )
        close_res, open_res = await asyncio.gather(
            self._resolve_leg_fill(close_fast),
            self._resolve_leg_fill(open_fast),
        )

        action_label = f"ADJ_{next_step}_AGGRESSIVE"
        booked_pnl = self._record_closed_leg(old_lower_leg, close_res["fill_price"], action_label)
        self._record_trade_log(
            inst, old_lower_leg["symbol"], old_lower_leg["strike"], lower_side, "SHORT", "BUY",
            action_label, lots, qty, close_res["fill_price"], gross_pnl=booked_pnl, spot=spot,
            tag=f"DELTA_NEUTRAL_ADJ{next_step}_EXIT_{lower_side}", order_ids=close_res.get("order_ids"), order_count=close_res.get("order_count"),
        )
        self.legs[lower_key] = None
        if not open_res["success"]:
            self.last_error = (
                f"Adj #{next_step} re-entry {new_short_info['strike']}{lower_side} failed: {open_res['message']}. "
                f"Automation paused."
            )
            self.last_status_message = self.last_error
            self.is_active = False
            self.state = "PAUSED"
            self._recompute_metrics()
            self._save_persisted_state()
            self._sync_trade_logs_csv()
            return

        self.legs[lower_key] = self._build_leg_record(new_short_info, "SHORT", "SELL", qty, lots, open_res["fill_price"])
        self._record_trade_log(
            inst, new_short_info["symbol"], new_short_info["strike"], lower_side, "SHORT", "SELL",
            action_label, lots, qty, open_res["fill_price"], spot=spot,
            tag=f"DELTA_NEUTRAL_ADJ{next_step}_SELL_{lower_side}", order_ids=open_res.get("order_ids"), order_count=open_res.get("order_count"),
        )
        adj_time = datetime.now(IST).strftime("%H:%M:%S")
        self.adjustment_count = next_step
        self.last_adjustment_time = adj_time
        self.last_error = None
        note_suffix = f" [{mode_note}]" if mode_note else ""
        msg = (
            f"Adj #{next_step} AGGRESSIVE{note_suffix}: Diff {self.delta_diff_pct:.1f}% ≥ 90% | "
            f"Closed {old_lower_leg['strike']}{lower_side} @ ₹{close_res['fill_price']:.2f} (P&L {booked_pnl:+.2f}) → "
            f"Sold {new_short_info['strike']}{lower_side} @ ₹{open_res['fill_price']:.2f} (target H=₹{target_premium:.2f}). "
            f"{higher_side} leg & both hedges untouched."
        )
        self.last_status_message = msg
        self.adjustment_history.insert(0, {
            "step": next_step,
            "type": "AGGRESSIVE_ROLL_LOWER",
            "time": adj_time,
            "spot": round(spot, 2),
            "trigger_diff_pct": self.delta_diff_pct,
            "h_ltp": self.h_ltp,
            "l_ltp": self.l_ltp,
            "actions": [
                {"side": "BUY", "text": f"BUY {old_lower_leg['strike']}{lower_side} (Close) @ ₹{close_res['fill_price']:.2f}"},
                {"side": "SELL", "text": f"SELL {new_short_info['strike']}{lower_side} @ ₹{open_res['fill_price']:.2f}"},
            ],
            "details": msg,
            "realized_pnl_after": self.realized_pnl,
        })
        self._profit_lock_candidate_since = None
        self._pending_ltp_jumps.clear()
        self._recompute_metrics()
        self._ensure_ws_subscribed()
        self._save_persisted_state()
        self._sync_trade_logs_csv()

    async def _execute_conservative_adjustment(self, chain: Dict[int, Any], spot: float):
        """
        Adjustments #2, #3, #4... (CONSERVATIVE — Step Higher 1 Strike Further OTM & Match Lower):
        1. Higher side literally steps 1 strike further OTM (CE: +step, PE: -step) -> new_high_ltp
        2. If new_high_strike reaches/crosses its morning hedge strike, shift that hedge 1 strike further OTM
        3. Pick new Lower-side OTM short strike (inside lower morning hedge) closest to new_high_ltp (tie: higher LTP)
        4. Margin-safe execution: Buy shifted hedge first (if needed) -> Close old shorts (& old hedge) -> Sell new shorts
        """
        inst = self.active_instrument
        higher_side = self.higher_side
        lower_side = self.lower_side
        if not inst or higher_side not in ("CE", "PE") or lower_side not in ("CE", "PE"):
            return

        high_key = "short_ce" if higher_side == "CE" else "short_pe"
        low_key = "short_ce" if lower_side == "CE" else "short_pe"
        high_hedge_key = "hedge_ce" if higher_side == "CE" else "hedge_pe"
        low_hedge_key = "hedge_ce" if lower_side == "CE" else "hedge_pe"

        old_high_leg = self.legs.get(high_key)
        old_low_leg = self.legs.get(low_key)
        old_high_hedge = self.legs.get(high_hedge_key)
        low_hedge = self.legs.get(low_hedge_key)
        if not old_high_leg or not old_low_leg or not old_high_hedge or not low_hedge:
            return

        # 1. Literally step Higher side 1 strike further OTM
        new_high_info = self._step_one_strike_further_otm(
            inst=inst,
            opt_type=higher_side,
            current_strike=int(old_high_leg["strike"]),
            chain=chain,
        )
        if not new_high_info:
            self.last_error = (
                f"Conservative Adj #{self.adjustment_count + 1} skipped: Unable to resolve 1-strike further OTM "
                f"{higher_side} contract from {old_high_leg['strike']}."
            )
            self.last_status_message = self.last_error
            self._save_persisted_state()
            return

        # Ensure live LTP is loaded for new_high_info
        await self._ensure_hedge_quotes_loaded([new_high_info])
        if float(new_high_info.get("ltp") or 0.0) <= 0:
            self.last_error = (
                f"Conservative Adj #{self.adjustment_count + 1} waiting: No live quote yet for "
                f"{new_high_info['strike']}{higher_side}."
            )
            self.last_status_message = self.last_error
            self._save_persisted_state()
            return

        # 2. Check if Higher short strike hits/crosses its morning hedge -> shift hedge 1 strike further OTM
        old_hedge_strike = int(old_high_hedge["strike"])
        new_high_strike = int(new_high_info["strike"])
        hedge_shift_needed = (
            (higher_side == "CE" and new_high_strike >= old_hedge_strike)
            or (higher_side == "PE" and new_high_strike <= old_hedge_strike)
        )
        new_high_hedge_info: Optional[Dict[str, Any]] = None
        if hedge_shift_needed:
            new_high_hedge_info = self._step_one_strike_further_otm(
                inst=inst,
                opt_type=higher_side,
                current_strike=new_high_strike,
                chain=chain,
            )
            if not new_high_hedge_info:
                self.last_error = (
                    f"Conservative Adj #{self.adjustment_count + 1} skipped: Could not shift {higher_side} hedge "
                    f"1 strike further OTM past {new_high_strike}."
                )
                self.last_status_message = self.last_error
                self._save_persisted_state()
                return
            await self._ensure_hedge_quotes_loaded([new_high_hedge_info])

        # 3. Match Lower side OTM strike closest to new_high_info's live LTP
        lower_target = float(new_high_info["ltp"])
        new_low_info = self._select_adjustment_short_strike(
            inst=inst,
            opt_type=lower_side,
            spot=spot,
            target_premium=lower_target,
            morning_hedge_strike=int(low_hedge["strike"]),
            chain=chain,
        )
        if not new_low_info:
            self.last_error = (
                f"Conservative Adj #{self.adjustment_count + 1} skipped: No OTM {lower_side} strike "
                f"strictly inside morning hedge {low_hedge['strike']} {lower_side}."
            )
            self.last_status_message = self.last_error
            self._save_persisted_state()
            return

        qty = int(old_high_leg["qty"])
        lots = int(old_high_leg["lots"])
        old_high_ltp = float(old_high_leg.get("current_ltp") or old_high_leg["entry_price"])
        old_low_ltp = float(old_low_leg.get("current_ltp") or old_low_leg["entry_price"])
        same_lower_strike = (int(new_low_info["strike"]) == int(old_low_leg["strike"]))
        next_step = self.adjustment_count + 1

        # 4A. If hedge shift needed, BUY the new further-OTM hedge FIRST (fast dispatch, resolve fill later)
        buy_hedge_fast = None
        if hedge_shift_needed and new_high_hedge_info:
            buy_hedge_fast = await self._place_xts_leg_fast(
                new_high_hedge_info,
                action="BUY",
                qty=qty,
                lots=lots,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_HEDGE_SHIFT_BUY_{higher_side}",
            )
            if not buy_hedge_fast["success"]:
                self.last_error = (
                    f"Adj #{next_step} shifted hedge BUY {new_high_hedge_info['strike']}{higher_side} failed: "
                    f"{buy_hedge_fast['message']}. Existing legs kept untouched."
                )
                self.last_status_message = self.last_error
                self._save_persisted_state()
                return
            await asyncio.sleep(0.02)

        # 4B. Close old higher short leg (and lower short leg ONLY if its strike changed; plus old shifted hedge if applicable)
        close_tasks = [
            self._place_xts_leg_fast(
                {"instrument": inst, "strike": old_high_leg["strike"], "opt_type": higher_side, "symbol": old_high_leg["symbol"], "ltp": old_high_ltp},
                action="BUY", qty=qty, lots=lots,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_EXIT_{higher_side}", fallback_ltp=old_high_ltp,
            ),
        ]
        if not same_lower_strike:
            close_tasks.append(
                self._place_xts_leg_fast(
                    {"instrument": inst, "strike": old_low_leg["strike"], "opt_type": lower_side, "symbol": old_low_leg["symbol"], "ltp": old_low_ltp},
                    action="BUY", qty=qty, lots=lots,
                    tag=f"DELTA_NEUTRAL_ADJ{next_step}_EXIT_{lower_side}", fallback_ltp=old_low_ltp,
                )
            )
        if hedge_shift_needed:
            old_hedge_ltp = self._get_live_leg_ltp(old_high_hedge)
            close_tasks.append(
                self._place_xts_leg_fast(
                    {"instrument": inst, "strike": old_high_hedge["strike"], "opt_type": higher_side, "symbol": old_high_hedge["symbol"], "ltp": old_hedge_ltp},
                    action="SELL", qty=qty, lots=lots,
                    tag=f"DELTA_NEUTRAL_ADJ{next_step}_OLD_HEDGE_EXIT_{higher_side}", fallback_ltp=old_hedge_ltp,
                )
            )

        close_fast_results = await asyncio.gather(*close_tasks)
        res_idx = 0
        close_high_fast = close_fast_results[res_idx]
        res_idx += 1
        close_low_fast = None
        if not same_lower_strike:
            close_low_fast = close_fast_results[res_idx]
            res_idx += 1
        close_old_hedge_fast = close_fast_results[res_idx] if hedge_shift_needed else None

        # 4C. Immediately sell fresh short leg(s) if exits succeeded (20ms yield, NO fill polling wait in between)
        open_high_fast = None
        open_low_fast = None
        if close_high_fast["success"] and (close_low_fast is None or close_low_fast["success"]):
            await asyncio.sleep(0.02)
            if same_lower_strike:
                open_high_fast = await self._place_xts_leg_fast(
                    new_high_info, action="SELL", qty=qty, lots=lots,
                    tag=f"DELTA_NEUTRAL_ADJ{next_step}_SELL_{higher_side}",
                )
            else:
                open_high_fast, open_low_fast = await asyncio.gather(
                    self._place_xts_leg_fast(
                        new_high_info, action="SELL", qty=qty, lots=lots,
                        tag=f"DELTA_NEUTRAL_ADJ{next_step}_SELL_{higher_side}",
                    ),
                    self._place_xts_leg_fast(
                        new_low_info, action="SELL", qty=qty, lots=lots,
                        tag=f"DELTA_NEUTRAL_ADJ{next_step}_SELL_{lower_side}",
                    ),
                )

        # Resolve all actual fill prices concurrently AFTER all orders are dispatched
        resolve_jobs = [self._resolve_leg_fill(close_high_fast)]
        if close_low_fast is not None:
            resolve_jobs.append(self._resolve_leg_fill(close_low_fast))
        if close_old_hedge_fast is not None:
            resolve_jobs.append(self._resolve_leg_fill(close_old_hedge_fast))
        if buy_hedge_fast is not None:
            resolve_jobs.append(self._resolve_leg_fill(buy_hedge_fast))
        if open_high_fast is not None:
            resolve_jobs.append(self._resolve_leg_fill(open_high_fast))
        if open_low_fast is not None:
            resolve_jobs.append(self._resolve_leg_fill(open_low_fast))

        resolved_list = await asyncio.gather(*resolve_jobs)
        r_ptr = 0
        close_high_res = resolved_list[r_ptr]; r_ptr += 1
        close_low_res = resolved_list[r_ptr] if close_low_fast is not None else None
        if close_low_fast is not None: r_ptr += 1
        close_old_hedge_res = resolved_list[r_ptr] if close_old_hedge_fast is not None else None
        if close_old_hedge_fast is not None: r_ptr += 1
        buy_hedge_res = resolved_list[r_ptr] if buy_hedge_fast is not None else None
        if buy_hedge_fast is not None: r_ptr += 1
        open_high_res = resolved_list[r_ptr] if open_high_fast is not None else None
        if open_high_fast is not None: r_ptr += 1
        open_low_res = resolved_list[r_ptr] if open_low_fast is not None else None

        if buy_hedge_res is not None:
            self.legs[high_hedge_key] = self._build_leg_record(
                new_high_hedge_info, "HEDGE", "BUY", qty, lots, buy_hedge_res["fill_price"]
            )
            self._record_trade_log(
                inst, new_high_hedge_info["symbol"], new_high_hedge_info["strike"], higher_side, "HEDGE", "BUY",
                f"ADJ_{next_step}_HEDGE_SHIFT", lots, qty, buy_hedge_res["fill_price"], spot=spot,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_HEDGE_SHIFT_BUY_{higher_side}",
                order_ids=buy_hedge_res.get("order_ids"), order_count=buy_hedge_res.get("order_count"),
            )

        booked_total = 0.0
        if close_high_res["success"]:
            p_high = self._record_closed_leg(old_high_leg, close_high_res["fill_price"], f"ADJ_{next_step}_CONSERVATIVE")
            booked_total += p_high
            self._record_trade_log(
                inst, old_high_leg["symbol"], old_high_leg["strike"], higher_side, "SHORT", "BUY",
                f"ADJ_{next_step}_CONSERVATIVE", lots, qty, close_high_res["fill_price"], gross_pnl=p_high, spot=spot,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_EXIT_{higher_side}",
                order_ids=close_high_res.get("order_ids"), order_count=close_high_res.get("order_count"),
            )
            self.legs[high_key] = None
        if close_low_res and close_low_res["success"]:
            p_low = self._record_closed_leg(old_low_leg, close_low_res["fill_price"], f"ADJ_{next_step}_CONSERVATIVE")
            booked_total += p_low
            self._record_trade_log(
                inst, old_low_leg["symbol"], old_low_leg["strike"], lower_side, "SHORT", "BUY",
                f"ADJ_{next_step}_CONSERVATIVE", lots, qty, close_low_res["fill_price"], gross_pnl=p_low, spot=spot,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_EXIT_{lower_side}",
                order_ids=close_low_res.get("order_ids"), order_count=close_low_res.get("order_count"),
            )
            self.legs[low_key] = None
        if close_old_hedge_res and close_old_hedge_res["success"]:
            p_hdg = self._record_closed_leg(old_high_hedge, close_old_hedge_res["fill_price"], f"ADJ_{next_step}_HEDGE_SHIFT")
            booked_total += p_hdg
            self._record_trade_log(
                inst, old_high_hedge["symbol"], old_high_hedge["strike"], higher_side, "HEDGE", "SELL",
                f"ADJ_{next_step}_HEDGE_SHIFT", lots, qty, close_old_hedge_res["fill_price"], gross_pnl=p_hdg, spot=spot,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_OLD_HEDGE_EXIT_{higher_side}",
                order_ids=close_old_hedge_res.get("order_ids"), order_count=close_old_hedge_res.get("order_count"),
            )

        if not close_high_res["success"] or (close_low_res is not None and not close_low_res["success"]):
            errs = []
            if not close_high_res["success"]:
                errs.append(f"{higher_side}: {close_high_res['message']}")
            if close_low_res is not None and not close_low_res["success"]:
                errs.append(f"{lower_side}: {close_low_res['message']}")
            self.last_error = f"Adj #{next_step} exit failed ({' | '.join(errs)}). Automation paused."
            self.last_status_message = self.last_error
            self.is_active = False
            self.state = "PAUSED"
            self._recompute_metrics()
            self._save_persisted_state()
            self._sync_trade_logs_csv()
            return

        if open_high_res["success"]:
            self.legs[high_key] = self._build_leg_record(new_high_info, "SHORT", "SELL", qty, lots, open_high_res["fill_price"])
            self._record_trade_log(
                inst, new_high_info["symbol"], new_high_info["strike"], higher_side, "SHORT", "SELL",
                f"ADJ_{next_step}_CONSERVATIVE", lots, qty, open_high_res["fill_price"], spot=spot,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_SELL_{higher_side}",
                order_ids=open_high_res.get("order_ids"), order_count=open_high_res.get("order_count"),
            )
        if open_low_res and open_low_res["success"]:
            self.legs[low_key] = self._build_leg_record(new_low_info, "SHORT", "SELL", qty, lots, open_low_res["fill_price"])
            self._record_trade_log(
                inst, new_low_info["symbol"], new_low_info["strike"], lower_side, "SHORT", "SELL",
                f"ADJ_{next_step}_CONSERVATIVE", lots, qty, open_low_res["fill_price"], spot=spot,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_SELL_{lower_side}",
                order_ids=open_low_res.get("order_ids"), order_count=open_low_res.get("order_count"),
            )

        if not open_high_res["success"] or (open_low_res is not None and not open_low_res["success"]):
            errs = []
            if not open_high_res["success"]:
                errs.append(f"{higher_side}: {open_high_res['message']}")
            if open_low_res is not None and not open_low_res["success"]:
                errs.append(f"{lower_side}: {open_low_res['message']}")
            self.last_error = f"Adj #{next_step} re-entry partial failure ({' | '.join(errs)}). Automation paused."
            self.last_status_message = self.last_error
            self.is_active = False
            self.state = "PAUSED"
            self._recompute_metrics()
            self._ensure_ws_subscribed()
            self._save_persisted_state()
            self._sync_trade_logs_csv()
            return

        adj_time = datetime.now(IST).strftime("%H:%M:%S")
        self.adjustment_count = next_step
        self.last_adjustment_time = adj_time
        self.last_error = None
        hedge_note = (
            f"Hedge shifted {old_hedge_strike}{higher_side} → {new_high_hedge_info['strike']}{higher_side}."
            if hedge_shift_needed and new_high_hedge_info
            else "Fixed hedges untouched."
        )
        lower_note = (
            f"kept {old_low_leg['strike']}{lower_side} @ ₹{old_low_ltp:.2f} (same strike skipped)"
            if same_lower_strike
            else f"matched {new_low_info['strike']}{lower_side} @ ₹{open_low_res['fill_price']:.2f} (target ₹{lower_target:.2f})"
        )
        closed_note = "Closed higher short" if same_lower_strike else "Closed both shorts"
        msg = (
            f"Adj #{next_step} CONSERVATIVE: Diff {self.delta_diff_pct:.1f}% ≥ 90% | "
            f"{closed_note} (P&L {booked_total:+.2f}) → "
            f"Stepped {old_high_leg['strike']}{higher_side} 1 strike OTM to {new_high_info['strike']}{higher_side} @ ₹{open_high_res['fill_price']:.2f} & "
            f"{lower_note}. {hedge_note}"
        )
        self.last_status_message = msg
        cons_actions = [
            {"side": "BUY", "text": f"BUY {old_high_leg['strike']}{higher_side} (Close) @ ₹{close_high_res['fill_price']:.2f}"},
        ]
        if not same_lower_strike and close_low_res:
            cons_actions.append({"side": "BUY", "text": f"BUY {old_low_leg['strike']}{lower_side} (Close) @ ₹{close_low_res['fill_price']:.2f}"})
        if hedge_shift_needed and new_high_hedge_info:
            cons_actions.append({"side": "BUY", "text": f"BUY {new_high_hedge_info['strike']}{higher_side} (New Hedge) @ ₹{self.legs[high_hedge_key]['entry_price']:.2f}"})
            if close_old_hedge_res and close_old_hedge_res.get("success"):
                cons_actions.append({"side": "SELL", "text": f"SELL {old_hedge_strike}{higher_side} (Close Hedge) @ ₹{close_old_hedge_res['fill_price']:.2f}"})
        cons_actions.append({"side": "SELL", "text": f"SELL {new_high_info['strike']}{higher_side} @ ₹{open_high_res['fill_price']:.2f}"})
        if not same_lower_strike and open_low_res:
            cons_actions.append({"side": "SELL", "text": f"SELL {new_low_info['strike']}{lower_side} @ ₹{open_low_res['fill_price']:.2f}"})

        self.adjustment_history.insert(0, {
            "step": next_step,
            "type": "CONSERVATIVE_STEP_H_ONLY" if same_lower_strike else "CONSERVATIVE_STEP_1_OTM",
            "time": adj_time,
            "spot": round(spot, 2),
            "trigger_diff_pct": self.delta_diff_pct,
            "h_ltp": self.h_ltp,
            "l_ltp": self.l_ltp,
            "higher_new_strike": new_high_info["strike"],
            "lower_target": round(lower_target, 2),
            "same_lower_skipped": same_lower_strike,
            "hedge_shifted": hedge_shift_needed,
            "actions": cons_actions,
            "details": msg,
            "realized_pnl_after": self.realized_pnl,
        })
        self._profit_lock_candidate_since = None
        self._pending_ltp_jumps.clear()
        self._recompute_metrics()
        self._ensure_ws_subscribed()
        self._save_persisted_state()
        self._sync_trade_logs_csv()

    async def square_off_all(self, reason: str = "MANUAL_SQUARE_OFF", disable_automation: bool = True) -> Dict[str, Any]:
        """Squares off Short legs FIRST, then Buy Hedges, via pure XTS."""
        async with self._lock:
            self._busy = True
            try:
                return await self._square_off_all_locked(reason=reason, disable_automation=disable_automation)
            finally:
                self._busy = False

    async def _square_off_all_locked(self, reason: str = "MANUAL_SQUARE_OFF", disable_automation: bool = True) -> Dict[str, Any]:
        """Internal square-off implementation (caller must hold self._lock and manage self._busy)."""
        if disable_automation:
            self.is_active = False
        self._profit_lock_candidate_since = None
        self._pending_ltp_jumps.clear()

        if not self.has_open_legs():
            if reason in ("PROFIT_LOCK_MARGIN", "PROFIT_LOCK_75"):
                self.state = "PROFIT_LOCKED"
            elif reason == "EOD_1520":
                self.state = "EOD_SQUARED_OFF"
            else:
                self.state = "IDLE" if not self.is_active else self.state
            self.last_status_message = "No active legs to square off."
            self._save_persisted_state()
            return {"success": True, "message": self.last_status_message, "data": self.get_status()}

        xts_ok, xts_msg = await self._ensure_xts_connected()
        if not xts_ok:
            self.last_error = f"Square off blocked — XTS not connected: {xts_msg}"
            self.last_status_message = self.last_error
            self._save_persisted_state()
            return {"success": False, "message": self.last_error, "data": self.get_status()}

        fill_wait = 1.2 if reason in ("EOD_1520", "PROFIT_LOCK_MARGIN", "PROFIT_LOCK_75") else 2.5

        # 1. Close active SHORT legs FIRST (fast dispatch), wait 20ms, then immediately close BUY HEDGES
        exit_actions: List[Dict[str, str]] = []
        short_keys = [k for k in ("short_ce", "short_pe") if self.legs.get(k) is not None]
        short_fast_results: List[Dict[str, Any]] = []
        if short_keys:
            short_tasks = []
            for k in short_keys:
                leg = self.legs[k]
                ltp = self._get_live_leg_ltp(leg)
                short_tasks.append(
                    self._place_xts_leg_fast(
                        leg, action="BUY", qty=leg["qty"], lots=leg["lots"],
                        tag=f"DELTA_NEUTRAL_EXIT_{reason}", fallback_ltp=ltp,
                    )
                )
            short_fast_results = await asyncio.gather(*short_tasks)

        shorts_all_ok = all(r["success"] for r in short_fast_results)
        hedge_keys = [k for k in ("hedge_ce", "hedge_pe") if self.legs.get(k) is not None] if shorts_all_ok else []
        hedge_fast_results: List[Dict[str, Any]] = []
        if hedge_keys:
            await asyncio.sleep(0.02)
            hedge_tasks = []
            for k in hedge_keys:
                leg = self.legs[k]
                ltp = self._get_live_leg_ltp(leg)
                hedge_tasks.append(
                    self._place_xts_leg_fast(
                        leg, action="SELL", qty=leg["qty"], lots=leg["lots"],
                        tag=f"DELTA_NEUTRAL_HEDGE_EXIT_{reason}", fallback_ltp=ltp,
                    )
                )
            hedge_fast_results = await asyncio.gather(*hedge_tasks)

        # Resolve fill prices concurrently AFTER all exit orders are dispatched
        all_fast = short_fast_results + hedge_fast_results
        all_resolved = await asyncio.gather(
            *[self._resolve_leg_fill(r, wait_seconds=fill_wait) for r in all_fast]
        ) if all_fast else []
        short_results = all_resolved[:len(short_fast_results)]
        hedge_results = all_resolved[len(short_fast_results):]

        short_errs: List[str] = []
        for k, res in zip(short_keys, short_results):
            if res["success"]:
                leg_ref = self.legs[k]
                exit_actions.append({"side": "BUY", "text": f"BUY {leg_ref['strike']}{leg_ref['opt_type']} (Close Short) @ ₹{res['fill_price']:.2f}"})
                p_short = self._record_closed_leg(leg_ref, res["fill_price"], reason)
                self._record_trade_log(
                    leg_ref["instrument"], leg_ref["symbol"], leg_ref["strike"], leg_ref["opt_type"],
                    "SHORT", "BUY", reason, leg_ref["lots"], leg_ref["qty"], res["fill_price"],
                    gross_pnl=p_short, spot=self.current_spot, tag=f"DELTA_NEUTRAL_EXIT_{reason}",
                    order_ids=res.get("order_ids"), order_count=res.get("order_count"),
                )
                self.legs[k] = None
            else:
                short_errs.append(f"{self.legs[k]['symbol']}: {res['message']}")

        if short_errs:
            self.last_error = f"Short exit failed ({' | '.join(short_errs)}). Buy hedges kept open for margin safety."
            self.last_status_message = self.last_error
            self._recompute_metrics()
            self._save_persisted_state()
            self._sync_trade_logs_csv()
            return {"success": False, "message": self.last_error, "data": self.get_status()}

        hedge_errs: List[str] = []
        for k, res in zip(hedge_keys, hedge_results):
            if res["success"]:
                leg_ref = self.legs[k]
                exit_actions.append({"side": "SELL", "text": f"SELL {leg_ref['strike']}{leg_ref['opt_type']} (Close Hedge) @ ₹{res['fill_price']:.2f}"})
                p_hedge = self._record_closed_leg(leg_ref, res["fill_price"], reason)
                self._record_trade_log(
                    leg_ref["instrument"], leg_ref["symbol"], leg_ref["strike"], leg_ref["opt_type"],
                    "HEDGE", "SELL", reason, leg_ref["lots"], leg_ref["qty"], res["fill_price"],
                    gross_pnl=p_hedge, spot=self.current_spot, tag=f"DELTA_NEUTRAL_HEDGE_EXIT_{reason}",
                    order_ids=res.get("order_ids"), order_count=res.get("order_count"),
                )
                self.legs[k] = None
            else:
                hedge_errs.append(f"{self.legs[k]['symbol']}: {res['message']}")

        self._recompute_metrics(record_extrema=True)

        if hedge_errs:
            self.last_error = f"Shorts closed, hedge exit partial failure ({' | '.join(hedge_errs)})."
            self.last_status_message = self.last_error
            self._save_persisted_state()
            self._sync_trade_logs_csv()
            return {"success": False, "message": self.last_error, "data": self.get_status()}

        self.active_lots = 0
        self.active_qty = 0
        self.last_error = None
        if reason in ("PROFIT_LOCK_MARGIN", "PROFIT_LOCK_75"):
            self.state = "PROFIT_LOCKED"
            exit_label = f"{self.profit_lock_margin_pct:g}% Margin Profit-Lock (Target ₹{self.profit_lock_target:,.2f})"
        elif reason == "EOD_1520":
            self.state = "EOD_SQUARED_OFF"
            exit_label = "15:20 EOD Exit"
        else:
            self.state = "SQUARED_OFF"
            exit_label = "Manual Square Off"
        self.last_status_message = (
            f"{exit_label} complete. "
            f"Final Day Net P&L: ₹{self.day_net_pnl:,.2f} | Adjustments: {self.adjustment_count}."
        )
        self.adjustment_history.insert(0, {
            "step": self.adjustment_count,
            "type": reason,
            "time": datetime.now(IST).strftime("%H:%M:%S"),
            "spot": round(self.current_spot, 2),
            "actions": exit_actions,
            "details": self.last_status_message,
            "realized_pnl_after": self.realized_pnl,
        })
        # Log session summary
        self.session_history.insert(0, {
            "date": self.session_date,
            "instrument": self.active_instrument,
            "lots": self.entry_lots or self.lots,
            "qty": (self.entry_lots or self.lots) * self.active_lot_size,
            "adjustments": self.adjustment_count,
            "net_pnl": self.day_net_pnl,
            "max_profit": self.day_max_profit,
            "max_loss": self.day_max_loss,
            "max_profit_time": self.day_max_profit_time,
            "max_loss_time": self.day_max_loss_time,
            "exit_reason": reason,
            "exit_time": datetime.now(IST).strftime("%H:%M:%S"),
        })
        self.session_history = self.session_history[:50]
        self._save_persisted_state()
        self._sync_trade_logs_csv()
        self.save_day_to_calendar({"date": self.session_date})
        if reason in ("PROFIT_LOCK_MARGIN", "PROFIT_LOCK_75"):
            booked_lots = int(self.entry_lots or self.lots or 0)
            execution_engine.record_ui_order_event({
                "kind": "DELTA_NEUTRAL_TARGET",
                "is_paper": False,
                "success": True,
                "action": "PROFIT LOCK HIT",
                "symbol": f"{self.active_instrument} DELTA NEUTRAL",
                "qty": int(booked_lots * self.active_lot_size),
                "lots": booked_lots,
                "price": round(float(self.day_net_pnl), 2),
                "pnl": round(float(self.day_net_pnl), 2),
                "target": round(float(self.profit_lock_target), 2),
                "title": f"🎯 ⚡ [LIVE] {self.active_instrument} DELTA NEUTRAL PROFIT-LOCK!",
                "message": self.last_status_message,
            })
        return {"success": True, "message": self.last_status_message, "data": self.get_status()}

    async def book_position(self, mode: str = "PCT", value: float = 100.0) -> Dict[str, Any]:
        """Partially or fully books open strangle lots (25%, 50%, 100%, custom %, or custom lots) — Shorts first, then Hedges."""
        async with self._lock:
            self._busy = True
            try:
                if not self.has_open_legs():
                    return {"success": False, "message": "No active legs open to book.", "data": self.get_status()}

                open_legs = [self.legs[k] for k in ("short_ce", "short_pe", "hedge_ce", "hedge_pe") if self.legs.get(k) is not None]
                current_lots = max((int(leg.get("lots") or 0) for leg in open_legs), default=0)
                if current_lots <= 0:
                    return {"success": False, "message": "No open lot quantity found to book.", "data": self.get_status()}

                m = str(mode or "PCT").strip().upper()
                try:
                    val = float(value)
                except (TypeError, ValueError):
                    return {"success": False, "message": "Invalid booking value.", "data": self.get_status()}

                if m == "LOTS":
                    lots_to_book = int(round(val))
                    if lots_to_book <= 0:
                        return {"success": False, "message": "Enter at least 1 lot to book.", "data": self.get_status()}
                    if lots_to_book > current_lots:
                        return {"success": False, "message": f"Cannot book {lots_to_book} lots; only {current_lots} lots open.", "data": self.get_status()}
                else:
                    if val <= 0 or val > 100:
                        return {"success": False, "message": "Booking % must be between 1 and 100.", "data": self.get_status()}
                    if val >= 99.99:
                        lots_to_book = current_lots
                    else:
                        if current_lots <= 1:
                            return {
                                "success": False,
                                "message": "Only 1 lot is currently open. Use 100% (Full Book) to close it.",
                                "data": self.get_status(),
                            }
                        lots_to_book = max(1, min(current_lots, int(round(current_lots * (val / 100.0)))))

                # Full booking delegates cleanly to _square_off_all_locked
                if lots_to_book >= current_lots:
                    return await self._square_off_all_locked(reason="MANUAL_SQUARE_OFF", disable_automation=True)

                xts_ok, xts_msg = await self._ensure_xts_connected()
                if not xts_ok:
                    self.last_error = f"Partial book blocked — XTS not connected: {xts_msg}"
                    self.last_status_message = self.last_error
                    self._save_persisted_state()
                    return {"success": False, "message": self.last_error, "data": self.get_status()}

                lot_size = int(self.active_lot_size or (20 if self.active_instrument == "SENSEX" else 65))
                reason = f"PARTIAL_BOOK_{lots_to_book}L"
                exit_actions: List[Dict[str, str]] = []

                # 1. Close partial SHORT legs FIRST
                short_keys = [k for k in ("short_ce", "short_pe") if self.legs.get(k) is not None and int(self.legs[k].get("lots") or 0) > 0]
                short_book_plan: List[Tuple[str, int, int]] = []
                short_fast_results: List[Dict[str, Any]] = []
                if short_keys:
                    short_tasks = []
                    for k in short_keys:
                        leg = self.legs[k]
                        leg_lots = min(lots_to_book, int(leg["lots"]))
                        leg_qty = leg_lots * lot_size
                        ltp = self._get_live_leg_ltp(leg)
                        short_book_plan.append((k, leg_lots, leg_qty))
                        short_tasks.append(
                            self._place_xts_leg_fast(
                                leg, action="BUY", qty=leg_qty, lots=leg_lots,
                                tag=f"DELTA_NEUTRAL_PARTIAL_EXIT_{lots_to_book}L", fallback_ltp=ltp,
                            )
                        )
                    short_fast_results = await asyncio.gather(*short_tasks)

                shorts_all_ok = all(r["success"] for r in short_fast_results)
                hedge_keys = [k for k in ("hedge_ce", "hedge_pe") if self.legs.get(k) is not None and int(self.legs[k].get("lots") or 0) > 0] if shorts_all_ok else []
                hedge_book_plan: List[Tuple[str, int, int]] = []
                hedge_fast_results: List[Dict[str, Any]] = []
                if hedge_keys:
                    await asyncio.sleep(0.02)
                    hedge_tasks = []
                    for k in hedge_keys:
                        leg = self.legs[k]
                        leg_lots = min(lots_to_book, int(leg["lots"]))
                        leg_qty = leg_lots * lot_size
                        ltp = self._get_live_leg_ltp(leg)
                        hedge_book_plan.append((k, leg_lots, leg_qty))
                        hedge_tasks.append(
                            self._place_xts_leg_fast(
                                leg, action="SELL", qty=leg_qty, lots=leg_lots,
                                tag=f"DELTA_NEUTRAL_PARTIAL_HEDGE_EXIT_{lots_to_book}L", fallback_ltp=ltp,
                            )
                        )
                    hedge_fast_results = await asyncio.gather(*hedge_tasks)

                all_fast = short_fast_results + hedge_fast_results
                all_resolved = await asyncio.gather(
                    *[self._resolve_leg_fill(r, wait_seconds=2.5) for r in all_fast]
                ) if all_fast else []
                short_results = all_resolved[:len(short_fast_results)]
                hedge_results = all_resolved[len(short_fast_results):]

                short_errs: List[str] = []
                booked_pnl_total = 0.0
                for (k, leg_lots, leg_qty), res in zip(short_book_plan, short_results):
                    if res["success"]:
                        leg_ref = self.legs[k]
                        p_short = self._record_closed_leg(leg_ref, res["fill_price"], reason, qty_override=leg_qty)
                        booked_pnl_total += p_short
                        exit_actions.append({"side": "BUY", "text": f"BUY {leg_lots}L {leg_ref['strike']}{leg_ref['opt_type']} (Partial Book) @ ₹{res['fill_price']:.2f}"})
                        self._record_trade_log(
                            leg_ref["instrument"], leg_ref["symbol"], leg_ref["strike"], leg_ref["opt_type"],
                            "SHORT", "BUY", reason, leg_lots, leg_qty, res["fill_price"],
                            gross_pnl=p_short, spot=self.current_spot, tag=f"DELTA_NEUTRAL_PARTIAL_EXIT_{lots_to_book}L",
                            order_ids=res.get("order_ids"), order_count=res.get("order_count"),
                        )
                        leg_ref["lots"] = max(0, int(leg_ref["lots"]) - leg_lots)
                        leg_ref["qty"] = max(0, int(leg_ref["qty"]) - leg_qty)
                        if leg_ref["lots"] <= 0 or leg_ref["qty"] <= 0:
                            self.legs[k] = None
                    else:
                        short_errs.append(f"{self.legs[k]['symbol']}: {res['message']}")

                if short_errs:
                    self.last_error = f"Partial short exit failed ({' | '.join(short_errs)}). Hedges kept open for margin safety."
                    self.last_status_message = self.last_error
                    self._recompute_metrics()
                    self._save_persisted_state()
                    self._sync_trade_logs_csv()
                    return {"success": False, "message": self.last_error, "data": self.get_status()}

                hedge_errs: List[str] = []
                for (k, leg_lots, leg_qty), res in zip(hedge_book_plan, hedge_results):
                    if res["success"]:
                        leg_ref = self.legs[k]
                        p_hedge = self._record_closed_leg(leg_ref, res["fill_price"], reason, qty_override=leg_qty)
                        booked_pnl_total += p_hedge
                        exit_actions.append({"side": "SELL", "text": f"SELL {leg_lots}L {leg_ref['strike']}{leg_ref['opt_type']} (Partial Hedge) @ ₹{res['fill_price']:.2f}"})
                        self._record_trade_log(
                            leg_ref["instrument"], leg_ref["symbol"], leg_ref["strike"], leg_ref["opt_type"],
                            "HEDGE", "SELL", reason, leg_lots, leg_qty, res["fill_price"],
                            gross_pnl=p_hedge, spot=self.current_spot, tag=f"DELTA_NEUTRAL_PARTIAL_HEDGE_EXIT_{lots_to_book}L",
                            order_ids=res.get("order_ids"), order_count=res.get("order_count"),
                        )
                        leg_ref["lots"] = max(0, int(leg_ref["lots"]) - leg_lots)
                        leg_ref["qty"] = max(0, int(leg_ref["qty"]) - leg_qty)
                        if leg_ref["lots"] <= 0 or leg_ref["qty"] <= 0:
                            self.legs[k] = None
                    else:
                        hedge_errs.append(f"{self.legs[k]['symbol']}: {res['message']}")

                remaining_lots = max((int(self.legs[k]["lots"]) for k in ("short_ce", "short_pe", "hedge_ce", "hedge_pe") if self.legs.get(k)), default=0)
                self.active_lots = remaining_lots
                self.active_qty = remaining_lots * lot_size
                self._recompute_metrics(record_extrema=True)

                if hedge_errs:
                    self.last_error = f"Partial shorts closed, hedge partial failure ({' | '.join(hedge_errs)})."
                    self.last_status_message = self.last_error
                    self._save_persisted_state()
                    self._sync_trade_logs_csv()
                    return {"success": False, "message": self.last_error, "data": self.get_status()}

                self.last_error = None
                self.last_status_message = (
                    f"Partial Booked {lots_to_book}L ({lots_to_book * lot_size}q) @ P&L {booked_pnl_total:+,.2f}. "
                    f"Remaining Open: {remaining_lots}L ({self.active_qty}q)."
                )
                self.adjustment_history.insert(0, {
                    "step": self.adjustment_count,
                    "type": "PARTIAL_BOOK",
                    "time": datetime.now(IST).strftime("%H:%M:%S"),
                    "spot": round(self.current_spot, 2),
                    "actions": exit_actions,
                    "details": self.last_status_message,
                    "realized_pnl_after": self.realized_pnl,
                })
                self._save_persisted_state()
                self._sync_trade_logs_csv()
                self.save_day_to_calendar({"date": self.session_date})
                return {"success": True, "message": self.last_status_message, "data": self.get_status()}
            finally:
                self._busy = False

    # ------------------------------------------------------------------
    # Live Tick Handler (Called from background_tick_stream)
    # ------------------------------------------------------------------
    async def on_market_tick(self, fyers_client_wrapper=None):
        self._roll_new_day_if_needed()

        schedule = self.resolve_schedule()
        inst = self.active_instrument or schedule["instrument"]
        spot = float(option_chain_engine.spot_prices.get(inst) or 0.0)
        if spot > 0:
            self.current_spot = spot

        if self._busy:
            return

        profit_lock_ready = False
        async with self._lock:
            self._recompute_metrics()

            if not self.is_active:
                self._profit_lock_candidate_since = None
                return
            if not schedule.get("is_trading_day", True):
                return

            now_ist = datetime.now(IST)
            now_hms = now_ist.strftime("%H:%M:%S")
            now_ts = time.time()

            # 0. Daily Margin Profit-Lock Check (must hold continuously >= profit_lock_confirm_seconds)
            lock_pnl = round(self.day_net_pnl - self.profit_lock_baseline, 2)
            if (
                self.state == "IN_TRADE"
                and self.has_open_legs()
                and self.profit_lock_target > 0
                and lock_pnl >= self.profit_lock_target
            ):
                if self._profit_lock_candidate_since is None:
                    self._profit_lock_candidate_since = now_ts
                elif (now_ts - self._profit_lock_candidate_since) >= self.profit_lock_confirm_seconds:
                    profit_lock_ready = True
            else:
                self._profit_lock_candidate_since = None

            # 1. Unconditional 15:20:00 IST EOD Exit
            if not profit_lock_ready and now_hms >= self.eod_exit_time:
                if self.has_open_legs():
                    # Release lock via outer call pattern — run inline carefully
                    pass
                else:
                    if self.state not in ("EOD_SQUARED_OFF", "SQUARED_OFF", "PROFIT_LOCKED"):
                        self.is_active = False
                        self.state = "EOD_SQUARED_OFF"
                        self.last_status_message = "15:20 IST reached with no open legs. Session ended."
                        self._save_persisted_state()
                    return

        if profit_lock_ready:
            if fyers_client_wrapper and getattr(fyers_client_wrapper, "is_connected", False):
                leg_syms = self.get_locked_fyers_symbols()
                if leg_syms:
                    try:
                        await asyncio.to_thread(
                            option_chain_engine.sync_extra_position_quotes,
                            fyers_client_wrapper,
                            leg_syms,
                            True,
                        )
                    except Exception as e:
                        print(f"[DeltaNeutral] Profit-lock quote verification warning: {e}")

            verified_ok = False
            async with self._lock:
                self._pending_ltp_jumps.clear()
                self._recompute_metrics(bypass_spike_guard=True)
                verified_ok = bool(
                    self.is_active
                    and self.state == "IN_TRADE"
                    and self.has_open_legs()
                    and self.profit_lock_target > 0
                    and round(self.day_net_pnl - self.profit_lock_baseline, 2) >= self.profit_lock_target
                )
                if not verified_ok:
                    self._profit_lock_candidate_since = None

            if verified_ok:
                await self.square_off_all(reason="PROFIT_LOCK_MARGIN", disable_automation=True)
            return

        # Perform async EOD square off outside self._lock (square_off_all acquires self._lock)
        now_hms = datetime.now(IST).strftime("%H:%M:%S")
        if self.is_active and schedule.get("is_trading_day", True) and now_hms >= self.eod_exit_time and self.has_open_legs():
            await self.square_off_all(reason="EOD_1520", disable_automation=True)
            return

        if not self.is_active or not schedule.get("is_trading_day", True) or now_hms >= self.eod_exit_time:
            return

        async with self._lock:
            if self._busy:
                return
            self._busy = True
            try:
                chain = option_chain_engine.chain_cache.get(inst, {})
                spot = float(option_chain_engine.spot_prices.get(inst) or self.current_spot or 0.0)
                if spot <= 0:
                    return

                # 2. Entry Check (>= 09:16:00 and < 15:20:00)
                if not self.entry_done_today and not self.has_open_legs():
                    if now_hms < self.entry_time:
                        if self.state != "ARMED_WAITING_0916":
                            self.state = "ARMED_WAITING_0916"
                            self.last_status_message = f"Armed for {schedule['instrument']} ({schedule['rule_reason']}). Waiting for 09:16:00 IST."
                            self._save_persisted_state()
                        return

                    # Ensure wide chain if available before selecting 09:16 strikes
                    if (
                        fyers_client_wrapper
                        and getattr(fyers_client_wrapper, "is_connected", False)
                        and option_chain_engine.fetched_strike_range < 25
                    ):
                        await asyncio.to_thread(option_chain_engine.sync_with_fyers, fyers_client_wrapper, 35)
                        chain = option_chain_engine.chain_cache.get(inst, {})
                        spot = float(option_chain_engine.spot_prices.get(inst) or spot)

                    if not chain:
                        return

                    await self._execute_initial_entry(schedule, chain, spot)
                    return

                # 3. Live Monitoring & Trigger Check (09:16 - 15:19:59 IST, NO cooldown)
                if self.state == "IN_TRADE" and self.legs.get("short_ce") and self.legs.get("short_pe"):
                    self._recompute_metrics()
                    if self.l_ltp <= 0 or self.h_ltp <= 0:
                        return
                    active_min_p = float(self.active_min_p or schedule.get("min_p") or 0.0)
                    premium_floor = round(active_min_p * self.floor_pct_of_min_p, 2)
                    if premium_floor > 0 and self.h_ltp < premium_floor:
                        return
                    if self.delta_diff_pct >= self.trigger_pct:
                        band = self._resolve_hybrid_band(active_min_p, now_hms=now_hms)
                        if band["next_mode"] == "AGGRESSIVE":
                            note = (
                                f"{band['window']} H≤₹{band['ceiling']:.2f}"
                                if self.adjustment_count > 0 and band["ceiling"] > 0
                                else ""
                            )
                            await self._execute_aggressive_adjustment(chain, spot, mode_note=note)
                        else:
                            await self._execute_conservative_adjustment(chain, spot)
            finally:
                self._busy = False

    # ------------------------------------------------------------------
    # Control Actions from UI
    # ------------------------------------------------------------------
    async def start_automation(
        self,
        lots: Optional[int] = None,
        tomorrow_is_holiday: Optional[bool] = None,
        fyers_client_wrapper=None,
    ) -> Dict[str, Any]:
        self._roll_new_day_if_needed()
        async with self._lock:
            if lots is not None:
                self.lots = max(1, int(lots))
            if tomorrow_is_holiday is not None:
                self.tomorrow_is_holiday = bool(tomorrow_is_holiday)

            schedule = self.resolve_schedule()
            if not schedule.get("is_trading_day", True):
                self.is_active = False
                self.state = "IDLE"
                self.last_status_message = f"Cannot start automation today: {schedule['rule_reason']}."
                self._save_persisted_state()
                return {"success": False, "message": self.last_status_message, "data": self.get_status()}

            now_hms = datetime.now(IST).strftime("%H:%M:%S")
            if now_hms >= self.eod_exit_time:
                self.is_active = False
                self.last_status_message = "Market session past 15:20:00 IST EOD cutoff. Automation will start next trading day."
                self._save_persisted_state()
                return {"success": False, "message": self.last_status_message, "data": self.get_status()}

            xts_ok, xts_msg = await self._ensure_xts_connected()
            if not xts_ok:
                self.is_active = False
                self.last_error = f"XTS Live connection required: {xts_msg}"
                self.last_status_message = self.last_error
                self._save_persisted_state()
                return {"success": False, "message": self.last_error, "data": self.get_status()}

            self.is_active = True
            self.last_error = None
            self._profit_lock_candidate_since = None
            self._pending_ltp_jumps.clear()
            self.config_updated_at = datetime.now(IST).isoformat()

            if self.has_open_legs():
                self.state = "IN_TRADE"
                self.last_status_message = f"Automation resumed on active {self.active_instrument} Strangle."
            else:
                # Allow starting/re-entering anytime during the day (no Single Entry Guard block)
                self.entry_done_today = False
                self.entry_lots = 0
                self.active_lots = self.lots
                self.active_lot_size = int(schedule["lot_size"])
                self.active_qty = self.lots * self.active_lot_size
                self.last_adjustment_time = ""
                self.profit_lock_target = self._compute_profit_lock_target(self.lots)
                self.profit_lock_baseline = (
                    round(self.realized_pnl, 2)
                    if (self.profit_lock_target > 0 and self.realized_pnl >= self.profit_lock_target)
                    else 0.0
                )
                if now_hms < self.entry_time:
                    self.state = "ARMED_WAITING_0916"
                    self.last_status_message = (
                        f"Armed ({self.lots} Lot{'s' if self.lots > 1 else ''}) for {schedule['instrument']} "
                        f"[{schedule['rule_reason']}]. Entry triggers automatically at 09:16:00 IST."
                    )
                else:
                    self.state = "ARMED_WAITING_0916"
                    self.last_status_message = "Starting immediate entry (past 09:16 IST)..."

            self._save_persisted_state()

        # If already >= 09:16 and not entered yet, trigger entry immediately
        if self.is_active and not self.entry_done_today and not self.has_open_legs():
            now_hms = datetime.now(IST).strftime("%H:%M:%S")
            if self.entry_time <= now_hms < self.eod_exit_time:
                await self.on_market_tick(fyers_client_wrapper=fyers_client_wrapper)

        return {"success": True, "message": self.last_status_message, "data": self.get_status()}

    def stop_automation(self) -> Dict[str, Any]:
        self.is_active = False
        if self.has_open_legs():
            self.state = "PAUSED"
            self.last_status_message = "Automation stopped by user. Open legs left intact until Square Off All."
        else:
            self.state = "IDLE"
            self.last_status_message = "Automation stopped."
        self.config_updated_at = datetime.now(IST).isoformat()
        self._save_persisted_state()
        return {"success": True, "message": self.last_status_message, "data": self.get_status()}

    def update_config(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        if "lots" in payload and not self.has_open_legs():
            self.lots = max(1, int(payload["lots"]))
            if self.profit_lock_target > 0:
                self.profit_lock_target = self._compute_profit_lock_target()
        if "position_margin" in payload:
            try:
                pos_margin = float(payload["position_margin"])
                if pos_margin > 0:
                    eff_lots = self._effective_lots()
                    self.margin_per_lot = round(pos_margin / eff_lots, 6)
                    self.profit_lock_target = self._compute_profit_lock_target()
            except Exception:
                pass
        elif "margin_per_lot" in payload:
            try:
                mpl_val = float(payload["margin_per_lot"])
                if mpl_val > 0:
                    self.margin_per_lot = round(mpl_val, 6)
                    self.profit_lock_target = self._compute_profit_lock_target()
            except Exception:
                pass
        if "profit_lock_margin_pct" in payload:
            try:
                pct_val = max(0.01, min(100.0, round(float(payload["profit_lock_margin_pct"]), 4)))
                self.profit_lock_margin_pct = pct_val
                self.profit_lock_target = self._compute_profit_lock_target()
            except Exception:
                pass
        if "expense_rate_pct" in payload:
            try:
                self.expense_rate_pct = max(0.0, round(float(payload["expense_rate_pct"]), 5))
                self._recompute_trade_log_expenses()
                self._recompute_metrics()
                self._sync_trade_logs_csv()
                if self.session_date in self.calendar_history:
                    self.save_day_to_calendar({"date": self.session_date})
            except Exception:
                pass
        if "tomorrow_is_holiday" in payload:
            self.tomorrow_is_holiday = bool(payload["tomorrow_is_holiday"])
        if "custom_holidays" in payload and isinstance(payload["custom_holidays"], list):
            self.custom_holidays = [str(x).strip() for x in payload["custom_holidays"] if str(x).strip()]
        self.config_updated_at = datetime.now(IST).isoformat()
        self._save_persisted_state()
        return self.get_status()

    def get_status(self) -> Dict[str, Any]:
        schedule = self.resolve_schedule()
        inst = self.active_instrument or schedule["instrument"]
        spot = float(option_chain_engine.spot_prices.get(inst) or self.current_spot or 0.0)
        active_min_p = float(self.active_min_p or schedule.get("min_p") or 0.0)
        premium_floor = round(active_min_p * self.floor_pct_of_min_p, 2)
        floor_active = bool(self.state == "IN_TRADE" and self.h_ltp > 0 and premium_floor > 0 and self.h_ltp < premium_floor)
        hybrid_band = self._resolve_hybrid_band(active_min_p)
        effective_lots = self._effective_lots()
        deployed_margin = round(effective_lots * float(self.margin_per_lot), 2)
        active_lock_target = (
            round(self.profit_lock_target, 2)
            if self.profit_lock_target > 0
            else self._compute_profit_lock_target(effective_lots)
        )
        lock_pnl = round(self.day_net_pnl - self.profit_lock_baseline, 2)
        profit_lock_progress = (
            round(max(0.0, min(100.0, (lock_pnl / active_lock_target) * 100.0)), 1)
            if active_lock_target > 0
            else 0.0
        )
        return {
            "strategy_name": self.strategy_name,
            "fixed_instrument": self.fixed_instrument,
            "active_instrument": self.active_instrument or inst,
            "mode": "PURE_XTS_LIVE",
            "is_active": self.is_active,
            "state": self.state,
            "lots": self.lots,
            "entry_lots": self.entry_lots,
            "active_lots": self.active_lots,
            "active_lot_size": self.active_lot_size,
            "active_qty": self.active_qty,
            "tomorrow_is_holiday": self.tomorrow_is_holiday,
            "custom_holidays": self.custom_holidays,
            "builtin_holidays": DEFAULT_NSE_HOLIDAYS,
            "schedule": schedule,
            "session_date": self.session_date,
            "entry_time": self.entry_time,
            "eod_exit_time": self.eod_exit_time,
            "trigger_pct": self.trigger_pct,
            "cooldown_seconds": 0,
            "entry_done_today": self.entry_done_today,
            "adjustment_count": self.adjustment_count,
            "last_adjustment_time": self._infer_last_adjustment_time(),
            "entry_spot": self.entry_spot,
            "current_spot": round(spot, 2),
            "legs": self.legs,
            "metrics": {
                "h_ltp": round(self.h_ltp, 2),
                "l_ltp": round(self.l_ltp, 2),
                "higher_side": self.higher_side,
                "lower_side": self.lower_side,
                "delta_diff_pct": round(self.delta_diff_pct, 2),
                "trigger_pct": self.trigger_pct,
                "premium_floor": premium_floor,
                "floor_pct_of_min_p": round(self.floor_pct_of_min_p * 100.0, 1),
                "floor_active": floor_active,
                "hybrid_window": hybrid_band["window"],
                "hybrid_window_label": hybrid_band["window_label"],
                "hybrid_ceiling": hybrid_band["ceiling"],
                "next_adj_mode": hybrid_band["next_mode"],
                "next_adj_reason": hybrid_band["reason"],
            },
            "pnl": {
                "realized_pnl": round(self.realized_pnl, 2),
                "unrealized_pnl": round(self.unrealized_pnl, 2),
                "day_net_pnl": round(self.day_net_pnl, 2),
                "max_profit": round(self.day_max_profit, 2) if self.day_max_profit is not None else None,
                "max_loss": round(self.day_max_loss, 2) if self.day_max_loss is not None else None,
                "max_profit_time": self.day_max_profit_time,
                "max_loss_time": self.day_max_loss_time,
                "total_expenses": round(float(self.expense_summary.get("total_expenses") or 0.0), 2),
                "net_after_expenses": round(self.net_pnl_after_expenses, 2),
                "initial_credit": round(self.initial_credit, 2),
                "margin_per_lot": round(float(self.margin_per_lot), 2),
                "deployed_margin": deployed_margin,
                "profit_lock_margin_pct": round(float(self.profit_lock_margin_pct), 4),
                "profit_lock_target": active_lock_target,
                "profit_lock_progress_pct": profit_lock_progress,
            },
            "expense_rate_pct": round(float(self.expense_rate_pct), 5),
            "expenses": self.expense_summary,
            "trade_logs": list(reversed(self.trade_logs))[:120],
            "calendar_summary": self._compute_calendar_summary(),
            "closed_legs": self.closed_legs[:40],
            "adjustment_history": self.adjustment_history[:30],
            "session_history": self.session_history[:20],
            "last_status_message": self.last_status_message,
            "last_error": self.last_error,
            "xts_connected": xts_client.is_connected,
            "config_updated_at": self.config_updated_at,
        }


nifty_delta_neutral_engine = DeltaNeutralStrangleEngine(fixed_instrument="NIFTY")
sensex_delta_neutral_engine = DeltaNeutralStrangleEngine(fixed_instrument="SENSEX")
delta_neutral_engines: Dict[str, DeltaNeutralStrangleEngine] = {
    "NIFTY": nifty_delta_neutral_engine,
    "SENSEX": sensex_delta_neutral_engine,
}
delta_neutral_engine = nifty_delta_neutral_engine


def get_delta_neutral_engine(instrument: Optional[str] = None) -> DeltaNeutralStrangleEngine:
    inst = (instrument or "NIFTY").strip().upper()
    return delta_neutral_engines.get(inst, nifty_delta_neutral_engine)
