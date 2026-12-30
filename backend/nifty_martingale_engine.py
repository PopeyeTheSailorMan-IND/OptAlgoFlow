import asyncio
import json
import time
from datetime import datetime, timezone, timedelta
from typing import Dict, List, Optional, Any, Tuple

from config import BASE_DIR
from models import OrderRequest
from instrument_master import instrument_master
from execution_engine import execution_engine, round_to_tick
from option_chain_engine import option_chain_engine
from xts_client import xts_client

IST = timezone(timedelta(hours=5, minutes=30))


class NiftyMartingaleBuyEngine:
    """
    NIFTY MARTINGALE BUY (Option Buying Only · L1–L6 · Auto-Sliced > 1625 Qty)

    Core Rules:
    1. Buying Only: BUY entries, SELL exits. Zero option selling, zero hedges.
    2. 09:20 ATM Lock: At 09:20:00 IST, lock ATM strike for CE & PE for the entire day.
    3. Independent Sides: CE & PE run independently; user can enable CE only, PE only, or both.
    4. Ladder Schedule (Lot size = 65):
       - L1: 1 lot  (65)   -> Target = L1_Fill + 2.0
       - L2: 1 lot  (65)   @ L1_Fill - 5.0 -> Total 2 lots  (130),  Target = L2_Fill + 6.0
       - L3: 2 lots (130)  @ L2_Fill - 5.0 -> Total 4 lots  (260),  Target = L3_Fill + 6.0
       - L4: 4 lots (260)  @ L3_Fill - 5.0 -> Total 8 lots  (520),  Target = L4_Fill + 6.0
       - L5: 8 lots (520)  @ L4_Fill - 5.0 -> Total 16 lots (1040), Target = L5_Fill + 6.0
       - L6: 16 lots (1040) @ L5_Fill - 5.0 -> Total 32 lots (2080), Target = L6_Fill + 6.0
    5. Pre-Placed BUY & SELL LIMIT Orders: Always keeps up to 2 upcoming BUY levels armed on XTS
       (up to L6) AND keeps a resting Target SELL LIMIT order armed for the total open qty at
       dynamic_target_price, cancelling the previous SELL LIMIT and placing a new one whenever
       fills update qty/target (auto-sliced whenever qty > 1625, max 1625 qty per slice).
    6. Max Loss Cap (₹7,000 per Side): Whenever any open leg position reaches an unrealized loss
       of ₹7,000 or more (counted fresh from each new L1, excluding any earlier gains), cancels
       pending BUY & SELL orders, exits the entire leg position, and immediately restarts from L1.
    7. Re-Entry Rule: After any target exit at Actual Exit Price T, stay flat until
       LTP >= T + 4.0 OR LTP <= T - 6.0, then start fresh L1.
    8. Timing: 09:20:00 Lock & Start | 15:00:00 No new L1 entries (open trades keep averaging)
       | 15:15:00 Cancel all pending orders & mandatory market square-off.
    """

    def __init__(self):
        self.strategy_name: str = "NIFTY MARTINGALE BUY"
        self.instrument: str = "NIFTY"
        self.lot_size: int = 65
        self.is_active: bool = False
        self.is_paper: bool = False
        self.is_simulation: bool = False

        # Fixed Strategy Parameters
        self.base_schedule: List[int] = [1, 1, 2, 4, 8, 16]
        self.depth_cap: int = 6
        self.step_pts: float = 5.0
        self.l1_target_pts: float = 2.0
        self.avg_target_pts: float = 6.0
        self.hard_sl_offset: float = 5.0
        self.max_loss_per_leg: float = 7000.0
        self.reentry_upper_pts: float = 4.0
        self.reentry_lower_pts: float = 6.0
        self.preplace_levels_ahead: int = 2
        self.auto_slice_threshold: int = 1625

        # Timing Milestones (IST)
        self.entry_time: str = "09:20:00"
        self.no_new_entry_time: str = "15:00:00"
        self.eod_exit_time: str = "15:15:00"

        # Operational State: IDLE, WAITING_FOR_0920, ACTIVE, EOD_SQUARED_OFF
        self.state: str = "IDLE"
        self.last_status_message: str = "NIFTY MARTINGALE BUY ready in Standby."

        # Day Setup & Strike Lock
        self.locked_atm_strike: Optional[int] = None
        self.entry_spot: Optional[float] = None
        self.locked_at_time: Optional[str] = None
        self.current_spot: float = 0.0

        # Independent CE & PE State Machines
        self.ce_leg: Dict[str, Any] = self._create_empty_leg("CE")
        self.pe_leg: Dict[str, Any] = self._create_empty_leg("PE")

        # Telemetry & Audit Ledger
        self.trade_history: List[Dict[str, Any]] = []
        self.completed_cycles: int = 0
        self.stop_losses_hit: int = 0
        self.realized_pnl: float = 0.0
        self.unrealized_pnl: float = 0.0
        self.total_pnl: float = 0.0
        self.day_peak_pnl: float = 0.0
        self.day_max_drawdown: float = 0.0

        # Concurrency & Order Polling Guards
        self._leg_locks: Dict[str, asyncio.Lock] = {
            "CE": asyncio.Lock(),
            "PE": asyncio.Lock(),
        }
        self._side_tasks: Dict[str, Optional[asyncio.Task]] = {
            "CE": None,
            "PE": None,
        }
        self._maintain_tasks: Dict[str, Optional[asyncio.Task]] = {
            "CE": None,
            "PE": None,
        }
        self._exit_in_flight: Dict[str, bool] = {"CE": False, "PE": False}
        self._exit_retry_after: Dict[str, float] = {"CE": 0.0, "PE": 0.0}
        self._global_lock = asyncio.Lock()
        self._last_order_poll_at: Dict[str, float] = {"CE": 0.0, "PE": 0.0}
        self._order_poll_interval: float = 0.25

        # Persistence
        self.state_file = BASE_DIR / "data" / "nifty_martingale_state.json"
        self.config_updated_at: str = datetime.now(IST).isoformat()
        self._load_persisted_state()

    def _create_empty_leg(self, side: str) -> Dict[str, Any]:
        return {
            "side": side,
            "enabled": False,
            "state": "IDLE",  # IDLE, IN_TRADE, WAITING_REENTRY, STOPPED_OUT
            "custom_strike": None,
            "strike": None,
            "symbol": "",
            "fyers_symbol": "",
            "token": 0,
            "current_level": 0,
            "current_ltp": 0.0,
            "p0": 0.0,
            "last_fill_price": 0.0,
            "weighted_avg_price": 0.0,
            "exact_avg_price": 0.0,
            "total_lots": 0,
            "total_qty": 0,
            "dynamic_target_price": 0.0,
            "sl_price": 0.0,
            "next_trigger_price": 0.0,
            "accumulated_levels": [],
            "pending_orders": [],
            "pending_sell_order": None,
            "cycle_realized_pnl": 0.0,
            "cycle_sold_qty": 0,
            "reentry_ref_price": 0.0,
            "reentry_upper_price": 0.0,
            "reentry_lower_price": 0.0,
            "pnl": 0.0,
            "cycle_count": 0,
            "last_exit_reason": None,
            "last_exit_time": None,
            "last_error": None,
        }

    def _get_leg(self, side: str) -> Dict[str, Any]:
        return self.ce_leg if side == "CE" else self.pe_leg

    def _set_leg(self, side: str, leg: Dict[str, Any]) -> None:
        if side == "CE":
            self.ce_leg = leg
        else:
            self.pe_leg = leg

    def _load_persisted_state(self):
        try:
            if self.state_file.exists():
                with open(self.state_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                today_str = datetime.now(IST).strftime("%Y-%m-%d")
                if data.get("date") == today_str and data.get("strategy_version") == "BUY_V2":
                    self.is_active = bool(data.get("is_active", False))
                    self.is_paper = bool(data.get("is_paper", False))
                    self.state = data.get("state", "IDLE")
                    self.locked_atm_strike = data.get("locked_atm_strike")
                    self.entry_spot = data.get("entry_spot")
                    self.locked_at_time = data.get("locked_at_time")
                    self.ce_leg = {**self._create_empty_leg("CE"), **data.get("ce_leg", {})}
                    self.pe_leg = {**self._create_empty_leg("PE"), **data.get("pe_leg", {})}
                    self.trade_history = data.get("trade_history", [])
                    self.completed_cycles = int(data.get("completed_cycles", 0))
                    self.stop_losses_hit = int(data.get("stop_losses_hit", 0))
                    self.realized_pnl = float(data.get("realized_pnl", 0.0))
                    self.day_peak_pnl = float(data.get("day_peak_pnl", 0.0))
                    self.day_max_drawdown = float(data.get("day_max_drawdown", 0.0))
                    self.last_status_message = data.get("last_status_message", "State restored from disk.")
                    print(
                        f"[NiftyMartingaleBuy] Restored state for {today_str} "
                        f"(CE={self.ce_leg['state']}, PE={self.pe_leg['state']}, PnL=₹{self.realized_pnl:.2f})"
                    )
        except Exception as e:
            print(f"[NiftyMartingaleBuy] State loading error: {e}")

    def _save_persisted_state(self):
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "strategy_version": "BUY_V2",
                "strategy_name": self.strategy_name,
                "date": datetime.now(IST).strftime("%Y-%m-%d"),
                "is_active": self.is_active,
                "is_paper": self.is_paper,
                "state": self.state,
                "locked_atm_strike": self.locked_atm_strike,
                "entry_spot": self.entry_spot,
                "locked_at_time": self.locked_at_time,
                "ce_leg": self.ce_leg,
                "pe_leg": self.pe_leg,
                "trade_history": self.trade_history,
                "completed_cycles": self.completed_cycles,
                "stop_losses_hit": self.stop_losses_hit,
                "realized_pnl": self.realized_pnl,
                "day_peak_pnl": self.day_peak_pnl,
                "day_max_drawdown": self.day_max_drawdown,
                "last_status_message": self.last_status_message,
                "updated_at": datetime.now(IST).isoformat(),
            }
            with open(self.state_file, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2)
        except Exception as e:
            print(f"[NiftyMartingaleBuy] State saving error: {e}")

    def sync_with_fyers(self, fyers_client_wrapper):
        try:
            if not instrument_master.catalog:
                instrument_master.fetch_instruments()
        except Exception as e:
            print(f"[NiftyMartingaleBuy] Instrument sync warning: {e}")

    def select_atm_strike(self, spot: float) -> int:
        """Selects Lowest Straddle Price ATM (tie-break by Synthetic Future), falling back to spot ATM."""
        atm = option_chain_engine.get_atm_strike("NIFTY")
        if atm and atm > 0 and (not spot or abs(atm - spot) <= 10 * 50):
            return int(atm)
        return int(round(spot / 50.0) * 50)

    def get_locked_fyers_symbols(self) -> List[str]:
        """Returns FYERS symbols for locked CE & PE strikes so WS keeps them subscribed all day."""
        syms: List[str] = []
        for leg in (self.ce_leg, self.pe_leg):
            fs = leg.get("fyers_symbol")
            if fs and (fs.startswith("NSE:") or fs.startswith("BSE:")):
                syms.append(fs)
            elif leg.get("strike"):
                resolved = option_chain_engine.resolve_fyers_symbol_for_position(
                    instrument="NIFTY",
                    strike=leg.get("strike"),
                    opt_type=leg.get("side"),
                    raw_symbol=leg.get("symbol", ""),
                )
                if resolved:
                    leg["fyers_symbol"] = resolved
                    syms.append(resolved)
        return syms

    def get_option_quote(self, strike: int, opt_type: str, chain: Optional[Dict] = None) -> Tuple[str, float]:
        """Extracts symbol and real-time LTP for a NIFTY option strike."""
        source_chain = chain if chain is not None else option_chain_engine.chain_cache.get("NIFTY", {})
        row = source_chain.get(strike) or source_chain.get(int(strike)) or source_chain.get(str(strike))

        if not row and source_chain is not option_chain_engine.chain_cache.get("NIFTY", {}):
            live_cache = option_chain_engine.chain_cache.get("NIFTY", {})
            row = live_cache.get(strike) or live_cache.get(int(strike))

        sym = ""
        ltp = 0.0
        if row:
            if hasattr(row, "ce_ltp"):
                sym = getattr(row, "ce_symbol" if opt_type == "CE" else "pe_symbol", "")
                ltp = float(getattr(row, "ce_ltp" if opt_type == "CE" else "pe_ltp", 0.0) or 0.0)
            elif isinstance(row, dict):
                if opt_type in row and isinstance(row[opt_type], dict):
                    sym = row[opt_type].get("symbol", "")
                    ltp = float(row[opt_type].get("ltp", 0.0) or 0.0)
                else:
                    sym = row.get("ce_symbol" if opt_type == "CE" else "pe_symbol", "")
                    ltp = float(row.get("ce_ltp" if opt_type == "CE" else "pe_ltp", 0.0) or 0.0)

        # Fallback to extra_symbol_ltps if locked strike moved far from active ATM chain window
        if ltp <= 0:
            leg = self._get_leg(opt_type)
            fs = leg.get("fyers_symbol") or sym
            if fs and fs in option_chain_engine.extra_symbol_ltps:
                ltp = float(option_chain_engine.extra_symbol_ltps.get(fs) or 0.0)
            elif sym and sym in option_chain_engine.extra_symbol_ltps:
                ltp = float(option_chain_engine.extra_symbol_ltps.get(sym) or 0.0)

        return sym, ltp

    def resolve_contract_symbol(self, strike: int, opt_type: str) -> Tuple[str, int, str]:
        """Resolves trading symbol, XTS token, and FYERS symbol for NIFTY CE/PE strike."""
        live_sym, _ = self.get_option_quote(strike, opt_type)
        token, _ = instrument_master.resolve_token(live_sym, "NIFTY", strike=strike, opt_type=opt_type)
        cat_key = f"NIFTY_{strike}_{opt_type}"
        cat_items = instrument_master.catalog.get(cat_key, [])
        symbol = live_sym or (cat_items[0]["tsym"] if cat_items else f"NIFTY {strike} {opt_type}")
        fyers_sym = option_chain_engine.resolve_fyers_symbol_for_position(
            instrument="NIFTY", strike=strike, opt_type=opt_type, raw_symbol=symbol
        ) or (live_sym if str(live_sym).startswith("NSE:") else "")
        return symbol, token or 0, fyers_sym

    def ensure_0920_strikes_locked(self, spot: float, force_lock: bool = False) -> bool:
        """Locks ATM strike once at/after 09:20 for both CE & PE and keeps them for the day."""
        if self.locked_atm_strike is not None and not force_lock:
            return True
        if not spot or spot < 10000:
            return False

        atm = self.select_atm_strike(spot)
        self.locked_atm_strike = atm
        self.entry_spot = spot
        self.locked_at_time = datetime.now(IST).strftime("%H:%M:%S")

        for side in ("CE", "PE"):
            leg = self._get_leg(side)
            target_strike = int(leg["custom_strike"]) if leg.get("custom_strike") else atm
            sym, tok, fs = self.resolve_contract_symbol(target_strike, side)
            leg["strike"] = target_strike
            leg["symbol"] = sym
            leg["token"] = tok
            leg["fyers_symbol"] = fs

        syn_fut = option_chain_engine.get_synthetic_future("NIFTY")
        syn_txt = f" | SynFut: {syn_fut:,.2f}" if syn_fut else ""
        self.last_status_message = f"🔒 09:20 ATM Strike Locked at {atm} (Custom strikes preserved) | Spot: {spot:,.2f}{syn_txt}"
        print(f"[NiftyMartingaleBuy] {self.last_status_message}")
        self._save_persisted_state()
        return True

    def _recompute_leg_metrics(self, leg: Dict[str, Any]) -> None:
        """Recomputes total lots, qty, weighted average price, target, SL, and next trigger from actual fills."""
        levels = leg.get("accumulated_levels", [])
        if not levels:
            leg["current_level"] = 0
            leg["total_lots"] = 0
            leg["total_qty"] = 0
            leg["weighted_avg_price"] = 0.0
            leg["exact_avg_price"] = 0.0
            leg["last_fill_price"] = 0.0
            leg["dynamic_target_price"] = 0.0
            leg["sl_price"] = 0.0
            leg["next_trigger_price"] = 0.0
            leg["pnl"] = 0.0
            return

        raw_open_qty = sum(float(item.get("open_qty", item["qty"])) for item in levels)
        tot_qty = int(round(raw_open_qty))
        tot_lots = (tot_qty // self.lot_size) if tot_qty >= self.lot_size else (1 if tot_qty > 0 else 0)
        tot_val = sum(float(item.get("open_qty", item["qty"])) * float(item["fill_price"]) for item in levels)
        last_item = levels[-1]
        last_fill = float(last_item["fill_price"])
        curr_lvl = int(last_item["level"])

        leg["current_level"] = curr_lvl
        leg["total_qty"] = tot_qty
        leg["total_lots"] = tot_lots
        leg["last_fill_price"] = round(last_fill, 2)
        exact_avg = (tot_val / raw_open_qty) if raw_open_qty > 1e-9 else 0.0
        leg["exact_avg_price"] = exact_avg
        leg["weighted_avg_price"] = round(exact_avg, 2)
        leg["p0"] = float(levels[0]["fill_price"])

        target_offset = self.l1_target_pts if curr_lvl == 1 else self.avg_target_pts
        leg["dynamic_target_price"] = round_to_tick(last_fill + target_offset, 0.05)

        raw_sl = exact_avg - (self.max_loss_per_leg / raw_open_qty) if raw_open_qty > 1e-9 else 0.0
        leg["sl_price"] = round_to_tick(raw_sl, 0.05) if raw_sl > 0.05 else 0.0

        if curr_lvl >= self.depth_cap:
            leg["next_trigger_price"] = leg["sl_price"]
        else:
            leg["next_trigger_price"] = max(0.05, round_to_tick(last_fill - self.step_pts, 0.05))

    def _deduct_open_qty(self, leg: Dict[str, Any], sold_qty: int) -> None:
        """Proportionally deducts sold quantity across accumulated_levels so weighted cost basis stays invariant."""
        levels = leg.get("accumulated_levels", [])
        tot_open = sum(float(item.get("open_qty", item["qty"])) for item in levels)
        if sold_qty <= 0 or tot_open <= 1e-9:
            return
        if sold_qty >= tot_open - 1e-6:
            for item in levels:
                item["open_qty"] = 0.0
        else:
            rem_ratio = (tot_open - float(sold_qty)) / tot_open
            for item in levels:
                item["open_qty"] = float(item.get("open_qty", item["qty"])) * rem_ratio
        self._recompute_leg_metrics(leg)

    def _apply_level_fill(self, side: str, level: int, lots: int, qty: int, fill_price: float) -> None:
        """Applies an actual fill for a level (initial L1 or averaging L2..L6)."""
        leg = self._get_leg(side)
        fill_px = round(float(fill_price), 2)
        existing_lvl = next((item for item in leg["accumulated_levels"] if item["level"] == level), None)

        if existing_lvl is None:
            leg["accumulated_levels"].append({
                "level": level,
                "lots": lots,
                "qty": qty,
                "open_qty": qty,
                "fill_price": fill_px,
                "timestamp": datetime.now(IST).strftime("%H:%M:%S"),
            })
        else:
            # Partial L6 slice completed -> merge actual weighted fill into that level
            prev_qty = int(existing_lvl["qty"])
            prev_open = int(existing_lvl.get("open_qty", prev_qty))
            new_tot = prev_qty + qty
            if new_tot > 0:
                merged_px = ((prev_qty * float(existing_lvl["fill_price"])) + (qty * fill_px)) / new_tot
                existing_lvl["fill_price"] = round(merged_px, 2)
                existing_lvl["qty"] = new_tot
                existing_lvl["open_qty"] = prev_open + qty
                existing_lvl["lots"] = new_tot // self.lot_size

        leg["state"] = "IN_TRADE"
        leg["current_ltp"] = fill_px
        leg["last_error"] = None
        self._recompute_leg_metrics(leg)

        msg = (
            f"{side} L{leg['current_level']} BUY Filled ({qty} qty @ ₹{fill_px:.2f}) | "
            f"Total: {leg['total_lots']} lots ({leg['total_qty']} qty) | "
            f"Avg: ₹{leg['weighted_avg_price']:.2f} | Target: ₹{leg['dynamic_target_price']:.2f}"
        )
        if leg["sl_price"] > 0:
            msg += f" | MaxLoss(-₹{self.max_loss_per_leg:,.0f}) @ ₹{leg['sl_price']:.2f}"
        self.last_status_message = msg
        print(f"[NiftyMartingaleBuy] 📈 {msg}")

    async def _place_resting_limit_order(self, side: str, level: int, limit_price: float) -> Optional[Dict[str, Any]]:
        """Places a single resting BUY LIMIT order (auto-sliced if qty > 1625) for level 2..6."""
        leg = self._get_leg(side)
        lots = self.base_schedule[level - 1]
        qty = lots * self.lot_size
        clean_limit = max(0.05, round_to_tick(limit_price, 0.05))
        sym = leg["symbol"]
        strike = leg["strike"]

        if self.is_paper:
            slices = execution_engine.slice_order_qty("NIFTY", qty, strike, sym)
            pending_rec = {
                "level": level,
                "lots": lots,
                "qty": qty,
                "limit_price": clean_limit,
                "status": "OPEN",
                "filled_qty": 0,
                "avg_fill_price": 0.0,
                "slices": [
                    {
                        "order_id": f"PAPER-L{level}-{i+1}-{int(time.time()*1000)%100000}",
                        "qty": sq,
                        "filled_qty": 0,
                        "avg_price": 0.0,
                        "status": "OPEN",
                    }
                    for i, sq in enumerate(slices)
                ],
                "placed_at": datetime.now(IST).strftime("%H:%M:%S"),
            }
            print(
                f"[NiftyMartingaleBuy] 📝 PAPER BUY LIMIT Armed: {side} L{level} "
                f"{qty} qty ({len(slices)} slice(s): {slices}) @ ₹{clean_limit:.2f}"
            )
            return pending_rec

        # Live XTS resting BUY LIMIT order (auto-sliced by execution_engine if > 1625 qty)
        req = OrderRequest(
            symbol=sym,
            action="BUY",
            qty=qty,
            lots=lots,
            order_type="LIMIT",
            limit_price=clean_limit,
            current_ltp=clean_limit,
            product_type="INTRADAY",
            instrument="NIFTY",
            strike=strike,
            opt_type=side,
            is_paper=False,
            use_hedge=False,
            tag=f"MARTINGALE_{side}_L{level}_BUY_LIMIT",
        )
        res = await execution_engine.execute_order(req)
        raw_slices = res.get("slices", []) if isinstance(res, dict) else []
        if not res.get("success") or not raw_slices:
            err = res.get("message", "Limit order placement failed") if isinstance(res, dict) else "Order error"
            leg["last_error"] = err
            print(f"[NiftyMartingaleBuy] ❌ Failed to arm {side} L{level} BUY LIMIT @ ₹{clean_limit:.2f}: {err}")
            return None

        slice_records = []
        any_placed = False
        for s in raw_slices:
            st = "OPEN" if s.get("status") == "PLACED" else "REJECTED"
            if st == "OPEN":
                any_placed = True
            else:
                leg["last_error"] = s.get("message", "Slice rejected")
            slice_records.append({
                "order_id": str(s.get("order_id", "")),
                "qty": int(s.get("qty", 0)),
                "filled_qty": 0,
                "avg_price": 0.0,
                "status": st,
            })

        if not any_placed:
            return None

        pending_rec = {
            "level": level,
            "lots": lots,
            "qty": qty,
            "limit_price": clean_limit,
            "status": "OPEN",
            "filled_qty": 0,
            "avg_fill_price": 0.0,
            "slices": slice_records,
            "placed_at": datetime.now(IST).strftime("%H:%M:%S"),
        }
        print(
            f"[NiftyMartingaleBuy] 📌 LIVE XTS BUY LIMIT Armed: {side} L{level} "
            f"{qty} qty ({len(slice_records)} slice(s)) @ ₹{clean_limit:.2f}"
        )
        return pending_rec

    async def _arm_upcoming_limit_orders(self, side: str) -> None:
        """Ensures up to `preplace_levels_ahead` (2) next levels are armed concurrently as resting BUY LIMIT orders."""
        leg = self._get_leg(side)
        if leg["state"] != "IN_TRADE" or self._exit_in_flight.get(side):
            return

        curr_lvl = int(leg.get("current_level", 0))
        if curr_lvl <= 0 or curr_lvl >= self.depth_cap:
            return

        pending_by_lvl = {int(p["level"]): p for p in leg.get("pending_orders", []) if p.get("status") in ("OPEN", "PARTIAL")}

        # Anchor price chain from the latest filled level (or already-armed previous level)
        prev_price = float(leg.get("last_fill_price") or leg.get("p0") or 0.0)
        if prev_price <= 0:
            return

        max_target_lvl = min(self.depth_cap, curr_lvl + self.preplace_levels_ahead)
        to_place: List[Tuple[int, float]] = []
        for target_lvl in range(curr_lvl + 1, max_target_lvl + 1):
            if target_lvl in pending_by_lvl:
                prev_price = float(pending_by_lvl[target_lvl]["limit_price"])
                continue
            next_limit = max(0.05, round_to_tick(prev_price - self.step_pts, 0.05))
            prev_price = next_limit
            to_place.append((target_lvl, next_limit))

        if not to_place or self._exit_in_flight.get(side) or leg["state"] != "IN_TRADE":
            return

        results = await asyncio.gather(
            *[self._place_resting_limit_order(side, lvl, lim) for lvl, lim in to_place],
            return_exceptions=True,
        )
        changed = False
        for rec in results:
            if isinstance(rec, dict):
                if self._exit_in_flight.get(side) or leg["state"] != "IN_TRADE":
                    # Exit fired while limit arming was in flight: cancel these newly armed resting limits immediately
                    for sl in rec.get("slices", []):
                        oid_str = str(sl.get("order_id", ""))
                        if oid_str.isdigit() and not self.is_paper:
                            asyncio.create_task(xts_client.cancel_order(int(oid_str)))
                else:
                    leg["pending_orders"].append(rec)
                    changed = True

        if changed:
            self._save_persisted_state()

    async def _execute_l1_entry(self, side: str, trigger_ltp: float) -> bool:
        """Executes fresh L1 BUY (1 lot = 65 qty) with MPO and records actual broker fill price."""
        leg = self._get_leg(side)
        if not leg.get("symbol"):
            if self.locked_atm_strike is None:
                return False
            sym, tok, fs = self.resolve_contract_symbol(self.locked_atm_strike, side)
            leg["strike"] = self.locked_atm_strike
            leg["symbol"] = sym
            leg["token"] = tok
            leg["fyers_symbol"] = fs

        if trigger_ltp <= 0:
            return False

        qty = self.base_schedule[0] * self.lot_size
        req = OrderRequest(
            symbol=leg["symbol"],
            action="BUY",
            qty=qty,
            lots=self.base_schedule[0],
            order_type="LIMIT",
            limit_price=None,  # MPO immediate execution
            current_ltp=trigger_ltp,
            product_type="INTRADAY",
            instrument="NIFTY",
            strike=leg["strike"],
            opt_type=side,
            is_paper=self.is_paper,
            use_hedge=False,
            tag=f"MARTINGALE_{side}_L1_BUY",
        )
        res = await execution_engine.execute_order(req)
        slices = res.get("slices", []) if isinstance(res, dict) else []
        if not res.get("success") or not slices:
            err_msg = res.get("message", "L1 order failed") if isinstance(res, dict) else "L1 order failed"
            leg["last_error"] = err_msg
            leg["enabled"] = False
            self.last_status_message = f"❌ {side} L1 Entry Failed: {err_msg}"
            self._save_persisted_state()
            return False

        fill_info = await execution_engine.resolve_order_fills(
            slices=slices,
            fallback_ltp=trigger_ltp,
            is_paper=self.is_paper,
            wait_seconds=1.5,
        )
        filled_qty = int(fill_info.get("filled_qty", 0))
        if filled_qty <= 0:
            # Cancel unfilled L1 MPO if rejected or timed out without fill
            for oid in fill_info.get("open_order_ids", []):
                await xts_client.cancel_order(oid)
            leg["last_error"] = "L1 order did not fill at broker (auto-paused)."
            leg["enabled"] = False
            self.last_status_message = f"❌ {side} L1 order did not fill at broker. {side} paused."
            self._save_persisted_state()
            return False

        actual_fill = float(fill_info.get("avg_fill_price") or trigger_ltp)
        leg["accumulated_levels"] = []
        leg["pending_orders"] = []
        leg["pending_sell_order"] = None
        leg["cycle_realized_pnl"] = 0.0
        leg["cycle_sold_qty"] = 0
        leg["reentry_ref_price"] = 0.0
        leg["reentry_upper_price"] = 0.0
        leg["reentry_lower_price"] = 0.0

        self._apply_level_fill(side, 1, filled_qty // self.lot_size, filled_qty, actual_fill)
        await asyncio.gather(
            self._arm_upcoming_limit_orders(side),
            self._sync_target_sell_order(side),
        )
        self._save_persisted_state()
        return True

    async def _place_resting_sell_order(
        self, side: str, level: int, qty: int, limit_price: float
    ) -> Optional[Dict[str, Any]]:
        """Places a resting Target SELL LIMIT order (auto-sliced if qty > 1625) for the entire open leg qty."""
        leg = self._get_leg(side)
        if qty <= 0 or limit_price <= 0:
            return None
        lots = max(1, qty // self.lot_size)
        clean_limit = max(0.05, round_to_tick(limit_price, 0.05))
        sym = leg["symbol"]
        strike = leg["strike"]

        if self.is_paper:
            slices = execution_engine.slice_order_qty("NIFTY", qty, strike, sym)
            sell_rec = {
                "level": level,
                "lots": lots,
                "qty": qty,
                "limit_price": clean_limit,
                "status": "OPEN",
                "filled_qty": 0,
                "avg_fill_price": 0.0,
                "slices": [
                    {
                        "order_id": f"PAPER-SELL-L{level}-{i+1}-{int(time.time()*1000)%100000}",
                        "qty": sq,
                        "filled_qty": 0,
                        "avg_price": 0.0,
                        "status": "OPEN",
                    }
                    for i, sq in enumerate(slices)
                ],
                "placed_at": datetime.now(IST).strftime("%H:%M:%S"),
            }
            print(
                f"[NiftyMartingaleBuy] 📝 PAPER SELL LIMIT Target Armed: {side} L{level} "
                f"{qty} qty ({len(slices)} slice(s): {slices}) @ ₹{clean_limit:.2f}"
            )
            return sell_rec

        req = OrderRequest(
            symbol=sym,
            action="SELL",
            qty=qty,
            lots=lots,
            order_type="LIMIT",
            limit_price=clean_limit,
            current_ltp=clean_limit,
            product_type="INTRADAY",
            instrument="NIFTY",
            strike=strike,
            opt_type=side,
            is_paper=False,
            use_hedge=False,
            tag=f"MARTINGALE_{side}_L{level}_TARGET_SELL_LIMIT",
        )
        res = await execution_engine.execute_order(req)
        raw_slices = res.get("slices", []) if isinstance(res, dict) else []
        if not res.get("success") or not raw_slices:
            err = res.get("message", "Target SELL LIMIT placement failed") if isinstance(res, dict) else "Order error"
            leg["last_error"] = err
            print(f"[NiftyMartingaleBuy] ❌ Failed to arm {side} L{level} SELL LIMIT @ ₹{clean_limit:.2f}: {err}")
            return None

        slice_records = []
        any_placed = False
        for s in raw_slices:
            st = "OPEN" if s.get("status") == "PLACED" else "REJECTED"
            if st == "OPEN":
                any_placed = True
            else:
                leg["last_error"] = s.get("message", "Target SELL slice rejected")
            slice_records.append({
                "order_id": str(s.get("order_id", "")),
                "qty": int(s.get("qty", 0)),
                "filled_qty": 0,
                "avg_price": 0.0,
                "status": st,
            })

        if not any_placed:
            return None

        if self._exit_in_flight.get(side) or leg["state"] != "IN_TRADE":
            for sl in slice_records:
                oid_str = str(sl.get("order_id", ""))
                if oid_str.isdigit() and sl.get("status") == "OPEN":
                    asyncio.create_task(xts_client.cancel_order(int(oid_str)))
            return None

        sell_rec = {
            "level": level,
            "lots": lots,
            "qty": qty,
            "limit_price": clean_limit,
            "status": "OPEN",
            "filled_qty": 0,
            "avg_fill_price": 0.0,
            "slices": slice_records,
            "placed_at": datetime.now(IST).strftime("%H:%M:%S"),
        }
        print(
            f"[NiftyMartingaleBuy] 🎯 LIVE XTS SELL LIMIT Target Armed: {side} L{level} "
            f"{qty} qty ({len(slice_records)} slice(s)) @ ₹{clean_limit:.2f}"
        )
        return sell_rec

    async def _cancel_pending_sell_order_safely(
        self, side: str, reconcile_fills: bool = True
    ) -> Tuple[bool, int, float]:
        """
        Cancels the active resting Target SELL LIMIT order on XTS (or Paper) concurrently.
        Returns (fully_cancelled, newly_sold_qty, avg_sell_price) so race fills are never missed.
        """
        leg = self._get_leg(side)
        ps = leg.get("pending_sell_order")
        if not ps or ps.get("status") not in ("OPEN", "PARTIAL"):
            leg["pending_sell_order"] = None
            return True, 0, 0.0

        if self.is_paper:
            ps["status"] = "CANCELLED"
            leg["pending_sell_order"] = None
            print(
                f"[NiftyMartingaleBuy] 🧹 PAPER: Cancelled prev Target SELL LIMIT on {side} "
                f"({ps.get('qty')} qty @ ₹{float(ps.get('limit_price') or 0.0):.2f})."
            )
            return True, 0, 0.0

        async def _send_cancels():
            tasks = []
            for sl in ps.get("slices", []):
                oid_str = str(sl.get("order_id", ""))
                if oid_str.isdigit() and sl.get("status") in ("OPEN", "PARTIALLY_FILLED"):
                    tasks.append(xts_client.cancel_order(int(oid_str)))
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)

        await _send_cancels()

        newly_sold_qty = 0
        newly_sold_val = 0.0

        if reconcile_fills:
            for attempt in range(2):
                orders = await xts_client.get_orders(force=True)
                by_id: Dict[int, Dict] = {}
                for o in orders:
                    try:
                        oid = int(o.get("AppOrderID") or 0)
                        if oid:
                            by_id[oid] = xts_client.parse_order_record(o)
                    except Exception:
                        continue

                still_open = False
                for sl in ps.get("slices", []):
                    oid_str = str(sl.get("order_id", ""))
                    if not oid_str.isdigit():
                        continue
                    rec = by_id.get(int(oid_str))
                    if not rec:
                        continue
                    prev_f = int(sl.get("filled_qty", 0))
                    curr_f = int(rec.get("filled_qty", 0))
                    if curr_f > prev_f:
                        delta = curr_f - prev_f
                        sl_avg = float(rec.get("avg_price") or ps["limit_price"])
                        newly_sold_qty += delta
                        newly_sold_val += delta * sl_avg
                        sl["filled_qty"] = curr_f
                        sl["avg_price"] = sl_avg
                    sl["status"] = rec["status"]
                    if rec["status"] in ("OPEN", "PARTIALLY_FILLED"):
                        still_open = True

                if not still_open:
                    break
                if attempt == 0:
                    await _send_cancels()
                else:
                    tot_f = sum(int(s.get("filled_qty", 0)) for s in ps.get("slices", []))
                    ps["filled_qty"] = tot_f
                    ps["status"] = "PARTIAL" if tot_f > 0 else "OPEN"
                    leg["last_error"] = f"Waiting for previous {side} SELL LIMIT cancel confirmation on XTS."
                    avg_px = round(newly_sold_val / newly_sold_qty, 2) if newly_sold_qty > 0 else 0.0
                    return False, newly_sold_qty, avg_px

        ps["status"] = "CANCELLED"
        leg["pending_sell_order"] = None
        avg_px = round(newly_sold_val / newly_sold_qty, 2) if newly_sold_qty > 0 else 0.0
        return True, newly_sold_qty, avg_px

    async def _apply_resting_sell_fill(
        self, side: str, sold_qty: int, fill_price: float, ps_record: Optional[Dict[str, Any]] = None
    ) -> bool:
        """
        Applies a partial or full fill of the resting Target SELL LIMIT order.
        Returns True if the leg was completely closed and transitioned to WAITING_REENTRY.
        """
        leg = self._get_leg(side)
        tot_qty = int(leg.get("total_qty") or 0)
        if sold_qty <= 0 or tot_qty <= 0:
            return False

        effective_sold = min(int(sold_qty), tot_qty)
        actual_exit_price = round(float(fill_price), 2)
        avg_entry = float(leg.get("exact_avg_price") or leg.get("weighted_avg_price") or 0.0)
        realized_delta = round((actual_exit_price - avg_entry) * effective_sold, 2)

        self.realized_pnl = round(self.realized_pnl + realized_delta, 2)
        leg["cycle_realized_pnl"] = round(float(leg.get("cycle_realized_pnl") or 0.0) + realized_delta, 2)
        leg["cycle_sold_qty"] = int(leg.get("cycle_sold_qty") or 0) + effective_sold

        peak_level = int(leg.get("current_level") or 0)
        p0_val = float(leg.get("p0") or 0.0)
        sym = leg["symbol"]
        strike = leg["strike"]

        self._deduct_open_qty(leg, effective_sold)

        if leg["total_qty"] > 0:
            leg["current_ltp"] = actual_exit_price
            self.last_status_message = (
                f"🎯 {side} Target SELL Partial Fill: {effective_sold} qty @ ₹{actual_exit_price:.2f} | "
                f"Remaining: {leg['total_qty']} qty"
            )
            print(f"[NiftyMartingaleBuy] {self.last_status_message}")
            return False

        # Full position sold via resting SELL LIMIT -> cancel pending BUY limits & reconcile any race BUY fills
        self._exit_in_flight[side] = True
        try:
            leg["pending_sell_order"] = None
            await self._cancel_pending_orders_safely(side, reconcile_fills=True)
        finally:
            self._exit_in_flight[side] = False

        if leg["total_qty"] > 0:
            # A BUY LIMIT race-filled at the exact instant of target exit -> stay IN_TRADE for remaining qty
            self._save_persisted_state()
            return False

        cycle_pnl = float(leg.get("cycle_realized_pnl") or realized_delta)
        cycle_qty = int(leg.get("cycle_sold_qty") or effective_sold)
        cycle_lots = max(1, cycle_qty // self.lot_size)

        trade_record = {
            "side": side,
            "strike": strike,
            "symbol": sym,
            "p0": p0_val,
            "exit_price": actual_exit_price,
            "weighted_avg_price": round(avg_entry, 2),
            "peak_level": peak_level,
            "total_lots": cycle_lots,
            "total_qty": cycle_qty,
            "reason": "TARGET_PROFIT",
            "net_pnl": cycle_pnl,
            "exit_time": datetime.now(IST).strftime("%H:%M:%S"),
        }
        self.trade_history.insert(0, trade_record)
        self.completed_cycles += 1

        leg["cycle_count"] += 1
        leg["last_exit_reason"] = "TARGET_PROFIT"
        leg["last_exit_time"] = trade_record["exit_time"]
        leg["current_ltp"] = actual_exit_price
        leg["last_error"] = None

        leg["current_level"] = 0
        leg["total_lots"] = 0
        leg["total_qty"] = 0
        leg["p0"] = 0.0
        leg["last_fill_price"] = 0.0
        leg["weighted_avg_price"] = 0.0
        leg["exact_avg_price"] = 0.0
        leg["dynamic_target_price"] = 0.0
        leg["sl_price"] = 0.0
        leg["next_trigger_price"] = 0.0
        leg["accumulated_levels"] = []
        leg["pending_sell_order"] = None
        leg["cycle_realized_pnl"] = 0.0
        leg["cycle_sold_qty"] = 0
        leg["pnl"] = 0.0

        leg["state"] = "WAITING_REENTRY"
        leg["reentry_ref_price"] = actual_exit_price
        leg["reentry_upper_price"] = round_to_tick(actual_exit_price + self.reentry_upper_pts, 0.05)
        leg["reentry_lower_price"] = max(0.05, round_to_tick(actual_exit_price - self.reentry_lower_pts, 0.05))
        self.last_status_message = (
            f"🎯 {side} Target SELL LIMIT Filled @ ₹{actual_exit_price:.2f} "
            f"(PnL: {'+' if cycle_pnl >= 0 else ''}₹{cycle_pnl:,.2f}). "
            f"Waiting Re-Entry: ≥ ₹{leg['reentry_upper_price']:.2f} or ≤ ₹{leg['reentry_lower_price']:.2f}"
        )
        print(f"[NiftyMartingaleBuy] {self.last_status_message}")
        self._save_persisted_state()
        return True

    async def _sync_target_sell_order(self, side: str) -> None:
        """
        Ensures a resting Target SELL LIMIT order is armed for the current open qty & target price.
        If level/qty/target changed, cancels the previous SELL LIMIT order first and places the new one.
        """
        leg = self._get_leg(side)
        if leg["state"] != "IN_TRADE" or int(leg.get("total_qty") or 0) <= 0 or self._exit_in_flight.get(side):
            return

        desired_qty = int(leg["total_qty"])
        desired_px = max(0.05, round_to_tick(float(leg.get("dynamic_target_price") or 0.0), 0.05))
        if desired_qty <= 0 or desired_px <= 0:
            return

        ps = leg.get("pending_sell_order")
        if ps and ps.get("status") in ("OPEN", "PARTIAL"):
            ps_remaining = int(ps.get("qty", 0)) - int(ps.get("filled_qty", 0))
            if ps_remaining == desired_qty and abs(float(ps.get("limit_price") or 0.0) - desired_px) < 0.001:
                return

            print(
                f"[NiftyMartingaleBuy] 🔄 Updating {side} Target SELL LIMIT: "
                f"cancelling prev ({ps_remaining} qty @ ₹{float(ps.get('limit_price') or 0.0):.2f}) -> "
                f"new ({desired_qty} qty @ ₹{desired_px:.2f})"
            )
            fully_cancelled, newly_sold, avg_sell_px = await self._cancel_pending_sell_order_safely(
                side, reconcile_fills=True
            )
            if newly_sold > 0:
                closed = await self._apply_resting_sell_fill(side, newly_sold, avg_sell_px, ps)
                if closed or leg["state"] != "IN_TRADE" or int(leg.get("total_qty") or 0) <= 0:
                    return
                desired_qty = int(leg["total_qty"])
                desired_px = max(0.05, round_to_tick(float(leg.get("dynamic_target_price") or 0.0), 0.05))

            if not fully_cancelled:
                self._save_persisted_state()
                return

        if leg["state"] != "IN_TRADE" or int(leg.get("total_qty") or 0) <= 0 or self._exit_in_flight.get(side):
            return

        curr_lvl = int(leg.get("current_level") or 1)
        new_ps = await self._place_resting_sell_order(side, curr_lvl, desired_qty, desired_px)
        if new_ps is not None:
            leg["pending_sell_order"] = new_ps
            leg["last_error"] = None
            self._save_persisted_state()

    async def _sync_pending_orders_for_leg(
        self, side: str, current_ltp: float, prefetched_orders: Optional[List[Dict]] = None
    ) -> None:
        """
        Syncs pending BUY LIMIT orders AND resting Target SELL LIMIT order:
        - In Paper mode: fills OPEN BUY LIMIT orders whenever 0 < current_ltp <= limit_price,
          then cancels prev SELL LIMIT and arms updated SELL LIMIT.
        - In Live XTS mode: reads actual order status & OrderAverageTradedPrice from XTS for both
          BUY LIMITs and the resting Target SELL LIMIT.
        """
        leg = self._get_leg(side)
        open_pendings = [p for p in leg.get("pending_orders", []) if p.get("status") in ("OPEN", "PARTIAL")]
        ps = leg.get("pending_sell_order")
        has_open_sell = bool(ps and ps.get("status") in ("OPEN", "PARTIAL"))
        if not open_pendings and not has_open_sell:
            return

        open_pendings.sort(key=lambda x: int(x["level"]))
        any_buy_filled = False

        if self.is_paper:
            if current_ltp <= 0:
                return
            for p in open_pendings:
                if current_ltp <= float(p["limit_price"]):
                    fill_px = float(p["limit_price"])
                    req = OrderRequest(
                        symbol=leg["symbol"],
                        action="BUY",
                        qty=int(p["qty"]),
                        lots=int(p["lots"]),
                        order_type="LIMIT",
                        limit_price=fill_px,
                        current_ltp=fill_px,
                        product_type="INTRADAY",
                        instrument="NIFTY",
                        strike=leg["strike"],
                        opt_type=side,
                        is_paper=True,
                        use_hedge=False,
                        tag=f"MARTINGALE_{side}_L{p['level']}_BUY_LIMIT",
                    )
                    await execution_engine.execute_order(req)
                    p["status"] = "FILLED"
                    p["filled_qty"] = int(p["qty"])
                    p["avg_fill_price"] = fill_px
                    for sl in p.get("slices", []):
                        sl["status"] = "FILLED"
                        sl["filled_qty"] = int(sl["qty"])
                        sl["avg_price"] = fill_px
                    self._apply_level_fill(side, int(p["level"]), int(p["lots"]), int(p["qty"]), fill_px)
                    any_buy_filled = True
        else:
            orders = prefetched_orders if prefetched_orders is not None else await xts_client.get_orders(force=True)
            by_id: Dict[int, Dict] = {}
            for o in orders:
                try:
                    oid = int(o.get("AppOrderID") or 0)
                    if oid:
                        by_id[oid] = xts_client.parse_order_record(o)
                except Exception:
                    continue

            for p in open_pendings:
                newly_filled_qty = 0
                newly_filled_val = 0.0
                all_terminal = True
                tot_filled_so_far = 0
                tot_val_so_far = 0.0

                for sl in p.get("slices", []):
                    oid_str = str(sl.get("order_id", ""))
                    if not oid_str.isdigit():
                        continue
                    rec = by_id.get(int(oid_str))
                    if not rec:
                        all_terminal = False
                        continue

                    prev_sl_filled = int(sl.get("filled_qty", 0))
                    curr_sl_filled = int(rec.get("filled_qty", 0))
                    sl_avg = float(rec.get("avg_price") or p["limit_price"])
                    sl["status"] = rec["status"]
                    if curr_sl_filled > prev_sl_filled:
                        delta = curr_sl_filled - prev_sl_filled
                        newly_filled_qty += delta
                        newly_filled_val += delta * sl_avg
                        sl["filled_qty"] = curr_sl_filled
                        sl["avg_price"] = sl_avg

                    tot_filled_so_far += int(sl.get("filled_qty", 0))
                    tot_val_so_far += int(sl.get("filled_qty", 0)) * float(sl.get("avg_price") or p["limit_price"])
                    if rec["status"] in ("OPEN", "PARTIALLY_FILLED"):
                        all_terminal = False

                p["filled_qty"] = tot_filled_so_far
                if tot_filled_so_far > 0:
                    p["avg_fill_price"] = round(tot_val_so_far / tot_filled_so_far, 2)

                if newly_filled_qty > 0:
                    delta_avg = round(newly_filled_val / newly_filled_qty, 2)
                    self._apply_level_fill(
                        side,
                        int(p["level"]),
                        max(1, newly_filled_qty // self.lot_size),
                        newly_filled_qty,
                        delta_avg,
                    )
                    any_buy_filled = True

                if tot_filled_so_far >= int(p["qty"]):
                    p["status"] = "FILLED"
                elif all_terminal and tot_filled_so_far == 0:
                    p["status"] = "CANCELLED"
                elif tot_filled_so_far > 0:
                    p["status"] = "PARTIAL"

            # Sync resting Target SELL LIMIT order
            if has_open_sell and ps is not None:
                newly_sold_qty = 0
                newly_sold_val = 0.0
                sell_all_terminal = True
                tot_sold_so_far = 0
                tot_sold_val_so_far = 0.0

                for sl in ps.get("slices", []):
                    oid_str = str(sl.get("order_id", ""))
                    if not oid_str.isdigit():
                        continue
                    rec = by_id.get(int(oid_str))
                    if not rec:
                        sell_all_terminal = False
                        continue

                    prev_f = int(sl.get("filled_qty", 0))
                    curr_f = int(rec.get("filled_qty", 0))
                    sl_avg = float(rec.get("avg_price") or ps["limit_price"])
                    sl["status"] = rec["status"]
                    if curr_f > prev_f:
                        delta = curr_f - prev_f
                        newly_sold_qty += delta
                        newly_sold_val += delta * sl_avg
                        sl["filled_qty"] = curr_f
                        sl["avg_price"] = sl_avg

                    tot_sold_so_far += int(sl.get("filled_qty", 0))
                    tot_sold_val_so_far += int(sl.get("filled_qty", 0)) * float(sl.get("avg_price") or ps["limit_price"])
                    if rec["status"] in ("OPEN", "PARTIALLY_FILLED"):
                        sell_all_terminal = False

                ps["filled_qty"] = tot_sold_so_far
                if tot_sold_so_far > 0:
                    ps["avg_fill_price"] = round(tot_sold_val_so_far / tot_sold_so_far, 2)

                if tot_sold_so_far >= int(ps["qty"]):
                    ps["status"] = "FILLED"
                elif sell_all_terminal and tot_sold_so_far == 0:
                    ps["status"] = "CANCELLED"
                    leg["pending_sell_order"] = None
                elif tot_sold_so_far > 0:
                    ps["status"] = "PARTIAL"

                if newly_sold_qty > 0:
                    delta_sell_avg = round(newly_sold_val / newly_sold_qty, 2)
                    closed = await self._apply_resting_sell_fill(side, newly_sold_qty, delta_sell_avg, ps)
                    if closed or leg["state"] != "IN_TRADE":
                        leg["pending_orders"] = [
                            p for p in leg.get("pending_orders", []) if p.get("status") in ("OPEN", "PARTIAL")
                        ]
                        return

        # Prune closed pending BUY orders from active list
        leg["pending_orders"] = [p for p in leg.get("pending_orders", []) if p.get("status") in ("OPEN", "PARTIAL")]

        if any_buy_filled:
            await asyncio.gather(
                self._arm_upcoming_limit_orders(side),
                self._sync_target_sell_order(side),
            )
            self._save_persisted_state()

    async def _cancel_pending_orders_safely(self, side: str, reconcile_fills: bool = True) -> None:
        """
        Cancels ALL open/partial resting BUY LIMIT orders on XTS for this leg concurrently (ZERO artificial sleep).
        Optionally reconciles order book after cancellation so any simultaneous flash fill is captured.
        """
        leg = self._get_leg(side)
        open_pendings = [p for p in leg.get("pending_orders", []) if p.get("status") in ("OPEN", "PARTIAL")]
        if not open_pendings:
            leg["pending_orders"] = []
            return

        if self.is_paper:
            for p in open_pendings:
                p["status"] = "CANCELLED"
            leg["pending_orders"] = []
            print(f"[NiftyMartingaleBuy] 🧹 PAPER: Cancelled {len(open_pendings)} pending BUY LIMIT order(s) on {side}.")
            return

        cancel_tasks = []
        for p in open_pendings:
            for sl in p.get("slices", []):
                oid_str = str(sl.get("order_id", ""))
                if oid_str.isdigit() and sl.get("status") in ("OPEN", "PARTIALLY_FILLED"):
                    cancel_tasks.append(xts_client.cancel_order(int(oid_str)))

        if cancel_tasks:
            await asyncio.gather(*cancel_tasks, return_exceptions=True)

        if reconcile_fills:
            orders = await xts_client.get_orders(force=True)
            by_id: Dict[int, Dict] = {}
            for o in orders:
                try:
                    oid = int(o.get("AppOrderID") or 0)
                    if oid:
                        by_id[oid] = xts_client.parse_order_record(o)
                except Exception:
                    continue

            open_pendings.sort(key=lambda x: int(x["level"]))
            for p in open_pendings:
                newly_filled_qty = 0
                newly_filled_val = 0.0
                for sl in p.get("slices", []):
                    oid_str = str(sl.get("order_id", ""))
                    if not oid_str.isdigit():
                        continue
                    rec = by_id.get(int(oid_str))
                    if not rec:
                        continue
                    prev_f = int(sl.get("filled_qty", 0))
                    curr_f = int(rec.get("filled_qty", 0))
                    if curr_f > prev_f:
                        delta = curr_f - prev_f
                        sl_avg = float(rec.get("avg_price") or p["limit_price"])
                        newly_filled_qty += delta
                        newly_filled_val += delta * sl_avg
                        sl["filled_qty"] = curr_f
                        sl["avg_price"] = sl_avg
                    sl["status"] = rec["status"]

                if newly_filled_qty > 0:
                    delta_avg = round(newly_filled_val / newly_filled_qty, 2)
                    print(
                        f"[NiftyMartingaleBuy] ⚠️ Race Fill Detected on {side} L{p['level']} before cancel: "
                        f"+{newly_filled_qty} qty @ ₹{delta_avg:.2f}. Reconciling before exit."
                    )
                    self._apply_level_fill(
                        side,
                        int(p["level"]),
                        max(1, newly_filled_qty // self.lot_size),
                        newly_filled_qty,
                        delta_avg,
                    )
                p["status"] = "CANCELLED"
        else:
            for p in open_pendings:
                p["status"] = "CANCELLED"

        leg["pending_orders"] = []

    async def _close_leg_unlocked(self, side: str, reason: str, exit_ltp: float) -> None:
        """Cancels resting BUY & SELL LIMIT orders safely (reconciling race fills) and fires MPO exit if qty remains."""
        leg = self._get_leg(side)
        self._exit_in_flight[side] = True
        try:
            ps = leg.get("pending_sell_order")
            has_open_sell = bool(ps and ps.get("status") in ("OPEN", "PARTIAL"))

            if self.is_paper:
                if reason != "TARGET_PROFIT":
                    await asyncio.gather(
                        self._cancel_pending_orders_safely(side, reconcile_fills=False),
                        self._cancel_pending_sell_order_safely(side, reconcile_fills=False),
                    )
            else:
                if reason != "TARGET_PROFIT":
                    (_, (sell_cancelled, newly_sold, avg_sell_px)) = await asyncio.gather(
                        self._cancel_pending_orders_safely(side, reconcile_fills=(reason != "SL_HIT")),
                        self._cancel_pending_sell_order_safely(side, reconcile_fills=True),
                    )
                else:
                    sell_cancelled, newly_sold, avg_sell_px = await self._cancel_pending_sell_order_safely(
                        side, reconcile_fills=True
                    )

                if newly_sold > 0:
                    eff_sold = min(newly_sold, int(leg.get("total_qty") or 0))
                    if eff_sold > 0:
                        avg_e = float(leg.get("exact_avg_price") or leg.get("weighted_avg_price") or 0.0)
                        r_delta = round((avg_sell_px - avg_e) * eff_sold, 2)
                        self.realized_pnl = round(self.realized_pnl + r_delta, 2)
                        leg["cycle_realized_pnl"] = round(float(leg.get("cycle_realized_pnl") or 0.0) + r_delta, 2)
                        leg["cycle_sold_qty"] = int(leg.get("cycle_sold_qty") or 0) + eff_sold
                        peak_lvl_race = int(leg.get("current_level") or 0)
                        p0_race = float(leg.get("p0") or 0.0)
                        sym_race = leg["symbol"]
                        strike_race = leg["strike"]
                        self._deduct_open_qty(leg, eff_sold)

                        if leg["total_qty"] <= 0:
                            if reason == "TARGET_PROFIT":
                                await self._cancel_pending_orders_safely(side, reconcile_fills=True)
                            if leg["total_qty"] <= 0:
                                tot_c_pnl = float(leg.get("cycle_realized_pnl") or r_delta)
                                tot_c_qty = int(leg.get("cycle_sold_qty") or eff_sold)
                                tot_c_lots = max(1, tot_c_qty // self.lot_size)
                                tr_rec = {
                                    "side": side,
                                    "strike": strike_race,
                                    "symbol": sym_race,
                                    "p0": p0_race,
                                    "exit_price": round(avg_sell_px, 2),
                                    "weighted_avg_price": round(avg_e, 2),
                                    "peak_level": peak_lvl_race,
                                    "total_lots": tot_c_lots,
                                    "total_qty": tot_c_qty,
                                    "reason": reason,
                                    "net_pnl": tot_c_pnl,
                                    "exit_time": datetime.now(IST).strftime("%H:%M:%S"),
                                }
                                self.trade_history.insert(0, tr_rec)
                                leg["cycle_count"] += 1
                                leg["last_exit_reason"] = reason
                                leg["last_exit_time"] = tr_rec["exit_time"]
                                leg["current_ltp"] = round(avg_sell_px, 2)
                                leg["last_error"] = None
                                leg["current_level"] = 0
                                leg["total_lots"] = 0
                                leg["total_qty"] = 0
                                leg["p0"] = 0.0
                                leg["last_fill_price"] = 0.0
                                leg["weighted_avg_price"] = 0.0
                                leg["exact_avg_price"] = 0.0
                                leg["dynamic_target_price"] = 0.0
                                leg["sl_price"] = 0.0
                                leg["next_trigger_price"] = 0.0
                                leg["accumulated_levels"] = []
                                leg["pending_sell_order"] = None
                                leg["cycle_realized_pnl"] = 0.0
                                leg["cycle_sold_qty"] = 0
                                leg["pnl"] = 0.0
                                if reason == "TARGET_PROFIT":
                                    self.completed_cycles += 1
                                    leg["state"] = "WAITING_REENTRY"
                                    leg["reentry_ref_price"] = round(avg_sell_px, 2)
                                    leg["reentry_upper_price"] = round_to_tick(avg_sell_px + self.reentry_upper_pts, 0.05)
                                    leg["reentry_lower_price"] = max(0.05, round_to_tick(avg_sell_px - self.reentry_lower_pts, 0.05))
                                elif reason == "SL_HIT":
                                    self.stop_losses_hit += 1
                                    leg["state"] = "STOPPED_OUT"
                                    leg["enabled"] = False
                                elif reason == "MAX_LOSS_CAP":
                                    self.stop_losses_hit += 1
                                    leg["state"] = "IDLE"
                                else:
                                    leg["state"] = "IDLE"
                                    leg["enabled"] = False
                                self._save_persisted_state()
                                return

                if not sell_cancelled:
                    self._exit_retry_after[side] = time.time() + 0.5
                    self._save_persisted_state()
                    return

            if leg["state"] != "IN_TRADE" or leg["total_qty"] <= 0:
                if reason == "TARGET_PROFIT":
                    await self._cancel_pending_orders_safely(side, reconcile_fills=False)
                leg["pending_sell_order"] = None
                if reason in ("MANUAL_EXIT", "STOP_AND_SQUARE_OFF", "EOD_SQUAREOFF"):
                    leg["enabled"] = False
                    if leg["state"] != "STOPPED_OUT":
                        leg["state"] = "IDLE"
                self._save_persisted_state()
                return

            tot_qty = int(leg["total_qty"])
            tot_lots = int(leg["total_lots"])
            sym = leg["symbol"]
            fallback_px = exit_ltp if exit_ltp > 0 else float(leg.get("current_ltp") or leg.get("last_fill_price") or 1.0)

            paper_sell_limit = None
            if self.is_paper and reason == "TARGET_PROFIT" and has_open_sell and ps is not None:
                paper_sell_limit = float(ps.get("limit_price") or fallback_px)
                fallback_px = paper_sell_limit

            exit_req = OrderRequest(
                symbol=sym,
                action="SELL",
                qty=tot_qty,
                lots=tot_lots,
                order_type="LIMIT",
                limit_price=paper_sell_limit,
                current_ltp=fallback_px,
                product_type="INTRADAY",
                instrument="NIFTY",
                strike=leg["strike"],
                opt_type=side,
                is_paper=self.is_paper,
                use_hedge=False,
                tag=f"MARTINGALE_{side}_EXIT_{reason}",
            )

            if reason == "TARGET_PROFIT":
                # Fire Target SELL and cancel resting BUY LIMIT orders AT THE EXACT SAME INSTANT!
                res, _ = await asyncio.gather(
                    execution_engine.execute_order(exit_req),
                    self._cancel_pending_orders_safely(side, reconcile_fills=False),
                )
            else:
                res = await execution_engine.execute_order(exit_req)

            slices = res.get("slices", []) if isinstance(res, dict) else []
            if not isinstance(res, dict) or not res.get("success") or not slices:
                err_msg = res.get("message", "Exit order rejected by broker") if isinstance(res, dict) else "Exit order failed"
                leg["last_error"] = f"{reason} Exit Failed: {err_msg}"
                self._exit_retry_after[side] = time.time() + 1.5
                print(f"[NiftyMartingaleBuy] ❌ {side} {reason} Exit FAILED: {err_msg}")
                self._save_persisted_state()
                return

            fill_info = await execution_engine.resolve_order_fills(
                slices=slices,
                fallback_ltp=fallback_px,
                is_paper=self.is_paper,
                wait_seconds=1.5,
            )
            filled_qty = int(fill_info.get("filled_qty", 0))
            if filled_qty <= 0:
                for oid in fill_info.get("open_order_ids", []):
                    await xts_client.cancel_order(oid)
                leg["last_error"] = f"{reason} Exit did not fill at broker (will retry)."
                self._exit_retry_after[side] = time.time() + 1.5
                print(f"[NiftyMartingaleBuy] ⚠️ {side} {reason} Exit did not fill yet (0/{tot_qty}). Keeping IN_TRADE.")
                self._save_persisted_state()
                return

            actual_exit_price = float(fill_info.get("avg_fill_price") or fallback_px)
            avg_entry = float(leg.get("exact_avg_price") or leg["weighted_avg_price"])
            net_leg_pnl = round((actual_exit_price - avg_entry) * filled_qty, 2)
            self.realized_pnl = round(self.realized_pnl + net_leg_pnl, 2)
            leg["cycle_realized_pnl"] = round(float(leg.get("cycle_realized_pnl") or 0.0) + net_leg_pnl, 2)
            leg["cycle_sold_qty"] = int(leg.get("cycle_sold_qty") or 0) + filled_qty

            if self.is_paper and reason == "TARGET_PROFIT" and has_open_sell and ps is not None:
                ps["status"] = "FILLED"
                ps["filled_qty"] = filled_qty
                ps["avg_fill_price"] = actual_exit_price
                leg["pending_sell_order"] = None

            if filled_qty < tot_qty:
                # Partial exit fill: keep remaining qty in IN_TRADE so position is never orphaned
                self._deduct_open_qty(leg, filled_qty)
                leg["last_error"] = f"Partial {reason} exit filled {filled_qty}/{tot_qty} qty @ ₹{actual_exit_price:.2f}."
                self._exit_retry_after[side] = time.time() + 0.5
                print(f"[NiftyMartingaleBuy] ⚠️ {leg['last_error']}")
                self._save_persisted_state()
                return

            total_cycle_pnl = float(leg.get("cycle_realized_pnl") or net_leg_pnl)
            total_cycle_qty = int(leg.get("cycle_sold_qty") or tot_qty)
            total_cycle_lots = max(1, total_cycle_qty // self.lot_size)

            trade_record = {
                "side": side,
                "strike": leg["strike"],
                "symbol": sym,
                "p0": leg["p0"],
                "exit_price": actual_exit_price,
                "weighted_avg_price": round(avg_entry, 2),
                "peak_level": leg["current_level"],
                "total_lots": total_cycle_lots,
                "total_qty": total_cycle_qty,
                "reason": reason,
                "net_pnl": total_cycle_pnl,
                "exit_time": datetime.now(IST).strftime("%H:%M:%S"),
            }
            self.trade_history.insert(0, trade_record)

            leg["cycle_count"] += 1
            leg["last_exit_reason"] = reason
            leg["last_exit_time"] = trade_record["exit_time"]
            leg["current_ltp"] = actual_exit_price
            leg["last_error"] = None

            # Clear open position counters
            leg["current_level"] = 0
            leg["total_lots"] = 0
            leg["total_qty"] = 0
            leg["p0"] = 0.0
            leg["last_fill_price"] = 0.0
            leg["weighted_avg_price"] = 0.0
            leg["exact_avg_price"] = 0.0
            leg["dynamic_target_price"] = 0.0
            leg["sl_price"] = 0.0
            leg["next_trigger_price"] = 0.0
            leg["accumulated_levels"] = []
            leg["pending_sell_order"] = None
            leg["cycle_realized_pnl"] = 0.0
            leg["cycle_sold_qty"] = 0
            leg["pnl"] = 0.0

            if reason == "TARGET_PROFIT":
                self.completed_cycles += 1
                leg["state"] = "WAITING_REENTRY"
                leg["reentry_ref_price"] = round(actual_exit_price, 2)
                leg["reentry_upper_price"] = round_to_tick(actual_exit_price + self.reentry_upper_pts, 0.05)
                leg["reentry_lower_price"] = max(0.05, round_to_tick(actual_exit_price - self.reentry_lower_pts, 0.05))
                self.last_status_message = (
                    f"🎯 {side} Target Booked @ ₹{actual_exit_price:.2f} (PnL: {'+' if total_cycle_pnl >= 0 else ''}₹{total_cycle_pnl:,.2f}). "
                    f"Waiting Re-Entry: ≥ ₹{leg['reentry_upper_price']:.2f} or ≤ ₹{leg['reentry_lower_price']:.2f}"
                )
                print(f"[NiftyMartingaleBuy] {self.last_status_message}")

            elif reason == "SL_HIT":
                self.stop_losses_hit += 1
                leg["state"] = "STOPPED_OUT"
                leg["enabled"] = False
                leg["reentry_ref_price"] = 0.0
                leg["reentry_upper_price"] = 0.0
                leg["reentry_lower_price"] = 0.0
                self.last_status_message = (
                    f"🛑 {side} HARD SL HIT @ ₹{actual_exit_price:.2f} (PnL: -₹{abs(total_cycle_pnl):,.2f}). "
                    f"{side} halted until manually restarted."
                )
                print(f"[NiftyMartingaleBuy] {self.last_status_message}")

            elif reason == "MAX_LOSS_CAP":
                self.stop_losses_hit += 1
                leg["state"] = "IDLE"
                leg["reentry_ref_price"] = 0.0
                leg["reentry_upper_price"] = 0.0
                leg["reentry_lower_price"] = 0.0
                self.last_status_message = (
                    f"🛑 {side} MAX LOSS CAP (-₹{self.max_loss_per_leg:,.0f}) @ ₹{actual_exit_price:.2f} "
                    f"(PnL: -₹{abs(total_cycle_pnl):,.2f}). Booked leg & restarting L1."
                )
                print(f"[NiftyMartingaleBuy] {self.last_status_message}")

            else:  # MANUAL_EXIT, STOP_AND_SQUARE_OFF, EOD_SQUAREOFF
                leg["state"] = "IDLE"
                leg["enabled"] = False
                leg["reentry_ref_price"] = 0.0
                leg["reentry_upper_price"] = 0.0
                leg["reentry_lower_price"] = 0.0
                self.last_status_message = f"⏹️ {side} Closed ({reason}) @ ₹{actual_exit_price:.2f} | PnL: ₹{total_cycle_pnl:,.2f}"
                print(f"[NiftyMartingaleBuy] {self.last_status_message}")

            self._save_persisted_state()
        finally:
            self._exit_in_flight[side] = False

    async def exit_leg(self, side: str, reason: str = "MANUAL_EXIT") -> Dict[str, Any]:
        """Thread-safe manual exit for CE, PE, or BOTH."""
        sides = ["CE", "PE"] if side.upper() == "BOTH" else [side.upper()]
        for s in sides:
            if s not in ("CE", "PE"):
                continue
            async with self._leg_locks[s]:
                leg = self._get_leg(s)
                await self._close_leg_unlocked(s, reason, float(leg.get("current_ltp") or 0.0))
        return self.get_status()

    async def stop_and_square_off(self) -> Dict[str, Any]:
        """One-click global Stop Automation & Square Off Open Positions."""
        async with self._global_lock:
            self.is_active = False
            for s in ("CE", "PE"):
                async with self._leg_locks[s]:
                    leg = self._get_leg(s)
                    leg["enabled"] = False
                    await self._close_leg_unlocked(s, "STOP_AND_SQUARE_OFF", float(leg.get("current_ltp") or 0.0))
            self.state = "IDLE"
            self.last_status_message = "🛑 Automation STOPPED. Pending orders cancelled & all open positions squared off."
            self._save_persisted_state()
        return self.get_status()

    async def set_trade_mode(self, mode: str) -> Dict[str, Any]:
        """
        Handles separate side trading buttons:
        - 'CE_ONLY': Enables CE, pauses PE (without closing open PE unless exited) or enables selected side
        - 'PE_ONLY': Enables PE, disables new entries on CE
        - 'BOTH': Enables both CE & PE
        - 'START_CE' / 'PAUSE_CE' / 'START_PE' / 'PAUSE_PE'
        """
        m = mode.upper().strip()
        async with self._global_lock:
            now_time = datetime.now(IST).strftime("%H:%M:%S")
            if self.state == "EOD_SQUARED_OFF" and now_time < self.eod_exit_time:
                self.state = "IDLE"

            def _enable_leg(leg: Dict[str, Any]):
                leg["enabled"] = True
                if leg["state"] == "STOPPED_OUT":
                    leg["state"] = "IDLE"  # Manual restart clears Hard SL halt
                leg["last_error"] = None

            if m == "CE_ONLY":
                _enable_leg(self.ce_leg)
                self.pe_leg["enabled"] = False
                self.is_active = True
                self.last_status_message = "🔵 CE Trading ARMED (PE new entries paused)."
            elif m == "PE_ONLY":
                _enable_leg(self.pe_leg)
                self.ce_leg["enabled"] = False
                self.is_active = True
                self.last_status_message = "🟣 PE Trading ARMED (CE new entries paused)."
            elif m == "BOTH":
                _enable_leg(self.ce_leg)
                _enable_leg(self.pe_leg)
                self.is_active = True
                self.last_status_message = "🚀 BOTH CE & PE Trading ARMED simultaneously."
            elif m == "START_CE":
                _enable_leg(self.ce_leg)
                self.is_active = True
                self.last_status_message = "🔵 CE Leg ARMED."
            elif m == "PAUSE_CE":
                self.ce_leg["enabled"] = False
                if not self.pe_leg["enabled"] and self.ce_leg["state"] != "IN_TRADE" and self.pe_leg["state"] != "IN_TRADE":
                    self.is_active = False
                self.last_status_message = "⏸️ CE Leg new entries paused."
            elif m == "START_PE":
                _enable_leg(self.pe_leg)
                self.is_active = True
                self.last_status_message = "🟣 PE Leg ARMED."
            elif m == "PAUSE_PE":
                self.pe_leg["enabled"] = False
                if not self.ce_leg["enabled"] and self.ce_leg["state"] != "IN_TRADE" and self.pe_leg["state"] != "IN_TRADE":
                    self.is_active = False
                self.last_status_message = "⏸️ PE Leg new entries paused."

            if self.is_active and self.state == "IDLE":
                self.state = "ACTIVE" if now_time >= self.entry_time else "WAITING_FOR_0920"

            if now_time >= self.entry_time and self.locked_atm_strike is None:
                spot = self.current_spot or option_chain_engine.spot_prices.get("NIFTY", 0.0)
                if spot and spot >= 10000:
                    self.ensure_0920_strikes_locked(spot)

            self._save_persisted_state()

        # Instant L1 Entry on button click (ZERO wait for next tick cycle)
        if self.is_active and now_time >= self.entry_time and now_time < self.no_new_entry_time:
            instant_sides: List[Tuple[str, float]] = []
            for side in ("CE", "PE"):
                leg = self._get_leg(side)
                if not leg.get("enabled") or leg.get("state") != "IDLE":
                    continue
                strike = leg.get("custom_strike") or leg.get("strike") or self.locked_atm_strike
                if not strike:
                    continue
                strike = int(strike)
                if not leg.get("token") or not leg.get("fyers_symbol") or leg.get("strike") != strike:
                    sym, tok, fs = self.resolve_contract_symbol(strike, side)
                    leg["strike"] = strike
                    if sym:
                        leg["symbol"] = sym
                    if tok:
                        leg["token"] = tok
                    if fs:
                        leg["fyers_symbol"] = fs
                _, ltp = self.get_option_quote(strike, side)
                if ltp <= 0 and leg.get("fyers_symbol"):
                    fb_ltp = option_chain_engine.get_ltp_for_symbol(leg["fyers_symbol"])
                    if fb_ltp and fb_ltp > 0:
                        ltp = float(fb_ltp)
                if ltp > 0:
                    leg["current_ltp"] = ltp
                    instant_sides.append((side, float(ltp)))

            if instant_sides:
                if self.is_paper:
                    for side, ltp in instant_sides:
                        async with self._leg_locks[side]:
                            await self._execute_l1_entry(side, ltp)
                else:
                    for side, ltp in instant_sides:
                        self._schedule_side_task(side, lambda s=side, p=ltp: self._execute_l1_entry(s, p))

        return self.get_status()

    def _schedule_side_task(self, side: str, coro_factory) -> bool:
        """Schedules critical entry/exit XTS work for a leg in the background without blocking ticks."""
        existing = self._side_tasks.get(side)
        if existing is not None and not existing.done():
            return False
        if self._leg_locks[side].locked():
            return False

        async def _runner():
            try:
                async with self._leg_locks[side]:
                    await coro_factory()
            except Exception as exc:
                print(f"[NiftyMartingaleBuy] {side} async task error: {exc}")

        self._side_tasks[side] = asyncio.create_task(_runner())
        return True

    def _schedule_maintain_task(self, side: str, coro_factory) -> bool:
        """Schedules non-blocking orderbook polling / limit-order arming without blocking Target/SL exits."""
        if self._exit_in_flight.get(side):
            return False
        existing = self._maintain_tasks.get(side)
        if existing is not None and not existing.done():
            return False
        side_task = self._side_tasks.get(side)
        if side_task is not None and not side_task.done():
            return False

        async def _runner():
            try:
                await coro_factory()
            except Exception as exc:
                print(f"[NiftyMartingaleBuy] {side} maintain task error: {exc}")

        self._maintain_tasks[side] = asyncio.create_task(_runner())
        return True

    async def _maybe_restart_l1_after_max_loss(
        self, side: str, fallback_ltp: float, bypass_cutoff: bool = False
    ) -> None:
        """Starts a fresh L1 entry immediately after booking a MAX_LOSS_CAP exit, if active and permitted."""
        leg = self._get_leg(side)
        if not self.is_active or not leg.get("enabled") or leg.get("state") != "IDLE":
            return

        now_time = datetime.now(IST).strftime("%H:%M:%S")
        if not bypass_cutoff and (now_time >= self.no_new_entry_time or now_time >= self.eod_exit_time):
            self.last_status_message = (
                f"🛑 {side} MAX LOSS CAP (-₹{self.max_loss_per_leg:,.0f}) booked. "
                f"Past {self.no_new_entry_time} cutoff — staying flat."
            )
            self._save_persisted_state()
            return

        re_ltp = 0.0
        if not bypass_cutoff and not self.is_paper:
            strike = leg.get("custom_strike") or leg.get("strike") or self.locked_atm_strike
            if strike:
                _, live_ltp = self.get_option_quote(int(strike), side)
                if live_ltp > 0:
                    re_ltp = float(live_ltp)
            if re_ltp <= 0 and leg.get("fyers_symbol"):
                fb_ltp = option_chain_engine.get_ltp_for_symbol(leg["fyers_symbol"])
                if fb_ltp and fb_ltp > 0:
                    re_ltp = float(fb_ltp)
        if re_ltp <= 0:
            re_ltp = float(fallback_ltp or leg.get("current_ltp") or 0.0)

        if re_ltp > 0:
            print(
                f"[NiftyMartingaleBuy] 🔄 {side} Restarting fresh L1 after -₹{self.max_loss_per_leg:,.0f} cap "
                f"@ LTP ₹{re_ltp:.2f}"
            )
            await self._execute_l1_entry(side, re_ltp)

    def _schedule_max_loss_restart_task(self, side: str, exit_ltp: float) -> bool:
        """Books the full leg on -₹7,000 Max Loss Cap and immediately restarts fresh L1."""
        if self._exit_in_flight.get(side):
            return False
        existing = self._side_tasks.get(side)
        if existing is not None and not existing.done():
            return False

        self._exit_in_flight[side] = True

        async def _runner():
            try:
                async with self._leg_locks[side]:
                    await self._close_leg_unlocked(side, "MAX_LOSS_CAP", exit_ltp)
                    await self._maybe_restart_l1_after_max_loss(side, exit_ltp)
            except Exception as exc:
                self._exit_in_flight[side] = False
                print(f"[NiftyMartingaleBuy] {side} max-loss restart task error: {exc}")

        self._side_tasks[side] = asyncio.create_task(_runner())
        return True

    def _schedule_exit_task(self, side: str, reason: str, exit_ltp: float) -> bool:
        """Fires Target/SL exit IMMEDIATELY even if a background poll/maintain task is in flight."""
        if self._exit_in_flight.get(side):
            return False
        existing = self._side_tasks.get(side)
        if existing is not None and not existing.done():
            return False

        self._exit_in_flight[side] = True

        async def _runner():
            try:
                async with self._leg_locks[side]:
                    await self._close_leg_unlocked(side, reason, exit_ltp)
            except Exception as exc:
                self._exit_in_flight[side] = False
                print(f"[NiftyMartingaleBuy] {side} exit task error: {exc}")

        self._side_tasks[side] = asyncio.create_task(_runner())
        return True

    async def on_market_tick(self, spot: float, option_chain: Dict[str, Any]):
        """Real-time tick evaluation loop (non-blocking for live XTS I/O)."""
        self.current_spot = spot
        now_time = datetime.now(IST).strftime("%H:%M:%S")

        # 1. Pre-09:20 Gate (still keep custom-selected strike LTPs updated for preview)
        if now_time < self.entry_time:
            for side in ("CE", "PE"):
                leg = self._get_leg(side)
                if leg.get("custom_strike"):
                    _, preview_ltp = self.get_option_quote(int(leg["custom_strike"]), side, option_chain)
                    if preview_ltp > 0:
                        leg["current_ltp"] = preview_ltp
            if self.state != "WAITING_FOR_0920":
                self.state = "WAITING_FOR_0920"
                self.last_status_message = f"⏳ Waiting for 09:20:00 AM ATM strike lock. Spot: {spot:,.1f}"
            return

        # 2. Mandatory 15:15 EOD Square-Off (Cancel all limits + Exit all open positions at once)
        if now_time >= self.eod_exit_time:
            if self.state != "EOD_SQUARED_OFF":
                print("[NiftyMartingaleBuy] ⏰ 15:15 IST EOD reached. Cancelling all pending orders & squaring off...")
                self.is_active = False
                self.state = "EOD_SQUARED_OFF"
                self.last_status_message = "⏰ 15:15 IST Mandatory Square-Off triggered. Closing all positions..."
                for s in ("CE", "PE"):
                    leg = self._get_leg(s)
                    leg["enabled"] = False
                    exit_px = float(leg.get("current_ltp") or 0.0)
                    if self.is_paper:
                        async with self._leg_locks[s]:
                            await self._close_leg_unlocked(s, "EOD_SQUAREOFF", exit_px)
                    else:
                        self._schedule_side_task(s, lambda s=s, exit_px=exit_px: self._close_leg_unlocked(s, "EOD_SQUAREOFF", exit_px))
                self._save_persisted_state()
            return

        # 3. Lock ATM Strike once at/after 09:20:00 for the entire day
        if self.locked_atm_strike is None:
            if not self.ensure_0920_strikes_locked(spot):
                return

        if self.is_active and self.state in ("IDLE", "WAITING_FOR_0920"):
            self.state = "ACTIVE"

        now_epoch = time.time()

        # 5. Evaluate CE & PE independently without ever blocking background_tick_stream
        for side in ("CE", "PE"):
            leg = self._get_leg(side)
            strike = leg.get("custom_strike") or leg.get("strike") or self.locked_atm_strike
            if not strike:
                continue
            strike = int(strike)
            if leg.get("strike") != strike and leg.get("state") != "IN_TRADE":
                leg["strike"] = strike
                leg["token"] = 0  # Force symbol/token resolution for newly assigned strike

            if not leg.get("token") or not leg.get("fyers_symbol"):
                sym, tok, fs = self.resolve_contract_symbol(strike, side)
                leg["strike"] = strike
                if sym:
                    leg["symbol"] = sym
                if tok:
                    leg["token"] = tok
                if fs:
                    leg["fyers_symbol"] = fs

            _, current_ltp = self.get_option_quote(strike, side, option_chain)
            if current_ltp <= 0 and leg.get("fyers_symbol"):
                fb_ltp = option_chain_engine.get_ltp_for_symbol(leg["fyers_symbol"])
                if fb_ltp and fb_ltp > 0:
                    current_ltp = float(fb_ltp)
            if current_ltp > 0:
                leg["current_ltp"] = current_ltp
            ltp = float(leg.get("current_ltp") or 0.0)

            if leg["state"] == "IN_TRADE" and ltp > 0 and leg["total_qty"] > 0:
                leg["pnl"] = round((ltp - float(leg.get("exact_avg_price") or leg["weighted_avg_price"])) * int(leg["total_qty"]), 2)

            # Case A: IDLE -> Enter L1 if active & enabled & before 15:00 cutoff
            if leg["state"] == "IDLE":
                side_task = self._side_tasks.get(side)
                if self._leg_locks[side].locked() or (side_task is not None and not side_task.done()):
                    continue
                if self.is_active and leg.get("enabled") and now_time < self.no_new_entry_time and ltp > 0:
                    if self.is_paper:
                        async with self._leg_locks[side]:
                            await self._execute_l1_entry(side, ltp)
                    else:
                        self._schedule_side_task(side, lambda side=side, ltp=ltp: self._execute_l1_entry(side, ltp))
                continue

            # Case B: WAITING_REENTRY -> Enter L1 if LTP >= T+4 or LTP <= T-6 (before 15:00 cutoff)
            if leg["state"] == "WAITING_REENTRY":
                side_task = self._side_tasks.get(side)
                if self._leg_locks[side].locked() or (side_task is not None and not side_task.done()):
                    continue
                if self.is_active and leg.get("enabled") and now_time < self.no_new_entry_time and ltp > 0:
                    upper = float(leg.get("reentry_upper_price") or 0.0)
                    lower = float(leg.get("reentry_lower_price") or 0.0)
                    if (upper > 0 and ltp >= upper) or (lower > 0 and ltp <= lower):
                        trigger_kind = f"≥ ₹{upper:.2f} (T+4)" if ltp >= upper else f"≤ ₹{lower:.2f} (T-6)"
                        print(f"[NiftyMartingaleBuy] 🔄 {side} Re-Entry Triggered ({trigger_kind}) @ LTP ₹{ltp:.2f}")
                        if self.is_paper:
                            async with self._leg_locks[side]:
                                await self._execute_l1_entry(side, ltp)
                        else:
                            self._schedule_side_task(side, lambda side=side, ltp=ltp: self._execute_l1_entry(side, ltp))
                continue

            # Case C: IN_TRADE -> ALWAYS check Target & Hard SL first (NEVER blocked by background order polling!)
            if leg["state"] == "IN_TRADE":
                if ltp <= 0:
                    continue

                if not self._exit_in_flight.get(side) and now_epoch >= self._exit_retry_after.get(side, 0.0):
                    # 1. Target Check (LTP >= Target)
                    target_px = float(leg.get("dynamic_target_price") or 0.0)
                    ps_check = leg.get("pending_sell_order")
                    has_resting_sell = bool(ps_check and ps_check.get("status") in ("OPEN", "PARTIAL"))
                    if target_px > 0 and ltp >= target_px:
                        if self.is_paper or not has_resting_sell:
                            print(f"[NiftyMartingaleBuy] 🎯 {side} TARGET HIT: LTP ₹{ltp:.2f} >= Target ₹{target_px:.2f}")
                            if self.is_paper:
                                async with self._leg_locks[side]:
                                    await self._close_leg_unlocked(side, "TARGET_PROFIT", ltp)
                            else:
                                self._schedule_exit_task(side, "TARGET_PROFIT", ltp)
                            continue

                    # 2. Max Loss Cap Check (-₹7,000 on current open leg position ONLY, ignoring earlier gains)
                    open_qty = int(leg.get("total_qty") or 0)
                    exact_avg = float(leg.get("exact_avg_price") or leg.get("weighted_avg_price") or 0.0)
                    open_pnl = (ltp - exact_avg) * open_qty if (open_qty > 0 and exact_avg > 0) else 0.0
                    if open_qty > 0 and exact_avg > 0 and open_pnl <= -self.max_loss_per_leg:
                        print(
                            f"[NiftyMartingaleBuy] 🛑 {side} MAX LOSS CAP HIT (₹{open_pnl:,.2f} <= -₹{self.max_loss_per_leg:,.0f}) "
                            f"@ LTP ₹{ltp:.2f} | Avg ₹{exact_avg:.2f} | Qty {open_qty}. Booking whole leg & restarting L1."
                        )
                        if self.is_paper:
                            async with self._leg_locks[side]:
                                if leg["state"] == "IN_TRADE" and int(leg.get("total_qty") or 0) > 0:
                                    await self._close_leg_unlocked(side, "MAX_LOSS_CAP", ltp)
                                    await self._maybe_restart_l1_after_max_loss(side, ltp)
                        else:
                            self._schedule_max_loss_restart_task(side, ltp)
                        continue

                if self._exit_in_flight.get(side) or self._leg_locks[side].locked():
                    continue

                open_pendings = [p for p in leg.get("pending_orders", []) if p.get("status") in ("OPEN", "PARTIAL")]
                has_pending = bool(open_pendings)
                if self.is_paper:
                    async with self._leg_locks[side]:
                        if has_pending:
                            await self._sync_pending_orders_for_leg(side, ltp)
                        if leg["state"] == "IN_TRADE":
                            if int(leg.get("current_level", 0)) < self.depth_cap:
                                await self._arm_upcoming_limit_orders(side)
                            await self._sync_target_sell_order(side)
                else:
                    needs_arm = int(leg.get("current_level", 0)) < self.depth_cap and (
                        len(open_pendings) < min(self.preplace_levels_ahead, self.depth_cap - int(leg.get("current_level", 0)))
                    )
                    ps = leg.get("pending_sell_order")
                    has_pending_sell = bool(ps and ps.get("status") in ("OPEN", "PARTIAL"))
                    sell_remaining = (int(ps.get("qty", 0)) - int(ps.get("filled_qty", 0))) if has_pending_sell else 0
                    desired_px = (
                        max(0.05, round_to_tick(float(leg.get("dynamic_target_price") or 0.0), 0.05))
                        if leg.get("dynamic_target_price")
                        else 0.0
                    )
                    needs_sell_sync = int(leg.get("total_qty") or 0) > 0 and (
                        not has_pending_sell
                        or sell_remaining != int(leg.get("total_qty") or 0)
                        or abs(float(ps.get("limit_price") or 0.0) - desired_px) >= 0.001
                    )
                    highest_pending = max((float(p.get("limit_price") or 0.0) for p in open_pendings), default=0.0)
                    near_limit = has_pending and ltp <= (highest_pending + 0.5)
                    near_target = (
                        has_pending_sell
                        and float(ps.get("limit_price") or 0.0) > 0
                        and ltp >= (float(ps.get("limit_price") or 0.0) - 0.5)
                    )
                    has_any_open = has_pending or has_pending_sell
                    due_poll = has_any_open and (
                        near_limit
                        or near_target
                        or (now_epoch - self._last_order_poll_at.get(side, 0.0)) >= self._order_poll_interval
                    )
                    if due_poll or needs_arm or needs_sell_sync:
                        if due_poll:
                            self._last_order_poll_at[side] = now_epoch

                        async def _live_maintain(side=side, ltp=ltp, do_poll=due_poll):
                            prefetched = await xts_client.get_orders(force=True) if do_poll else None
                            async with self._leg_locks[side]:
                                leg_ref = self._get_leg(side)
                                if self._exit_in_flight.get(side) or leg_ref["state"] != "IN_TRADE":
                                    return
                                if do_poll:
                                    await self._sync_pending_orders_for_leg(side, ltp, prefetched_orders=prefetched)
                                if not self._exit_in_flight.get(side) and leg_ref["state"] == "IN_TRADE":
                                    if int(leg_ref.get("current_level", 0)) < self.depth_cap:
                                        await self._arm_upcoming_limit_orders(side)
                                    await self._sync_target_sell_order(side)

                        self._schedule_maintain_task(side, _live_maintain)

        # 6. Global PnL & Drawdown Metrics
        u_pnl = (
            (self.ce_leg.get("pnl", 0.0) if self.ce_leg["state"] == "IN_TRADE" else 0.0)
            + (self.pe_leg.get("pnl", 0.0) if self.pe_leg["state"] == "IN_TRADE" else 0.0)
        )
        self.unrealized_pnl = round(u_pnl, 2)
        self.total_pnl = round(self.realized_pnl + self.unrealized_pnl, 2)
        if self.total_pnl > self.day_peak_pnl:
            self.day_peak_pnl = self.total_pnl
        dd = round(self.day_peak_pnl - self.total_pnl, 2)
        if dd > self.day_max_drawdown:
            self.day_max_drawdown = dd

    def _apply_custom_strike(self, side: str, strike_val: Any) -> None:
        """Sets or clears a custom strike for CE or PE when not currently in an open trade."""
        leg = self._get_leg(side)
        if leg.get("state") == "IN_TRADE":
            leg["last_error"] = f"Cannot change {side} strike while IN_TRADE. Exit {side} leg first."
            return

        parsed_strike: Optional[int] = None
        if strike_val not in (None, "", 0, "0", "AUTO", "auto"):
            try:
                parsed_strike = int(strike_val)
            except (TypeError, ValueError):
                parsed_strike = None

        if parsed_strike and parsed_strike > 0:
            leg["custom_strike"] = parsed_strike
            leg["strike"] = parsed_strike
            sym, tok, fs = self.resolve_contract_symbol(parsed_strike, side)
            leg["symbol"] = sym
            leg["token"] = tok
            leg["fyers_symbol"] = fs
            _, ltp = self.get_option_quote(parsed_strike, side)
            leg["current_ltp"] = ltp if ltp > 0 else 0.0
            if leg.get("state") == "WAITING_REENTRY":
                leg["state"] = "IDLE"
                leg["reentry_ref_price"] = 0.0
                leg["reentry_upper_price"] = 0.0
                leg["reentry_lower_price"] = 0.0
            leg["last_error"] = None
            self.last_status_message = f"🎯 {side} Strike selected: NIFTY {parsed_strike} {side}"
        else:
            leg["custom_strike"] = None
            if self.locked_atm_strike:
                atm = int(self.locked_atm_strike)
                leg["strike"] = atm
                sym, tok, fs = self.resolve_contract_symbol(atm, side)
                leg["symbol"] = sym
                leg["token"] = tok
                leg["fyers_symbol"] = fs
                _, ltp = self.get_option_quote(atm, side)
                leg["current_ltp"] = ltp if ltp > 0 else 0.0
            else:
                leg["strike"] = None
                leg["symbol"] = ""
                leg["token"] = 0
                leg["fyers_symbol"] = ""
                leg["current_ltp"] = 0.0
            if leg.get("state") == "WAITING_REENTRY":
                leg["state"] = "IDLE"
                leg["reentry_ref_price"] = 0.0
                leg["reentry_upper_price"] = 0.0
                leg["reentry_lower_price"] = 0.0
            leg["last_error"] = None
            self.last_status_message = f"🔄 {side} Strike set to Auto (09:20 ATM)."

    def update_config(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        """Updates paper mode, custom strikes, or active/side state safely."""
        if "is_paper" in payload:
            self.is_paper = bool(payload["is_paper"])
        if "is_active" in payload:
            self.is_active = bool(payload["is_active"])
            if self.is_active and self.state == "IDLE":
                now_time = datetime.now(IST).strftime("%H:%M:%S")
                self.state = "ACTIVE" if now_time >= self.entry_time else "WAITING_FOR_0920"
        if "ce_enabled" in payload:
            self.ce_leg["enabled"] = bool(payload["ce_enabled"])
            if self.ce_leg["enabled"] and self.ce_leg["state"] == "STOPPED_OUT":
                self.ce_leg["state"] = "IDLE"
        if "pe_enabled" in payload:
            self.pe_leg["enabled"] = bool(payload["pe_enabled"])
            if self.pe_leg["enabled"] and self.pe_leg["state"] == "STOPPED_OUT":
                self.pe_leg["state"] = "IDLE"
        if "ce_custom_strike" in payload:
            self._apply_custom_strike("CE", payload.get("ce_custom_strike"))
        if "pe_custom_strike" in payload:
            self._apply_custom_strike("PE", payload.get("pe_custom_strike"))

        self.config_updated_at = datetime.now(IST).isoformat()
        self._save_persisted_state()
        return self.get_status()

    async def trigger_simulation_action(self, action: str, **kwargs) -> Dict[str, Any]:
        """Interactive simulation triggers for testing every state transition safely."""
        spot = float(kwargs.get("spot") or self.current_spot or 24500.0)

        if action == "lock_0920_and_enter":
            side_mode = str(kwargs.get("side", "BOTH")).upper()
            ce_ltp = float(kwargs.get("ce_ltp", 200.0))
            pe_ltp = float(kwargs.get("pe_ltp", 200.0))
            self.ensure_0920_strikes_locked(spot, force_lock=True)
            self.is_active = True
            self.state = "ACTIVE"
            if side_mode in ("CE", "BOTH"):
                async with self._leg_locks["CE"]:
                    self.ce_leg["enabled"] = True
                    await self._execute_l1_entry("CE", ce_ltp)
            if side_mode in ("PE", "BOTH"):
                async with self._leg_locks["PE"]:
                    self.pe_leg["enabled"] = True
                    await self._execute_l1_entry("PE", pe_ltp)

        elif action in ("simulate_ce_drop_level", "simulate_pe_drop_level"):
            side = "CE" if "ce" in action else "PE"
            async with self._leg_locks[side]:
                leg = self._get_leg(side)
                if leg["state"] == "IN_TRADE" and leg["current_level"] < self.depth_cap:
                    sim_ltp = round_to_tick(float(leg["last_fill_price"]) - self.step_pts, 0.05)
                    leg["current_ltp"] = sim_ltp
                    await self._sync_pending_orders_for_leg(side, sim_ltp)

        elif action in ("simulate_ce_target_hit", "simulate_pe_target_hit"):
            side = "CE" if "ce" in action else "PE"
            async with self._leg_locks[side]:
                leg = self._get_leg(side)
                if leg["state"] == "IN_TRADE":
                    target_px = float(leg["dynamic_target_price"])
                    await self._close_leg_unlocked(side, "TARGET_PROFIT", target_px)

        elif action in ("simulate_ce_reentry_upper", "simulate_pe_reentry_upper"):
            side = "CE" if "ce" in action else "PE"
            async with self._leg_locks[side]:
                leg = self._get_leg(side)
                if leg["state"] == "WAITING_REENTRY":
                    upper = float(leg["reentry_upper_price"])
                    leg["enabled"] = True
                    await self._execute_l1_entry(side, upper)

        elif action in ("simulate_ce_reentry_lower", "simulate_pe_reentry_lower"):
            side = "CE" if "ce" in action else "PE"
            async with self._leg_locks[side]:
                leg = self._get_leg(side)
                if leg["state"] == "WAITING_REENTRY":
                    lower = float(leg["reentry_lower_price"])
                    leg["enabled"] = True
                    await self._execute_l1_entry(side, lower)

        elif action in ("simulate_ce_max_loss", "simulate_pe_max_loss", "simulate_ce_hard_sl", "simulate_pe_hard_sl"):
            side = "CE" if "ce" in action else "PE"
            async with self._leg_locks[side]:
                leg = self._get_leg(side)
                tot_qty = int(leg.get("total_qty") or 0)
                if leg["state"] == "IN_TRADE" and tot_qty > 0:
                    exact_avg = float(leg.get("exact_avg_price") or leg.get("weighted_avg_price") or 0.0)
                    raw_cap_px = exact_avg - (self.max_loss_per_leg / tot_qty)
                    cap_px = round_to_tick(raw_cap_px, 0.05) if raw_cap_px > 0.05 else 0.05
                    leg["current_ltp"] = cap_px
                    await self._close_leg_unlocked(side, "MAX_LOSS_CAP", cap_px)
                    await self._maybe_restart_l1_after_max_loss(side, cap_px, bypass_cutoff=True)

        elif action == "trigger_eod_squareoff":
            for s in ("CE", "PE"):
                async with self._leg_locks[s]:
                    leg = self._get_leg(s)
                    leg["enabled"] = False
                    await self._close_leg_unlocked(s, "EOD_SQUAREOFF", float(leg.get("current_ltp") or 0.0))
            self.state = "EOD_SQUARED_OFF"
            self.is_active = False
            self.last_status_message = "Simulation: 15:15 EOD Square-Off completed."
            self._save_persisted_state()

        elif action == "reset_session":
            for s in ("CE", "PE"):
                async with self._leg_locks[s]:
                    await asyncio.gather(
                        self._cancel_pending_orders_safely(s, reconcile_fills=False),
                        self._cancel_pending_sell_order_safely(s, reconcile_fills=False),
                    )
            self.ce_leg = self._create_empty_leg("CE")
            self.pe_leg = self._create_empty_leg("PE")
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
            self.locked_at_time = None
            self.is_active = False
            self.state = "IDLE"
            self.last_status_message = "NIFTY MARTINGALE BUY session reset."
            self._save_persisted_state()

        return self.get_status()

    def get_status(self) -> Dict[str, Any]:
        u_pnl = round(
            (self.ce_leg.get("pnl", 0.0) if self.ce_leg["state"] == "IN_TRADE" else 0.0)
            + (self.pe_leg.get("pnl", 0.0) if self.pe_leg["state"] == "IN_TRADE" else 0.0),
            2,
        )
        tot_pnl = round(self.realized_pnl + u_pnl, 2)
        return {
            "strategy_name": self.strategy_name,
            "instrument": self.instrument,
            "state": self.state,
            "is_active": self.is_active,
            "is_paper": self.is_paper,
            "lot_size": self.lot_size,
            "lot_schedule": self.base_schedule,
            "depth_cap": self.depth_cap,
            "step_pts": self.step_pts,
            "l1_target_pts": self.l1_target_pts,
            "avg_target_pts": self.avg_target_pts,
            "hard_sl_offset": self.hard_sl_offset,
            "max_loss_per_leg": self.max_loss_per_leg,
            "reentry_upper_pts": self.reentry_upper_pts,
            "reentry_lower_pts": self.reentry_lower_pts,
            "preplace_levels_ahead": self.preplace_levels_ahead,
            "auto_slice_threshold": self.auto_slice_threshold,
            "locked_atm_strike": self.locked_atm_strike,
            "entry_spot": self.entry_spot,
            "locked_at_time": self.locked_at_time,
            "current_spot": self.current_spot,
            "ce_leg": self.ce_leg,
            "pe_leg": self.pe_leg,
            "pnl": {
                "realized": self.realized_pnl,
                "unrealized": u_pnl,
                "total": tot_pnl,
                "peak": self.day_peak_pnl,
                "max_drawdown": self.day_max_drawdown,
            },
            "completed_cycles": self.completed_cycles,
            "stop_losses_hit": self.stop_losses_hit,
            "trade_history": self.trade_history,
            "last_status_message": self.last_status_message,
            "milestones": {
                "entry_time": self.entry_time,
                "no_new_entry_time": self.no_new_entry_time,
                "eod_exit_time": self.eod_exit_time,
            },
            "updated_at": datetime.now(IST).strftime("%H:%M:%S"),
        }


# Global Singleton Instance
nifty_martingale_engine = NiftyMartingaleBuyEngine()
