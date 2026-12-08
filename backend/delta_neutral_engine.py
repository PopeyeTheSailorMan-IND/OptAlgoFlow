import asyncio
import json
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

# Plain-Vanilla Weekday Rules (Mon/Tue/Fri compulsory NIFTY, Wed/Thu compulsory SENSEX)
WEEKDAY_RULES: Dict[int, Dict[str, Any]] = {
    0: {"day": "Monday", "instrument": "NIFTY", "min_p": 15.0, "max_p": 18.0, "hedge_offset": 600, "step": 50},
    1: {"day": "Tuesday", "instrument": "NIFTY", "min_p": 10.0, "max_p": 12.0, "hedge_offset": 600, "step": 50},
    2: {"day": "Wednesday", "instrument": "SENSEX", "min_p": 30.0, "max_p": 36.0, "hedge_offset": 1500, "step": 100},
    3: {"day": "Thursday", "instrument": "SENSEX", "min_p": 20.0, "max_p": 24.0, "hedge_offset": 1500, "step": 100},
    4: {"day": "Friday", "instrument": "NIFTY", "min_p": 20.0, "max_p": 24.0, "hedge_offset": 600, "step": 50},
}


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
    2. Entry (09:16:00 IST, or immediately if started after 09:16; max 1 session/day):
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
    5. Daily 75% Profit-Lock & 15:20:00 EOD Exit:
       - If day_net_pnl >= 0.75 * initial_credit: Square Off All immediately (shorts first, then hedges) and stop for day.
       - At 15:20:00 IST: unconditionally square off Short legs FIRST, then Buy Hedges.
    """

    def __init__(self):
        self.strategy_name: str = "Delta Neutral Strangle"
        self.is_active: bool = False
        self.lots: int = 1
        self.tomorrow_is_holiday: bool = False
        self.custom_holidays: List[str] = []

        self.entry_time: str = "09:16:00"
        self.eod_exit_time: str = "15:20:00"
        self.trigger_pct: float = 90.0
        self.floor_pct_of_min_p: float = 0.30
        self.profit_lock_pct: float = 75.0

        # State: IDLE, ARMED_WAITING_0916, IN_TRADE, PAUSED, PROFIT_LOCKED, EOD_SQUARED_OFF, SQUARED_OFF
        self.state: str = "IDLE"
        self.last_status_message: str = "Delta Neutral Strangle ready in Standby (Pure XTS Live)."
        self.last_error: Optional[str] = None

        self.session_date: str = datetime.now(IST).strftime("%Y-%m-%d")
        self.entry_done_today: bool = False
        self.adjustment_count: int = 0
        self.entry_spot: Optional[float] = None
        self.current_spot: float = 0.0
        self.active_instrument: Optional[str] = None
        self.active_lots: int = 1
        self.active_lot_size: int = 65
        self.active_qty: int = 65
        self.active_min_p: float = 0.0
        self.initial_credit: float = 0.0
        self.profit_lock_target: float = 0.0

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

        # P&L & History
        self.realized_pnl: float = 0.0
        self.unrealized_pnl: float = 0.0
        self.day_net_pnl: float = 0.0
        self.closed_legs: List[Dict[str, Any]] = []
        self.adjustment_history: List[Dict[str, Any]] = []
        self.session_history: List[Dict[str, Any]] = []

        self._lock = asyncio.Lock()
        self._busy: bool = False
        self._last_ws_sync_syms: Tuple[str, ...] = ()

        self.state_file = BASE_DIR / "data" / "delta_neutral_state.json"
        self.config_updated_at: str = datetime.now(IST).isoformat()
        self._load_persisted_state()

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
        base = dict(WEEKDAY_RULES[wd])

        # Next calendar weekday to check for holiday shift
        days_to_next_wd = 3 if wd == 4 else 1
        next_wd_date = target_d + timedelta(days=days_to_next_wd)
        next_wd_str = next_wd_date.strftime("%Y-%m-%d")
        next_is_holiday = override_tomorrow or (next_wd_str in holidays)

        holiday_shifted = False
        rule_reason = f"{base['day']} Standard ({base['instrument']} ₹{int(base['min_p'])}–₹{int(base['max_p'])})"

        if next_is_holiday:
            if wd == 0:  # Mon -> Tue rule (NIFTY ₹10-12)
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
                "tomorrow_is_holiday": self.tomorrow_is_holiday,
                "custom_holidays": self.custom_holidays,
                "state": self.state,
                "last_status_message": self.last_status_message,
                "last_error": self.last_error,
                "entry_done_today": self.entry_done_today,
                "adjustment_count": self.adjustment_count,
                "entry_spot": self.entry_spot,
                "active_instrument": self.active_instrument,
                "active_lots": self.active_lots,
                "active_lot_size": self.active_lot_size,
                "active_qty": self.active_qty,
                "active_min_p": self.active_min_p,
                "initial_credit": self.initial_credit,
                "profit_lock_target": self.profit_lock_target,
                "legs": self.legs,
                "realized_pnl": self.realized_pnl,
                "unrealized_pnl": self.unrealized_pnl,
                "day_net_pnl": self.day_net_pnl,
                "closed_legs": self.closed_legs,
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
                self.entry_spot = data.get("entry_spot")
                self.active_instrument = data.get("active_instrument")
                self.active_lots = max(1, int(data.get("active_lots", self.lots)))
                self.active_lot_size = int(data.get("active_lot_size", 65))
                self.active_qty = int(data.get("active_qty", self.active_lots * self.active_lot_size))
                self.active_min_p = float(data.get("active_min_p", 0.0))
                self.initial_credit = float(data.get("initial_credit", 0.0))
                self.profit_lock_target = float(data.get("profit_lock_target", 0.0))
                loaded_legs = data.get("legs", {})
                for k in ("short_ce", "short_pe", "hedge_ce", "hedge_pe"):
                    self.legs[k] = loaded_legs.get(k)
                self.realized_pnl = float(data.get("realized_pnl", 0.0))
                self.unrealized_pnl = float(data.get("unrealized_pnl", 0.0))
                self.day_net_pnl = float(data.get("day_net_pnl", 0.0))
                self.closed_legs = list(data.get("closed_legs", []))
                self.adjustment_history = list(data.get("adjustment_history", []))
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
        # Reset day-specific counters on date rollover; preserve user lots & holidays
        self.session_date = today_str
        self.entry_done_today = False
        self.adjustment_count = 0
        self.entry_spot = None
        self.active_instrument = None
        self.active_min_p = 0.0
        self.initial_credit = 0.0
        self.profit_lock_target = 0.0
        self.legs = {"short_ce": None, "short_pe": None, "hedge_ce": None, "hedge_pe": None}
        self.higher_side = None
        self.lower_side = None
        self.h_ltp = 0.0
        self.l_ltp = 0.0
        self.delta_diff_pct = 0.0
        self.realized_pnl = 0.0
        self.unrealized_pnl = 0.0
        self.day_net_pnl = 0.0
        self.closed_legs = []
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

    def _get_live_leg_ltp(self, leg: Dict[str, Any]) -> float:
        inst = leg.get("instrument", self.active_instrument or "NIFTY")
        strike = leg.get("strike")
        opt_type = leg.get("opt_type", "CE")
        fyers_sym = leg.get("fyers_symbol", "")
        symbol = leg.get("symbol", "")

        ltp = option_chain_engine.get_position_ltp(inst, strike, opt_type, fyers_sym or symbol)
        if ltp is not None and ltp > 0:
            return float(ltp)
        return float(leg.get("current_ltp") or leg.get("entry_price") or 0.0)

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

    async def _place_xts_leg_and_resolve(
        self,
        info: Dict[str, Any],
        action: str,
        qty: int,
        lots: int,
        tag: str,
        fallback_ltp: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Places a pure XTS live order (`is_paper=False`) and resolves actual fill price."""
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
                "raw": res,
            }

        slices = res.get("slices") or []
        fill_info = await execution_engine.resolve_order_fills(
            slices,
            fallback_ltp=ltp_ref,
            is_paper=False,
            wait_seconds=2.5,
        )
        filled_qty = int(fill_info.get("filled_qty") or qty)
        fill_price = float(fill_info.get("avg_fill_price") or ltp_ref)
        if fill_price <= 0:
            fill_price = ltp_ref

        return {
            "success": True,
            "message": res.get("message", "Order executed"),
            "fill_price": round(fill_price, 2),
            "filled_qty": filled_qty,
            "raw": res,
        }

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

    def _record_closed_leg(self, leg: Dict[str, Any], exit_price: float, reason: str) -> float:
        qty = int(leg["qty"])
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

    def _recompute_metrics(self):
        unrl = 0.0
        for k in ("short_ce", "short_pe", "hedge_ce", "hedge_pe"):
            leg = self.legs.get(k)
            if not leg:
                continue
            ltp = self._get_live_leg_ltp(leg)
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

        # 1. BUY BOTH FIXED HEDGES FIRST (Margin Safety)
        self.last_status_message = (
            f"Placing XTS BUY hedges first: {hedge_ce_info['strike']} CE & {hedge_pe_info['strike']} PE..."
        )
        hce_res, hpe_res = await asyncio.gather(
            self._place_xts_leg_and_resolve(hedge_ce_info, "BUY", qty, lots, "DELTA_NEUTRAL_HEDGE_BUY"),
            self._place_xts_leg_and_resolve(hedge_pe_info, "BUY", qty, lots, "DELTA_NEUTRAL_HEDGE_BUY"),
        )

        # Rollback if one hedge succeeded and the other failed
        if not hce_res["success"] or not hpe_res["success"]:
            err_parts = []
            if hce_res["success"]:
                await self._place_xts_leg_and_resolve(
                    hedge_ce_info, "SELL", qty, lots, "DELTA_NEUTRAL_HEDGE_ROLLBACK_EXIT", hce_res["fill_price"]
                )
            else:
                err_parts.append(f"CE Hedge: {hce_res['message']}")
            if hpe_res["success"]:
                await self._place_xts_leg_and_resolve(
                    hedge_pe_info, "SELL", qty, lots, "DELTA_NEUTRAL_HEDGE_ROLLBACK_EXIT", hpe_res["fill_price"]
                )
            else:
                err_parts.append(f"PE Hedge: {hpe_res['message']}")

            self.last_error = f"Hedge entry failed ({' | '.join(err_parts)}). Short strangle aborted."
            self.last_status_message = self.last_error
            self.is_active = False
            self.state = "PAUSED"
            self._save_persisted_state()
            return

        # 2. SELL INITIAL CE & PE SHORT LEGS
        sce_res, spe_res = await asyncio.gather(
            self._place_xts_leg_and_resolve(short_ce_info, "SELL", qty, lots, "DELTA_NEUTRAL_SHORT_SELL"),
            self._place_xts_leg_and_resolve(short_pe_info, "SELL", qty, lots, "DELTA_NEUTRAL_SHORT_SELL"),
        )

        # Record all opened legs cleanly (even if one short fails, track what opened so Square Off All works)
        self.active_instrument = inst
        self.active_lots = lots
        self.active_lot_size = lot_size
        self.active_qty = qty
        self.active_min_p = min_p
        self.entry_spot = round(spot, 2)
        self.entry_done_today = True
        self.adjustment_count = 0

        self.legs["hedge_ce"] = self._build_leg_record(hedge_ce_info, "HEDGE", "BUY", qty, lots, hce_res["fill_price"])
        self.legs["hedge_pe"] = self._build_leg_record(hedge_pe_info, "HEDGE", "BUY", qty, lots, hpe_res["fill_price"])

        if sce_res["success"]:
            self.legs["short_ce"] = self._build_leg_record(short_ce_info, "SHORT", "SELL", qty, lots, sce_res["fill_price"])
        if spe_res["success"]:
            self.legs["short_pe"] = self._build_leg_record(short_pe_info, "SHORT", "SELL", qty, lots, spe_res["fill_price"])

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
            return

        self.initial_credit = round((sce_res["fill_price"] + spe_res["fill_price"]) * qty, 2)
        self.profit_lock_target = round(self.initial_credit * (self.profit_lock_pct / 100.0), 2)

        self.last_error = None
        self.state = "IN_TRADE"
        self.last_status_message = (
            f"Entered {inst} Strangle ({lots}L={qty}q) @ Spot {spot:.2f}: "
            f"SELL {short_ce_info['strike']}CE ₹{sce_res['fill_price']:.2f} & "
            f"{short_pe_info['strike']}PE ₹{spe_res['fill_price']:.2f} | "
            f"Credit ₹{self.initial_credit:,.2f} (75% Lock ₹{self.profit_lock_target:,.2f}) | "
            f"Hedges {hedge_ce_info['strike']}CE / {hedge_pe_info['strike']}PE."
        )
        self.adjustment_history.insert(0, {
            "step": 0,
            "type": "INITIAL_ENTRY",
            "time": datetime.now(IST).strftime("%H:%M:%S"),
            "spot": round(spot, 2),
            "details": self.last_status_message,
            "realized_pnl_after": self.realized_pnl,
        })
        self._recompute_metrics()
        self._ensure_ws_subscribed()
        self._save_persisted_state()

    async def _execute_aggressive_adjustment(self, chain: Dict[int, Any], spot: float):
        """Adjustment #1 (AGGRESSIVE): Close lower short leg, roll to OTM strike closest to H (inside morning hedge)."""
        inst = self.active_instrument
        lower_side = self.lower_side  # "CE" or "PE"
        higher_side = self.higher_side
        if not inst or lower_side not in ("CE", "PE"):
            return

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
                f"Aggressive Adj #1 skipped: No OTM {lower_side} strike strictly inside "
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

        # 1. Close ONLY lower short leg (fixed hedge stays untouched!)
        close_res = await self._place_xts_leg_and_resolve(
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
            tag=f"DELTA_NEUTRAL_ADJ1_EXIT_{lower_side}",
            fallback_ltp=old_ltp,
        )
        if not close_res["success"]:
            self.last_error = f"Adj #1 exit {old_lower_leg['strike']}{lower_side} failed: {close_res['message']}"
            self.last_status_message = self.last_error
            self._save_persisted_state()
            return

        booked_pnl = self._record_closed_leg(old_lower_leg, close_res["fill_price"], "ADJ_1_AGGRESSIVE")
        self.legs[lower_key] = None

        # 2. Sell fresh lower-side OTM short leg closest to H
        open_res = await self._place_xts_leg_and_resolve(
            new_short_info,
            action="SELL",
            qty=qty,
            lots=lots,
            tag=f"DELTA_NEUTRAL_ADJ1_SELL_{lower_side}",
        )
        if not open_res["success"]:
            self.last_error = (
                f"Adj #1 re-entry {new_short_info['strike']}{lower_side} failed: {open_res['message']}. "
                f"Automation paused."
            )
            self.last_status_message = self.last_error
            self.is_active = False
            self.state = "PAUSED"
            self._recompute_metrics()
            self._save_persisted_state()
            return

        self.legs[lower_key] = self._build_leg_record(new_short_info, "SHORT", "SELL", qty, lots, open_res["fill_price"])
        self.adjustment_count = 1
        self.last_error = None
        msg = (
            f"Adj #1 AGGRESSIVE: Diff {self.delta_diff_pct:.1f}% ≥ 90% | "
            f"Closed {old_lower_leg['strike']}{lower_side} @ ₹{close_res['fill_price']:.2f} (P&L {booked_pnl:+.2f}) → "
            f"Sold {new_short_info['strike']}{lower_side} @ ₹{open_res['fill_price']:.2f} (target H=₹{target_premium:.2f}). "
            f"{higher_side} leg & both hedges untouched."
        )
        self.last_status_message = msg
        self.adjustment_history.insert(0, {
            "step": 1,
            "type": "AGGRESSIVE_ROLL_LOWER",
            "time": datetime.now(IST).strftime("%H:%M:%S"),
            "spot": round(spot, 2),
            "trigger_diff_pct": self.delta_diff_pct,
            "h_ltp": self.h_ltp,
            "l_ltp": self.l_ltp,
            "details": msg,
            "realized_pnl_after": self.realized_pnl,
        })
        self._recompute_metrics()
        self._ensure_ws_subscribed()
        self._save_persisted_state()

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

        # 4A. If hedge shift needed, BUY the new further-OTM hedge FIRST for uninterrupted margin protection
        if hedge_shift_needed and new_high_hedge_info:
            buy_hedge_res = await self._place_xts_leg_and_resolve(
                new_high_hedge_info,
                action="BUY",
                qty=qty,
                lots=lots,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_HEDGE_SHIFT_BUY_{higher_side}",
            )
            if not buy_hedge_res["success"]:
                self.last_error = (
                    f"Adj #{next_step} shifted hedge BUY {new_high_hedge_info['strike']}{higher_side} failed: "
                    f"{buy_hedge_res['message']}. Existing legs kept untouched."
                )
                self.last_status_message = self.last_error
                self._save_persisted_state()
                return
            self.legs[high_hedge_key] = self._build_leg_record(
                new_high_hedge_info, "HEDGE", "BUY", qty, lots, buy_hedge_res["fill_price"]
            )

        # 4B. Close old higher short leg (and lower short leg ONLY if its strike changed; plus old shifted hedge if applicable)
        close_tasks = [
            self._place_xts_leg_and_resolve(
                {"instrument": inst, "strike": old_high_leg["strike"], "opt_type": higher_side, "symbol": old_high_leg["symbol"], "ltp": old_high_ltp},
                action="BUY", qty=qty, lots=lots,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_EXIT_{higher_side}", fallback_ltp=old_high_ltp,
            ),
        ]
        if not same_lower_strike:
            close_tasks.append(
                self._place_xts_leg_and_resolve(
                    {"instrument": inst, "strike": old_low_leg["strike"], "opt_type": lower_side, "symbol": old_low_leg["symbol"], "ltp": old_low_ltp},
                    action="BUY", qty=qty, lots=lots,
                    tag=f"DELTA_NEUTRAL_ADJ{next_step}_EXIT_{lower_side}", fallback_ltp=old_low_ltp,
                )
            )
        if hedge_shift_needed:
            old_hedge_ltp = self._get_live_leg_ltp(old_high_hedge)
            close_tasks.append(
                self._place_xts_leg_and_resolve(
                    {"instrument": inst, "strike": old_high_hedge["strike"], "opt_type": higher_side, "symbol": old_high_hedge["symbol"], "ltp": old_hedge_ltp},
                    action="SELL", qty=qty, lots=lots,
                    tag=f"DELTA_NEUTRAL_ADJ{next_step}_OLD_HEDGE_EXIT_{higher_side}", fallback_ltp=old_hedge_ltp,
                )
            )

        close_results = await asyncio.gather(*close_tasks)
        res_idx = 0
        close_high_res = close_results[res_idx]
        res_idx += 1
        close_low_res = None
        if not same_lower_strike:
            close_low_res = close_results[res_idx]
            res_idx += 1
        close_old_hedge_res = close_results[res_idx] if hedge_shift_needed else None

        booked_total = 0.0
        if close_high_res["success"]:
            booked_total += self._record_closed_leg(old_high_leg, close_high_res["fill_price"], f"ADJ_{next_step}_CONSERVATIVE")
            self.legs[high_key] = None
        if close_low_res and close_low_res["success"]:
            booked_total += self._record_closed_leg(old_low_leg, close_low_res["fill_price"], f"ADJ_{next_step}_CONSERVATIVE")
            self.legs[low_key] = None
        if close_old_hedge_res and close_old_hedge_res["success"]:
            booked_total += self._record_closed_leg(old_high_hedge, close_old_hedge_res["fill_price"], f"ADJ_{next_step}_HEDGE_SHIFT")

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
            return

        # 4C. Sell fresh short leg(s)
        if same_lower_strike:
            open_high_res = await self._place_xts_leg_and_resolve(
                new_high_info, action="SELL", qty=qty, lots=lots,
                tag=f"DELTA_NEUTRAL_ADJ{next_step}_SELL_{higher_side}",
            )
            open_low_res = None
        else:
            open_high_res, open_low_res = await asyncio.gather(
                self._place_xts_leg_and_resolve(
                    new_high_info, action="SELL", qty=qty, lots=lots,
                    tag=f"DELTA_NEUTRAL_ADJ{next_step}_SELL_{higher_side}",
                ),
                self._place_xts_leg_and_resolve(
                    new_low_info, action="SELL", qty=qty, lots=lots,
                    tag=f"DELTA_NEUTRAL_ADJ{next_step}_SELL_{lower_side}",
                ),
            )

        if open_high_res["success"]:
            self.legs[high_key] = self._build_leg_record(new_high_info, "SHORT", "SELL", qty, lots, open_high_res["fill_price"])
        if open_low_res and open_low_res["success"]:
            self.legs[low_key] = self._build_leg_record(new_low_info, "SHORT", "SELL", qty, lots, open_low_res["fill_price"])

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
            return

        self.adjustment_count = next_step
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
        self.adjustment_history.insert(0, {
            "step": next_step,
            "type": "CONSERVATIVE_STEP_H_ONLY" if same_lower_strike else "CONSERVATIVE_STEP_1_OTM",
            "time": datetime.now(IST).strftime("%H:%M:%S"),
            "spot": round(spot, 2),
            "trigger_diff_pct": self.delta_diff_pct,
            "h_ltp": self.h_ltp,
            "l_ltp": self.l_ltp,
            "higher_new_strike": new_high_info["strike"],
            "lower_target": round(lower_target, 2),
            "same_lower_skipped": same_lower_strike,
            "hedge_shifted": hedge_shift_needed,
            "details": msg,
            "realized_pnl_after": self.realized_pnl,
        })
        self._recompute_metrics()
        self._ensure_ws_subscribed()
        self._save_persisted_state()

    async def square_off_all(self, reason: str = "MANUAL_SQUARE_OFF", disable_automation: bool = True) -> Dict[str, Any]:
        """Squares off Short legs FIRST, then Buy Hedges, via pure XTS."""
        async with self._lock:
            self._busy = True
            try:
                if disable_automation:
                    self.is_active = False

                if not self.has_open_legs():
                    if reason == "PROFIT_LOCK_75":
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

                # 1. Close active SHORT legs FIRST
                short_keys = [k for k in ("short_ce", "short_pe") if self.legs.get(k) is not None]
                short_errs: List[str] = []
                if short_keys:
                    short_tasks = []
                    for k in short_keys:
                        leg = self.legs[k]
                        ltp = self._get_live_leg_ltp(leg)
                        short_tasks.append(
                            self._place_xts_leg_and_resolve(
                                leg, action="BUY", qty=leg["qty"], lots=leg["lots"],
                                tag=f"DELTA_NEUTRAL_EXIT_{reason}", fallback_ltp=ltp,
                            )
                        )
                    short_results = await asyncio.gather(*short_tasks)
                    for k, res in zip(short_keys, short_results):
                        if res["success"]:
                            self._record_closed_leg(self.legs[k], res["fill_price"], reason)
                            self.legs[k] = None
                        else:
                            short_errs.append(f"{self.legs[k]['symbol']}: {res['message']}")

                if short_errs:
                    self.last_error = f"Short exit failed ({' | '.join(short_errs)}). Buy hedges kept open for margin safety."
                    self.last_status_message = self.last_error
                    self._recompute_metrics()
                    self._save_persisted_state()
                    return {"success": False, "message": self.last_error, "data": self.get_status()}

                # 2. Close active BUY HEDGES SECOND
                hedge_keys = [k for k in ("hedge_ce", "hedge_pe") if self.legs.get(k) is not None]
                hedge_errs: List[str] = []
                if hedge_keys:
                    hedge_tasks = []
                    for k in hedge_keys:
                        leg = self.legs[k]
                        ltp = self._get_live_leg_ltp(leg)
                        hedge_tasks.append(
                            self._place_xts_leg_and_resolve(
                                leg, action="SELL", qty=leg["qty"], lots=leg["lots"],
                                tag=f"DELTA_NEUTRAL_HEDGE_EXIT_{reason}", fallback_ltp=ltp,
                            )
                        )
                    hedge_results = await asyncio.gather(*hedge_tasks)
                    for k, res in zip(hedge_keys, hedge_results):
                        if res["success"]:
                            self._record_closed_leg(self.legs[k], res["fill_price"], reason)
                            self.legs[k] = None
                        else:
                            hedge_errs.append(f"{self.legs[k]['symbol']}: {res['message']}")

                self._recompute_metrics()

                if hedge_errs:
                    self.last_error = f"Shorts closed, hedge exit partial failure ({' | '.join(hedge_errs)})."
                    self.last_status_message = self.last_error
                    self._save_persisted_state()
                    return {"success": False, "message": self.last_error, "data": self.get_status()}

                self.last_error = None
                if reason == "PROFIT_LOCK_75":
                    self.state = "PROFIT_LOCKED"
                    exit_label = f"75% Profit-Lock (Target ₹{self.profit_lock_target:,.2f})"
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
                    "details": self.last_status_message,
                    "realized_pnl_after": self.realized_pnl,
                })
                # Log session summary
                self.session_history.insert(0, {
                    "date": self.session_date,
                    "instrument": self.active_instrument,
                    "lots": self.active_lots,
                    "qty": self.active_qty,
                    "adjustments": self.adjustment_count,
                    "net_pnl": self.day_net_pnl,
                    "exit_reason": reason,
                    "exit_time": datetime.now(IST).strftime("%H:%M:%S"),
                })
                self.session_history = self.session_history[:50]
                self._save_persisted_state()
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

        profit_lock_triggered = False
        async with self._lock:
            self._recompute_metrics()

            if not self.is_active:
                return
            if not schedule.get("is_trading_day", True):
                return

            now_ist = datetime.now(IST)
            now_hms = now_ist.strftime("%H:%M:%S")

            # 0. Daily 75% Profit-Lock Check
            if (
                self.state == "IN_TRADE"
                and self.has_open_legs()
                and self.profit_lock_target > 0
                and self.day_net_pnl >= self.profit_lock_target
            ):
                profit_lock_triggered = True

            # 1. Unconditional 15:20:00 IST EOD Exit
            if not profit_lock_triggered and now_hms >= self.eod_exit_time:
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

        if profit_lock_triggered:
            await self.square_off_all(reason="PROFIT_LOCK_75", disable_automation=True)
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

                # 2. Entry Check (>= 09:16:00 and < 15:20:00, single entry per day)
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
                        if self.adjustment_count == 0:
                            await self._execute_aggressive_adjustment(chain, spot)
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
            self.config_updated_at = datetime.now(IST).isoformat()

            if self.has_open_legs():
                self.state = "IN_TRADE"
                self.last_status_message = f"Automation resumed on active {self.active_instrument} Strangle."
            elif self.entry_done_today:
                self.is_active = False
                self.last_status_message = "Single Entry Guard: Today's session already completed."
                self._save_persisted_state()
                return {"success": False, "message": self.last_status_message, "data": self.get_status()}
            elif now_hms < self.entry_time:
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
        profit_lock_progress = (
            round(max(0.0, min(100.0, (self.day_net_pnl / self.profit_lock_target) * 100.0)), 1)
            if self.profit_lock_target > 0
            else 0.0
        )
        return {
            "strategy_name": self.strategy_name,
            "mode": "PURE_XTS_LIVE",
            "is_active": self.is_active,
            "state": self.state,
            "lots": self.lots,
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
            },
            "pnl": {
                "realized_pnl": round(self.realized_pnl, 2),
                "unrealized_pnl": round(self.unrealized_pnl, 2),
                "day_net_pnl": round(self.day_net_pnl, 2),
                "initial_credit": round(self.initial_credit, 2),
                "profit_lock_pct": self.profit_lock_pct,
                "profit_lock_target": round(self.profit_lock_target, 2),
                "profit_lock_progress_pct": profit_lock_progress,
            },
            "closed_legs": self.closed_legs[:40],
            "adjustment_history": self.adjustment_history[:30],
            "session_history": self.session_history[:20],
            "last_status_message": self.last_status_message,
            "last_error": self.last_error,
            "xts_connected": xts_client.is_connected,
            "config_updated_at": self.config_updated_at,
        }


delta_neutral_engine = DeltaNeutralStrangleEngine()
