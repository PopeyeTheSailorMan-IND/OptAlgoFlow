import asyncio
import json
import math
import time
from datetime import datetime, timezone, timedelta
from typing import Dict, List, Optional, Any, Tuple
from pathlib import Path

from config import settings, BASE_DIR
from models import OrderRequest
from instrument_master import instrument_master
from execution_engine import execution_engine
from option_chain_engine import option_chain_engine
from telegram_notifier import telegram_notifier

IST = timezone(timedelta(hours=5, minutes=30))

class SupertrendApexShieldEngine:
    """
    SUPERTREND APEX SHIELD 🛡
    Systematic Intraday Option Selling Strategy Engine
    Version: 2.0 (Production)
    Target: NIFTY 50 & BSE SENSEX

    Core Principles & Rules:
    1. Weekly Trading Schedule:
       - Monday: NIFTY 50 (65 Qty/Lot, 1 DTE)
       - Tuesday: NIFTY 50 (65 Qty/Lot, 0 DTE Weekly Expiry)
       - Wednesday: BSE SENSEX (20 Qty/Lot, 1 DTE)
       - Thursday: BSE SENSEX (20 Qty/Lot, 0 DTE Weekly Expiry)
       - Friday: NIFTY 50 (65 Qty/Lot, 2 DTE)
    2. Base Capital / Margin: ₹ 80,000 / Lot
    3. Dual-Layer Defense Architecture:
       - Layer 1 (Micro Defense): Trade-Level Stop Loss at +50% of entry premium.
         Hard point cap: ~45 pts in NIFTY, ~150 pts in SENSEX.
         If stopped out: sit in cash until formal reverse signal on 3m Supertrend.
       - Layer 2 (Macro Defense):
         * Daily Circuit Breaker: -₹ 7,500 / Lot cumulative loss.
           Immediate market square-off of all positions, halt trading for the day.
         * 02:15 PM Hard Reversal Filter: Freeze all new reversal entries or re-entries after 14:15 IST.
           Keep holding running positions with 50% SL. If stopped out, remain in cash.
         * 03:25 PM Mandatory Terminal Square-Off: Square off all open positions at 15:25 IST.
    4. Execution Timeline:
       - 09:15 - 09:21 AM: Opening buffer. Wait for 2 closed 3m candles (09:15-09:18, 09:18-09:21).
       - 09:21 AM (Close): Signal Evaluation with Supertrend (10, 3).
         * BEARISH (Red): Select ITM 1 CE (ATM Strike - 1 step).
         * BULLISH (Green): Select ITM 1 PE (ATM Strike + 1 step).
       - 09:24 AM (Open): SELL 1 Lot of selected ITM option at market. Register 50% SL.
       - 09:24 AM - 02:15 PM: Continuous monitoring, SL checks, and flips on opposite signal.
    """
    def __init__(self):
        self.auto_schedule: bool = True
        self.instrument: str = self._get_scheduled_instrument()
        self.lots: int = 1
        self.is_active: bool = False
        self.is_simulation: bool = False
        self.is_paper: bool = False
        
        # Risk & Defense Parameters (Rule Book Defaults)
        self.sl_pct: float = 50.0                  # +50% SL from entry premium
        self.nifty_max_sl_pts: float = 45.0        # Hard point cap for NIFTY
        self.sensex_max_sl_pts: float = 150.0      # Hard point cap for SENSEX
        self.circuit_breaker_loss_per_lot: float = 7500.0  # -₹ 7,500 / Lot daily loss limit
        self.circuit_breaker_hit: bool = False
        self.slippage_pts: float = 1.0
        self.use_hedge: bool = True                # Always buy hedge for margin benefit
        self.hedge_distance: int = 15              # Always 15 strikes far from ATM in both index
        
        # Indicator Parameters
        self.st_period: int = 10
        self.st_multiplier: float = 3.0
        
        # Timing Milestones
        self.opening_eval_time = "09:21:00"
        self.first_order_time = "09:24:00"
        self.reentry_cutoff_time = "14:15:00"
        self.eod_exit_time = "15:25:00"
        
        # Operational State
        # States: IDLE, WAITING_FOR_0921, EVALUATING_SIGNAL, ARMED, IN_TRADE, CASH_WAITING_REVERSAL, CIRCUIT_BREAKER_LOCKED, EOD_SQUARED_OFF
        self.state: str = "IDLE"
        self.last_status_message: str = "Supertrend Apex Shield initialized in Standby mode."
        
        # Market tracking
        self.current_spot: float = 24000.0 if self.instrument == "NIFTY" else 84000.0
        self.simulated_spot: Optional[float] = None
        
        # 3-Minute Resampled Candles & Supertrend Trackers
        self.candles_3m: List[Dict[str, Any]] = []
        self.forming_candle: Optional[Dict[str, Any]] = None
        self.current_supertrend: Optional[Dict[str, Any]] = None  # {value, trend: 1|-1, upper_band, lower_band}
        
        # Active Trade Leg
        # {symbol, opt_type, strike, entry_price, current_ltp, sl_price, sl_pts, qty, lots, entry_time, pnl, max_profit, max_drawdown}
        self.active_position: Optional[Dict[str, Any]] = None
        self.last_closed_trade_signal: Optional[str] = None # To prevent re-entering same side after SL hit
        self.trade_history: List[Dict[str, Any]] = []
        
        # Daily Performance Counters
        self.day_trades_count: int = 0
        self.realized_pnl: float = 0.0
        self.unrealized_pnl: float = 0.0
        self.total_pnl: float = 0.0
        self.day_peak_pnl: float = 0.0
        self.day_max_drawdown: float = 0.0
        
        # Persistence
        self.state_file = BASE_DIR / "data" / "supertrend_apex_state.json"
        self.config_updated_at: str = datetime.now(IST).isoformat()
        
        self._init_baseline_candles()
        self._load_persisted_state()

    def _get_scheduled_instrument(self) -> str:
        """Determines target index according to Section 2 Weekly Trading Schedule."""
        try:
            day_name = datetime.now(IST).strftime("%a")
            # Mon, Tue, Fri -> NIFTY; Wed, Thu -> SENSEX
            if day_name in ["Wed", "Thu"]:
                return "SENSEX"
            return "NIFTY"
        except Exception:
            return "NIFTY"

    def _get_schedule_info(self) -> Dict[str, Any]:
        """Returns details for current session from Section 2 Weekly Trading Schedule."""
        day_name = datetime.now(IST).strftime("%A")
        inst = self.instrument
        if inst == "NIFTY":
            lot_qty = settings.LOT_SIZES.get("NIFTY", 65)
            step = 50
            dte = "0 DTE (Weekly Expiry)" if day_name == "Tuesday" else ("1 DTE" if day_name == "Monday" else "2 DTE")
        else:
            lot_qty = settings.LOT_SIZES.get("SENSEX", 20)
            step = 100
            dte = "0 DTE (Weekly Expiry)" if day_name == "Thursday" else "1 DTE"

        return {
            "day_of_week": day_name,
            "target_index": inst,
            "lot_multiplier": f"{lot_qty} Qty / Lot",
            "qty_per_lot": lot_qty,
            "strike_step": step,
            "dte": dte,
            "base_margin_per_lot": 80000,
            "total_margin_required": 80000 * self.lots
        }

    def _init_baseline_candles(self):
        """Initializes realistic baseline 3m candles starting 09:15 AM with Wilder's RMA Supertrend."""
        inst = self.instrument
        base_spot = 24150.0 if inst == "NIFTY" else 84200.0
        step = 50 if inst == "NIFTY" else 100

        # Baseline seed 3m bars from 09:15 to 09:27
        sample_bars = [
            {"time": "09:15 - 09:18", "time_label": "09:18:00", "open": base_spot, "high": base_spot + (0.4 * step), "low": base_spot - (0.2 * step), "close": base_spot + (0.3 * step)},
            {"time": "09:18 - 09:21", "time_label": "09:21:00", "open": base_spot + (0.3 * step), "high": base_spot + (0.8 * step), "low": base_spot + (0.25 * step), "close": base_spot + (0.75 * step)},
            {"time": "09:21 - 09:24", "time_label": "09:24:00", "open": base_spot + (0.75 * step), "high": base_spot + (1.2 * step), "low": base_spot + (0.6 * step), "close": base_spot + (1.1 * step)},
            {"time": "09:24 - 09:27", "time_label": "09:27:00", "open": base_spot + (1.1 * step), "high": base_spot + (1.4 * step), "low": base_spot + (0.9 * step), "close": base_spot + (1.25 * step)},
        ]

        self.candles_3m = []
        for b in sample_bars:
            b["tr"] = max(b["high"] - b["low"], abs(b["high"] - b["open"]), abs(b["low"] - b["open"]))
            self.candles_3m.append(b)

        self._recalculate_supertrend()
        if self.candles_3m:
            self.current_spot = self.candles_3m[-1]["close"]

    def _recalculate_supertrend(self):
        """
        Calculates Wilder's RMA Supertrend (10, 3) across 3-minute candles.
        Wilder's Smoothing (alpha = 1/period):
        ATR_i = (ATR_{i-1} * (period - 1) + TR_i) / period
        """
        if not self.candles_3m:
            self.current_supertrend = None
            return

        period = self.st_period
        multiplier = self.st_multiplier

        atr_list = []
        for i, c in enumerate(self.candles_3m):
            h, l, cl = c["high"], c["low"], c["close"]
            prev_close = self.candles_3m[i - 1]["close"] if i > 0 else c["open"]
            tr = max(h - l, abs(h - prev_close), abs(l - prev_close))
            c["tr"] = round(tr, 2)

            if i == 0:
                atr = tr
            elif i < period:
                atr = (atr_list[-1] * i + tr) / (i + 1)
            else:
                atr = (atr_list[-1] * (period - 1) + tr) / period
            atr_list.append(atr)
            c["atr"] = round(atr, 2)

            hl2 = (h + l) / 2.0
            basic_ub = round(hl2 + (multiplier * atr), 2)
            basic_lb = round(hl2 - (multiplier * atr), 2)

            c["basic_ub"] = basic_ub
            c["basic_lb"] = basic_lb

            if i == 0:
                final_ub = basic_ub
                final_lb = basic_lb
                trend = 1 if cl >= basic_lb else -1
            else:
                prev_c = self.candles_3m[i - 1]
                prev_final_ub = prev_c.get("final_ub", basic_ub)
                prev_final_lb = prev_c.get("final_lb", basic_lb)
                prev_trend = prev_c.get("trend", 1)

                final_ub = basic_ub if (basic_ub < prev_final_ub or prev_close > prev_final_ub) else prev_final_ub
                final_lb = basic_lb if (basic_lb > prev_final_lb or prev_close < prev_final_lb) else prev_final_lb

                if cl > prev_final_ub:
                    trend = 1
                elif cl < prev_final_lb:
                    trend = -1
                else:
                    trend = prev_trend

            c["final_ub"] = final_ub
            c["final_lb"] = final_lb
            c["trend"] = trend
            c["st_value"] = final_lb if trend == 1 else final_ub
            c["st_color"] = "GREEN" if trend == 1 else "RED"

        last = self.candles_3m[-1]
        self.current_supertrend = {
            "value": last["st_value"],
            "trend": last["trend"],
            "color": last["st_color"],
            "label": "BULLISH (GREEN)" if last["trend"] == 1 else "BEARISH (RED)",
            "final_ub": last["final_ub"],
            "final_lb": last["final_lb"],
            "atr": last.get("atr", 0.0),
            "close": last["close"]
        }

    def _load_persisted_state(self):
        """Loads state from local persistence file."""
        try:
            if self.state_file.exists():
                with open(self.state_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    self.is_active = False  # Safety default: automation starts paused until user clicks Start
                    self.is_simulation = False
                    self.lots = data.get("lots", 1)
                    self.auto_schedule = data.get("auto_schedule", True)
                    if not self.auto_schedule and "instrument" in data:
                        self.instrument = data["instrument"]
                    else:
                        self.instrument = self._get_scheduled_instrument()
                    self.sl_pct = data.get("sl_pct", 50.0)
                    self.use_hedge = data.get("use_hedge", True)
                    self.hedge_distance = data.get("hedge_distance", 15)
                    self.circuit_breaker_loss_per_lot = data.get("circuit_breaker_loss_per_lot", 7500.0)
                    self.circuit_breaker_hit = data.get("circuit_breaker_hit", False)
                    self.active_position = data.get("active_position", None)
                    self.trade_history = data.get("trade_history", [])
                    self.day_trades_count = data.get("day_trades_count", 0)
                    self.realized_pnl = data.get("realized_pnl", 0.0)
                    self.state = "IN_TRADE" if self.active_position else ("CIRCUIT_BREAKER_LOCKED" if self.circuit_breaker_hit else "IDLE")
                    self.last_status_message = "Strategy initialized in STANDBY mode (Automation is OFF by default)."
        except Exception as e:
            print(f"[SupertrendApexEngine] Error loading state: {e}")

    def _save_persisted_state(self):
        """Persists current state to JSON file."""
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "updated_at": datetime.now(IST).isoformat(),
                "is_active": self.is_active,
                "is_simulation": self.is_simulation,
                "instrument": self.instrument,
                "auto_schedule": self.auto_schedule,
                "lots": self.lots,
                "sl_pct": self.sl_pct,
                "use_hedge": self.use_hedge,
                "hedge_distance": self.hedge_distance,
                "circuit_breaker_loss_per_lot": self.circuit_breaker_loss_per_lot,
                "circuit_breaker_hit": self.circuit_breaker_hit,
                "active_position": self.active_position,
                "trade_history": self.trade_history,
                "day_trades_count": self.day_trades_count,
                "realized_pnl": self.realized_pnl,
                "state": self.state,
                "last_status_message": self.last_status_message
            }
            with open(self.state_file, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2)
        except Exception as e:
            print(f"[SupertrendApexEngine] Error saving state: {e}")

    def sync_with_fyers(self, fyers_wrapper) -> bool:
        """
        Synchronizes authentic 3-minute candles directly from FYERS API for today's session.
        Calculates Supertrend on real live market history.
        """
        if not fyers_wrapper or not fyers_wrapper.is_connected or not fyers_wrapper.fyers:
            return False

        try:
            today_str = datetime.now(IST).strftime("%Y-%m-%d")
            inst_sym = "NSE:NIFTY50-INDEX" if self.instrument == "NIFTY" else "BSE:SENSEX-INDEX"

            res = fyers_wrapper.fyers.history(data={
                "symbol": inst_sym,
                "resolution": "3",
                "date_format": "1",
                "range_from": today_str,
                "range_to": today_str,
                "cont_flag": "1"
            })
            if res.get("s") != "ok" or not res.get("candles"):
                return False

            raw_candles = res.get("candles", [])
            parsed_candles = []
            for c in raw_candles:
                dt = datetime.fromtimestamp(c[0], IST)
                time_str = dt.strftime("%H:%M")
                if time_str >= "09:15":
                    end_dt = dt + timedelta(minutes=3)
                    end_str = end_dt.strftime("%H:%M")
                    o = round(float(c[1]), 2)
                    h = round(float(c[2]), 2)
                    l = round(float(c[3]), 2)
                    cl = round(float(c[4]), 2)
                    parsed_candles.append({
                        "time": f"{time_str} - {end_str}",
                        "time_label": f"{end_str}:00",
                        "open": o,
                        "high": h,
                        "low": l,
                        "close": cl,
                        "volume": int(c[5]) if len(c) > 5 else 0
                    })

            if parsed_candles:
                self.candles_3m = parsed_candles
                self._recalculate_supertrend()
                self.current_spot = parsed_candles[-1]["close"]
                self.config_updated_at = datetime.now(IST).isoformat()
                self.last_status_message = f"Synchronized {len(parsed_candles)} 3m candles from FYERS for {self.instrument}."
                return True
            return False
        except Exception as e:
            print(f"[SupertrendApexEngine] Error syncing with FYERS: {e}")
            return False

    def select_itm_option(self, spot: float, trend: int) -> Tuple[str, int, str]:
        """
        Rule 4 Signal Evaluation:
        • If BEARISH (Red, trend == -1): Select ITM 1 CE (ATM Strike - 1 step).
        • If BULLISH (Green, trend == 1): Select ITM 1 PE (ATM Strike + 1 step).
        Step size: 50 for NIFTY, 100 for SENSEX.
        Returns: (opt_type, strike, reason)
        """
        step = 50 if self.instrument == "NIFTY" else 100
        atm = int(round(spot / step) * step)

        if trend == -1:
            # Bearish -> Sell ITM 1 CE
            opt_type = "CE"
            strike = atm - step
            reason = f"Supertrend Bearish (Red) -> Selected ITM 1 CE ({strike})"
        else:
            # Bullish -> Sell ITM 1 PE
            opt_type = "PE"
            strike = atm + step
            reason = f"Supertrend Bullish (Green) -> Selected ITM 1 PE ({strike})"

        return opt_type, strike, reason

    def _resolve_option_symbol(self, opt_type: str, strike: int) -> Tuple[str, float]:
        """Resolves trading symbol and real-time LTP quote."""
        inst = self.instrument
        chain = option_chain_engine.chain_cache.get(inst, {})
        row = chain.get(strike)
        if row:
            if opt_type == "CE" and row.ce_symbol and row.ce_ltp > 0:
                return row.ce_symbol, row.ce_ltp
            elif opt_type == "PE" and row.pe_symbol and row.pe_ltp > 0:
                return row.pe_symbol, row.pe_ltp

        # Fallback to Instrument Master for exact active weekly contract
        sec = instrument_master.find_contract(inst, strike, opt_type)
        if sec:
            sym = sec.get("tsym") or sec.get("TradingSymbol") or f"{inst} {strike} {opt_type}"
            step = 50 if inst == "NIFTY" else 100
            diff_strikes = abs(strike - (self.current_spot or (24150 if inst == "NIFTY" else 84200))) / step
            est_ltp = max(2.5, round(180.0 - (diff_strikes * 12.0), 2)) if inst == "NIFTY" else max(5.0, round(500.0 - (diff_strikes * 35.0), 2))
            return sym, est_ltp

        default_sym = f"NSE:{inst} {strike} {opt_type}" if inst == "NIFTY" else f"BSE:{inst} {strike} {opt_type}"
        return default_sym, 180.0 if inst == "NIFTY" else 550.0

    async def _execute_short_entry(self, opt_type: str, strike: int, reason: str, candle_close_price: Optional[float] = None):
        """
        Executes short entry for selected ITM option at market.
        - Calculates Stop-Loss: Entry + 50% premium
        - Fixed point cap: ~45 pts in NIFTY, ~150 pts in SENSEX
        """
        inst = self.instrument
        lot_size = settings.LOT_SIZES.get(inst, 65 if inst == "NIFTY" else 20)
        qty = self.lots * lot_size
        sym, ltp = self._resolve_option_symbol(opt_type, strike)

        if candle_close_price and candle_close_price > 0:
            ltp = candle_close_price

        entry_price = round(ltp - self.slippage_pts, 2)
        
        # Micro Defense (Layer 1 Stop Loss)
        max_pts_cap = self.nifty_max_sl_pts if inst == "NIFTY" else self.sensex_max_sl_pts
        pct_sl_pts = entry_price * (self.sl_pct / 100.0)
        sl_pts = round(min(pct_sl_pts, max_pts_cap), 2)
        sl_price = round(entry_price + sl_pts, 2)

        hedge_sym = ""
        hedge_ltp = 0.0
        step = 50 if inst == "NIFTY" else 100
        atm = int(round(self.current_spot / step) * step)
        # Always buy hedge of 15 strikes far from ATM in both index
        hedge_strike = atm + (self.hedge_distance * step) if opt_type == "CE" else atm - (self.hedge_distance * step)
        if self.use_hedge:
            hedge_sym, hedge_ltp = self._resolve_option_symbol(opt_type, hedge_strike)

        self.last_status_message = f"🛡️ Auto-Hedge + Strategy Entry: BUY Hedge {hedge_strike} {opt_type} (15 strikes from ATM) FIRST for margin benefit, then SELL Strategy {strike} {opt_type} @ ₹{entry_price:.2f} (SL: ₹{sl_price:.2f} | +{sl_pts} pts)"
        print(f"[SupertrendApexEngine] {self.last_status_message}")

        # Dispatch via Execution Engine (Execution Engine executes BUY hedge FIRST, verifies, then fires SELL)
        req = OrderRequest(
            symbol=sym,
            action="SELL",
            qty=qty,
            lots=self.lots,
            current_ltp=entry_price,
            instrument=inst,
            is_paper=self.is_paper or self.is_simulation,
            use_hedge=self.use_hedge,
            hedge_distance=self.hedge_distance,
            strike=strike,
            opt_type=opt_type,
            hedge_symbol=hedge_sym,
            hedge_ltp=hedge_ltp,
            tag=f"APEX_{inst}_{opt_type}_SELL"
        )
        await execution_engine.execute_order(req)

        self.active_position = {
            "symbol": sym,
            "opt_type": opt_type,
            "strike": strike,
            "action": "SELL",
            "qty": qty,
            "lots": self.lots,
            "instrument": inst,
            "entry_time": datetime.now(IST).strftime("%H:%M:%S") if not self.is_simulation else "09:24:00",
            "entry_price": entry_price,
            "current_ltp": entry_price,
            "sl_price": sl_price,
            "sl_pts": sl_pts,
            "sl_pct": self.sl_pct,
            "pnl": 0.0,
            "max_profit": 0.0,
            "max_drawdown": 0.0,
            "reason": reason,
            "use_hedge": self.use_hedge,
            "hedge_strike": hedge_strike if self.use_hedge else None,
            "hedge_symbol": hedge_sym if self.use_hedge else None,
            "hedge_ltp": hedge_ltp if self.use_hedge else None,
            "hedge_distance": self.hedge_distance
        }

        self.day_trades_count += 1
        self.state = "IN_TRADE"
        self._save_persisted_state()

        await telegram_notifier.send_message(
            f"🛡 <b>SUPERTREND APEX SHIELD ENTRY</b>\n"
            f"Target: <b>{inst}</b> | Action: <b>SELL {strike} {opt_type}</b>\n"
            f"Entry: ₹{entry_price:.2f} | SL: ₹{sl_price:.2f} (+{sl_pts} pts)\n"
            f"Qty: {qty} ({self.lots} Lots)\n"
            f"Trigger: {reason}"
        )

    async def _close_active_position(self, exit_price: float, reason: str):
        """
        Closes running position and computes final PnL.
        Reasons: SL_HIT, SIGNAL_REVERSAL, CIRCUIT_BREAKER, 215_FILTER, EOD_SQUAREOFF, MANUAL_EXIT
        """
        pos = self.active_position
        if not pos:
            return

        exit_p = round(exit_price + self.slippage_pts, 2)
        qty = pos["qty"]
        pts_captured = round(pos["entry_price"] - exit_p, 2)
        trade_pnl = round(pts_captured * qty, 2)

        # Execute BUY to cover main short
        exit_req = OrderRequest(
            symbol=pos["symbol"],
            action="BUY",
            qty=qty,
            lots=pos["lots"],
            current_ltp=exit_p,
            instrument=pos["instrument"],
            strike=pos.get("strike"),
            opt_type=pos.get("opt_type"),
            is_paper=self.is_paper or self.is_simulation,
            tag=f"APEX_{pos['instrument']}_{pos['opt_type']}_EXIT_{reason}"
        )
        await execution_engine.execute_order(exit_req)

        # Close hedge if any (SELL to close long hedge)
        if pos.get("hedge_symbol"):
            hedge_exit_req = OrderRequest(
                symbol=pos["hedge_symbol"],
                action="SELL",
                qty=qty,
                lots=pos["lots"],
                current_ltp=pos.get("hedge_ltp", 0.0),
                instrument=pos["instrument"],
                strike=pos.get("hedge_strike"),
                opt_type=pos.get("opt_type"),
                is_paper=self.is_paper or self.is_simulation,
                tag=f"APEX_HEDGE_EXIT_{reason}"
            )
            await execution_engine.execute_order(hedge_exit_req)

        # Record trade into history
        completed = dict(pos)
        completed["exit_time"] = datetime.now(IST).strftime("%H:%M:%S") if not self.is_simulation else "09:30:00"
        completed["exit_price"] = exit_p
        completed["exit_reason"] = reason
        completed["pts_captured"] = pts_captured
        completed["pnl"] = trade_pnl
        self.trade_history.insert(0, completed)

        self.realized_pnl = round(self.realized_pnl + trade_pnl, 2)
        self.unrealized_pnl = 0.0
        self.total_pnl = self.realized_pnl

        # Track closed signal to prevent duplicate entry on same side after SL
        self.last_closed_trade_signal = pos["opt_type"]
        self.active_position = None

        # Check Macro Defense: Daily Circuit Breaker
        max_daily_loss = -(self.circuit_breaker_loss_per_lot * self.lots)
        if self.total_pnl <= max_daily_loss:
            self.circuit_breaker_hit = True
            self.state = "CIRCUIT_BREAKER_LOCKED"
            self.is_active = False
            self.last_status_message = f"🚨 MACRO DEFENSE TRIGGERED! Daily loss hit -₹{abs(self.total_pnl):,.2f} <= limit (-₹{abs(max_daily_loss):,.2f}). Trading locked for the day."
        elif reason == "SL_HIT":
            self.state = "CASH_WAITING_REVERSAL"
            self.last_status_message = f"🛡 Micro SL hit at ₹{exit_p:.2f} (-{abs(pts_captured):.1f} pts). Strategy sitting in cash until Supertrend reversal."
        elif reason in ["EOD_SQUAREOFF", "MANUAL_EXIT"]:
            self.state = "IDLE"
            self.last_status_message = f"Position squared off ({reason}) @ ₹{exit_p:.2f} | PnL: ₹{trade_pnl:+,.2f}."
        else:
            self.state = "ARMED"
            self.last_status_message = f"Trade closed ({reason}) @ ₹{exit_p:.2f} | PnL: ₹{trade_pnl:+,.2f}."

        self._save_persisted_state()

        await telegram_notifier.send_message(
            f"🛡 <b>SUPERTREND APEX SHIELD EXIT ({reason})</b>\n"
            f"Exit: ₹{exit_p:.2f} | Points: {pts_captured:+.1f} pts\n"
            f"Trade PnL: ₹{trade_pnl:+,.2f} | Day Total: ₹{self.total_pnl:+,.2f}\n"
            f"Status: {self.state}"
        )

    async def on_market_tick(self, spot: float, chain_quotes: Optional[Dict[str, Any]] = None):
        """
        Heartbeat function invoked on every live tick from FYERS WebSocket or Market Monitor.
        1. Resamples live tick into 3m candles and updates Wilder's RMA Supertrend.
        2. Monitors active position SL and Circuit Breaker.
        3. Executes auto trades if active.
        """
        if self.is_simulation:
            return  # Simulation actions drive the engine when in simulation mode

        self.current_spot = spot
        now_dt = datetime.now(IST)
        now_time = now_dt.strftime("%H:%M:%S")

        # 1. Update 3-minute forming candle
        self._process_tick_into_3m_candle(spot, now_dt)

        # 2. Check Macro Defense: EOD Square-off at 15:25 IST
        if now_time >= self.eod_exit_time:
            if self.active_position:
                await self._close_active_position(self.active_position["current_ltp"], "EOD_SQUAREOFF")
            self.state = "EOD_SQUARED_OFF"
            self.is_active = False
            return

        # 3. Check Macro Defense: Circuit Breaker
        max_daily_loss = -(self.circuit_breaker_loss_per_lot * self.lots)
        current_daily_pnl = self.realized_pnl + self.unrealized_pnl
        if current_daily_pnl <= max_daily_loss and not self.circuit_breaker_hit:
            self.circuit_breaker_hit = True
            if self.active_position:
                await self._close_active_position(self.active_position["current_ltp"], "CIRCUIT_BREAKER")
            self.state = "CIRCUIT_BREAKER_LOCKED"
            self.is_active = False
            self.last_status_message = f"🚨 CIRCUIT BREAKER HIT! Cumulative PnL reached ₹{current_daily_pnl:+,.2f}. All trades halted."
            self._save_persisted_state()
            return

        if self.circuit_breaker_hit:
            return

        # 4. If in trade, update real-time option quote & check Micro SL
        if self.active_position:
            sym = self.active_position["symbol"]
            current_opt_ltp = self.active_position["current_ltp"]
            live_ltp = option_chain_engine.get_ltp_for_symbol(sym)
            if live_ltp is not None and live_ltp > 0:
                current_opt_ltp = live_ltp
            elif chain_quotes:
                strike_key = self.active_position.get("strike")
                opt_t = self.active_position.get("opt_type")
                row = chain_quotes.get(strike_key) if strike_key is not None else None
                if row is not None and hasattr(row, "ce_ltp"):
                    val = row.ce_ltp if opt_t == "CE" else row.pe_ltp
                    if val and val > 0:
                        current_opt_ltp = float(val)
                elif sym in chain_quotes and isinstance(chain_quotes[sym], dict):
                    current_opt_ltp = float(chain_quotes[sym].get("ltp", current_opt_ltp))
                elif "ltp" in chain_quotes:
                    current_opt_ltp = float(chain_quotes["ltp"])

            self.active_position["current_ltp"] = current_opt_ltp
            pts_unrealized = self.active_position["entry_price"] - current_opt_ltp
            pos_pnl = round(pts_unrealized * self.active_position["qty"], 2)
            self.active_position["pnl"] = pos_pnl
            self.unrealized_pnl = pos_pnl
            self.total_pnl = round(self.realized_pnl + self.unrealized_pnl, 2)

            # Check Micro Defense: Stop Loss Breach
            if current_opt_ltp >= self.active_position["sl_price"]:
                await self._close_active_position(current_opt_ltp, "SL_HIT")
                return

        # 5. Autonomous Signal Execution (when Auto Mode is ON)
        if not self.is_active:
            return

        # Opening Phase Buffer (09:15 - 09:21 AM)
        if now_time < self.opening_eval_time:
            self.state = "WAITING_FOR_0921"
            self.last_status_message = "Waiting for initial 6-minute opening buffer (09:15 - 09:21 AM)."
            return

        # 02:15 PM Hard Reversal Filter Check
        if now_time >= self.reentry_cutoff_time:
            if not self.active_position and self.state != "CIRCUIT_BREAKER_LOCKED":
                self.state = "CASH_WAITING_REVERSAL"
                self.last_status_message = "2:15 PM Re-entry cutoff reached. No fresh entries permitted for rest of session."
                return

        # Signal Evaluation and Trigger
        if self.current_supertrend:
            trend = self.current_supertrend["trend"]
            target_opt_type = "CE" if trend == -1 else "PE"

            # Case A: Not in trade & Sitting in cash waiting for opposite reversal
            if not self.active_position:
                if self.last_closed_trade_signal != target_opt_type:
                    opt_type, strike, reason = self.select_itm_option(spot, trend)
                    await self._execute_short_entry(opt_type, strike, reason)

            # Case B: In active trade, check for Signal Reversal
            elif self.active_position:
                active_opt_type = self.active_position["opt_type"]
                # If Supertrend flipped to opposite side
                if active_opt_type != target_opt_type:
                    # Buy back running trade
                    await self._close_active_position(self.active_position["current_ltp"], "SIGNAL_REVERSAL")
                    # If before 2:15 PM and not circuit breaker, enter reverse trade immediately
                    if now_time < self.reentry_cutoff_time and not self.circuit_breaker_hit:
                        opt_type, strike, reason = self.select_itm_option(spot, trend)
                        await self._execute_short_entry(opt_type, strike, f"Supertrend Reversal -> {reason}")

    def _process_tick_into_3m_candle(self, spot: float, now_dt: datetime):
        """Resamples spot price ticks into authentic 3-minute candles."""
        minute = now_dt.minute
        bucket_start_min = (minute // 3) * 3
        bucket_end_min = bucket_start_min + 3
        time_label = f"{now_dt.hour:02d}:{bucket_end_min:02d}:00"
        time_range = f"{now_dt.hour:02d}:{bucket_start_min:02d} - {now_dt.hour:02d}:{bucket_end_min:02d}"

        if not self.forming_candle:
            self.forming_candle = {
                "time": time_range,
                "time_label": time_label,
                "open": spot,
                "high": spot,
                "low": spot,
                "close": spot,
                "volume": 1
            }
        elif self.forming_candle["time_label"] == time_label:
            self.forming_candle["high"] = max(self.forming_candle["high"], spot)
            self.forming_candle["low"] = min(self.forming_candle["low"], spot)
            self.forming_candle["close"] = spot
            self.forming_candle["volume"] += 1
        else:
            # 3m candle completed! Push to candles_3m
            completed_bar = dict(self.forming_candle)
            self.candles_3m.append(completed_bar)
            if len(self.candles_3m) > 150:
                self.candles_3m.pop(0)
            self._recalculate_supertrend()

            # Start new forming candle
            self.forming_candle = {
                "time": time_range,
                "time_label": time_label,
                "open": spot,
                "high": spot,
                "low": spot,
                "close": spot,
                "volume": 1
            }

    # =========================================================================
    # SIMULATION & INTERACTIVE TESTING METHODS
    # =========================================================================
    async def trigger_simulation_action(self, action: str, **kwargs) -> Dict[str, Any]:
        """
        Executes interactive simulation events to test the full strategy lifecycle:
        - "advance_candle": adds a 3m candle with custom spot / trend
        - "trigger_bullish_flip": forces Supertrend to flip GREEN
        - "trigger_bearish_flip": forces Supertrend to flip RED
        - "trigger_sl_hit": simulates +50% premium spike to test Micro Defense
        - "trigger_circuit_breaker": simulates -₹7,500 hit to test Macro Defense
        - "trigger_215_cutoff": tests 2:15 PM reversal freeze
        - "trigger_eod_squareoff": tests 3:25 PM mandatory exit
        - "reset_day": clears all trades and restores morning baseline
        """
        self.is_simulation = True
        inst = self.instrument
        step = 50 if inst == "NIFTY" else 100

        if action == "advance_candle":
            delta_spot = float(kwargs.get("delta_spot", step * 0.5))
            new_spot = round(self.current_spot + delta_spot, 2)
            self.current_spot = new_spot

            h = round(new_spot + (step * 0.3), 2)
            l = round(new_spot - (step * 0.3), 2)
            bar = {
                "time": f"Sim {len(self.candles_3m) + 1}",
                "time_label": datetime.now(IST).strftime("%H:%M:%S"),
                "open": self.candles_3m[-1]["close"] if self.candles_3m else new_spot,
                "high": max(h, new_spot),
                "low": min(l, new_spot),
                "close": new_spot,
                "volume": 15000
            }
            self.candles_3m.append(bar)
            self._recalculate_supertrend()
            self.last_status_message = f"Advanced simulated 3m candle. Spot: ₹{new_spot:.2f} | Supertrend: {self.current_supertrend['label']}"

        elif action == "trigger_bullish_flip":
            jump = step * 1.8
            new_spot = round(self.current_spot + jump, 2)
            self.current_spot = new_spot
            bar = {
                "time": f"Sim {len(self.candles_3m) + 1} (Bull)",
                "time_label": datetime.now(IST).strftime("%H:%M:%S"),
                "open": self.candles_3m[-1]["close"] if self.candles_3m else new_spot,
                "high": new_spot + step,
                "low": new_spot - (step * 0.2),
                "close": new_spot,
                "volume": 25000
            }
            self.candles_3m.append(bar)
            self._recalculate_supertrend()
            # Force trend = 1
            if self.candles_3m:
                self.candles_3m[-1]["trend"] = 1
                self.candles_3m[-1]["st_color"] = "GREEN"
                self.candles_3m[-1]["st_value"] = round(new_spot - (step * 1.2), 2)
                self.current_supertrend["trend"] = 1
                self.current_supertrend["color"] = "GREEN"
                self.current_supertrend["label"] = "BULLISH (GREEN)"
                self.current_supertrend["value"] = self.candles_3m[-1]["st_value"]

            # If active position is CE, close it and open PE
            if self.active_position and self.active_position["opt_type"] == "CE":
                await self._close_active_position(self.active_position["current_ltp"], "SIGNAL_REVERSAL")
            
            if not self.active_position and not self.circuit_breaker_hit:
                opt_type, strike, reason = self.select_itm_option(self.current_spot, 1)
                await self._execute_short_entry(opt_type, strike, f"Simulated Bullish Flip -> {reason}")

            self.last_status_message = f"Bullish Supertrend Flip Triggered! Spot: ₹{new_spot:.2f} | Active Position: ITM 1 PE Short."

        elif action == "trigger_bearish_flip":
            drop = step * 1.8
            new_spot = round(self.current_spot - drop, 2)
            self.current_spot = new_spot
            bar = {
                "time": f"Sim {len(self.candles_3m) + 1} (Bear)",
                "time_label": datetime.now(IST).strftime("%H:%M:%S"),
                "open": self.candles_3m[-1]["close"] if self.candles_3m else new_spot,
                "high": new_spot + (step * 0.2),
                "low": new_spot - step,
                "close": new_spot,
                "volume": 25000
            }
            self.candles_3m.append(bar)
            self._recalculate_supertrend()
            # Force trend = -1
            if self.candles_3m:
                self.candles_3m[-1]["trend"] = -1
                self.candles_3m[-1]["st_color"] = "RED"
                self.candles_3m[-1]["st_value"] = round(new_spot + (step * 1.2), 2)
                self.current_supertrend["trend"] = -1
                self.current_supertrend["color"] = "RED"
                self.current_supertrend["label"] = "BEARISH (RED)"
                self.current_supertrend["value"] = self.candles_3m[-1]["st_value"]

            # If active position is PE, close it and open CE
            if self.active_position and self.active_position["opt_type"] == "PE":
                await self._close_active_position(self.active_position["current_ltp"], "SIGNAL_REVERSAL")

            if not self.active_position and not self.circuit_breaker_hit:
                opt_type, strike, reason = self.select_itm_option(self.current_spot, -1)
                await self._execute_short_entry(opt_type, strike, f"Simulated Bearish Flip -> {reason}")

            self.last_status_message = f"Bearish Supertrend Flip Triggered! Spot: ₹{new_spot:.2f} | Active Position: ITM 1 CE Short."

        elif action == "trigger_sl_hit":
            if self.active_position:
                spike_price = self.active_position["sl_price"] + 2.0
                await self._close_active_position(spike_price, "SL_HIT")
            else:
                self.last_status_message = "No active trade to trigger Stop-Loss on."

        elif action == "trigger_circuit_breaker":
            max_daily_loss = -(self.circuit_breaker_loss_per_lot * self.lots)
            if self.active_position:
                qty = self.active_position["qty"]
                loss_pts = abs(max_daily_loss) / max(1, qty)
                breach_price = round(self.active_position["entry_price"] + loss_pts + 5.0, 2)
                await self._close_active_position(breach_price, "CIRCUIT_BREAKER")
            else:
                self.realized_pnl = max_daily_loss - 100.0
                self.total_pnl = self.realized_pnl
                self.circuit_breaker_hit = True
                self.state = "CIRCUIT_BREAKER_LOCKED"
                self.is_active = False
                self.last_status_message = f"🚨 Macro Defense: Daily Circuit Breaker triggered (-₹{abs(self.total_pnl):,.2f}). Trading locked out."

        elif action == "trigger_215_cutoff":
            self.last_status_message = "🕒 02:15 PM Reversal Cutoff simulated. Reversal entries frozen."
            if not self.active_position:
                self.state = "CASH_WAITING_REVERSAL"

        elif action == "trigger_eod_squareoff":
            if self.active_position:
                await self._close_active_position(self.active_position["current_ltp"], "EOD_SQUAREOFF")
            self.state = "EOD_SQUARED_OFF"
            self.is_active = False
            self.last_status_message = "Mandatory 03:25 PM Terminal Square-off completed."

        elif action == "reset_day":
            self.active_position = None
            self.trade_history = []
            self.day_trades_count = 0
            self.realized_pnl = 0.0
            self.unrealized_pnl = 0.0
            self.total_pnl = 0.0
            self.circuit_breaker_hit = False
            self.state = "IDLE"
            self.is_active = False
            self.is_simulation = False
            self._init_baseline_candles()
            self.last_status_message = "Strategy session reset to clean morning baseline."

        self._save_persisted_state()
        return self.get_status()

    def update_config(self, config_data: Dict[str, Any]) -> Dict[str, Any]:
        """Updates user configuration for the strategy."""
        if "is_active" in config_data:
            self.is_active = bool(config_data["is_active"])
            if self.is_active:
                if self.circuit_breaker_hit:
                    self.circuit_breaker_hit = False
                if self.state in ["IDLE", "CIRCUIT_BREAKER_LOCKED", "EOD_SQUARED_OFF"]:
                    self.state = "ARMED" if self.current_supertrend else "WAITING_FOR_0921"
                self.last_status_message = "Supertrend Apex Shield ARMED in Auto Mode. Monitoring signals."
            else:
                if self.state in ["ARMED", "WAITING_FOR_0921"]:
                    self.state = "IDLE"
                self.last_status_message = "Auto Mode paused by user."

        if "is_simulation" in config_data:
            self.is_simulation = bool(config_data["is_simulation"])

        if "instrument" in config_data:
            inst = str(config_data["instrument"]).upper()
            if inst in ["NIFTY", "SENSEX"]:
                self.instrument = inst
                self.auto_schedule = False
                self._init_baseline_candles()

        if "auto_schedule" in config_data:
            self.auto_schedule = bool(config_data["auto_schedule"])
            if self.auto_schedule:
                self.instrument = self._get_scheduled_instrument()
                self._init_baseline_candles()

        if "lots" in config_data:
            self.lots = max(1, int(config_data["lots"]))

        if "sl_pct" in config_data:
            self.sl_pct = max(10.0, float(config_data["sl_pct"]))

        if "circuit_breaker_loss_per_lot" in config_data:
            self.circuit_breaker_loss_per_lot = max(1000.0, float(config_data["circuit_breaker_loss_per_lot"]))

        if "use_hedge" in config_data:
            self.use_hedge = bool(config_data["use_hedge"])

        if "hedge_distance" in config_data:
            self.hedge_distance = max(1, int(config_data["hedge_distance"]))

        if "is_paper" in config_data:
            self.is_paper = bool(config_data["is_paper"])

        self.config_updated_at = datetime.now(IST).isoformat()
        self._save_persisted_state()
        return self.get_status()

    def get_status(self) -> Dict[str, Any]:
        """Returns comprehensive real-time strategy status, telemetry, metrics, and logs."""
        sched = self._get_schedule_info()
        max_daily_loss = self.circuit_breaker_loss_per_lot * self.lots

        # Calculate current real-time metrics
        unrealized = self.active_position.get("pnl", 0.0) if self.active_position else 0.0
        tot_pnl = round(self.realized_pnl + unrealized, 2)

        return {
            "strategy_name": "SUPERTREND APEX SHIELD",
            "version": "2.0 (Production)",
            "is_active": self.is_active,
            "is_simulation": self.is_simulation,
            "is_paper": self.is_paper,
            "state": self.state,
            "last_status_message": self.last_status_message,
            "config_updated_at": self.config_updated_at,
            
            # Instruments & Allocation
            "instrument": self.instrument,
            "auto_schedule": self.auto_schedule,
            "schedule": sched,
            "lots": self.lots,
            "lot_size": sched["qty_per_lot"],
            "total_qty": sched["qty_per_lot"] * self.lots,
            "current_spot": self.current_spot,
            "base_margin": sched["total_margin_required"],
            
            # Dual-Layer Defense Telemetry
            "defense": {
                "micro_sl_pct": self.sl_pct,
                "nifty_max_sl_pts": self.nifty_max_sl_pts,
                "sensex_max_sl_pts": self.sensex_max_sl_pts,
                "circuit_breaker_loss_per_lot": self.circuit_breaker_loss_per_lot,
                "max_daily_loss_limit": max_daily_loss,
                "circuit_breaker_hit": self.circuit_breaker_hit,
                "reentry_cutoff_time": self.reentry_cutoff_time,
                "eod_exit_time": self.eod_exit_time,
                "use_hedge": self.use_hedge,
                "hedge_distance": self.hedge_distance
            },
            
            # Supertrend 10, 3 Indicator State
            "supertrend": self.current_supertrend,
            "candles_3m": self.candles_3m[-15:], # Last 15 candles for quick rendering
            
            # Active Position & Trade Lifecycle
            "active_position": self.active_position,
            "day_trades_count": self.day_trades_count,
            "pnl": {
                "realized_pnl": self.realized_pnl,
                "unrealized_pnl": unrealized,
                "total_pnl": tot_pnl,
                "roi_pct": round((tot_pnl / max(1, sched['total_margin_required'])) * 100, 2),
                "pts_captured": sum([t.get("pts_captured", 0) for t in self.trade_history])
            },
            
            # Audited Benchmark Stats from Section 5 & 6
            "benchmarks": {
                "calmar_ratio": 7.85,
                "max_drawdown": -24990 * self.lots,
                "net_profit_1y": 196208 * self.lots,
                "net_roi_margin": 245.3,
                "safe_capital": 104991 * self.lots,
                "avg_monthly_net": 16351 * self.lots
            },
            
            # History
            "trade_history": self.trade_history
        }

supertrend_apex_engine = SupertrendApexShieldEngine()
