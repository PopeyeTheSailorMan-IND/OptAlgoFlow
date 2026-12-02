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

class NiftyMartingaleLadderEngine:
    """
    NIFTY OPTIONS STRANGLE MARTINGALE LADDER (STEP 15 · DEPTH 4)
    Intraday Option Selling Strategy Engine
    Prop Firm Audited Edition
    
    Key Pillars:
    1. Dual Independence: CE and PE legs operate as 100% decoupled state machines.
    2. Bounded Martingale: Sizing schedule [1, 1, 2, 4] lots per tranche capped rigidly at Depth 4 (8 lots max).
    3. Strict Stop Loss: If a leg reaches Level 4 and moves another 15 pts against the position (P_0 + 60),
       a HARD STOP-LOSS triggers immediately (-Rs. 14,625 per tranche @ 65 qty). Leg stays halted for the day.
    4. Continuous Re-Entry: When a leg exits in PROFIT, it resets to Level 1 and immediately sells 1 lot
       on the SAME strike at current market price if time < 15:10 IST.
    5. No-Trade Thursday Rule: Strictly skips Thursdays to avoid 5-DTE slow-decay trend drag.
    6. Timing: 09:20:00 Entry | 15:10:00 Re-entry cutoff | 15:15:00 EOD Mandatory Square-Off.
    7. Auto-Hedge: +/- 15 strikes from ATM for RMS margin relief.
    """
    def __init__(self):
        self.instrument: str = "NIFTY"
        self.tranches: int = 1
        self.lot_size: int = 65
        self.is_active: bool = False
        self.is_simulation: bool = False
        self.is_paper: bool = False
        
        # Strategy Parameters
        self.step_pts: float = 15.0
        self.depth_cap: int = 4
        self.sl_pts: float = 60.0
        self.target_reversion_pts: float = 15.0
        self.use_hedge: bool = True
        self.hedge_distance: int = 15  # +/- 15 strikes (750 pts)
        self.skip_thursday: bool = True
        
        # Schedule Base [1, 1, 2, 4] lots
        self.base_schedule = [1, 1, 2, 4]
        
        # Timing Milestones
        self.entry_time = "09:20:00"
        self.reentry_cutoff_time = "15:10:00"
        self.eod_exit_time = "15:15:00"
        
        # Operational State
        # States: IDLE, WAITING_FOR_0920, ACTIVE, THURSDAY_SKIPPED, EOD_SQUARED_OFF
        self.state: str = "IDLE"
        self.last_status_message: str = "NIFTY Martingale Ladder initialized in Standby mode."
        
        # Day Setup & Strike Locking
        self.locked_atm_strike: Optional[int] = None
        self.entry_spot: Optional[float] = None
        self.current_spot: float = 24000.0
        
        # CE & PE Leg States (Independent State Machines)
        self.ce_leg: Dict[str, Any] = self._create_empty_leg("CE")
        self.pe_leg: Dict[str, Any] = self._create_empty_leg("PE")
        
        # Dedicated Pre-Funded Peak Hedges (1-time single buy of 8 lots * tranches = 520 qty/tranche)
        self.ce_hedge: Dict[str, Any] = self._create_empty_hedge("CE")
        self.pe_hedge: Dict[str, Any] = self._create_empty_hedge("PE")
        
        # Audit & Trade Ledger
        self.trade_history: List[Dict[str, Any]] = []
        self.completed_cycles: int = 0
        self.stop_losses_hit: int = 0
        self.realized_pnl: float = 0.0
        self.unrealized_pnl: float = 0.0
        self.total_pnl: float = 0.0
        self.day_peak_pnl: float = 0.0
        self.day_max_drawdown: float = 0.0
        
        # Persistence
        self.state_file = BASE_DIR / "data" / "nifty_martingale_state.json"
        self.config_updated_at: str = datetime.now(IST).isoformat()
        
        self._load_persisted_state()

    def _create_empty_leg(self, side: str) -> Dict[str, Any]:
        """Creates an initialized empty leg tracker."""
        return {
            "side": side,
            "state": "IDLE",            # IDLE, IN_TRADE, STOPPED_OUT, COMPLETED_PROFIT
            "strike": None,
            "symbol": "",
            "token": 0,
            "hedge_strike": None,
            "hedge_symbol": "",
            "hedge_token": 0,
            "current_level": 0,         # 1, 2, 3, 4
            "current_ltp": 0.0,
            "hedge_ltp": 0.0,
            "p0": 0.0,                  # Level 1 entry price for this cycle
            "weighted_avg_price": 0.0,
            "total_lots": 0,
            "total_qty": 0,
            "dynamic_target_price": 0.0,
            "sl_price": 0.0,
            "next_trigger_price": 0.0,
            "accumulated_levels": [],    # List of filled levels
            "pnl": 0.0,
            "hedge_pnl": 0.0,
            "total_leg_pnl": 0.0,
            "cycle_count": 0,
            "last_exit_reason": None,
            "last_exit_time": None
        }

    def _create_empty_hedge(self, side: str) -> Dict[str, Any]:
        """Creates an initialized empty peak hedge tracker."""
        return {
            "side": side,
            "symbol": "",
            "strike": None,
            "token": 0,
            "lots": 0,
            "qty": 0,
            "entry_price": 0.0,
            "current_ltp": 0.0,
            "is_open": False,
            "pnl": 0.0,
            "realized_pnl": 0.0
        }

    def _get_lot_schedule(self) -> List[int]:
        """Multiplies base lot schedule [1, 1, 2, 4] by tranche multiplier."""
        return [lot * self.tranches for lot in self.base_schedule]

    def _load_persisted_state(self):
        """Restores state from disk to survive server restarts."""
        try:
            if self.state_file.exists():
                with open(self.state_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    today_str = datetime.now(IST).strftime("%Y-%m-%d")
                    saved_date = data.get("date")
                    if saved_date == today_str:
                        self.is_active = data.get("is_active", False)
                        self.is_paper = data.get("is_paper", False)
                        self.tranches = data.get("tranches", 1)
                        self.use_hedge = data.get("use_hedge", True)
                        self.skip_thursday = data.get("skip_thursday", True)
                        self.state = data.get("state", "IDLE")
                        self.locked_atm_strike = data.get("locked_atm_strike")
                        self.entry_spot = data.get("entry_spot")
                        self.ce_leg = data.get("ce_leg", self._create_empty_leg("CE"))
                        self.pe_leg = data.get("pe_leg", self._create_empty_leg("PE"))
                        self.ce_hedge = data.get("ce_hedge", self._create_empty_hedge("CE"))
                        self.pe_hedge = data.get("pe_hedge", self._create_empty_hedge("PE"))
                        self.trade_history = data.get("trade_history", [])
                        self.completed_cycles = data.get("completed_cycles", 0)
                        self.stop_losses_hit = data.get("stop_losses_hit", 0)
                        self.realized_pnl = data.get("realized_pnl", 0.0)
                        self.day_peak_pnl = data.get("day_peak_pnl", 0.0)
                        self.day_max_drawdown = data.get("day_max_drawdown", 0.0)
                        self.last_status_message = data.get("last_status_message", "State restored from disk.")
                        print(f"[NiftyMartingale] Loaded active state for {today_str} (CE: {self.ce_leg['state']}, PE: {self.pe_leg['state']}, PnL: ₹{self.realized_pnl:.2f})")
        except Exception as e:
            print(f"[NiftyMartingale] State loading error: {e}")

    def _save_persisted_state(self):
        """Persists strategy state to disk."""
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "date": datetime.now(IST).strftime("%Y-%m-%d"),
                "is_active": self.is_active,
                "is_paper": self.is_paper,
                "tranches": self.tranches,
                "use_hedge": self.use_hedge,
                "skip_thursday": self.skip_thursday,
                "state": self.state,
                "locked_atm_strike": self.locked_atm_strike,
                "entry_spot": self.entry_spot,
                "ce_leg": self.ce_leg,
                "pe_leg": self.pe_leg,
                "ce_hedge": self.ce_hedge,
                "pe_hedge": self.pe_hedge,
                "trade_history": self.trade_history,
                "completed_cycles": self.completed_cycles,
                "stop_losses_hit": self.stop_losses_hit,
                "realized_pnl": self.realized_pnl,
                "day_peak_pnl": self.day_peak_pnl,
                "day_max_drawdown": self.day_max_drawdown,
                "last_status_message": self.last_status_message,
                "updated_at": datetime.now(IST).isoformat()
            }
            with open(self.state_file, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2)
        except Exception as e:
            print(f"[NiftyMartingale] State saving error: {e}")

    def sync_with_fyers(self, fyers_client_wrapper):
        """Syncs option symbols & tokens via instrument_master."""
        try:
            if not instrument_master.catalog:
                instrument_master.fetch_instruments()
        except Exception as e:
            print(f"[NiftyMartingale] Instrument sync warning: {e}")

    def is_thursday_today(self) -> bool:
        """Returns True if today is Thursday."""
        return datetime.now(IST).strftime("%a") == "Thu"

    def select_atm_strike(self, spot: float) -> int:
        """Section 3: Strike = round(NIFTY_Spot / 50.0) * 50"""
        return int(round(spot / 50.0) * 50)

    def get_option_quote(self, strike: int, opt_type: str, chain: Optional[Dict] = None) -> Tuple[str, float]:
        """
        Robustly extracts live trading symbol and real-time LTP quote from option chain.
        Supports:
        - StrikeRow model instances
        - Dictionaries
        - Integer and string strike keys
        - Direct fallback to option_chain_engine.chain_cache
        """
        source_chain = chain if chain is not None else option_chain_engine.chain_cache.get("NIFTY", {})
        row = source_chain.get(strike) or source_chain.get(int(strike)) or source_chain.get(str(strike))
        
        # Fallback to option_chain_engine if not found in passed chain
        if not row and source_chain is not option_chain_engine.chain_cache.get("NIFTY", {}):
            live_cache = option_chain_engine.chain_cache.get("NIFTY", {})
            row = live_cache.get(strike) or live_cache.get(int(strike))
            
        sym = ""
        ltp = 0.0
        if row:
            if hasattr(row, "ce_ltp"):  # StrikeRow object
                sym = getattr(row, "ce_symbol" if opt_type == "CE" else "pe_symbol", "")
                ltp = float(getattr(row, "ce_ltp" if opt_type == "CE" else "pe_ltp", 0.0) or 0.0)
            elif isinstance(row, dict):  # Dictionary
                if opt_type in row and isinstance(row[opt_type], dict):
                    sym = row[opt_type].get("symbol", "")
                    ltp = float(row[opt_type].get("ltp", 0.0) or 0.0)
                else:
                    sym = row.get("ce_symbol" if opt_type == "CE" else "pe_symbol", "")
                    ltp = float(row.get("ce_ltp" if opt_type == "CE" else "pe_ltp", 0.0) or 0.0)
                    
        return sym, ltp

    def resolve_contract_symbols(self, strike: int, opt_type: str) -> Tuple[str, int, str, int]:
        """Resolves main contract and OTM hedge symbols/tokens for NIFTY."""
        live_sym, _ = self.get_option_quote(strike, opt_type)
        token, _ = instrument_master.resolve_token(live_sym, "NIFTY", strike=strike, opt_type=opt_type)
        
        cat_key = f"NIFTY_{strike}_{opt_type}"
        cat_items = instrument_master.catalog.get(cat_key, [])
        symbol = live_sym or (cat_items[0]["tsym"] if cat_items else f"NIFTY {strike} {opt_type}")
        
        # Hedge Strike (+15 strikes for CE, -15 strikes for PE)
        step = 50
        hedge_strike = strike + (self.hedge_distance * step) if opt_type == "CE" else strike - (self.hedge_distance * step)
        live_h_sym, _ = self.get_option_quote(hedge_strike, opt_type)
        hedge_token, _ = instrument_master.resolve_token(live_h_sym, "NIFTY", strike=hedge_strike, opt_type=opt_type)
        
        h_key = f"NIFTY_{hedge_strike}_{opt_type}"
        h_items = instrument_master.catalog.get(h_key, [])
        hedge_sym = live_h_sym or (h_items[0]["tsym"] if h_items else f"NIFTY {hedge_strike} {opt_type}")
        
        return symbol, token or 0, hedge_sym, hedge_token or 0

    async def _ensure_peak_hedge_deployed(self, side: str, hedge_price: float):
        """
        Deploys maximum peak hedge quantity (8 Lots * tranches = 520 Qty/tranche) in ONE SINGLE ORDER.
        Once bought, the hedge is NEVER touched during intraday cycles, eliminating slippage and churn.
        """
        if not self.use_hedge:
            return
            
        hedge = self.ce_hedge if side == "CE" else self.pe_hedge
        if hedge.get("is_open"):
            return
            
        leg = self.ce_leg if side == "CE" else self.pe_leg
        h_sym = leg.get("hedge_symbol")
        if not h_sym:
            return
            
        peak_lots = 8 * self.tranches
        peak_qty = peak_lots * self.lot_size
        
        print(f"[NiftyMartingale] 🛡️ AUTO-HEDGE: Buying Peak {side} Hedge in ONE GO: {peak_lots} lots ({peak_qty} qty) of {h_sym} @ ₹{hedge_price:.2f}...")
        h_req = OrderRequest(
            symbol=h_sym,
            action="BUY",
            qty=peak_qty,
            lots=peak_lots,
            current_ltp=max(0.5, hedge_price),
            product_type="INTRADAY",
            instrument="NIFTY",
            strike=leg["hedge_strike"],
            opt_type=side,
            is_paper=self.is_paper,
            tag=f"MARTINGALE_HEDGE_{side}_PEAK_BUY"
        )
        await execution_engine.execute_order(h_req)
        
        hedge["symbol"] = h_sym
        hedge["strike"] = leg["hedge_strike"]
        hedge["token"] = leg["hedge_token"]
        hedge["lots"] = peak_lots
        hedge["qty"] = peak_qty
        hedge["entry_price"] = hedge_price
        hedge["current_ltp"] = hedge_price
        hedge["is_open"] = True
        hedge["pnl"] = 0.0
        self._save_persisted_state()

    async def _close_peak_hedge(self, side: str, hedge_price: float, reason: str):
        """
        Squares off peak hedge ONLY when the whole position is stopped out (Hard SL) or at EOD / Manual Stop.
        Never called on normal continuous profit cycles!
        """
        hedge = self.ce_hedge if side == "CE" else self.pe_hedge
        if not hedge.get("is_open") or hedge.get("qty", 0) <= 0:
            return
            
        tot_qty = hedge["qty"]
        tot_lots = hedge["lots"]
        h_sym = hedge["symbol"]
        
        print(f"[NiftyMartingale] 🛡️ AUTO-HEDGE: Closing Peak {side} Hedge ({reason}): SELL {tot_lots} lots ({tot_qty} qty) of {h_sym} @ ₹{hedge_price:.2f}...")
        h_exit_req = OrderRequest(
            symbol=h_sym,
            action="SELL",
            qty=tot_qty,
            lots=tot_lots,
            current_ltp=max(0.05, hedge_price),
            product_type="INTRADAY",
            instrument="NIFTY",
            strike=hedge["strike"],
            opt_type=side,
            is_paper=self.is_paper,
            tag=f"MARTINGALE_HEDGE_{side}_PEAK_EXIT_{reason}"
        )
        await execution_engine.execute_order(h_exit_req)
        
        h_pnl = round((hedge_price - hedge["entry_price"]) * tot_qty, 2)
        hedge["realized_pnl"] = round(hedge.get("realized_pnl", 0.0) + h_pnl, 2)
        self.realized_pnl = round(self.realized_pnl + h_pnl, 2)
        
        hedge["is_open"] = False
        hedge["lots"] = 0
        hedge["qty"] = 0
        hedge["pnl"] = 0.0
        self._save_persisted_state()

    async def _execute_short_level(self, side: str, level: int, fill_price: float, hedge_price: float):
        """
        Executes a specific level on a leg with the bounded lot schedule [1, 1, 2, 4] * tranches.
        Hedge is already pre-funded in one go; zero hedge order is needed during scaling!
        """
        leg = self.ce_leg if side == "CE" else self.pe_leg
        
        # Ensure peak hedge is deployed if this is initial entry
        if level == 1 and self.use_hedge:
            await self._ensure_peak_hedge_deployed(side, hedge_price)
            
        sched = self._get_lot_schedule()
        lots_to_add = sched[level - 1]
        qty_to_add = lots_to_add * self.lot_size
        strike = leg["strike"]
        sym = leg["symbol"]
        
        # Execute Main Short Option Leg (Zero hedge churn)
        m_req = OrderRequest(
            symbol=sym,
            action="SELL",
            qty=qty_to_add,
            lots=lots_to_add,
            current_ltp=fill_price,
            product_type="INTRADAY",
            instrument="NIFTY",
            strike=strike,
            opt_type=side,
            is_paper=self.is_paper,
            use_hedge=False,
            tag=f"MARTINGALE_{side}_L{level}_SELL"
        )
        await execution_engine.execute_order(m_req)
        
        # Record level details
        new_level_entry = {
            "level": level,
            "lots": lots_to_add,
            "qty": qty_to_add,
            "fill_price": fill_price,
            "timestamp": datetime.now(IST).strftime("%H:%M:%S")
        }
        leg["accumulated_levels"].append(new_level_entry)
        
        # Update aggregates
        leg["current_level"] = level
        leg["total_lots"] += lots_to_add
        leg["total_qty"] += qty_to_add
        leg["current_ltp"] = fill_price
        leg["hedge_ltp"] = hedge_price
        
        if level == 1:
            leg["p0"] = fill_price
            leg["state"] = "IN_TRADE"
            leg["weighted_avg_price"] = fill_price
            leg["dynamic_target_price"] = round(fill_price - self.target_reversion_pts, 2)
            leg["sl_price"] = round(fill_price + self.sl_pts, 2)
            leg["next_trigger_price"] = round(fill_price + self.step_pts, 2)
        else:
            # Recalculate Weighted Average Price: SUM(Lots_k * Price_k) / Total_Lots
            total_weighted_sum = sum(item["lots"] * item["fill_price"] for item in leg["accumulated_levels"])
            leg["weighted_avg_price"] = round(total_weighted_sum / leg["total_lots"], 2)
            # Section 4 Critical Formula: Target_Price = Avg_Price - 15.0 pts
            leg["dynamic_target_price"] = round(leg["weighted_avg_price"] - self.target_reversion_pts, 2)
            
            # Next trigger price
            if level < 4:
                leg["next_trigger_price"] = round(leg["p0"] + (level * self.step_pts), 2)
            else:
                leg["next_trigger_price"] = leg["sl_price"]

        msg = f"Ladder {side} Level {level} executed: +{lots_to_add} lot(s) @ ₹{fill_price:.2f}. Total: {leg['total_lots']} lots. New Avg: ₹{leg['weighted_avg_price']:.2f}, Target: ₹{leg['dynamic_target_price']:.2f}, SL: ₹{leg['sl_price']:.2f}"
        self.last_status_message = msg
        print(f"[NiftyMartingale] 🪜 {msg}")
        self._save_persisted_state()

    async def _close_leg(self, side: str, reason: str, exit_price: float, hedge_exit_price: float):
        """
        Squares off open short lots for a given leg.
        If TARGET_PROFIT: Hedge is NOT touched (kept open for next continuous wave).
        If SL_HIT / EOD / MANUAL: Entire position is closing, so peak hedge is squared off too.
        """
        leg = self.ce_leg if side == "CE" else self.pe_leg
        if leg["state"] != "IN_TRADE" or leg["total_qty"] <= 0:
            return
        
        tot_qty = leg["total_qty"]
        tot_lots = leg["total_lots"]
        sym = leg["symbol"]
        
        # 1. Send Market BUY order for all open short lots
        b_req = OrderRequest(
            symbol=sym,
            action="BUY",
            qty=tot_qty,
            lots=tot_lots,
            current_ltp=exit_price,
            product_type="INTRADAY",
            instrument="NIFTY",
            strike=leg["strike"],
            opt_type=side,
            is_paper=self.is_paper,
            tag=f"MARTINGALE_{side}_EXIT_{reason}"
        )
        await execution_engine.execute_order(b_req)
        
        # 2. Peak Hedge Management:
        # If profit exit -> KEEP HEDGE OPEN (No churn!).
        # If stopped out or EOD or manual -> CLOSE HEDGE!
        if reason != "TARGET_PROFIT":
            await self._close_peak_hedge(side, hedge_exit_price, reason)
        
        # Calculate Realized PnL on short leg
        main_pnl = round((leg["weighted_avg_price"] - exit_price) * tot_qty, 2)
        net_leg_pnl = main_pnl
        self.realized_pnl = round(self.realized_pnl + net_leg_pnl, 2)
        
        trade_record = {
            "side": side,
            "strike": leg["strike"],
            "symbol": sym,
            "p0": leg["p0"],
            "exit_price": exit_price,
            "weighted_avg_price": leg["weighted_avg_price"],
            "peak_level": leg["current_level"],
            "total_lots": tot_lots,
            "total_qty": tot_qty,
            "reason": reason,
            "main_pnl": main_pnl,
            "hedge_pnl": 0.0 if reason == "TARGET_PROFIT" else round((hedge_exit_price - (self.ce_hedge if side == 'CE' else self.pe_hedge).get("entry_price", hedge_exit_price)) * (8 * self.tranches * self.lot_size), 2),
            "net_pnl": net_leg_pnl,
            "exit_time": datetime.now(IST).strftime("%H:%M:%S")
        }
        self.trade_history.insert(0, trade_record)
        
        leg["cycle_count"] += 1
        leg["last_exit_reason"] = reason
        leg["last_exit_time"] = trade_record["exit_time"]
        
        if reason == "TARGET_PROFIT":
            self.completed_cycles += 1
            leg["state"] = "COMPLETED_PROFIT"
            self.last_status_message = f"🎯 {side} Leg closed in PROFIT (+₹{net_leg_pnl:,.2f}) at Level {leg['current_level']}!"
            print(f"[NiftyMartingale] {self.last_status_message}")
            
            # Check Continuous Re-Entry before 15:10 IST
            now_time = datetime.now(IST).strftime("%H:%M:%S")
            if now_time < self.reentry_cutoff_time and self.is_active:
                print(f"[NiftyMartingale] 🔄 Continuous Re-entry: Firing fresh Level 1 on {side} (Same strike {leg['strike']})...")
                # Reset leg to empty state but keep strike locked
                saved_strike = leg["strike"]
                saved_sym = leg["symbol"]
                saved_tok = leg["token"]
                saved_h_strike = leg["hedge_strike"]
                saved_h_sym = leg["hedge_symbol"]
                saved_h_tok = leg["hedge_token"]
                saved_cycles = leg["cycle_count"]
                
                new_leg = self._create_empty_leg(side)
                new_leg["strike"] = saved_strike
                new_leg["symbol"] = saved_sym
                new_leg["token"] = saved_tok
                new_leg["hedge_strike"] = saved_h_strike
                new_leg["hedge_symbol"] = saved_h_sym
                new_leg["hedge_token"] = saved_h_tok
                new_leg["cycle_count"] = saved_cycles
                
                if side == "CE":
                    self.ce_leg = new_leg
                else:
                    self.pe_leg = new_leg
                
                # Execute Level 1 fresh entry
                await self._execute_short_level(side, 1, exit_price, hedge_exit_price)
            else:
                self.last_status_message = f"🏁 {side} Leg finished cycle. Re-entry cutoff reached ({self.reentry_cutoff_time})."
                
        elif reason == "SL_HIT":
            self.stop_losses_hit += 1
            leg["state"] = "STOPPED_OUT"
            self.last_status_message = f"🛑 {side} Leg Hard SL Triggered (-₹{abs(net_leg_pnl):,.2f}). Leg HALTED for the day!"
            print(f"[NiftyMartingale] {self.last_status_message}")
            # Do NOT re-enter stopped out leg!
            
        else: # EOD or MANUAL
            leg["state"] = "IDLE"
            self.last_status_message = f"⏹️ {side} Leg closed ({reason}) PnL: ₹{net_leg_pnl:,.2f}"

        # Clean reset if not re-entered
        if leg["state"] in ["COMPLETED_PROFIT", "STOPPED_OUT", "IDLE"]:
            leg["current_level"] = 0
            leg["total_lots"] = 0
            leg["total_qty"] = 0
            leg["accumulated_levels"] = []
            leg["pnl"] = 0.0
            leg["hedge_pnl"] = 0.0
            leg["total_leg_pnl"] = 0.0

        self._save_persisted_state()

    async def initialize_strangle(self, spot: float, ce_ltp: float, pe_ltp: float, ce_h_ltp: float, pe_h_ltp: float):
        """09:20:00 AM Initial Strangle Deployment at ATM strike."""
        self.entry_spot = spot
        self.locked_atm_strike = self.select_atm_strike(spot)
        atm = self.locked_atm_strike
        
        # Setup CE Leg
        ce_sym, ce_tok, ce_h_sym, ce_h_tok = self.resolve_contract_symbols(atm, "CE")
        self.ce_leg["strike"] = atm
        self.ce_leg["symbol"] = ce_sym
        self.ce_leg["token"] = ce_tok
        self.ce_leg["hedge_strike"] = atm + (self.hedge_distance * 50)
        self.ce_leg["hedge_symbol"] = ce_h_sym
        self.ce_leg["hedge_token"] = ce_h_tok
        
        # Setup PE Leg
        pe_sym, pe_tok, pe_h_sym, pe_h_tok = self.resolve_contract_symbols(atm, "PE")
        self.pe_leg["strike"] = atm
        self.pe_leg["symbol"] = pe_sym
        self.pe_leg["token"] = pe_tok
        self.pe_leg["hedge_strike"] = atm - (self.hedge_distance * 50)
        self.pe_leg["hedge_symbol"] = pe_h_sym
        self.pe_leg["hedge_token"] = pe_h_tok
        
        self.state = "ACTIVE"
        self.last_status_message = f"🚀 Initial 09:20 Short Strangle initialized at ATM {atm} (CE & PE)."
        print(f"[NiftyMartingale] {self.last_status_message}")
        
        # 1. Deploy Peak Hedges in ONE SINGLE GO (8 lots = 520 Qty per tranche)
        if self.use_hedge:
            await asyncio.gather(
                self._ensure_peak_hedge_deployed("CE", ce_h_ltp),
                self._ensure_peak_hedge_deployed("PE", pe_h_ltp)
            )
            
        # 2. Concurrently execute Level 1 for both CE and PE
        await asyncio.gather(
            self._execute_short_level("CE", 1, ce_ltp, ce_h_ltp),
            self._execute_short_level("PE", 1, pe_ltp, pe_h_ltp)
        )
        self._save_persisted_state()

    async def on_market_tick(self, spot: float, option_chain: Dict[str, Any]):
        """Real-time tick evaluation loop for the NIFTY Martingale Ladder."""
        self.current_spot = spot
        now_dt = datetime.now(IST)
        now_time = now_dt.strftime("%H:%M:%S")
        
        # 1. Calendar Filter: No-Trade Thursday Rule
        if self.skip_thursday and self.is_thursday_today():
            if self.state != "THURSDAY_SKIPPED":
                self.state = "THURSDAY_SKIPPED"
                self.last_status_message = "📅 Thursday Filter ACTIVE: Mid-cycle 5-DTE drag avoided. System is idle (No Trades)."
                self._save_persisted_state()
            return
            
        # 2. Timing Gate: Pre-09:20
        if now_time < self.entry_time:
            if self.state != "WAITING_FOR_0920":
                self.state = "WAITING_FOR_0920"
                self.last_status_message = f"⏳ Waiting for 09:20:00 AM opening trigger. Spot: {spot:,.1f}"
            return

        # 3. Timing Gate: EOD Square-Off at 15:15 IST
        if now_time >= self.eod_exit_time:
            if self.state != "EOD_SQUARED_OFF":
                print(f"[NiftyMartingale] ⏰ 15:15 EOD reached. Executing mandatory market square-off...")
                if self.ce_leg["state"] == "IN_TRADE":
                    await self._close_leg("CE", "EOD_SQUAREOFF", self.ce_leg["current_ltp"], self.ce_leg["hedge_ltp"])
                if self.pe_leg["state"] == "IN_TRADE":
                    await self._close_leg("PE", "EOD_SQUAREOFF", self.pe_leg["current_ltp"], self.pe_leg["hedge_ltp"])
                # Ensure all peak hedges are squared off at 15:15 EOD
                if self.ce_hedge.get("is_open"):
                    await self._close_peak_hedge("CE", self.ce_hedge.get("current_ltp", 0.5), "EOD_SQUAREOFF")
                if self.pe_hedge.get("is_open"):
                    await self._close_peak_hedge("PE", self.pe_hedge.get("current_ltp", 0.5), "EOD_SQUAREOFF")
                self.state = "EOD_SQUARED_OFF"
                self.is_active = False
                self.last_status_message = "Mandatory 15:15 IST EOD Square-Off complete. Zero overnight risk."
                self._save_persisted_state()
            return

        # 4. Initial Entry Trigger at/after 09:20:00 if both legs are idle and automation is active
        if self.is_active and self.state in ["WAITING_FOR_0920", "IDLE"]:
            if self.ce_leg["state"] == "IDLE" and self.pe_leg["state"] == "IDLE" and now_time < self.reentry_cutoff_time:
                if not spot or spot < 10000:
                    return
                atm = self.select_atm_strike(spot)
                
                _, ce_ltp = self.get_option_quote(atm, "CE", option_chain)
                _, pe_ltp = self.get_option_quote(atm, "PE", option_chain)
                
                ce_h_strike = atm + (self.hedge_distance * 50)
                pe_h_strike = atm - (self.hedge_distance * 50)
                _, ce_h_ltp = self.get_option_quote(ce_h_strike, "CE", option_chain)
                _, pe_h_ltp = self.get_option_quote(pe_h_strike, "PE", option_chain)
                
                # Safeguard against zero quotes before opening ticks
                if ce_ltp <= 0: ce_ltp = 150.0
                if pe_ltp <= 0: pe_ltp = 150.0
                if ce_h_ltp <= 0: ce_h_ltp = 2.0
                if pe_h_ltp <= 0: pe_h_ltp = 2.0
                
                await self.initialize_strangle(spot, ce_ltp, pe_ltp, ce_h_ltp, pe_h_ltp)
                return

        # 5. Dual Independent State Machine Tick Evaluation
        for side in ["CE", "PE"]:
            leg = self.ce_leg if side == "CE" else self.pe_leg
            if leg["state"] != "IN_TRADE":
                continue
                
            strike = leg["strike"]
            h_strike = leg["hedge_strike"]
            
            # Fetch real-time quotes using robust accessor
            _, current_ltp = self.get_option_quote(strike, side, option_chain)
            _, hedge_ltp = self.get_option_quote(h_strike, side, option_chain)
            
            if current_ltp > 0:
                leg["current_ltp"] = current_ltp
            if hedge_ltp > 0:
                leg["hedge_ltp"] = hedge_ltp
                
            # Compute real-time unrealized PnL
            main_pnl = (leg["weighted_avg_price"] - leg["current_ltp"]) * leg["total_qty"]
            hedge_pnl = 0.0
            if self.use_hedge and leg["accumulated_levels"]:
                tot_h_sum = sum(item["lots"] * item.get("hedge_fill_price", 0.0) for item in leg["accumulated_levels"])
                h_avg = tot_h_sum / max(1, leg["total_lots"])
                hedge_pnl = (leg["hedge_ltp"] - h_avg) * leg["total_qty"]
                
            leg["pnl"] = round(main_pnl, 2)
            leg["hedge_pnl"] = round(hedge_pnl, 2)
            leg["total_leg_pnl"] = round(main_pnl + hedge_pnl, 2)
            
            # --- Condition A: Profit Target Reversion (Price <= Target) ---
            if leg["current_ltp"] <= leg["dynamic_target_price"]:
                print(f"[NiftyMartingale] 🎯 TARGET HIT on {side}: LTP {leg['current_ltp']} <= Target {leg['dynamic_target_price']}")
                await self._close_leg(side, "TARGET_PROFIT", leg["current_ltp"], leg["hedge_ltp"])
                continue
                
            # --- Condition B: Hard Stop Loss (Price >= P_0 + 60.0) ---
            if leg["current_ltp"] >= leg["sl_price"]:
                print(f"[NiftyMartingale] 🛑 HARD SL HIT on {side}: LTP {leg['current_ltp']} >= SL {leg['sl_price']}")
                await self._close_leg(side, "SL_HIT", leg["current_ltp"], leg["hedge_ltp"])
                continue
                
            # --- Condition C: Martingale Ladder Scaling (Price >= P_0 + (current_level * 15)) ---
            curr_lvl = leg["current_level"]
            if curr_lvl < self.depth_cap:
                next_lvl = curr_lvl + 1
                trigger_price = round(leg["p0"] + (curr_lvl * self.step_pts), 2)
                if leg["current_ltp"] >= trigger_price:
                    print(f"[NiftyMartingale] 🪜 Scaling {side} to Level {next_lvl}: LTP {leg['current_ltp']} >= Trigger {trigger_price}")
                    await self._execute_short_level(side, next_lvl, leg["current_ltp"], leg["hedge_ltp"])

        # 6. Global Portfolio Metric Calculations
        u_pnl = (self.ce_leg.get("total_leg_pnl", 0.0) if self.ce_leg["state"] == "IN_TRADE" else 0.0) + \
                (self.pe_leg.get("total_leg_pnl", 0.0) if self.pe_leg["state"] == "IN_TRADE" else 0.0)
        self.unrealized_pnl = round(u_pnl, 2)
        self.total_pnl = round(self.realized_pnl + self.unrealized_pnl, 2)
        
        if self.total_pnl > self.day_peak_pnl:
            self.day_peak_pnl = self.total_pnl
        drawdown = round(self.day_peak_pnl - self.total_pnl, 2)
        if drawdown > self.day_max_drawdown:
            self.day_max_drawdown = drawdown

    def update_config(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        """Allows dynamic configuration updates via REST API or UI."""
        if "is_active" in payload:
            self.is_active = bool(payload["is_active"])
            if self.is_active and self.state in ["IDLE", "EOD_SQUARED_OFF"]:
                self.state = "ACTIVE"
        if "is_paper" in payload:
            self.is_paper = bool(payload["is_paper"])
        if "tranches" in payload:
            self.tranches = max(1, min(10, int(payload["tranches"])))
        if "use_hedge" in payload:
            self.use_hedge = bool(payload["use_hedge"])
        if "skip_thursday" in payload:
            self.skip_thursday = bool(payload["skip_thursday"])
        if "step_pts" in payload:
            self.step_pts = float(payload["step_pts"])
        if "sl_pts" in payload:
            self.sl_pts = float(payload["sl_pts"])
        if "target_reversion_pts" in payload:
            self.target_reversion_pts = float(payload["target_reversion_pts"])
            
        self.config_updated_at = datetime.now(IST).isoformat()
        self._save_persisted_state()
        return self.get_status()

    async def trigger_simulation_action(self, action: str, **kwargs) -> Dict[str, Any]:
        """Interactive test triggers for validating every state and ladder event."""
        spot = kwargs.get("spot", self.current_spot or 24000.0)
        
        if action == "deploy_0920_strangle":
            ce_ltp = kwargs.get("ce_ltp", 150.0)
            pe_ltp = kwargs.get("pe_ltp", 150.0)
            ce_h_ltp = kwargs.get("ce_h_ltp", 2.5)
            pe_h_ltp = kwargs.get("pe_h_ltp", 2.5)
            await self.initialize_strangle(spot, ce_ltp, pe_ltp, ce_h_ltp, pe_h_ltp)
            
        elif action == "simulate_ce_level_up":
            if self.ce_leg["state"] == "IN_TRADE" and self.ce_leg["current_level"] < 4:
                next_lvl = self.ce_leg["current_level"] + 1
                sim_price = round(self.ce_leg["p0"] + (self.ce_leg["current_level"] * self.step_pts), 2)
                await self._execute_short_level("CE", next_lvl, sim_price, self.ce_leg["hedge_ltp"] + 0.5)
                
        elif action == "simulate_ce_profit_exit":
            if self.ce_leg["state"] == "IN_TRADE":
                target = self.ce_leg["dynamic_target_price"]
                await self._close_leg("CE", "TARGET_PROFIT", target, self.ce_leg["hedge_ltp"])
                
        elif action == "simulate_ce_sl_hit":
            if self.ce_leg["state"] == "IN_TRADE":
                sl_price = self.ce_leg["sl_price"]
                await self._close_leg("CE", "SL_HIT", sl_price, self.ce_leg["hedge_ltp"])
                
        elif action == "simulate_pe_level_up":
            if self.pe_leg["state"] == "IN_TRADE" and self.pe_leg["current_level"] < 4:
                next_lvl = self.pe_leg["current_level"] + 1
                sim_price = round(self.pe_leg["p0"] + (self.pe_leg["current_level"] * self.step_pts), 2)
                await self._execute_short_level("PE", next_lvl, sim_price, self.pe_leg["hedge_ltp"] + 0.5)
                
        elif action == "simulate_pe_profit_exit":
            if self.pe_leg["state"] == "IN_TRADE":
                target = self.pe_leg["dynamic_target_price"]
                await self._close_leg("PE", "TARGET_PROFIT", target, self.pe_leg["hedge_ltp"])
                
        elif action == "simulate_pe_sl_hit":
            if self.pe_leg["state"] == "IN_TRADE":
                sl_price = self.pe_leg["sl_price"]
                await self._close_leg("PE", "SL_HIT", sl_price, self.pe_leg["hedge_ltp"])
                
        elif action == "trigger_eod_squareoff":
            if self.ce_leg["state"] == "IN_TRADE":
                await self._close_leg("CE", "EOD_SQUAREOFF", self.ce_leg["current_ltp"], self.ce_leg["hedge_ltp"])
            if self.pe_leg["state"] == "IN_TRADE":
                await self._close_leg("PE", "EOD_SQUAREOFF", self.pe_leg["current_ltp"], self.pe_leg["hedge_ltp"])
            if self.ce_hedge.get("is_open"):
                await self._close_peak_hedge("CE", self.ce_hedge.get("current_ltp", 0.5), "EOD_SQUAREOFF")
            if self.pe_hedge.get("is_open"):
                await self._close_peak_hedge("PE", self.pe_hedge.get("current_ltp", 0.5), "EOD_SQUAREOFF")
            self.state = "EOD_SQUARED_OFF"
            self.is_active = False
            self.last_status_message = "Simulation: 15:15 EOD Square-Off triggered."
            self._save_persisted_state()
            
        elif action == "reset_session":
            self.ce_leg = self._create_empty_leg("CE")
            self.pe_leg = self._create_empty_leg("PE")
            self.ce_hedge = self._create_empty_hedge("CE")
            self.pe_hedge = self._create_empty_hedge("PE")
            self.trade_history = []
            self.completed_cycles = 0
            self.stop_losses_hit = 0
            self.realized_pnl = 0.0
            self.unrealized_pnl = 0.0
            self.total_pnl = 0.0
            self.day_peak_pnl = 0.0
            self.day_max_drawdown = 0.0
            self.locked_atm_strike = None
            self.entry_spot = None
            self.state = "IDLE"
            self.last_status_message = "Strategy session reset."
            self._save_persisted_state()
            
        return self.get_status()

    def get_status(self) -> Dict[str, Any]:
        """Provides full real-time telemetry snapshot for UI and WebSockets."""
        short_u_pnl = (self.ce_leg.get("pnl", 0.0) if self.ce_leg["state"] == "IN_TRADE" else 0.0) + \
                      (self.pe_leg.get("pnl", 0.0) if self.pe_leg["state"] == "IN_TRADE" else 0.0)
        hedge_u_pnl = (self.ce_hedge.get("pnl", 0.0) if self.ce_hedge.get("is_open") else 0.0) + \
                      (self.pe_hedge.get("pnl", 0.0) if self.pe_hedge.get("is_open") else 0.0)
        u_pnl = round(short_u_pnl + hedge_u_pnl, 2)
        tot_pnl = round(self.realized_pnl + u_pnl, 2)
        
        return {
            "instrument": self.instrument,
            "state": self.state,
            "is_active": self.is_active,
            "is_paper": self.is_paper,
            "tranches": self.tranches,
            "lot_size": self.lot_size,
            "use_hedge": self.use_hedge,
            "hedge_distance": self.hedge_distance,
            "skip_thursday": self.skip_thursday,
            "is_thursday": self.is_thursday_today(),
            "locked_atm_strike": self.locked_atm_strike,
            "entry_spot": self.entry_spot,
            "current_spot": self.current_spot,
            "step_pts": self.step_pts,
            "depth_cap": self.depth_cap,
            "sl_pts": self.sl_pts,
            "target_reversion_pts": self.target_reversion_pts,
            "lot_schedule": self._get_lot_schedule(),
            "ce_leg": self.ce_leg,
            "pe_leg": self.pe_leg,
            "ce_hedge": self.ce_hedge,
            "pe_hedge": self.pe_hedge,
            "pnl": {
                "realized": self.realized_pnl,
                "unrealized": round(u_pnl, 2),
                "total": tot_pnl,
                "peak": self.day_peak_pnl,
                "max_drawdown": self.day_max_drawdown
            },
            "completed_cycles": self.completed_cycles,
            "stop_losses_hit": self.stop_losses_hit,
            "trade_history": self.trade_history,
            "last_status_message": self.last_status_message,
            "milestones": {
                "entry_time": self.entry_time,
                "reentry_cutoff_time": self.reentry_cutoff_time,
                "eod_exit_time": self.eod_exit_time
            },
            "updated_at": datetime.now(IST).strftime("%H:%M:%S")
        }

# Global Singleton Instance
nifty_martingale_engine = NiftyMartingaleLadderEngine()
