import asyncio
import json
import time
from datetime import datetime, timezone, timedelta
from typing import Dict, List, Optional, Any
from pathlib import Path

from config import settings, BASE_DIR
from models import OrderRequest
from instrument_master import instrument_master
from execution_engine import execution_engine
from option_chain_engine import option_chain_engine
from telegram_notifier import telegram_notifier

IST = timezone(timedelta(hours=5, minutes=30))

class RangeFlowEngine:
    """
    OptFlow — RANGEFLOW Strategy Engine
    - Underlying: SENSEX only
    - Timeframe: Strictly 15-Minute Candles (Last 4 Closed Candles)
    - Filter: Range Gap (High - Low) >= 50 points
    - Bullish Breakout (Spot > Range High): SELL ATM PE + BUY OTM PE (15 strikes OTM)
    - Bearish Breakdown (Spot < Range Low): SELL ATM CE + BUY OTM CE (15 strikes OTM)
    - Exit Mechanics:
        * Opposite Boundary breach: Square off active position (NO FLIP).
        * Mid SL (optional toggle): Square off when Spot touches Midpoint (NO FLIP).
        * EOD Cutoff: 15:15 IST mandatory square off.
    - Integrated Interactive Simulation Mode for offline testing.
    """
    def __init__(self):
        self.instrument = "SENSEX"
        self.strike_step = 100
        self.lot_size = settings.LOT_SIZES.get("SENSEX", 20)
        self.timeframe_minutes = 15
        self.bar_history_count = 4

        # Strategy Timing Rules
        self.trading_start_time = "10:15"    # Requires 4 completed 15m candles from 09:15
        self.trading_cutoff_time = "14:45"   # Stop looking for new candles & block new entries after 2:45 PM
        self.eod_exit_time = "15:15"         # Mandatory EOD square-off

        # Strategy Configuration
        self.is_active: bool = False
        self.is_simulation: bool = False
        self.lots: int = 1
        self.use_hedge: bool = True
        self.hedge_distance: int = 15  # 15 strikes = 1500 pts OTM
        self.use_mid_sl: bool = False
        self.is_paper: bool = False

        # Premium-Based Risk Rules
        self.use_sl: bool = True
        self.sl_pct: float = 40.0              # Exit when premium rises by X%
        self.use_target: bool = True
        self.target_pct: float = 50.0          # Exit when premium decays by X%
        self.use_trail_sl: bool = True
        self.trail_to_cost_pct: float = 25.0   # When premium decays by X%, move SL to Cost-to-Cost
        self.simulated_option_ltp: Optional[float] = None

        # Live / Simulated Channel Metrics
        self.closed_candles: List[Dict[str, Any]] = []
        self.forming_candle: Optional[Dict[str, Any]] = None
        self.range_high: float = 0.0
        self.range_low: float = 0.0
        self.range_mid: float = 0.0
        self.range_gap: float = 0.0
        self.gap_valid: bool = False

        # Spot & State
        self.current_spot: float = 84000.0
        self.simulated_spot: Optional[float] = None
        # State: IDLE, WAITING_FOR_INITIAL_CANDLES, ARMED, IN_BULLISH_TRADE, IN_BEARISH_TRADE, CHOPPY_WAITING, ENTRY_WINDOW_CLOSED, EOD_SQUARED_OFF
        self.state: str = "IDLE"
        self.last_status_message: str = "Engine initialized. Monitoring candles from 09:15 AM."

        # Active Trade Legs
        self.active_trade: Optional[Dict[str, Any]] = None
        self.trade_history: List[Dict[str, Any]] = []

        # Local persistence
        self.state_file = BASE_DIR / "data" / "rangeflow_state.json"
        self.config_updated_at: str = datetime.now(IST).isoformat()
        self._init_baseline_candles()
        self._load_persisted_state()

    def sync_with_fyers(self, fyers_wrapper) -> bool:
        """
        Synchronizes authentic 15m SENSEX candles from FYERS API for today's session.
        - Starts looking at 09:15 AM (Candle 1: 09:15 - 09:30).
        - Requires 4 completed candles before 10:15 AM trading window opening.
        - Strictly stops looking for new candles after 14:45 PM (2:45 PM cutoff).
        - Any candles after 14:45 (e.g. 14:45-15:00, 15:00-15:15) are ignored.
        """
        if not fyers_wrapper or not fyers_wrapper.is_connected or not fyers_wrapper.fyers:
            return False

        try:
            today_str = datetime.now(IST).strftime("%Y-%m-%d")
            res = fyers_wrapper.fyers.history(data={
                "symbol": "BSE:SENSEX-INDEX",
                "resolution": "15",
                "date_format": "1",
                "range_from": today_str,
                "range_to": today_str,
                "cont_flag": "1"
            })
            if res.get("s") != "ok" or not res.get("candles"):
                return False

            raw_candles = res.get("candles", [])
            parsed = []

            # Filter: only candles starting from 09:15 and starting <= 14:30 (which ends at 14:45)
            # Candles starting at 14:45 or later are excluded per requirement:
            # "you will stop looking for new candles after 2.45 PM"
            for c in raw_candles:
                dt = datetime.fromtimestamp(c[0], IST)
                time_str = dt.strftime("%H:%M")
                if "09:15" <= time_str <= "14:30":
                    end_dt = dt + timedelta(minutes=15)
                    end_str = end_dt.strftime("%H:%M")
                    o = round(float(c[1]), 2)
                    h = round(float(c[2]), 2)
                    l = round(float(c[3]), 2)
                    cl = round(float(c[4]), 2)
                    vol = int(c[5])
                    spread = round(h - l, 2)
                    change = round(cl - o, 2)
                    change_pct = round((change / o) * 100, 2) if o else 0.0

                    parsed.append({
                        "candle_num": len(parsed) + 1,
                        "time": f"{time_str} - {end_str}",
                        "start_time": time_str,
                        "end_time": end_str,
                        "open": o,
                        "high": h,
                        "low": l,
                        "close": cl,
                        "spread": spread,
                        "change": change,
                        "change_pct": change_pct,
                        "volume": vol,
                        "direction": "BULLISH" if cl >= o else "BEARISH"
                    })

            if parsed:
                self.closed_candles = parsed
                self._recalculate_range()
                return True
        except Exception as e:
            print(f"[RangeFlowEngine] Error syncing candles from FYERS: {e}")
            return False

    def is_within_entry_window(self) -> tuple[bool, str]:
        """
        Validates if current time is inside allowable new entry window:
        - Must be >= 10:15 AM (after 4 candles 09:15-10:15 completed)
        - Must be <= 14:45 PM (no new entries after 2:45 PM)
        """
        now_time = datetime.now(IST).time()
        start_t = datetime.strptime(self.trading_start_time, "%H:%M").time()
        cutoff_t = datetime.strptime(self.trading_cutoff_time, "%H:%M").time()

        if now_time < start_t:
            return False, f"Entry blocked: Market in initial 4-candle formation phase (09:15 - 10:15 AM). Trading unlocks at 10:15 AM."
        if now_time >= cutoff_t:
            return False, f"Entry blocked: 2:45 PM cutoff reached. New entries strictly blocked after 14:45 IST."
        return True, "Trading window active (10:15 AM - 02:45 PM IST)."

    def _init_baseline_candles(self):
        """Initializes 4 realistic 15m closed baseline candles starting from 09:15 AM."""
        base_spot = 84000.0
        try:
            cur = option_chain_engine.spot_prices.get("SENSEX")
            if cur and cur > 1000:
                base_spot = round(cur / 100) * 100
        except Exception:
            pass

        # 4 initial candles representing 09:15-09:30, 09:30-09:45, 09:45-10:00, 10:00-10:15
        intervals = [
            ("09:15", "09:30", base_spot - 40, base_spot + 60, base_spot - 70, base_spot + 20, 2600000),
            ("09:30", "09:45", base_spot + 20, base_spot + 90, base_spot - 10, base_spot + 50, 2550000),
            ("09:45", "10:00", base_spot + 50, base_spot + 110, base_spot - 30, base_spot - 20, 610000),
            ("10:00", "10:15", base_spot - 20, base_spot + 80, base_spot - 80, base_spot + 10, 2780000)
        ]
        self.closed_candles = []
        for idx, (st, et, o, h, l, cl, vol) in enumerate(intervals):
            o = round(o, 2)
            h = round(h, 2)
            l = round(l, 2)
            cl = round(cl, 2)
            spread = round(h - l, 2)
            change = round(cl - o, 2)
            change_pct = round((change / o) * 100, 2) if o else 0.0

            self.closed_candles.append({
                "candle_num": idx + 1,
                "time": f"{st} - {et}",
                "start_time": st,
                "end_time": et,
                "open": o,
                "high": h,
                "low": l,
                "close": cl,
                "spread": spread,
                "change": change,
                "change_pct": change_pct,
                "volume": vol,
                "direction": "BULLISH" if cl >= o else "BEARISH"
            })
        self._recalculate_range()

    def _recalculate_range(self):
        """Calculates Range High, Range Low, Midpoint, and Gap from the last 4 closed bars."""
        if len(self.closed_candles) < self.bar_history_count:
            self.gap_valid = False
            if self.state in ["IDLE", "ARMED"]:
                self.state = "WAITING_FOR_INITIAL_CANDLES" if self.is_active else "IDLE"
                self.last_status_message = f"Gathering 4 candles from 09:15 AM ({len(self.closed_candles)}/{self.bar_history_count} closed). Trading opens at 10:15 AM."
            return

        last_bars = self.closed_candles[-self.bar_history_count:]
        self.range_high = round(max(b["high"] for b in last_bars), 2)
        self.range_low = round(min(b["low"] for b in last_bars), 2)
        self.range_mid = round((self.range_high + self.range_low) / 2, 2)
        self.range_gap = round(self.range_high - self.range_low, 2)
        self.gap_valid = self.range_gap >= 50.0

        if not self.is_simulation:
            now_time = datetime.now(IST).time()
            start_t = datetime.strptime(self.trading_start_time, "%H:%M").time()
            cutoff_t = datetime.strptime(self.trading_cutoff_time, "%H:%M").time()

            if now_time < start_t:
                self.state = "WAITING_FOR_INITIAL_CANDLES" if self.is_active else "IDLE"
                self.last_status_message = f"Initial 4-candle period (09:15 - 10:15 AM). Trading armed at 10:15 AM."
                return
            elif now_time >= cutoff_t:
                if self.state in ["ARMED", "IDLE", "CHOPPY_WAITING"]:
                    self.state = "ENTRY_WINDOW_CLOSED" if self.is_active else "IDLE"
                    self.last_status_message = "2:45 PM cutoff reached. New entries blocked. Candle collection stopped."
                    return

        if not self.gap_valid and self.state in ["IDLE", "ARMED"]:
            self.state = "CHOPPY_WAITING"
            self.last_status_message = f"Gap {self.range_gap:.1f} pts < 50 pts threshold. Trading paused to avoid chop."
        elif self.gap_valid and self.state in ["CHOPPY_WAITING", "WAITING_FOR_INITIAL_CANDLES"]:
            self.state = "ARMED" if self.is_active else "IDLE"
            self.last_status_message = f"Channel qualified (Gap: {self.range_gap:.1f} pts >= 50). Monitoring SENSEX Spot for breakout."

    def _save_persisted_state(self):
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "is_active": self.is_active,
                "is_simulation": self.is_simulation,
                "lots": self.lots,
                "use_hedge": self.use_hedge,
                "hedge_distance": self.hedge_distance,
                "use_mid_sl": self.use_mid_sl,
                "use_sl": self.use_sl,
                "sl_pct": self.sl_pct,
                "use_target": self.use_target,
                "target_pct": self.target_pct,
                "use_trail_sl": self.use_trail_sl,
                "trail_to_cost_pct": self.trail_to_cost_pct,
                "state": self.state,
                "active_trade": self.active_trade,
                "updated_at": getattr(self, "config_updated_at", datetime.now(IST).isoformat())
            }
            with open(self.state_file, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2)
        except Exception as e:
            print(f"[RangeFlowEngine] Error saving state: {e}")

    def _load_persisted_state(self):
        try:
            if self.state_file.exists():
                with open(self.state_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    # STRICT SAFETY RULE: Automation is ALWAYS OFF by default on system start/load!
                    # User must manually arm the strategy when they are ready.
                    self.is_active = False
                    self.is_simulation = False
                    self.config_updated_at = data.get("updated_at", datetime.now(IST).isoformat())
                    self.lots = data.get("lots", 1)
                    self.use_hedge = data.get("use_hedge", True)
                    self.hedge_distance = data.get("hedge_distance", 15)
                    self.use_mid_sl = data.get("use_mid_sl", False)
                    self.use_sl = data.get("use_sl", True)
                    self.sl_pct = float(data.get("sl_pct", 40.0))
                    self.use_target = data.get("use_target", True)
                    self.target_pct = float(data.get("target_pct", 50.0))
                    self.use_trail_sl = data.get("use_trail_sl", True)
                    self.trail_to_cost_pct = float(data.get("trail_to_cost_pct", 25.0))
                    self.active_trade = data.get("active_trade", None)
                    if self.active_trade is not None:
                        self.state = data.get("state", "IDLE")
                    else:
                        self.state = "IDLE"
                    self.last_status_message = "RangeFlow initialized in STANDBY mode (Automation is OFF by default)."
                    print(f"[RangeFlowEngine] Restored state: {self.state}, Automation=OFF (User must manually arm)")
        except Exception as e:
            print(f"[RangeFlowEngine] Error loading state: {e}")

    def update_config(self, config_data: Dict[str, Any]):
        """Updates user configuration for RangeFlow strategy."""
        if "is_active" in config_data:
            self.is_active = bool(config_data["is_active"])
            if self.is_active:
                if self.state in ["IDLE", "CHOPPY_WAITING"]:
                    self.state = "ARMED" if self.gap_valid else "CHOPPY_WAITING"
                self.last_status_message = "Strategy activated. Monitoring SENSEX Spot."
            else:
                if self.state == "ARMED":
                    self.state = "IDLE"
                self.last_status_message = "Strategy paused by user."

        if "is_simulation" in config_data:
            self.is_simulation = bool(config_data["is_simulation"])
            if self.is_simulation:
                self.is_active = True
                if self.state in ["IDLE", "CHOPPY_WAITING", "ENTRY_WINDOW_CLOSED", "WAITING_FOR_INITIAL_CANDLES"]:
                    self.state = "ARMED"
                self.last_status_message = "Simulation Mode active. Channel armed for simulated triggers."
            else:
                self.simulated_spot = None
                self.simulated_option_ltp = None

        if "lots" in config_data:
            self.lots = max(1, int(config_data["lots"]))

        if "use_hedge" in config_data:
            self.use_hedge = bool(config_data["use_hedge"])

        if "hedge_distance" in config_data:
            self.hedge_distance = max(1, int(config_data["hedge_distance"]))

        if "use_mid_sl" in config_data:
            self.use_mid_sl = bool(config_data["use_mid_sl"])

        if "is_paper" in config_data:
            self.is_paper = bool(config_data["is_paper"])

        if "use_sl" in config_data:
            self.use_sl = bool(config_data["use_sl"])

        if "sl_pct" in config_data:
            self.sl_pct = max(1.0, float(config_data["sl_pct"]))

        if "use_target" in config_data:
            self.use_target = bool(config_data["use_target"])

        if "target_pct" in config_data:
            self.target_pct = max(1.0, float(config_data["target_pct"]))

        if "use_trail_sl" in config_data:
            self.use_trail_sl = bool(config_data["use_trail_sl"])

        if "trail_to_cost_pct" in config_data:
            self.trail_to_cost_pct = max(1.0, float(config_data["trail_to_cost_pct"]))

        # Also recalculate active trade target & sl if active trade exists and settings changed
        if self.active_trade and "main_leg" in self.active_trade:
            entry_p = self.active_trade["main_leg"].get("entry_price", 0.0)
            if entry_p > 0:
                self.active_trade["use_target"] = self.use_target
                self.active_trade["target_pct"] = self.target_pct
                self.active_trade["target_price"] = round(entry_p * (1.0 - (self.target_pct / 100.0)), 2) if self.use_target else None

                self.active_trade["use_sl"] = self.use_sl
                self.active_trade["sl_pct"] = self.sl_pct
                self.active_trade["initial_sl_price"] = round(entry_p * (1.0 + (self.sl_pct / 100.0)), 2) if self.use_sl else None
                # If not yet trailed to cost, update current SL price
                if not self.active_trade.get("is_trailed_to_cost", False):
                    self.active_trade["current_sl_price"] = self.active_trade["initial_sl_price"]

                self.active_trade["use_trail_sl"] = self.use_trail_sl
                self.active_trade["trail_to_cost_pct"] = self.trail_to_cost_pct
                self.active_trade["trail_trigger_price"] = round(entry_p * (1.0 - (self.trail_to_cost_pct / 100.0)), 2) if self.use_trail_sl else None

        self.config_updated_at = datetime.now(IST).isoformat()
        self._save_persisted_state()
        return self.get_status()

    def get_status(self) -> Dict[str, Any]:
        """Returns complete serializable snapshot of the strategy."""
        effective_spot = self.simulated_spot if (self.is_simulation and self.simulated_spot is not None) else self.current_spot

        # Calculate live PnL of active trade if any
        trade_summary = None
        if self.active_trade:
            trade_summary = dict(self.active_trade)
            # Estimate current PnL from latest option quotes
            main_sym = self.active_trade.get("main_leg", {}).get("symbol", "")
            hedge_sym = self.active_trade.get("hedge_leg", {}).get("symbol", "")
            
            main_ltp = self.active_trade["main_leg"].get("entry_price", 0.0)
            hedge_ltp = self.active_trade.get("hedge_leg", {}).get("entry_price", 0.0) if hedge_sym else 0.0

            # Pull latest LTP from option chain engine
            chain = option_chain_engine.chain_cache.get("SENSEX", {})
            for row in chain.values():
                if row.ce_symbol == main_sym: main_ltp = row.ce_ltp
                if row.pe_symbol == main_sym: main_ltp = row.pe_ltp
                if hedge_sym:
                    if row.ce_symbol == hedge_sym: hedge_ltp = row.ce_ltp
                    if row.pe_symbol == hedge_sym: hedge_ltp = row.pe_ltp

            # Update current LTP in summary
            if self.is_simulation and self.simulated_option_ltp is not None:
                main_ltp = self.simulated_option_ltp

            trade_summary["main_leg"]["current_ltp"] = main_ltp
            qty = self.active_trade["main_leg"].get("qty", self.lots * self.lot_size)
            # Short leg PnL = (Entry - Current) * Qty
            main_pnl = (self.active_trade["main_leg"]["entry_price"] - main_ltp) * qty
            hedge_pnl = 0.0
            if hedge_sym and "hedge_leg" in trade_summary:
                trade_summary["hedge_leg"]["current_ltp"] = hedge_ltp
                # Long leg PnL = (Current - Entry) * Qty
                hedge_pnl = (hedge_ltp - self.active_trade["hedge_leg"]["entry_price"]) * qty

            total_pnl = round(main_pnl + hedge_pnl, 2)
            trade_summary["unrealized_pnl"] = total_pnl
            trade_summary["main_pnl"] = round(main_pnl, 2)
            trade_summary["hedge_pnl"] = round(hedge_pnl, 2)

        now_time = datetime.now(IST).time()
        start_t = datetime.strptime(self.trading_start_time, "%H:%M").time()
        cutoff_t = datetime.strptime(self.trading_cutoff_time, "%H:%M").time()
        eod_t = datetime.strptime(self.eod_exit_time, "%H:%M").time()

        is_before_1015 = now_time < start_t
        is_after_1445 = now_time >= cutoff_t
        is_after_1515 = now_time >= eod_t
        entry_window_active = (not is_before_1015 and not is_after_1445) or self.is_simulation

        last_bars = self.closed_candles[-self.bar_history_count:] if len(self.closed_candles) >= self.bar_history_count else self.closed_candles
        enriched_last_bars = []
        for c in last_bars:
            cb = dict(c)
            cb["is_high_barrier"] = (cb["high"] == self.range_high)
            cb["is_low_barrier"] = (cb["low"] == self.range_low)
            cb["role"] = "Range High Barrier" if cb["is_high_barrier"] else ("Range Low Barrier" if cb["is_low_barrier"] else "Inside Channel")
            cb["dist_to_high"] = round(self.range_high - cb["close"], 2)
            cb["dist_to_low"] = round(cb["close"] - self.range_low, 2)
            enriched_last_bars.append(cb)

        window_status_text = (
            "Waiting for initial 4 candles (09:15 - 10:15 AM). Trading opens at 10:15 AM."
            if is_before_1015 and not self.is_simulation
            else (
                "2:45 PM cutoff reached. New entries blocked. Candle collection stopped."
                if is_after_1445 and not self.is_simulation
                else "Trading Window Active (10:15 AM – 02:45 PM IST)"
            )
        )

        return {
            "instrument": self.instrument,
            "timeframe": "15m",
            "bar_history_count": self.bar_history_count,
            "is_active": self.is_active,
            "is_simulation": self.is_simulation,
            "lots": self.lots,
            "lot_size": self.lot_size,
            "total_qty": self.lots * self.lot_size,
            "use_hedge": self.use_hedge,
            "hedge_distance": self.hedge_distance,
            "hedge_offset_points": self.hedge_distance * self.strike_step,
            "use_mid_sl": self.use_mid_sl,
            "use_sl": self.use_sl,
            "sl_pct": self.sl_pct,
            "use_target": self.use_target,
            "target_pct": self.target_pct,
            "use_trail_sl": self.use_trail_sl,
            "trail_to_cost_pct": self.trail_to_cost_pct,
            "is_paper": self.is_paper,
            "current_spot": effective_spot,
            "range_high": self.range_high,
            "range_low": self.range_low,
            "range_mid": self.range_mid,
            "range_gap": self.range_gap,
            "gap_valid": self.gap_valid,
            "state": self.state,
            "status_message": self.last_status_message,
            "trading_window": {
                "start": self.trading_start_time,
                "cutoff": self.trading_cutoff_time,
                "eod_exit": self.eod_exit_time,
                "is_active": entry_window_active,
                "is_before_1015": is_before_1015,
                "is_after_1445": is_after_1445,
                "is_after_1515": is_after_1515,
                "completed_candles_count": len(self.closed_candles),
                "min_candles_required": self.bar_history_count,
                "status_text": window_status_text
            },
            "closed_candles": enriched_last_bars,
            "all_candles_count": len(self.closed_candles),
            "active_trade": trade_summary,
            "config_updated_at": getattr(self, "config_updated_at", datetime.now(IST).isoformat()),
            "updated_at": getattr(self, "config_updated_at", datetime.now(IST).isoformat()),
            "tick_time": datetime.now(IST).strftime("%H:%M:%S")
        }

    async def on_spot_tick(self, spot: float, is_simulated: bool = False):
        """
        Receives real or simulated SENSEX Spot tick and runs evaluation.
        """
        if is_simulated:
            self.simulated_spot = spot
        else:
            self.current_spot = spot

        effective_spot = self.simulated_spot if (self.is_simulation and self.simulated_spot is not None) else self.current_spot

        # 1. Check EOD Cutoff (15:15 IST) - Live trading hours only
        if not self.is_simulation:
            now_ist = datetime.now(IST)
            if now_ist.hour > 15 or (now_ist.hour == 15 and now_ist.minute >= 15):
                if self.active_trade:
                    print(f"[RangeFlowEngine] ⏰ 15:15 IST EOD Cutoff reached! Squaring off active trade...")
                    await self.exit_active_position(reason="EOD_CUTOFF_15_15")
                    self.state = "EOD_SQUARED_OFF"
                    self.last_status_message = "Mandatory 15:15 IST EOD square-off completed."
                    return

        # 2. Check Timing Window (09:15-10:15 formation, 14:45 cutoff)
        if not self.is_simulation:
            in_window, window_reason = self.is_within_entry_window()
            if not in_window:
                # If in active trade, exits (SL/Boundary) are still permitted!
                if not self.active_trade:
                    now_time = datetime.now(IST).time()
                    start_t = datetime.strptime(self.trading_start_time, "%H:%M").time()
                    if now_time < start_t:
                        self.state = "WAITING_FOR_INITIAL_CANDLES" if self.is_active else "IDLE"
                        self.last_status_message = f"Collecting 4 candles (09:15 - 10:15 AM). {len(self.closed_candles)}/4 ready. Trading unlocks at 10:15 AM."
                    else:
                        self.state = "ENTRY_WINDOW_CLOSED" if self.is_active else "IDLE"
                        self.last_status_message = "2:45 PM cutoff reached. New entries blocked. Standing by."
                    return

        # 3. If strategy is NOT active and NOT in simulation, do not evaluate trades
        if not self.is_active and not self.is_simulation:
            return

        # 4. Check for Exits on Active Trade
        if self.active_trade:
            trade_type = self.active_trade.get("type") # "BULLISH" or "BEARISH"
            main_sym = self.active_trade.get("main_leg", {}).get("symbol", "")
            entry_price = self.active_trade.get("main_leg", {}).get("entry_price", 0.0)
            main_ltp = self.active_trade.get("main_leg", {}).get("current_ltp", entry_price)

            if self.is_simulation and self.simulated_option_ltp is not None:
                main_ltp = self.simulated_option_ltp
            else:
                chain = option_chain_engine.chain_cache.get("SENSEX", {})
                for row in chain.values():
                    if row.ce_symbol == main_sym: main_ltp = row.ce_ltp
                    if row.pe_symbol == main_sym: main_ltp = row.pe_ltp

            # Update current LTP on active trade
            self.active_trade["main_leg"]["current_ltp"] = main_ltp

            # 4a. Trailing SL Activation (Decays by trail_to_cost_pct% -> SL moved to Cost-to-Cost)
            if self.use_trail_sl and not self.active_trade.get("is_trailed_to_cost", False):
                trail_trigger = self.active_trade.get("trail_trigger_price")
                if trail_trigger is not None and main_ltp <= trail_trigger:
                    self.active_trade["is_trailed_to_cost"] = True
                    self.active_trade["current_sl_price"] = entry_price
                    self.last_status_message = f"🎯 Trailing SL Activated: Premium dropped to ₹{main_ltp:.2f} (<= ₹{trail_trigger:.2f}). Stop Loss moved to Cost-to-Cost (₹{entry_price:.2f})."
                    print(f"[RangeFlowEngine] {self.last_status_message}")
                    self._save_persisted_state()

            # 4b. Target Hit (% of premium decay)
            if self.use_target:
                tgt = self.active_trade.get("target_price")
                if tgt is not None and main_ltp <= tgt:
                    print(f"[RangeFlowEngine] 🎯 TARGET HIT! Short premium ({main_ltp:.2f}) <= Target ({tgt:.2f}).")
                    await self.exit_active_position(reason="TARGET_HIT")
                    self.state = "IDLE"
                    self.last_status_message = f"Target Hit @ ₹{main_ltp:.2f} (Target: ₹{tgt:.2f}). Entire position booked with profit."
                    return

            # 4c. Stop Loss Hit (% of premium rise, or Cost-to-Cost if trailed)
            if self.use_sl or self.active_trade.get("is_trailed_to_cost", False):
                cur_sl = self.active_trade.get("current_sl_price")
                if cur_sl is not None and main_ltp >= cur_sl:
                    is_c2c = self.active_trade.get("is_trailed_to_cost", False)
                    reason = "COST_TO_COST_SL_HIT" if is_c2c else "PREMIUM_SL_HIT"
                    label = f"Cost-to-Cost SL Hit @ ₹{main_ltp:.2f} (Cost: ₹{cur_sl:.2f})" if is_c2c else f"Premium SL Hit @ ₹{main_ltp:.2f} (SL: ₹{cur_sl:.2f})"
                    print(f"[RangeFlowEngine] 🛑 {label}!")
                    await self.exit_active_position(reason=reason)
                    self.state = "IDLE"
                    self.last_status_message = f"{label}. Position squared off including hedge."
                    return

            # Check Mid SL (Optional Toggle)
            if self.use_mid_sl:
                if trade_type == "BULLISH" and effective_spot <= self.range_mid:
                    print(f"[RangeFlowEngine] 🛑 MID SL Hit! Bullish Spot ({effective_spot}) dropped to Mid ({self.range_mid}).")
                    await self.exit_active_position(reason="MID_SL_HIT")
                    self.state = "IDLE"
                    self.last_status_message = f"Mid SL Hit @ {effective_spot:.2f} (Mid: {self.range_mid:.2f}). Position squared off (No Flip)."
                    return
                elif trade_type == "BEARISH" and effective_spot >= self.range_mid:
                    print(f"[RangeFlowEngine] 🛑 MID SL Hit! Bearish Spot ({effective_spot}) rose to Mid ({self.range_mid}).")
                    await self.exit_active_position(reason="MID_SL_HIT")
                    self.state = "IDLE"
                    self.last_status_message = f"Mid SL Hit @ {effective_spot:.2f} (Mid: {self.range_mid:.2f}). Position squared off (No Flip)."
                    return

            # Check Opposite Boundary Exit (No Flip rule)
            if trade_type == "BULLISH" and effective_spot < self.range_low:
                print(f"[RangeFlowEngine] ⚠️ Opposite Boundary Breach! Spot ({effective_spot}) fell below Range Low ({self.range_low}).")
                await self.exit_active_position(reason="OPPOSITE_RANGE_BREACH")
                self.state = "IDLE"
                self.last_status_message = f"Opposite Boundary Hit @ {effective_spot:.2f} (< {self.range_low:.2f}). Position closed (No Flip)."
                return
            elif trade_type == "BEARISH" and effective_spot > self.range_high:
                print(f"[RangeFlowEngine] ⚠️ Opposite Boundary Breach! Spot ({effective_spot}) rose above Range High ({self.range_high}).")
                await self.exit_active_position(reason="OPPOSITE_RANGE_BREACH")
                self.state = "IDLE"
                self.last_status_message = f"Opposite Boundary Hit @ {effective_spot:.2f} (> {self.range_high:.2f}). Position closed (No Flip)."
                return

            return  # Already in an active trade, don't enter new one

        # 5. Check for Entries (when in ARMED or IDLE state)
        if not self.gap_valid:
            self.state = "CHOPPY_WAITING"
            self.last_status_message = f"Gap {self.range_gap:.1f} pts < 50. Entry blocked."
            return

        # Bullish Breakout: Spot > Range High
        if effective_spot > self.range_high:
            print(f"[RangeFlowEngine] 🚀 BULLISH BREAKOUT! Spot {effective_spot:.2f} > Range High {self.range_high:.2f}")
            await self._execute_bullish_entry(effective_spot)

        # Bearish Breakdown: Spot < Range Low
        elif effective_spot < self.range_low:
            print(f"[RangeFlowEngine] 📉 BEARISH BREAKDOWN! Spot {effective_spot:.2f} < Range Low {self.range_low:.2f}")
            await self._execute_bearish_entry(effective_spot)

    def _select_atm_strike(self, spot: float) -> int:
        """Selects Lowest Straddle Price ATM (tie-break by Synthetic Future), falling back to spot ATM."""
        atm = option_chain_engine.get_atm_strike(self.instrument)
        if atm and atm > 0 and (not spot or abs(atm - spot) <= 10 * self.strike_step):
            return int(atm)
        return int(round(spot / self.strike_step) * self.strike_step)

    async def _execute_bullish_entry(self, spot: float):
        """
        Bullish Breakout:
        - SELL ATM PE
        - If Hedge ON: BUY OTM PE (ATM - 15 strikes * 100)
        """
        if not self.is_simulation:
            in_window, reason = self.is_within_entry_window()
            if not in_window:
                print(f"[RangeFlowEngine] Bullish entry blocked: {reason}")
                return

        atm_strike = self._select_atm_strike(spot)
        hedge_strike = atm_strike - (self.hedge_distance * self.strike_step)
        qty = self.lots * self.lot_size

        # Resolve symbols & LTPs from Option Chain
        pe_sym, pe_ltp = self._resolve_option("PE", atm_strike)
        hedge_sym, hedge_ltp = (self._resolve_option("PE", hedge_strike)) if self.use_hedge else ("", 0.0)

        self.last_status_message = f"Bullish Breakout @ {spot:.2f}! Selling {atm_strike} PE" + (f" + Buying {hedge_strike} PE Hedge" if self.use_hedge else "")

        # Fire Execution via ExecutionEngine
        req = OrderRequest(
            symbol=pe_sym,
            action="SELL",
            qty=qty,
            lots=self.lots,
            current_ltp=pe_ltp,
            instrument="SENSEX",
            is_paper=self.is_paper or self.is_simulation,
            use_hedge=self.use_hedge,
            hedge_distance=self.hedge_distance,
            strike=atm_strike,
            opt_type="PE",
            hedge_symbol=hedge_sym,
            hedge_ltp=hedge_ltp,
            tag="RANGEFLOW_BULLISH"
        )
        res = await execution_engine.execute_order(req)

        target_price = round(pe_ltp * (1.0 - (self.target_pct / 100.0)), 2) if self.use_target else None
        initial_sl_price = round(pe_ltp * (1.0 + (self.sl_pct / 100.0)), 2) if self.use_sl else None
        trail_trigger_price = round(pe_ltp * (1.0 - (self.trail_to_cost_pct / 100.0)), 2) if self.use_trail_sl else None

        self.state = "IN_BULLISH_TRADE"
        self.active_trade = {
            "type": "BULLISH",
            "entry_time": datetime.now(IST).strftime("%H:%M:%S"),
            "entry_spot": spot,
            "entry_price": pe_ltp,
            "use_target": self.use_target,
            "target_pct": self.target_pct,
            "target_price": target_price,
            "use_sl": self.use_sl,
            "sl_pct": self.sl_pct,
            "initial_sl_price": initial_sl_price,
            "current_sl_price": initial_sl_price,
            "use_trail_sl": self.use_trail_sl,
            "trail_to_cost_pct": self.trail_to_cost_pct,
            "trail_trigger_price": trail_trigger_price,
            "is_trailed_to_cost": False,
            "main_leg": {
                "symbol": pe_sym,
                "strike": atm_strike,
                "opt_type": "PE",
                "action": "SELL",
                "qty": qty,
                "entry_price": pe_ltp,
                "current_ltp": pe_ltp
            },
            "hedge_leg": {
                "symbol": hedge_sym,
                "strike": hedge_strike,
                "opt_type": "PE",
                "action": "BUY",
                "qty": qty,
                "entry_price": hedge_ltp,
                "current_ltp": hedge_ltp
            } if self.use_hedge else None,
            "use_mid_sl": self.use_mid_sl,
            "mid_sl_price": self.range_mid,
            "opposite_boundary": self.range_low
        }
        self._save_persisted_state()
        telegram_notifier.notify_trade_event("RANGEFLOW BULLISH ENTRY", {
            "Spot": f"{spot:.2f}",
            "Short Leg": f"{pe_sym} @ {pe_ltp}",
            "Hedge Leg": f"{hedge_sym} @ {hedge_ltp}" if self.use_hedge else "None",
            "Lots": self.lots,
            "Target Price": f"₹{target_price} (-{self.target_pct}%)" if target_price else "Off",
            "Initial SL": f"₹{initial_sl_price} (+{self.sl_pct}%)" if initial_sl_price else "Off",
            "Trail Trigger": f"₹{trail_trigger_price} (-{self.trail_to_cost_pct}%)" if trail_trigger_price else "Off"
        })

    async def _execute_bearish_entry(self, spot: float):
        """
        Bearish Breakdown:
        - SELL ATM CE
        - If Hedge ON: BUY OTM CE (ATM + 15 strikes * 100)
        """
        if not self.is_simulation:
            in_window, reason = self.is_within_entry_window()
            if not in_window:
                print(f"[RangeFlowEngine] Bearish entry blocked: {reason}")
                return

        atm_strike = self._select_atm_strike(spot)
        hedge_strike = atm_strike + (self.hedge_distance * self.strike_step)
        qty = self.lots * self.lot_size

        # Resolve symbols & LTPs from Option Chain
        ce_sym, ce_ltp = self._resolve_option("CE", atm_strike)
        hedge_sym, hedge_ltp = (self._resolve_option("CE", hedge_strike)) if self.use_hedge else ("", 0.0)

        self.last_status_message = f"Bearish Breakdown @ {spot:.2f}! Selling {atm_strike} CE" + (f" + Buying {hedge_strike} CE Hedge" if self.use_hedge else "")

        # Fire Execution via ExecutionEngine
        req = OrderRequest(
            symbol=ce_sym,
            action="SELL",
            qty=qty,
            lots=self.lots,
            current_ltp=ce_ltp,
            instrument="SENSEX",
            is_paper=self.is_paper or self.is_simulation,
            use_hedge=self.use_hedge,
            hedge_distance=self.hedge_distance,
            strike=atm_strike,
            opt_type="CE",
            hedge_symbol=hedge_sym,
            hedge_ltp=hedge_ltp,
            tag="RANGEFLOW_BEARISH"
        )
        res = await execution_engine.execute_order(req)

        target_price = round(ce_ltp * (1.0 - (self.target_pct / 100.0)), 2) if self.use_target else None
        initial_sl_price = round(ce_ltp * (1.0 + (self.sl_pct / 100.0)), 2) if self.use_sl else None
        trail_trigger_price = round(ce_ltp * (1.0 - (self.trail_to_cost_pct / 100.0)), 2) if self.use_trail_sl else None

        self.state = "IN_BEARISH_TRADE"
        self.active_trade = {
            "type": "BEARISH",
            "entry_time": datetime.now(IST).strftime("%H:%M:%S"),
            "entry_spot": spot,
            "entry_price": ce_ltp,
            "use_target": self.use_target,
            "target_pct": self.target_pct,
            "target_price": target_price,
            "use_sl": self.use_sl,
            "sl_pct": self.sl_pct,
            "initial_sl_price": initial_sl_price,
            "current_sl_price": initial_sl_price,
            "use_trail_sl": self.use_trail_sl,
            "trail_to_cost_pct": self.trail_to_cost_pct,
            "trail_trigger_price": trail_trigger_price,
            "is_trailed_to_cost": False,
            "main_leg": {
                "symbol": ce_sym,
                "strike": atm_strike,
                "opt_type": "CE",
                "action": "SELL",
                "qty": qty,
                "entry_price": ce_ltp,
                "current_ltp": ce_ltp
            },
            "hedge_leg": {
                "symbol": hedge_sym,
                "strike": hedge_strike,
                "opt_type": "CE",
                "action": "BUY",
                "qty": qty,
                "entry_price": hedge_ltp,
                "current_ltp": hedge_ltp
            } if self.use_hedge else None,
            "use_mid_sl": self.use_mid_sl,
            "mid_sl_price": self.range_mid,
            "opposite_boundary": self.range_high
        }
        self._save_persisted_state()
        telegram_notifier.notify_trade_event("RANGEFLOW BEARISH ENTRY", {
            "Spot": f"{spot:.2f}",
            "Short Leg": f"{ce_sym} @ {ce_ltp}",
            "Hedge Leg": f"{hedge_sym} @ {hedge_ltp}" if self.use_hedge else "None",
            "Lots": self.lots,
            "Target Price": f"₹{target_price} (-{self.target_pct}%)" if target_price else "Off",
            "Initial SL": f"₹{initial_sl_price} (+{self.sl_pct}%)" if initial_sl_price else "Off",
            "Trail Trigger": f"₹{trail_trigger_price} (-{self.trail_to_cost_pct}%)" if trail_trigger_price else "Off"
        })

    def _resolve_option(self, opt_type: str, strike: int) -> tuple[str, float]:
        """Resolves symbol and LTP for a given strike and option type."""
        chain = option_chain_engine.chain_cache.get("SENSEX", {})
        if strike in chain:
            row = chain[strike]
            if opt_type == "CE":
                return row.ce_symbol or f"BSE:SENSEX{strike}CE", max(0.5, row.ce_ltp)
            else:
                return row.pe_symbol or f"BSE:SENSEX{strike}PE", max(0.5, row.pe_ltp)

        # Fallback to catalog or synthesized symbol
        token, seg = instrument_master.resolve_token("", "SENSEX", strike=strike, opt_type=opt_type)
        key = f"SENSEX_{strike}_{opt_type}"
        cat = instrument_master.catalog.get(key, [])
        sym = cat[0]["tsym"] if cat else f"BSE:SENSEX{strike}{opt_type}"
        
        # Estimate reasonable baseline LTP based on distance from ATM
        cur_spot = self.current_spot or 84000.0
        diff = abs(strike - cur_spot)
        base_ltp = max(5.0, round(300.0 - (diff * 0.2), 2)) if opt_type == "CE" and strike > cur_spot else max(5.0, round(300.0 - (diff * 0.2), 2))
        return sym, base_ltp

    async def exit_active_position(self, reason: str = "MANUAL_EXIT") -> Dict[str, Any]:
        """
        Squares off both active short leg and hedge leg.
        Transitions back to IDLE without auto-reversing.
        """
        if not self.active_trade:
            return {"success": False, "message": "No active RangeFlow trade to exit."}

        main_leg = self.active_trade.get("main_leg")
        hedge_leg = self.active_trade.get("hedge_leg")
        is_paper_trade = self.is_paper or self.is_simulation

        print(f"[RangeFlowEngine] Exiting RangeFlow trade ({reason})...")

        # 1. Exit Main Short Leg (BUY to cover)
        if main_leg:
            exit_req = OrderRequest(
                symbol=main_leg["symbol"],
                action="BUY",
                qty=main_leg["qty"],
                lots=int(main_leg["qty"] / self.lot_size),
                current_ltp=main_leg.get("current_ltp", main_leg["entry_price"]),
                instrument="SENSEX",
                is_paper=is_paper_trade,
                tag=f"RANGEFLOW_EXIT_{reason}"
            )
            await execution_engine.execute_order(exit_req)

        # 2. Exit Hedge Long Leg (SELL to close)
        if hedge_leg and hedge_leg.get("symbol"):
            exit_hedge_req = OrderRequest(
                symbol=hedge_leg["symbol"],
                action="SELL",
                qty=hedge_leg["qty"],
                lots=int(hedge_leg["qty"] / self.lot_size),
                current_ltp=hedge_leg.get("current_ltp", hedge_leg["entry_price"]),
                instrument="SENSEX",
                is_paper=is_paper_trade,
                tag=f"RANGEFLOW_HEDGE_EXIT_{reason}"
            )
            await execution_engine.execute_order(exit_hedge_req)

        # Record trade in history
        completed_trade = dict(self.active_trade)
        completed_trade["exit_time"] = datetime.now(IST).strftime("%H:%M:%S")
        completed_trade["exit_reason"] = reason
        self.trade_history.insert(0, completed_trade)

        self.active_trade = None
        self.state = "IDLE"
        self.last_status_message = f"Position squared off ({reason}). Engine returned to IDLE (No Reversal Flip)."
        self._save_persisted_state()

        if reason == "TARGET_HIT":
            exit_ltp = float(main_leg.get("current_ltp", 0.0) or 0.0) if main_leg else 0.0
            exit_qty = int(main_leg.get("qty", 0) or 0) if main_leg else 0
            exit_sym = str(main_leg.get("symbol", "SENSEX RANGEFLOW")) if main_leg else "SENSEX RANGEFLOW"
            mode_tag = "📝 [PAPER] " if is_paper_trade else "⚡ [LIVE] "
            execution_engine.record_ui_order_event({
                "kind": "RANGEFLOW_TARGET",
                "is_paper": bool(is_paper_trade),
                "success": True,
                "action": "RANGEFLOW TARGET",
                "symbol": exit_sym,
                "qty": exit_qty,
                "lots": int(exit_qty / max(1, self.lot_size)),
                "price": round(exit_ltp, 2),
                "target": round(float(completed_trade.get("target_price") or 0.0), 2),
                "title": f"🎯 {mode_tag}RANGEFLOW TARGET HIT!",
                "message": f"{exit_sym} booked @ ₹{exit_ltp:.2f} (Target: ₹{float(completed_trade.get('target_price') or 0.0):.2f})",
            })

        telegram_notifier.notify_trade_event("RANGEFLOW TRADE EXITED", {
            "Reason": reason,
            "Main Leg": main_leg.get("symbol") if main_leg else "N/A",
            "Hedge Leg": hedge_leg.get("symbol") if hedge_leg else "N/A"
        })

        return {"success": True, "message": f"Successfully squared off RangeFlow position ({reason})."}

    async def square_off_and_stop(self) -> Dict[str, Any]:
        """
        Master Panic Control for RangeFlow:
        1. Immediately squares off any active RangeFlow positions (both short and hedge).
        2. Halts automation completely (sets is_active=False).
        3. Returns state to IDLE so NO new trades can trigger.
        """
        print("[RangeFlowEngine] 🛑 Master Command: Squaring off positions and STOPPING automation...")
        self.is_active = False
        self.is_simulation = False
        had_trade = self.active_trade is not None
        if had_trade:
            await self.exit_active_position(reason="MANUAL_SQUAREOFF_AND_STOP")

        self.state = "IDLE"
        msg = "Active positions squared off and RangeFlow automation STOPPED. No new trades will trigger." if had_trade else "RangeFlow automation STOPPED. No active positions were open."
        self.last_status_message = msg
        self._save_persisted_state()
        return {"success": True, "message": msg, "data": self.get_status()}

    async def trigger_simulation_action(self, action: str, custom_spot: Optional[float] = None) -> Dict[str, Any]:
        """
        Interactive Simulation Trigger:
        - 'bullish_breakout': spot = range_high + 35, enters Bullish trade
        - 'bearish_breakdown': spot = range_low - 35, enters Bearish trade
        - 'mid_sl': spot = range_mid, squares off active trade with MID_SL_HIT
        - 'reset': spot = range_mid, exits active positions and clears state
        - 'custom': sets spot to custom_spot and evaluates breakout/exit rules
        """
        # Simulation mode for testing (does NOT arm live automation)
        self.is_simulation = True

        if action == "bullish_breakout":
            self.simulated_option_ltp = None
            if self.active_trade:
                await self.exit_active_position(reason="SIMULATION_SWITCH")
            target_spot = round(self.range_high + 35.0, 2)
            self.simulated_spot = target_spot
            self.last_status_message = f"Simulating Bullish Breakout: Spot pushed to {target_spot:.2f} (> High: {self.range_high:.2f})"
            await self._execute_bullish_entry(target_spot)

        elif action == "bearish_breakdown":
            self.simulated_option_ltp = None
            if self.active_trade:
                await self.exit_active_position(reason="SIMULATION_SWITCH")
            target_spot = round(self.range_low - 35.0, 2)
            self.simulated_spot = target_spot
            self.last_status_message = f"Simulating Bearish Breakdown: Spot pushed to {target_spot:.2f} (< Low: {self.range_low:.2f})"
            await self._execute_bearish_entry(target_spot)

        elif action == "mid_sl":
            target_spot = round(self.range_mid, 2)
            self.simulated_spot = target_spot
            if self.active_trade:
                await self.exit_active_position(reason="MID_SL_HIT")
                self.last_status_message = f"Mid SL Simulated @ {target_spot:.2f} (= Midpoint). Position cleanly squared off (No Flip)."
            else:
                self.last_status_message = f"Spot moved to Midpoint (₹{target_spot:.2f}). No active trade was open to hit SL."

        elif action == "target_hit":
            if self.active_trade:
                target_p = self.active_trade.get("target_price") or round(self.active_trade["main_leg"]["entry_price"] * 0.5, 2)
                self.simulated_option_ltp = target_p
                self.active_trade["main_leg"]["current_ltp"] = target_p
                await self.exit_active_position(reason="TARGET_HIT")
                self.last_status_message = f"Simulated Target Hit @ ₹{target_p:.2f} (-{self.target_pct}% decay). Position squared off including hedge."
            else:
                self.last_status_message = "No active RangeFlow trade to trigger Target exit."

        elif action == "sl_hit":
            if self.active_trade:
                cur_sl = self.active_trade.get("current_sl_price") or round(self.active_trade["main_leg"]["entry_price"] * 1.4, 2)
                self.simulated_option_ltp = cur_sl
                self.active_trade["main_leg"]["current_ltp"] = cur_sl
                is_c2c = self.active_trade.get("is_trailed_to_cost", False)
                reason = "COST_TO_COST_SL_HIT" if is_c2c else "PREMIUM_SL_HIT"
                lbl = f"Cost-to-Cost SL Hit @ ₹{cur_sl:.2f}" if is_c2c else f"Premium SL Hit @ ₹{cur_sl:.2f} (+{self.sl_pct}%)"
                await self.exit_active_position(reason=reason)
                self.last_status_message = f"Simulated {lbl}. Position squared off including hedge."
            else:
                self.last_status_message = "No active RangeFlow trade to trigger Stop Loss exit."

        elif action == "trail_sl":
            if self.active_trade:
                entry_p = self.active_trade["main_leg"]["entry_price"]
                if not self.active_trade.get("is_trailed_to_cost", False):
                    trail_p = self.active_trade.get("trail_trigger_price") or round(entry_p * 0.75, 2)
                    self.simulated_option_ltp = trail_p
                    self.active_trade["main_leg"]["current_ltp"] = trail_p
                    self.active_trade["is_trailed_to_cost"] = True
                    self.active_trade["current_sl_price"] = entry_p
                    self.last_status_message = f"Simulated Trailing Trigger @ ₹{trail_p:.2f} (-{self.trail_to_cost_pct}%). SL moved to Cost-to-Cost ₹{entry_p:.2f} (Trade Risk-Free)!"
                else:
                    self.simulated_option_ltp = entry_p
                    self.active_trade["main_leg"]["current_ltp"] = entry_p
                    await self.exit_active_position(reason="COST_TO_COST_SL_HIT")
                    self.last_status_message = f"Simulated Cost-to-Cost Reversal @ ₹{entry_p:.2f}. Position squared off at cost including hedge."
            else:
                self.last_status_message = "No active RangeFlow trade to test Trailing SL."

        elif action == "reset":
            self.simulated_option_ltp = None
            if self.active_trade:
                await self.exit_active_position(reason="SIMULATION_RESET")
            target_spot = round(self.range_mid, 2)
            self.simulated_spot = target_spot
            self.state = "ARMED"
            self.last_status_message = f"Simulation reset. Position cleared, spot placed at Midpoint ₹{target_spot:.2f}."

        elif action == "custom" and custom_spot is not None:
            c_spot = round(float(custom_spot), 2)
            self.simulated_spot = c_spot

            # If in an active trade, check for SL or Opposite Boundary Breach
            if self.active_trade:
                trade_type = self.active_trade.get("type")
                if self.use_mid_sl:
                    if trade_type == "BULLISH" and c_spot <= self.range_mid:
                        await self.exit_active_position(reason="MID_SL_HIT")
                        self.last_status_message = f"Custom Spot ₹{c_spot:.2f} hit Mid SL (<= {self.range_mid:.2f}). Trade squared off."
                        self._save_persisted_state()
                        return self.get_status()
                    elif trade_type == "BEARISH" and c_spot >= self.range_mid:
                        await self.exit_active_position(reason="MID_SL_HIT")
                        self.last_status_message = f"Custom Spot ₹{c_spot:.2f} hit Mid SL (>= {self.range_mid:.2f}). Trade squared off."
                        self._save_persisted_state()
                        return self.get_status()

                if trade_type == "BULLISH" and c_spot < self.range_low:
                    await self.exit_active_position(reason="OPPOSITE_RANGE_BREACH")
                    self.last_status_message = f"Custom Spot ₹{c_spot:.2f} breached Opposite Boundary (< Low {self.range_low:.2f}). Trade closed."
                    self._save_persisted_state()
                    return self.get_status()
                elif trade_type == "BEARISH" and c_spot > self.range_high:
                    await self.exit_active_position(reason="OPPOSITE_RANGE_BREACH")
                    self.last_status_message = f"Custom Spot ₹{c_spot:.2f} breached Opposite Boundary (> High {self.range_high:.2f}). Trade closed."
                    self._save_persisted_state()
                    return self.get_status()

            # If no active trade, check for breakout entry
            if not self.active_trade:
                if c_spot > self.range_high:
                    self.last_status_message = f"Custom Spot ₹{c_spot:.2f} > High {self.range_high:.2f}: Bullish Breakout Triggered!"
                    await self._execute_bullish_entry(c_spot)
                elif c_spot < self.range_low:
                    self.last_status_message = f"Custom Spot ₹{c_spot:.2f} < Low {self.range_low:.2f}: Bearish Breakdown Triggered!"
                    await self._execute_bearish_entry(c_spot)
                else:
                    self.last_status_message = f"Custom Spot set to ₹{c_spot:.2f} (Inside Channel: Low {self.range_low:.2f} < Spot < High {self.range_high:.2f}). Monitoring."

        self._save_persisted_state()
        return self.get_status()

rangeflow_engine = RangeFlowEngine()
