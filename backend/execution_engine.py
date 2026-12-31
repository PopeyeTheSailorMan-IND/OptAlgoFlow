import asyncio
import json
import math
import time
import uuid
import re
from typing import List, Dict, Optional, Tuple, Any
from datetime import datetime, timedelta
from pathlib import Path

from config import settings, BASE_DIR
from models import (
    OrderRequest, StraddleOrderRequest, StrangleOrderRequest,
    PositionItem, RollPositionRequest, TargetSLRequest,
    StraddleRuleRequest, StraddleBookNowRequest,
    StrangleRuleRequest, StrangleBookNowRequest,
    SquareOffSelectedRequest,
)
from instrument_master import instrument_master
from telegram_notifier import telegram_notifier

def round_to_tick(price: float, tick_size: float = 0.05) -> float:
    """Rounds price to nearest valid exchange tick size."""
    return round(round(price / tick_size) * tick_size, 2)

class ExecutionEngine:
    def __init__(self, fyers_client=None, xts_client=None):
        self.fyers_client = fyers_client
        self.xts_client = xts_client
        # Paper Positions: {symbol: PositionItem}
        self.paper_positions: Dict[str, PositionItem] = {}
        # Paper Booked Positions (realized partial/full closures today): {symbol: Dict}
        self.paper_booked_positions: Dict[str, Dict[str, Any]] = {}
        # Order Audit Log
        self.order_logs: List[Dict] = []
        # Total Realized PnL in Paper mode
        self.paper_realized_pnl: float = 0.0
        
        # Local system persistence for paper trades
        self.data_dir = BASE_DIR / "data"
        self.paper_positions_file = self.data_dir / "paper_positions.json"
        self.paper_trades_file = self.data_dir / "paper_trades.json"
        self.live_targets_file = self.data_dir / "live_targets_sl.json"
        self.live_straddle_rules_file = self.data_dir / "live_straddle_targets_sl.json"
        self.live_strangle_rules_file = self.data_dir / "live_strangle_targets_sl.json"
        self.global_targets_file = self.data_dir / "global_targets_sl.json"
        self.global_atm_price_file = self.data_dir / "global_atm_price_rule.json"
        # Last known LIVE XTS positions snapshot (for viewing when broker server is off)
        self.live_positions_snapshot_file = self.data_dir / "live_positions_snapshot.json"
        self._live_snapshot_cache: Optional[Dict[str, Any]] = None
        self._live_snapshot_last_sig: str = ""
        self._live_snapshot_last_fast_sig: Any = None
        self._live_snapshot_last_saved_ts: float = 0.0
        self._booked_live_cache: List[Dict[str, Any]] = []
        self._booked_live_cache_sig: Any = None
        self._booked_live_cache_ts: float = 0.0
        self.live_targets_sl: Dict[str, Dict] = {}
        self.live_straddle_rules: List[Dict[str, Any]] = []
        self.live_strangle_rules: List[Dict[str, Any]] = []
        self._straddle_book_locks: Dict[str, asyncio.Lock] = {}
        self.paper_initial_capital = 1000000.0  # Default ₹10 Lakhs Virtual Paper Capital
        self.global_targets_sl: Dict[str, Dict[str, Any]] = {
            "live": {"target_mtm": None, "sl_mtm": None, "target_pct": 100, "sl_pct": 100},
            "paper": {"target_mtm": None, "sl_mtm": None, "target_pct": 100, "sl_pct": 100},
        }
        self.global_atm_price_rules: Dict[str, Dict[str, Any]] = {
            "live": {"enabled": False, "instrument": "NIFTY", "direction": "BELOW", "trigger_price": None, "pct": 100, "scope": "ALL"},
            "paper": {"enabled": False, "instrument": "NIFTY", "direction": "BELOW", "trigger_price": None, "pct": 100, "scope": "ALL"},
        }
        self.global_target_mtm: Optional[float] = None
        self.global_sl_mtm: Optional[float] = None
        self.global_target_pct: int = 100
        self.global_sl_pct: int = 100
        self._fyers_positions_cache: List[PositionItem] = []
        self._fyers_positions_cached_at: float = 0.0
        self._target_sl_in_flight: set = set()
        self._ui_order_events: List[Dict[str, Any]] = []
        self._ui_order_event_seq: int = 0
        self._load_persisted_paper_state()
        self._load_persisted_live_targets_sl()
        self._load_persisted_live_straddle_rules()
        self._load_persisted_live_strangle_rules()
        self._load_persisted_global_targets_sl()
        self._load_persisted_global_atm_price_rules()

    def record_ui_order_event(self, event: Dict[str, Any]) -> Dict[str, Any]:
        """Records a UI notification event (e.g. SL/Target execution) for /ws/stream delivery."""
        self._ui_order_event_seq += 1
        rec = {
            "id": self._ui_order_event_seq,
            "ts": time.time(),
            **event,
        }
        self._ui_order_events.append(rec)
        if len(self._ui_order_events) > 50:
            self._ui_order_events = self._ui_order_events[-50:]
        return rec

    def get_ui_order_events(self, limit: int = 20) -> List[Dict[str, Any]]:
        if not self._ui_order_events:
            return []
        return list(self._ui_order_events[-limit:])

    def _emit_target_sl_event(
        self,
        kind: str,
        req_order: OrderRequest,
        res: Dict[str, Any],
        trigger_price: float,
        ltp_val: float,
    ) -> None:
        """Builds and records a dashboard order-confirmation popup event for SL/Target exits."""
        ok = bool(res.get("success"))
        slices = res.get("slices") or []
        slices_count = len(slices) if isinstance(slices, list) and len(slices) > 0 else 1
        mpo_price = float(slices[0].get("mpo_price") or ltp_val) if (isinstance(slices, list) and slices) else float(ltp_val)
        lot_size = self.get_lot_size(req_order.instrument, req_order.strike, req_order.symbol)
        is_paper = bool(req_order.is_paper)
        mode_tag = "📝 [PAPER] " if is_paper else "⚡ [LIVE] "
        kind_label = "TARGET" if kind == "TARGET" else "SL"
        kind_icon = "🎯" if kind == "TARGET" else "🛑"
        via_str = "(System Saved)" if is_paper else "via XTS"

        if ok:
            title = f"{kind_icon} {mode_tag}{kind_label} HIT • {req_order.action} {req_order.symbol}"
            message = (
                f"Executed {req_order.lots} Lot(s) ({req_order.qty} Qty • {lot_size}/L) {via_str}. "
                f"{kind_label}: ₹{trigger_price:.2f} | LTP: ₹{ltp_val:.2f} | MPO Limit: ₹{mpo_price:.2f} | Slices: {slices_count}"
            )
        else:
            title = f"{kind_icon} {mode_tag}{kind_label} Order Failed"
            message = f"{req_order.action} {req_order.symbol}: {res.get('message') or 'Broker rejected order'}"

        self.record_ui_order_event({
            "kind": kind_label,
            "is_paper": is_paper,
            "success": ok,
            "action": f"{kind_label} {req_order.action}",
            "symbol": req_order.symbol,
            "qty": req_order.qty,
            "lots": req_order.lots,
            "price": round(ltp_val, 2),
            "trigger_price": round(trigger_price, 2),
            "mpo_price": round(mpo_price, 2),
            "slices_count": slices_count,
            "title": title,
            "message": message,
        })

    def _load_persisted_live_targets_sl(self):
        """Loads live Target & SL levels from disk for seamless persistence across server restarts."""
        try:
            if self.live_targets_file.exists():
                with open(self.live_targets_file, "r", encoding="utf-8") as f:
                    self.live_targets_sl = json.load(f)
                print(f"[ExecutionEngine] Loaded {len(self.live_targets_sl)} live Target/SL position rule(s) from disk.")
        except Exception as e:
            print(f"[ExecutionEngine] Error loading live Target/SL state: {e}")

    def _save_persisted_live_targets_sl(self):
        """Saves active live Target & SL levels to disk."""
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            with open(self.live_targets_file, "w", encoding="utf-8") as f:
                json.dump(self.live_targets_sl, f, indent=2)
        except Exception as e:
            print(f"[ExecutionEngine] Error saving live Target/SL state: {e}")

    def _load_rules_list(self, file_path: Path, label: str) -> List[Dict[str, Any]]:
        """Loads persisted combined Target/SL rules list from disk."""
        try:
            if file_path.exists():
                with open(file_path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                rules = data if isinstance(data, list) else []
                print(f"[ExecutionEngine] Loaded {len(rules)} live {label} Target/SL rule(s) from disk.")
                return rules
        except Exception as e:
            print(f"[ExecutionEngine] Error loading live {label} Target/SL state: {e}")
        return []

    def _save_rules_list(self, file_path: Path, rules: List[Dict[str, Any]], label: str) -> None:
        """Saves active live combined Target/SL rules list to disk."""
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            with open(file_path, "w", encoding="utf-8") as f:
                json.dump(rules, f, indent=2)
        except Exception as e:
            print(f"[ExecutionEngine] Error saving live {label} Target/SL state: {e}")

    def _load_persisted_live_straddle_rules(self):
        """Loads persisted combined straddle Target/SL rules from disk."""
        self.live_straddle_rules = self._load_rules_list(self.live_straddle_rules_file, "Straddle")

    def _save_persisted_live_straddle_rules(self):
        """Saves active live combined straddle Target/SL rules to disk."""
        self._save_rules_list(self.live_straddle_rules_file, self.live_straddle_rules, "Straddle")

    def _load_persisted_live_strangle_rules(self):
        """Loads persisted combined strangle Target/SL rules from disk."""
        self.live_strangle_rules = self._load_rules_list(self.live_strangle_rules_file, "Strangle")

    def _save_persisted_live_strangle_rules(self):
        """Saves active live combined strangle Target/SL rules to disk."""
        self._save_rules_list(self.live_strangle_rules_file, self.live_strangle_rules, "Strangle")

    def _sync_legacy_global_attrs(self):
        live_cfg = self.global_targets_sl["live"]
        self.global_target_mtm = live_cfg.get("target_mtm")
        self.global_sl_mtm = live_cfg.get("sl_mtm")
        self.global_target_pct = int(live_cfg.get("target_pct") or 100)
        self.global_sl_pct = int(live_cfg.get("sl_pct") or 100)

    def _load_persisted_global_targets_sl(self):
        """Loads Whole-Position (Global MTM) Target & SL rules separately for live and paper."""
        try:
            if self.global_targets_file.exists():
                with open(self.global_targets_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                for mode in ("live", "paper"):
                    if isinstance(data.get(mode), dict):
                        self.global_targets_sl[mode] = {
                            "target_mtm": data[mode].get("target_mtm"),
                            "sl_mtm": data[mode].get("sl_mtm"),
                            "target_pct": int(data[mode].get("target_pct") or 100),
                            "sl_pct": int(data[mode].get("sl_pct") or 100),
                        }
                self._sync_legacy_global_attrs()
        except Exception as e:
            print(f"[ExecutionEngine] Error loading global Target/SL state: {e}")

    def _save_persisted_global_targets_sl(self):
        """Atomically saves Whole-Position Target & SL rules to disk."""
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.global_targets_file.with_suffix(".tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(self.global_targets_sl, f, indent=2)
            tmp.replace(self.global_targets_file)
        except Exception as e:
            print(f"[ExecutionEngine] Error saving global Target/SL state: {e}")

    def _normalize_atm_rule(self, raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        src = raw if isinstance(raw, dict) else {}
        inst = str(src.get("instrument") or "NIFTY").upper()
        if inst not in ("NIFTY", "SENSEX"):
            inst = "NIFTY"
        direction = str(src.get("direction") or "BELOW").upper()
        if direction not in ("BELOW", "ABOVE"):
            direction = "BELOW"
        scope = str(src.get("scope") or "ALL").upper()
        if scope not in ("ALL", "INDEX"):
            scope = "ALL"
        try:
            pct = max(1, min(100, int(src.get("pct") or 100)))
        except (TypeError, ValueError):
            pct = 100
        raw_price = src.get("trigger_price")
        trigger_price: Optional[float] = None
        if raw_price is not None and raw_price != "":
            try:
                val = float(raw_price)
                if val > 0:
                    trigger_price = round(val, 2)
            except (TypeError, ValueError):
                trigger_price = None
        enabled = bool(src.get("enabled")) and trigger_price is not None
        return {
            "enabled": enabled,
            "instrument": inst,
            "direction": direction,
            "trigger_price": trigger_price if enabled else None,
            "pct": pct,
            "scope": scope,
        }

    def _load_persisted_global_atm_price_rules(self):
        """Loads Global Lowest-ATM Straddle Price auto-book rule separately for live and paper."""
        try:
            if self.global_atm_price_file.exists():
                with open(self.global_atm_price_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                for mode in ("live", "paper"):
                    if isinstance(data.get(mode), dict):
                        self.global_atm_price_rules[mode] = self._normalize_atm_rule(data[mode])
        except Exception as e:
            print(f"[ExecutionEngine] Error loading global ATM Price rule state: {e}")

    def _save_persisted_global_atm_price_rules(self):
        """Atomically saves Global Lowest-ATM Straddle Price auto-book rules to disk."""
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.global_atm_price_file.with_suffix(".tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(self.global_atm_price_rules, f, indent=2)
            tmp.replace(self.global_atm_price_file)
        except Exception as e:
            print(f"[ExecutionEngine] Error saving global ATM Price rule state: {e}")

    def _load_persisted_paper_state(self):
        """Loads paper positions, initial capital, and realized PnL from disk for seamless persistence."""
        try:
            if self.paper_positions_file.exists():
                with open(self.paper_positions_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    self.paper_initial_capital = float(data.get("initial_capital", 1000000.0))
                    self.paper_realized_pnl = float(data.get("realized_pnl", 0.0))
                    positions_list = data.get("positions", [])
                    for item in positions_list:
                        pos = PositionItem(**item)
                        self.paper_positions[pos.symbol] = pos
                    booked_list = data.get("booked_positions", [])
                    if isinstance(booked_list, list):
                        for b in booked_list:
                            if isinstance(b, dict) and b.get("symbol"):
                                self.paper_booked_positions[b["symbol"]] = b
                print(f"[ExecutionEngine] Loaded {len(self.paper_positions)} paper positions (Margin: ₹{self.paper_initial_capital:,.2f}) from disk.")
        except Exception as e:
            print(f"[ExecutionEngine] Error loading paper state: {e}")

    def _save_persisted_paper_state(self):
        """Saves current paper positions, initial capital, and realized PnL to disk."""
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            payload = {
                "initial_capital": getattr(self, "paper_initial_capital", 1000000.0),
                "realized_pnl": self.paper_realized_pnl,
                "updated_at": datetime.now().isoformat(),
                "positions": [pos.dict() for pos in self.paper_positions.values()],
                "booked_positions": list(self.paper_booked_positions.values())
            }
            with open(self.paper_positions_file, "w", encoding="utf-8") as f:
                json.dump(payload, f, indent=2)
        except Exception as e:
            print(f"[ExecutionEngine] Error saving paper state: {e}")

    def _log_paper_trade(self, trade_data: Dict):
        """Appends trade execution to local system audit ledger."""
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            existing_trades = []
            if self.paper_trades_file.exists():
                with open(self.paper_trades_file, "r", encoding="utf-8") as f:
                    try:
                        existing_trades = json.load(f)
                    except Exception:
                        existing_trades = []
            existing_trades.insert(0, trade_data)
            # Keep last 500 paper trades
            with open(self.paper_trades_file, "w", encoding="utf-8") as f:
                json.dump(existing_trades[:500], f, indent=2)
        except Exception as e:
            print(f"[ExecutionEngine] Error logging paper trade: {e}")

    def calculate_mpo_price(self, ltp: float, action: str) -> float:
        """
        Calculates Market Protection Order (MPO) limit price:
        - SELL: LTP - 15%
        - BUY:  LTP + 15%
        Rounded to exchange tick (0.05).
        """
        pct = settings.MPO_PERCENTAGE
        if action.upper() == "SELL":
            target = ltp * (1.0 - pct)
            # Ensure price doesn't go below tick size
            return max(0.05, round_to_tick(target, 0.05))
        else:
            target = ltp * (1.0 + pct)
            return round_to_tick(target, 0.05)

    @staticmethod
    def _parse_strike_and_opt(symbol: str) -> Tuple[Optional[int], str]:
        """
        Extracts (strike, option_type) cleanly across XTS ('SENSEX 03DEC2026 CE 84500')
        and FYERS ('BSE:SENSEX26D0384500CE', 'NSE:NIFTY26D0825700CE') symbol formats.
        """
        sym = (symbol or "").strip().upper()
        opt_type = "CE" if (" CE " in sym or sym.endswith("CE")) else ("PE" if (" PE " in sym or sym.endswith("PE")) else "FUT")
        # 1. XTS space-separated format: 'SENSEX 03DEC2026 CE 84500'
        m = re.search(r'(CE|PE)\s+(\d{4,6})', sym)
        if m:
            return int(m.group(2)), m.group(1)

        # 2. Strip FYERS underlying+expiry prefix (e.g. SENSEX26D03, NIFTY26DEC) before matching strike
        stripped = re.sub(r'^(?:NSE:|BSE:)?(?:NIFTY|SENSEX)\d{2}(?:[A-Z]{3}|[1-9OND]\d{2})', '', sym)
        m2 = re.search(r'(\d{4,6})\s*(CE|PE)', stripped)
        if m2:
            return int(m2.group(1)), m2.group(2)

        m3 = re.search(r'(\d{4,6})\s*(CE|PE)', sym)
        if m3:
            return int(m3.group(1)), m3.group(2)

        all_nums = re.findall(r'(\d{4,5})', stripped or sym)
        non_years = [int(n) for n in all_nums if n not in ("2024", "2025", "2026", "2027", "2028")]
        return (non_years[-1] if non_years else None), opt_type

    def resolve_instrument(self, instrument: Optional[str] = None, strike: Optional[int] = None, symbol: Optional[str] = None) -> str:
        """
        Determines whether the instrument is SENSEX or NIFTY based on symbol, instrument name, or strike.
        Symbol markers (SENSEX/BSE vs NIFTY) take priority so malformed strike heuristics never misclassify.
        SENSEX strikes are ~75,000-90,000; NIFTY strikes are ~20,000-30,000.
        """
        sym = (symbol or "").upper()
        if "SENSEX" in sym or "BSE:" in sym or "BSEFO" in sym:
            return "SENSEX"
        if "NIFTY" in sym or "NSE:" in sym or "NSEFO" in sym:
            return "NIFTY"
        if strike and strike > 50000:
            return "SENSEX"
        if strike and 0 < strike < 50000:
            return "NIFTY"
        inst = (instrument or "NIFTY").strip().upper()
        if "SENSEX" in inst or "BSE" in inst:
            return "SENSEX"
        return "NIFTY"

    def get_lot_size(self, instrument: Optional[str] = None, strike: Optional[int] = None, symbol: Optional[str] = None) -> int:
        """Returns 20 for SENSEX and 65 for NIFTY."""
        inst = self.resolve_instrument(instrument, strike, symbol)
        if inst == "SENSEX":
            return settings.LOT_SIZES.get("SENSEX", 20)
        return settings.LOT_SIZES.get("NIFTY", 65)

    def get_max_slice_qty(self, instrument: Optional[str] = None, strike: Optional[int] = None, symbol: Optional[str] = None) -> int:
        """
        Calculates maximum slice quantity as an exact integer multiple of the instrument's lot size.
        For NIFTY (lot 65): 1625 (25 lots * 65) — single order up to 1625, sliced only above 1625.
        For SENSEX (lot 20): 1000 (50 lots * 20) — single order up to 1000, sliced only above 1000.
        """
        inst = self.resolve_instrument(instrument, strike, symbol)
        lot_size = self.get_lot_size(inst)
        raw_freeze = settings.FREEZE_LIMITS.get(inst, 1625 if inst == "NIFTY" else 1000)
        max_slice = (raw_freeze // lot_size) * lot_size
        return max(lot_size, max_slice)

    def slice_order_qty(
        self,
        instrument: str,
        total_qty: int,
        strike: Optional[int] = None,
        symbol: Optional[str] = None
    ) -> List[int]:
        """
        Splits total quantity into chunks respecting freeze limits and exchange lot sizes:
        - For NIFTY: Single order up to 1625 qty; sliced above 1625 in strict multiples of 65 (max 1625 per slice).
        - For SENSEX: Single order up to 1000 qty; sliced above 1000 in strict multiples of 20 (max 1000 per slice).
        """
        real_inst = self.resolve_instrument(instrument, strike, symbol)
        lot_size = self.get_lot_size(real_inst)
        max_slice_qty = self.get_max_slice_qty(real_inst)

        # Enforce total_qty is at least 1 lot and a strict multiple of lot_size
        if total_qty <= 0:
            total_qty = lot_size
        elif total_qty % lot_size != 0:
            total_qty = max(lot_size, (total_qty // lot_size) * lot_size)

        if total_qty <= max_slice_qty:
            return [total_qty]

        slices = []
        remaining = total_qty
        while remaining > 0:
            chunk = min(remaining, max_slice_qty)
            chunk = (chunk // lot_size) * lot_size
            if chunk == 0:
                chunk = min(remaining, lot_size)
            slices.append(chunk)
            remaining -= chunk
        return slices

    async def _execute_single_leg(
        self,
        symbol: str,
        action: str,
        qty: int,
        ltp: float,
        product_type: str,
        instrument: str,
        is_paper: bool,
        tag: str = "",
        strike: Optional[int] = None,
        opt_type: Optional[str] = None,
        limit_price: Optional[float] = None
    ) -> List[Dict]:
        """Executes a single leg with MPO (or explicit limit_price) and concurrent Auto-Slicing in exact lot-size multiples."""
        real_inst = self.resolve_instrument(instrument, strike, symbol)
        lot_size = self.get_lot_size(real_inst)
        if limit_price is not None and limit_price > 0:
            order_limit = max(0.05, round_to_tick(float(limit_price), 0.05))
        else:
            order_limit = self.calculate_mpo_price(ltp, action)
        slices = self.slice_order_qty(real_inst, qty, strike, symbol)
        slice_count = len(slices)
        now_dt = datetime.now()
        timestamp = now_dt.strftime("%H:%M:%S.%f")[:-3]
        date_str = now_dt.strftime("%Y-%m-%d")

        if is_paper:
            execution_results = []
            for slice_idx, slice_qty in enumerate(slices):
                order_id = f"ORD-{uuid.uuid4().hex[:8].upper()}"
                fill_px = order_limit if (limit_price is not None and limit_price > 0) else ltp
                self._update_paper_position(
                    symbol=symbol,
                    instrument=real_inst,
                    action=action,
                    qty=slice_qty,
                    lots=int(slice_qty / lot_size),
                    price=fill_px,
                    product_type=product_type,
                    strategy_tag=tag or "MANUAL"
                )
                result = {
                    "order_id": order_id,
                    "symbol": symbol,
                    "instrument": real_inst,
                    "product_type": product_type,
                    "action": action,
                    "slice": f"{slice_idx + 1}/{slice_count}",
                    "qty": slice_qty,
                    "mpo_price": order_limit,
                    "filled_price": fill_px,
                    "status": "FILLED",
                    "mode": "PAPER",
                    "tag": tag,
                    "date": date_str,
                    "timestamp": timestamp,
                    "message": f"Simulated {action} filled @ ₹{fill_px:.2f} (Limit: ₹{order_limit:.2f})"
                }
                self._log_paper_trade(result)
                execution_results.append(result)
                self.order_logs.insert(0, result)
            return execution_results

        # Live execution: fire ALL slices concurrently with ZERO sequential wait
        async def _fire_slice(slice_idx: int, slice_qty: int) -> Dict:
            oid = f"ORD-{uuid.uuid4().hex[:8].upper()}"
            res = await self._place_live_order(
                symbol=symbol,
                action=action,
                qty=slice_qty,
                limit_price=order_limit,
                product_type=product_type,
                order_id=oid,
                instrument=real_inst,
                strike=strike,
                opt_type=opt_type
            )
            res["slice"] = f"{slice_idx + 1}/{slice_count}"
            res["tag"] = tag
            res["timestamp"] = timestamp
            return res

        if slice_count == 1:
            execution_results = [await _fire_slice(0, slices[0])]
        else:
            raw_results = await asyncio.gather(
                *[_fire_slice(idx, sq) for idx, sq in enumerate(slices)],
                return_exceptions=True
            )
            execution_results = []
            for idx, r in enumerate(raw_results):
                if isinstance(r, dict):
                    execution_results.append(r)
                else:
                    execution_results.append({
                        "order_id": f"ORD-{uuid.uuid4().hex[:8].upper()}",
                        "symbol": symbol,
                        "action": action,
                        "slice": f"{idx + 1}/{slice_count}",
                        "qty": slices[idx],
                        "status": "FAILED",
                        "gateway": "XTS",
                        "tag": tag,
                        "timestamp": timestamp,
                        "message": str(r),
                    })

        for result in execution_results:
            self.order_logs.insert(0, result)
        return execution_results

    @staticmethod
    def _resolve_hedge_ltp_fast(instrument: str, hedge_strike: int, opt_type: str, provided_ltp: Optional[float] = None) -> float:
        """Resolves hedge LTP from in-memory chain/extra ticks in O(1) without network wait."""
        if provided_ltp is not None and provided_ltp > 0:
            return float(provided_ltp)
        try:
            from option_chain_engine import option_chain_engine
            ltp = option_chain_engine.get_position_ltp(instrument, hedge_strike, opt_type)
            if ltp and ltp > 0:
                return float(ltp)
            chain = option_chain_engine.chain_cache.get(instrument, {})
            if chain:
                nearest_stk = min(chain.keys(), key=lambda s: abs(s - hedge_strike))
                row = chain[nearest_stk]
                ref_ltp = float(row.ce_ltp if opt_type == "CE" else row.pe_ltp)
                if ref_ltp > 0:
                    return max(5.0, ref_ltp)
        except Exception:
            pass
        return 15.0

    async def execute_order(self, req: OrderRequest) -> Dict:
        """
        Executes single leg order (BUY or SELL) with MPO, Auto-Hedge and Auto-Slicing.
        Supports both Paper Simulation and Live Broker execution.
        If HEDGE is active and action is SELL: fires hedge BUY and main SELL concurrently with zero wait!
        """
        instrument = self.resolve_instrument(req.instrument, req.strike, req.symbol)
        req.instrument = instrument
        action = req.action.upper()
        lot_size = self.get_lot_size(instrument, req.strike, req.symbol)
        # Strictly enforce lot-size multiple matching requested lots (65 for NIFTY, 20 for SENSEX)
        if req.lots and req.lots > 0:
            expected_qty = req.lots * lot_size
            if req.qty != expected_qty:
                print(f"[ExecutionEngine] ⚠️ Normalizing {instrument} qty from {req.qty} to {expected_qty} (lots={req.lots} × lot_size={lot_size})")
                req.qty = expected_qty
        elif req.qty % lot_size != 0:
            req.qty = max(lot_size, (req.qty // lot_size) * lot_size)
        ltp = max(0.5, req.current_ltp) if (req.current_ltp is not None and req.current_ltp > 0) else 5.0
        product_type = req.product_type or settings.PRODUCT_TYPES.get(instrument, "INTRADAY")
        
        # Pre-Trade Strategy Lot Limit & Capital Guard (Only for new entries, never block square-off/exits)
        is_exit = any(k in (req.tag or "").upper() for k in ["EXIT", "SQUARE_OFF", "PANIC", "CLOSE", "TARGET", "SL"])
        if not is_exit:
            strategy_name = "MANUAL"
            if req.tag:
                u_tag = req.tag.upper()
                if "RANGEFLOW" in u_tag: strategy_name = "RANGEFLOW"
                elif "DELTA_NEUTRAL" in u_tag: strategy_name = "DELTA_NEUTRAL"
                elif "STRADDLE" in u_tag: strategy_name = "STRADDLE"
                elif "STRANGLE" in u_tag: strategy_name = "STRANGLE"
                else: strategy_name = u_tag
                
            MAX_STRATEGY_LOTS = {"RANGEFLOW": 10, "DELTA_NEUTRAL": 500, "STRADDLE": 500, "STRANGLE": 500, "MARTINGALE": 500, "MANUAL": 500}
            lot_cap = MAX_STRATEGY_LOTS.get(strategy_name, 500)
            if req.lots > lot_cap:
                err_msg = f"Pre-Trade Risk Violation: {strategy_name} lots ({req.lots}) exceeds allocated limit ({lot_cap} lots)."
                print(f"[ExecutionEngine] ❌ {err_msg}")
                return {
                    "success": False,
                    "symbol": req.symbol,
                    "action": action,
                    "message": err_msg
                }
        
        # 0. If HEDGE is active and action is SELL: fire BUY hedge FIRST, then fire SELL immediately without waiting for BUY round-trip!
        if req.use_hedge and action == "SELL":
            hedge_sym = req.hedge_symbol
            step = 100 if instrument == "SENSEX" else 50
            offset = req.hedge_distance or settings.DEFAULT_HEDGE_OFFSET_STRIKES
            parsed_strike, parsed_opt = self._parse_strike_and_opt(req.symbol)
            opt_type = req.opt_type or (parsed_opt if parsed_opt in ("CE", "PE") else "CE")
            strike = req.strike or parsed_strike or (24100 if instrument == "NIFTY" else 84000)
            hedge_strike = strike + (offset * step) if opt_type == "CE" else strike - (offset * step)
            hedge_ltp = self._resolve_hedge_ltp_fast(instrument, hedge_strike, opt_type, req.hedge_ltp)
            
            # If hedge symbol wasn't resolved by caller, resolve active contract dynamically
            if not hedge_sym:
                contract = instrument_master.find_contract(instrument, hedge_strike, opt_type)
                hedge_sym = contract["tsym"] if contract else f"{instrument} {hedge_strike} {opt_type}"
            
            if not hedge_sym:
                err_msg = f"Auto-Hedge resolution failed for {req.symbol}. SELL order aborted to prevent margin rejection."
                print(f"[ExecutionEngine] ❌ {err_msg}")
                return {
                    "success": False,
                    "symbol": req.symbol,
                    "action": action,
                    "message": err_msg
                }

            print(f"[ExecutionEngine] 🛡️ AUTO-HEDGE: Firing BUY order FIRST for {hedge_sym}, dispatching SELL {req.symbol} immediately after...")
            hedge_task = asyncio.create_task(self._execute_single_leg(
                symbol=hedge_sym,
                action="BUY",
                qty=req.qty,
                ltp=max(0.5, hedge_ltp),
                product_type=product_type,
                instrument=instrument,
                is_paper=req.is_paper,
                tag=f"HEDGE_{req.symbol}",
                strike=hedge_strike,
                opt_type=opt_type
            ))

            # Yield event loop briefly (20ms live / 0ms paper) so BUY HTTP request leaves socket strictly before SELL
            await asyncio.sleep(0 if req.is_paper else 0.02)

            main_task = asyncio.create_task(self._execute_single_leg(
                symbol=req.symbol,
                action=action,
                qty=req.qty,
                ltp=ltp,
                product_type=product_type,
                instrument=instrument,
                is_paper=req.is_paper,
                tag=req.tag or "OptAlgoFlow",
                strike=strike,
                opt_type=opt_type,
                limit_price=req.limit_price
            ))

            hedge_slices, main_slices = await asyncio.gather(hedge_task, main_task)

            failed_hedge = [s for s in (hedge_slices or []) if s.get("status") in ("FAILED", "REJECTED")]
            hedge_ok = bool(hedge_slices) and len(failed_hedge) == 0
            hedge_res = {
                "success": hedge_ok,
                "symbol": hedge_sym,
                "action": "BUY",
                "total_qty": req.qty,
                "slices": hedge_slices,
                "message": failed_hedge[0].get("message", "BUY hedge rejected at broker") if failed_hedge else "Hedge BUY placed"
            }

            failed_main = [s for s in (main_slices or []) if s.get("status") in ("FAILED", "REJECTED")]
            main_ok = bool(main_slices) and len(failed_main) == 0
            errs = []
            if not hedge_ok:
                errs.append(f"Hedge BUY: {hedge_res['message']}")
            if not main_ok:
                errs.append(failed_main[0].get("message", "Main SELL order failed at broker") if failed_main else "Main SELL order failed")
            return {
                "success": hedge_ok and main_ok,
                "symbol": req.symbol,
                "action": action,
                "total_qty": req.qty,
                "slices": main_slices,
                "hedge_order": hedge_res,
                "message": " | ".join(errs) if errs else "Order executed"
            }

        # Normal single order without hedge
        parsed_strike, parsed_opt = self._parse_strike_and_opt(req.symbol)
        norm_opt = req.opt_type or (parsed_opt if parsed_opt in ("CE", "PE") else "PE")
        norm_strike = req.strike or parsed_strike

        main_slices = await self._execute_single_leg(
            symbol=req.symbol,
            action=action,
            qty=req.qty,
            ltp=ltp,
            product_type=product_type,
            instrument=instrument,
            is_paper=req.is_paper,
            tag=req.tag or "OptAlgoFlow",
            strike=norm_strike,
            opt_type=norm_opt,
            limit_price=req.limit_price
        )
        failed_slices = [s for s in (main_slices or []) if s.get("status") in ("FAILED", "REJECTED")]
        order_ok = bool(main_slices) and len(failed_slices) == 0
        return {
            "success": order_ok,
            "symbol": req.symbol,
            "action": action,
            "total_qty": req.qty,
            "slices": main_slices,
            "hedge_order": None,
            "message": failed_slices[0].get("message", "Order failed at broker") if failed_slices else "Order executed"
        }

    async def resolve_order_fills(
        self,
        slices: List[Dict],
        fallback_ltp: float,
        is_paper: bool,
        wait_seconds: float = 2.5
    ) -> Dict:
        """
        Resolves actual broker fill quantity & volume-weighted average fill price for executed slices.
        In Paper mode, returns exact simulated fill price immediately.
        In Live XTS mode, briefly polls order book for actual OrderAverageTradedPrice.
        """
        if not slices:
            return {"filled_qty": 0, "avg_fill_price": round(fallback_ltp, 2), "all_filled": False, "open_order_ids": []}

        if is_paper:
            tot_qty = sum(int(s.get("qty", 0)) for s in slices if s.get("status") == "FILLED")
            tot_val = sum(int(s.get("qty", 0)) * float(s.get("filled_price", fallback_ltp)) for s in slices if s.get("status") == "FILLED")
            avg_px = round(tot_val / tot_qty, 2) if tot_qty > 0 else round(fallback_ltp, 2)
            return {
                "filled_qty": tot_qty,
                "avg_fill_price": avg_px,
                "all_filled": tot_qty > 0,
                "open_order_ids": [],
            }

        xts_ids: List[int] = []
        for s in slices:
            oid = s.get("order_id")
            if oid is not None and str(oid).isdigit() and s.get("status") == "PLACED":
                xts_ids.append(int(oid))

        if not xts_ids or not self.xts_client or not self.xts_client.is_connected:
            tot_qty = sum(int(s.get("qty", 0)) for s in slices if s.get("status") in ("FILLED", "PLACED"))
            return {
                "filled_qty": tot_qty,
                "avg_fill_price": round(fallback_ltp, 2),
                "all_filled": tot_qty > 0,
                "open_order_ids": [],
            }

        deadline = asyncio.get_event_loop().time() + max(0.2, wait_seconds)
        parsed_by_id: Dict[int, Dict] = {}

        while True:
            orders = await self.xts_client.get_orders(force=True)
            parsed_by_id = {}
            for o in orders:
                try:
                    oid = int(o.get("AppOrderID") or 0)
                    if oid in xts_ids:
                        parsed_by_id[oid] = self.xts_client.parse_order_record(o)
                except Exception:
                    continue

            all_terminal = len(parsed_by_id) == len(xts_ids) and all(
                p["status"] in ("FILLED", "CANCELLED", "REJECTED") for p in parsed_by_id.values()
            )
            if all_terminal or asyncio.get_event_loop().time() >= deadline:
                break
            await asyncio.sleep(0.05)

        tot_filled = 0
        tot_val = 0.0
        open_ids: List[int] = []
        for oid in xts_ids:
            p = parsed_by_id.get(oid)
            if not p:
                continue
            f_qty = int(p.get("filled_qty") or 0)
            f_px = float(p.get("avg_price") or 0.0)
            if f_qty > 0:
                tot_filled += f_qty
                tot_val += f_qty * (f_px if f_px > 0 else fallback_ltp)
            if p["status"] in ("OPEN", "PARTIALLY_FILLED"):
                open_ids.append(oid)

        avg_px = round(tot_val / tot_filled, 2) if tot_filled > 0 else round(fallback_ltp, 2)
        return {
            "filled_qty": tot_filled,
            "avg_fill_price": avg_px,
            "all_filled": (len(open_ids) == 0 and tot_filled > 0),
            "open_order_ids": open_ids,
        }

    async def execute_straddle_order(self, req: StraddleOrderRequest) -> Dict:
        """
        Executes Straddle:
        - If HEDGE is active and action is SELL: fires BUY hedge orders FIRST to guarantee RMS margin benefit.
        - STRICT GATE: If any BUY hedge leg fails, main CE and PE SELL legs are ABORTED immediately.
        - Immediately fires CE and PE SELL legs concurrently once hedges are verified placed.
        """
        return await self._execute_paired_legs_order(
            pair_type="STRADDLE",
            instrument=req.instrument,
            ce_strike=req.strike,
            pe_strike=req.strike,
            ce_symbol=req.ce_symbol,
            pe_symbol=req.pe_symbol,
            ce_ltp=req.ce_ltp,
            pe_ltp=req.pe_ltp,
            action=req.action,
            lots=req.lots,
            qty=req.qty,
            use_hedge=req.use_hedge,
            hedge_distance=req.hedge_distance,
            hedge_ce_symbol=req.hedge_ce_symbol,
            hedge_pe_symbol=req.hedge_pe_symbol,
            hedge_ce_ltp=req.hedge_ce_ltp,
            hedge_pe_ltp=req.hedge_pe_ltp,
            is_paper=req.is_paper,
        )

    async def execute_strangle_order(self, req: StrangleOrderRequest) -> Dict:
        """
        Executes Strangle (distinct PE & CE strikes):
        - If HEDGE is active and action is SELL: fires BUY OTM hedge legs relative to each short leg FIRST.
        - Immediately fires CE and PE legs concurrently.
        """
        return await self._execute_paired_legs_order(
            pair_type="STRANGLE",
            instrument=req.instrument,
            ce_strike=req.ce_strike,
            pe_strike=req.pe_strike,
            ce_symbol=req.ce_symbol,
            pe_symbol=req.pe_symbol,
            ce_ltp=req.ce_ltp,
            pe_ltp=req.pe_ltp,
            action=req.action,
            lots=req.lots,
            qty=req.qty,
            use_hedge=req.use_hedge,
            hedge_distance=req.hedge_distance,
            hedge_ce_symbol=req.hedge_ce_symbol,
            hedge_pe_symbol=req.hedge_pe_symbol,
            hedge_ce_ltp=req.hedge_ce_ltp,
            hedge_pe_ltp=req.hedge_pe_ltp,
            is_paper=req.is_paper,
        )

    async def _execute_paired_legs_order(
        self,
        *,
        pair_type: str,
        instrument: str,
        ce_strike: int,
        pe_strike: int,
        ce_symbol: str,
        pe_symbol: str,
        ce_ltp: float,
        pe_ltp: float,
        action: str,
        lots: int,
        qty: Optional[int],
        use_hedge: bool,
        hedge_distance: Optional[int],
        hedge_ce_symbol: Optional[str],
        hedge_pe_symbol: Optional[str],
        hedge_ce_ltp: Optional[float],
        hedge_pe_ltp: Optional[float],
        is_paper: bool,
    ) -> Dict:
        """Shared execution pipeline for 1-Click Straddle & Strangle orders with optional auto-hedging."""
        instrument = self.resolve_instrument(instrument, ce_strike or pe_strike, ce_symbol or pe_symbol)
        action = action.upper()
        lot_size = self.get_lot_size(instrument, ce_strike or pe_strike, ce_symbol or pe_symbol)
        if lots and lots > 0:
            total_qty = lots * lot_size
        else:
            total_qty = qty or lot_size
            if total_qty % lot_size != 0:
                total_qty = max(lot_size, (total_qty // lot_size) * lot_size)
        product_type = settings.PRODUCT_TYPES.get(instrument, "INTRADAY")

        hedge_orders = []
        hedge_tasks = []
        hedge_syms = []

        # 1. Fire BUY hedge orders FIRST, then immediately dispatch CE & PE legs concurrently
        if use_hedge and action == "SELL":
            step = 100 if instrument == "SENSEX" else 50
            offset = hedge_distance or settings.DEFAULT_HEDGE_OFFSET_STRIKES
            ce_hedge_strike = ce_strike + (offset * step)
            pe_hedge_strike = pe_strike - (offset * step)

            if not hedge_ce_symbol:
                contract_ce = instrument_master.find_contract(instrument, ce_hedge_strike, "CE")
                hedge_ce_symbol = contract_ce["tsym"] if contract_ce else f"{instrument} {ce_hedge_strike} CE"
            resolved_ce_h_ltp = self._resolve_hedge_ltp_fast(instrument, ce_hedge_strike, "CE", hedge_ce_ltp)

            if not hedge_pe_symbol:
                contract_pe = instrument_master.find_contract(instrument, pe_hedge_strike, "PE")
                hedge_pe_symbol = contract_pe["tsym"] if contract_pe else f"{instrument} {pe_hedge_strike} PE"
            resolved_pe_h_ltp = self._resolve_hedge_ltp_fast(instrument, pe_hedge_strike, "PE", hedge_pe_ltp)

            if hedge_ce_symbol:
                hedge_syms.append(hedge_ce_symbol)
                hedge_tasks.append(asyncio.create_task(self._execute_single_leg(
                    symbol=hedge_ce_symbol,
                    action="BUY",
                    qty=total_qty,
                    ltp=max(0.5, resolved_ce_h_ltp or 5.0),
                    product_type=product_type,
                    instrument=instrument,
                    is_paper=is_paper,
                    tag="HEDGE_CE",
                    strike=ce_hedge_strike,
                    opt_type="CE"
                )))
            if hedge_pe_symbol:
                hedge_syms.append(hedge_pe_symbol)
                hedge_tasks.append(asyncio.create_task(self._execute_single_leg(
                    symbol=hedge_pe_symbol,
                    action="BUY",
                    qty=total_qty,
                    ltp=max(0.5, resolved_pe_h_ltp or 5.0),
                    product_type=product_type,
                    instrument=instrument,
                    is_paper=is_paper,
                    tag="HEDGE_PE",
                    strike=pe_hedge_strike,
                    opt_type="PE"
                )))

            if hedge_tasks:
                print(f"[ExecutionEngine] 🛡️ {pair_type} AUTO-HEDGE: Firing {len(hedge_tasks)} BUY hedge leg(s) FIRST, dispatching CE & PE SELL legs immediately...")
                await asyncio.sleep(0 if is_paper else 0.02)

        tag_base = f"STRADDLE_{ce_strike}" if pair_type == "STRADDLE" else f"STRANGLE_{pe_strike}_{ce_strike}"
        ce_task = asyncio.create_task(self._execute_single_leg(
            symbol=ce_symbol,
            action=action,
            qty=total_qty,
            ltp=max(0.5, ce_ltp),
            product_type=product_type,
            instrument=instrument,
            is_paper=is_paper,
            tag=f"{tag_base}_CE",
            strike=ce_strike,
            opt_type="CE"
        ))
        pe_task = asyncio.create_task(self._execute_single_leg(
            symbol=pe_symbol,
            action=action,
            qty=total_qty,
            ltp=max(0.5, pe_ltp),
            product_type=product_type,
            instrument=instrument,
            is_paper=is_paper,
            tag=f"{tag_base}_PE",
            strike=pe_strike,
            opt_type="PE"
        ))

        all_results = await asyncio.gather(*hedge_tasks, ce_task, pe_task, return_exceptions=True)
        n_hedges = len(hedge_tasks)
        hedge_raw_results = all_results[:n_hedges]
        ce_slices, pe_slices = all_results[n_hedges], all_results[n_hedges + 1]

        has_hedge_failure = False
        hedge_errs = []
        for idx, h_raw in enumerate(hedge_raw_results):
            sym = hedge_syms[idx]
            if isinstance(h_raw, list):
                failed_slice = next((s for s in h_raw if s.get("status") in ["FAILED", "REJECTED"]), None)
                if failed_slice:
                    has_hedge_failure = True
                    fmsg = failed_slice.get("message", "Hedge order rejected")
                    hedge_errs.append(fmsg)
                    hedge_orders.append({"success": False, "symbol": sym, "error": fmsg, "slices": h_raw})
                else:
                    hedge_orders.append({"success": True, "symbol": sym, "action": "BUY", "slices": h_raw})
            else:
                has_hedge_failure = True
                fmsg = str(h_raw)
                hedge_errs.append(fmsg)
                hedge_orders.append({"success": False, "symbol": sym, "error": fmsg})

        def _eval_leg(slices_res, sym):
            if isinstance(slices_res, list):
                failed = [s for s in slices_res if s.get("status") in ("FAILED", "REJECTED")]
                ok = bool(slices_res) and len(failed) == 0
                err = failed[0].get("message", "Order rejected at broker") if failed else None
                return ok, {"success": ok, "symbol": sym, "action": action, "slices": slices_res, "error": err}
            return False, {"success": False, "symbol": sym, "action": action, "slices": [], "error": str(slices_res)}

        ce_ok, ce_order = _eval_leg(ce_slices, ce_symbol)
        pe_ok, pe_order = _eval_leg(pe_slices, pe_symbol)
        overall_ok = (not has_hedge_failure) and ce_ok and pe_ok
        errs = hedge_errs + [o["error"] for o in (ce_order, pe_order) if not o["success"] and o.get("error")]

        resp: Dict[str, Any] = {
            "success": overall_ok,
            "action": action,
            "lots": lots,
            "qty": total_qty,
            "ce_order": ce_order,
            "pe_order": pe_order,
            "hedge_orders": hedge_orders,
            "message": " | ".join(errs) if errs else f"{pair_type.capitalize()} executed"
        }
        if pair_type == "STRADDLE":
            resp["straddle_strike"] = ce_strike
        else:
            resp["pe_strike"] = pe_strike
            resp["ce_strike"] = ce_strike
        return resp

    def _update_paper_position(
        self,
        symbol: str,
        instrument: str,
        action: str,
        qty: int,
        lots: int,
        price: float,
        product_type: str,
        strategy_tag: str = "MANUAL"
    ):
        """Updates in-memory paper positions, netting positions and computing P&L."""
        existing = self.paper_positions.get(symbol)
        
        # Clean strategy tag resolution
        norm_tag = "MANUAL"
        if strategy_tag:
            u_tag = strategy_tag.upper()
            if "RANGEFLOW" in u_tag: norm_tag = "RANGEFLOW"
            elif "STRADDLE" in u_tag: norm_tag = "STRADDLE"
            elif "STRANGLE" in u_tag: norm_tag = "STRANGLE"
            elif "MARTINGALE" in u_tag: norm_tag = "MARTINGALE"
            elif "VWAP" in u_tag: norm_tag = "VWAP"
            elif "MANUAL" in u_tag: norm_tag = "MANUAL"
            else: norm_tag = u_tag
        
        # Determine option type and strike
        strike, opt_type = self._parse_strike_and_opt(symbol)
        
        signed_qty = qty if action == "BUY" else -qty
        
        if not existing:
            # New Position
            self.paper_positions[symbol] = PositionItem(
                id=symbol,
                symbol=symbol,
                instrument=instrument,
                option_type=opt_type,
                strike=strike,
                action=action,
                qty=signed_qty,
                lots=lots if action == "BUY" else -lots,
                avg_price=price,
                ltp=price,
                pnl=0.0,
                pnl_pct=0.0,
                product_type=product_type,
                is_paper=True,
                strategy_tag=norm_tag
            )
        else:
            old_qty = existing.qty
            new_qty = old_qty + signed_qty
            
            # If position squared off or reversed
            if (old_qty > 0 and signed_qty < 0) or (old_qty < 0 and signed_qty > 0):
                # Calculate Realized PnL for closed lots
                closed_qty = min(abs(old_qty), abs(signed_qty))
                lot_size = self.get_lot_size(instrument, strike=strike, symbol=symbol)
                if old_qty > 0:  # Closing a long
                    realized = closed_qty * (price - existing.avg_price)
                    b_avg = existing.avg_price
                    s_avg = price
                    orig_side = "BUY"
                else:            # Closing a short
                    realized = closed_qty * (existing.avg_price - price)
                    b_avg = price
                    s_avg = existing.avg_price
                    orig_side = "SELL"
                self.paper_realized_pnl += realized

                # Record in booked positions ledger for Net Position Table
                prev_booked = self.paper_booked_positions.get(symbol)
                if prev_booked:
                    prev_qty = int(prev_booked.get("booked_qty", 0) or 0)
                    new_booked_qty = prev_qty + closed_qty
                    prev_b_avg = float(prev_booked.get("buy_avg", 0.0) or 0.0)
                    prev_s_avg = float(prev_booked.get("sell_avg", 0.0) or 0.0)
                    merged_b_avg = ((prev_qty * prev_b_avg) + (closed_qty * b_avg)) / new_booked_qty if new_booked_qty > 0 else b_avg
                    merged_s_avg = ((prev_qty * prev_s_avg) + (closed_qty * s_avg)) / new_booked_qty if new_booked_qty > 0 else s_avg
                    merged_realized = float(prev_booked.get("realized_pnl", 0.0) or 0.0) + realized
                else:
                    new_booked_qty = closed_qty
                    merged_b_avg = b_avg
                    merged_s_avg = s_avg
                    merged_realized = realized

                self.paper_booked_positions[symbol] = {
                    "id": symbol,
                    "symbol": symbol,
                    "instrument": instrument,
                    "option_type": opt_type,
                    "strike": strike,
                    "side": orig_side,
                    "booked_qty": new_booked_qty,
                    "booked_lots": max(1, int(new_booked_qty / lot_size)),
                    "buy_avg": round(merged_b_avg, 2),
                    "sell_avg": round(merged_s_avg, 2),
                    "ltp": round(price, 2),
                    "realized_pnl": round(merged_realized, 2),
                    "status": "CLOSED" if new_qty == 0 else "PARTIAL",
                    "is_paper": True,
                    "strategy_tag": existing.strategy_tag or norm_tag,
                }

            if new_qty == 0:
                # Fully closed position
                del self.paper_positions[symbol]
                self._save_persisted_paper_state()
                return
            
            # If adding to same direction
            if (old_qty > 0 and signed_qty > 0) or (old_qty < 0 and signed_qty < 0):
                new_avg = ((abs(old_qty) * existing.avg_price) + (qty * price)) / abs(new_qty)
                existing.avg_price = round(new_avg, 2)
            
            existing.qty = new_qty
            existing.action = "BUY" if new_qty > 0 else "SELL"
            existing.lots = int(new_qty / self.get_lot_size(instrument))
            existing.ltp = price

        # Persist updated positions locally to system disk
        self._save_persisted_paper_state()

    def update_live_position_prices(self, price_map: Dict[str, float]):
        """Updates LTP and unrealized PnL of all open positions, and triggers Target/SL auto-exits."""
        # 1. Update Paper Positions
        for symbol, pos in list(self.paper_positions.items()):
            if symbol in price_map:
                current_ltp = price_map[symbol]
                pos.ltp = current_ltp
                if pos.qty > 0:  # Long
                    pos.pnl = round(pos.qty * (current_ltp - pos.avg_price), 2)
                else:            # Short
                    pos.pnl = round(abs(pos.qty) * (pos.avg_price - current_ltp), 2)
                
                cost = abs(pos.qty) * pos.avg_price
                pos.pnl_pct = round((pos.pnl / cost * 100), 2) if cost > 0 else 0.0

                # Check Target Trigger
                if pos.target is not None and pos.target > 0:
                    target_hit = (pos.action == "SELL" and pos.ltp <= pos.target) or (pos.action == "BUY" and pos.ltp >= pos.target)
                    if target_hit:
                        tgt_val = float(pos.target)
                        ltp_val = float(pos.ltp)
                        print(f"[TARGET HIT] Paper position {symbol} reached target ₹{tgt_val}! Auto exiting.")
                        pos.target = None
                        t_lots = pos.target_lots if (pos.target_lots and pos.target_lots <= abs(pos.lots)) else abs(pos.lots)
                        t_qty = t_lots * self.get_lot_size(pos.instrument)
                        opp_action = "BUY" if pos.action == "SELL" else "SELL"
                        
                        async def _exec_paper_target(req_order, tv=tgt_val, lv=ltp_val):
                            try:
                                res = await self.execute_order(req_order)
                                print(f"[PAPER TARGET EXEC] Result: {res.get('success')}")
                                self._emit_target_sl_event("TARGET", req_order, res, tv, lv)
                            except Exception as ex:
                                print(f"[PAPER TARGET EXEC ERROR] {ex}")
                                self._emit_target_sl_event("TARGET", req_order, {"success": False, "message": str(ex)}, tv, lv)

                        asyncio.create_task(_exec_paper_target(OrderRequest(
                            symbol=pos.symbol,
                            action=opp_action,
                            qty=t_qty,
                            lots=t_lots,
                            current_ltp=ltp_val,
                            instrument=pos.instrument,
                            is_paper=True,
                            tag="PAPER_TARGET_EXIT"
                        )))

                # Check Stop Loss Trigger
                if pos.sl is not None and pos.sl > 0:
                    sl_hit = (pos.action == "SELL" and pos.ltp >= pos.sl) or (pos.action == "BUY" and pos.ltp <= pos.sl)
                    if sl_hit:
                        sl_val = float(pos.sl)
                        ltp_val = float(pos.ltp)
                        print(f"[SL HIT] Paper position {symbol} reached SL ₹{sl_val}! Auto exiting.")
                        pos.sl = None
                        sl_lots = pos.sl_lots if (pos.sl_lots and pos.sl_lots <= abs(pos.lots)) else abs(pos.lots)
                        sl_qty = sl_lots * self.get_lot_size(pos.instrument)
                        opp_action = "BUY" if pos.action == "SELL" else "SELL"
                        
                        async def _exec_paper_sl(req_order, sv=sl_val, lv=ltp_val):
                            try:
                                res = await self.execute_order(req_order)
                                print(f"[PAPER SL EXEC] Result: {res.get('success')}")
                                self._emit_target_sl_event("SL", req_order, res, sv, lv)
                            except Exception as ex:
                                print(f"[PAPER SL EXEC ERROR] {ex}")
                                self._emit_target_sl_event("SL", req_order, {"success": False, "message": str(ex)}, sv, lv)

                        asyncio.create_task(_exec_paper_sl(OrderRequest(
                            symbol=pos.symbol,
                            action=opp_action,
                            qty=sl_qty,
                            lots=sl_lots,
                            current_ltp=ltp_val,
                            instrument=pos.instrument,
                            is_paper=True,
                            tag="PAPER_SL_EXIT"
                        )))

        # 2. Check Target & SL for Live XTS Positions
        if hasattr(self, "live_targets_sl") and self.live_targets_sl and self.xts_client and self.xts_client.cached_positions:
            for p in list(self.xts_client.cached_positions):
                symbol = str(p.get("TradingSymbol", p.get("ExchangeInstrumentID", "")))
                rule = self.live_targets_sl.get(symbol)
                # Fallback search if symbol variant differed
                if not rule:
                    for k, r in self.live_targets_sl.items():
                        if k in symbol or symbol in k:
                            rule = r
                            symbol = k
                            break

                if rule:
                    tgt = rule.get("target")
                    sl = rule.get("sl")
                    net_qty = int(float(p.get("Quantity", p.get("OpenPositionQuantity", 0))))
                    if net_qty == 0:
                        continue

                    # Accurate live LTP: O(1) lookup across active chain + extra OTM ticks, then XTS LastTradedPrice
                    current_ltp = 0.0
                    instrument = "SENSEX" if "SENSEX" in symbol or "BSE" in str(p.get("ExchangeSegment", "")) else "NIFTY"
                    stk, opt_type = self._parse_strike_and_opt(symbol)

                    try:
                        from option_chain_engine import option_chain_engine
                        resolved = option_chain_engine.get_position_ltp(instrument, stk, opt_type, symbol)
                        if resolved is not None and resolved > 0:
                            current_ltp = float(resolved)
                    except Exception:
                        pass

                    if current_ltp <= 0:
                        current_ltp = float(price_map.get(symbol, 0.0) or p.get("LastTradedPrice") or p.get("LTP") or p.get("NetPrice") or 0.0)

                    if current_ltp <= 0:
                        continue

                    is_short = net_qty < 0
                    tgt_lots = rule.get("target_lots")
                    sl_lots = rule.get("sl_lots")
                    lot_size = self.get_lot_size(instrument, symbol=symbol)
                    pos_lots = abs(int(net_qty / lot_size))

                    # Live Target Check
                    tgt_key = f"{symbol}:TGT"
                    if tgt is not None and tgt > 0 and tgt_key not in self._target_sl_in_flight:
                        if (is_short and current_ltp <= tgt) or (not is_short and current_ltp >= tgt):
                            self._target_sl_in_flight.add(tgt_key)
                            print(f"[LIVE TARGET HIT] {symbol} hit target ₹{tgt} (LTP: ₹{current_ltp})! Auto squaring off.")
                            opposing_action = "BUY" if is_short else "SELL"
                            exit_lots = tgt_lots if (tgt_lots and tgt_lots <= pos_lots) else pos_lots
                            exit_qty = exit_lots * lot_size

                            async def _exec_live_target(req_order, sym_key=symbol, flight_key=tgt_key, tgt_val=tgt, ltp_val=current_ltp):
                                try:
                                    print(f"[LIVE TARGET DISPATCH] Firing square-off {req_order.action} {req_order.qty} qty for {req_order.symbol}...")
                                    res = await self.execute_order(req_order)
                                    print(f"[LIVE TARGET RESULT] Success: {res.get('success')}, Details: {res}")
                                    self._emit_target_sl_event("TARGET", req_order, res, float(tgt_val), float(ltp_val))
                                    if res.get("success"):
                                        r_ref = self.live_targets_sl.get(sym_key)
                                        if r_ref:
                                            r_ref["target"] = None
                                            r_ref["target_lots"] = None
                                            if not r_ref.get("sl"):
                                                self.live_targets_sl.pop(sym_key, None)
                                            self._save_persisted_live_targets_sl()
                                        asyncio.create_task(telegram_notifier.send_message(
                                            f"🎯 <b>Target Hit on Live Position!</b>\n"
                                            f"Symbol: <b>{sym_key}</b>\n"
                                            f"Target: <b>₹{tgt_val:.2f}</b> | LTP: <b>₹{ltp_val:.2f}</b>\n"
                                            f"Auto Squared Off!"
                                        ))
                                except Exception as ex:
                                    print(f"[LIVE TARGET ERROR] Failed to dispatch order: {ex}")
                                    self._emit_target_sl_event("TARGET", req_order, {"success": False, "message": str(ex)}, float(tgt_val), float(ltp_val))
                                finally:
                                    self._target_sl_in_flight.discard(flight_key)

                            asyncio.create_task(_exec_live_target(OrderRequest(
                                symbol=symbol,
                                action=opposing_action,
                                qty=exit_qty,
                                lots=exit_lots,
                                current_ltp=current_ltp,
                                instrument=instrument,
                                strike=stk,
                                opt_type=opt_type if opt_type in ("CE", "PE") else None,
                                is_paper=False,
                                tag="LIVE_TARGET_EXIT"
                            )))

                    # Live Stop Loss Check
                    sl_key = f"{symbol}:SL"
                    if sl is not None and sl > 0 and sl_key not in self._target_sl_in_flight:
                        if (is_short and current_ltp >= sl) or (not is_short and current_ltp <= sl):
                            self._target_sl_in_flight.add(sl_key)
                            print(f"[LIVE SL HIT] {symbol} hit SL ₹{sl} (LTP: ₹{current_ltp})! Auto squaring off.")
                            opposing_action = "BUY" if is_short else "SELL"
                            exit_lots = sl_lots if (sl_lots and sl_lots <= pos_lots) else pos_lots
                            exit_qty = exit_lots * lot_size

                            async def _exec_live_sl(req_order, sym_key=symbol, flight_key=sl_key, sl_val=sl, ltp_val=current_ltp):
                                try:
                                    print(f"[LIVE SL DISPATCH] Firing square-off {req_order.action} {req_order.qty} qty for {req_order.symbol}...")
                                    res = await self.execute_order(req_order)
                                    print(f"[LIVE SL RESULT] Success: {res.get('success')}, Details: {res}")
                                    self._emit_target_sl_event("SL", req_order, res, float(sl_val), float(ltp_val))
                                    if res.get("success"):
                                        r_ref = self.live_targets_sl.get(sym_key)
                                        if r_ref:
                                            r_ref["sl"] = None
                                            r_ref["sl_lots"] = None
                                            if not r_ref.get("target"):
                                                self.live_targets_sl.pop(sym_key, None)
                                            self._save_persisted_live_targets_sl()
                                        asyncio.create_task(telegram_notifier.send_message(
                                            f"🛑 <b>Stop Loss Hit on Live Position!</b>\n"
                                            f"Symbol: <b>{sym_key}</b>\n"
                                            f"Stop Loss: <b>₹{sl_val:.2f}</b> | LTP: <b>₹{ltp_val:.2f}</b>\n"
                                            f"Auto Squared Off!"
                                        ))
                                except Exception as ex:
                                    print(f"[LIVE SL ERROR] Failed to dispatch order: {ex}")
                                    self._emit_target_sl_event("SL", req_order, {"success": False, "message": str(ex)}, float(sl_val), float(ltp_val))
                                finally:
                                    self._target_sl_in_flight.discard(flight_key)

                            asyncio.create_task(_exec_live_sl(OrderRequest(
                                symbol=symbol,
                                action=opposing_action,
                                qty=exit_qty,
                                lots=exit_lots,
                                current_ltp=current_ltp,
                                instrument=instrument,
                                strike=stk,
                                opt_type=opt_type if opt_type in ("CE", "PE") else None,
                                is_paper=False,
                                tag="LIVE_SL_EXIT"
                            )))

        # 3. Check Combined Straddle & Strangle Target & SL Rules (Live mode only)
        if self.xts_client and self.xts_client.cached_positions:
            if self.live_straddle_rules:
                self._evaluate_live_straddle_rules(price_map)
            if self.live_strangle_rules:
                self._evaluate_live_strangle_rules(price_map)

    def get_positions(self, is_paper: bool = True) -> List[PositionItem]:
        if is_paper:
            return list(self.paper_positions.values())
        else:
            return self._fetch_live_positions()

    def _write_json_atomic(self, path: Path, data: Any) -> None:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(path.suffix + ".tmp")
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            tmp.replace(path)
        except Exception as e:
            print(f"[LIVE SNAPSHOT] Write error ({path.name}): {e}")

    def sync_live_positions_snapshot(
        self,
        live_positions: List[PositionItem],
        booked_positions: Optional[List[Dict[str, Any]]] = None,
        force: bool = False,
        closing_sync_label: Optional[str] = None,
    ) -> None:
        """
        Persists last known live XTS positions to disk.
        - Saves when the position list changes, every 3 minutes, or when force=True (closing sync).
        - Clears the current snapshot when XTS confirms zero open positions.
        - Keeps a per-day copy: live_positions_YYYY-MM-DD.json (IST date).
        - Never overwrites the snapshot when the XTS fetch failed.
        """
        xts = self.xts_client
        if not xts:
            return
        status = getattr(xts, "last_positions_status", "UNKNOWN")
        booked_positions = booked_positions or []

        if status == "FAILED":
            return
        if status == "EMPTY" or (status == "OK" and not live_positions):
            try:
                if self.live_positions_snapshot_file.exists():
                    self.live_positions_snapshot_file.unlink()
            except Exception as e:
                print(f"[LIVE SNAPSHOT] Clear error: {e}")
            self._live_snapshot_cache = {
                "available": False,
                "positions": [],
                "booked_positions": [],
                "saved_at": 0.0,
                "saved_at_text": "",
            }
            self._live_snapshot_last_sig = ""
            self._live_snapshot_last_fast_sig = None
            self._live_snapshot_last_saved_ts = 0.0
            return
        if status != "OK" or not live_positions:
            return

        now = time.time()
        fast_sig = (
            tuple(
                (p.symbol, p.action, p.qty, p.lots, p.avg_price, p.strategy_tag, p.product_type, p.target, p.sl)
                for p in live_positions
            ),
            tuple(b.get("id") or b.get("symbol") for b in booked_positions),
        )
        if not force and fast_sig == self._live_snapshot_last_fast_sig and (now - self._live_snapshot_last_saved_ts) < 180.0:
            return

        positions = [p.dict() if hasattr(p, "dict") else dict(p) for p in live_positions]
        sig_keys = ("symbol", "action", "qty", "lots", "avg_price", "strategy_tag", "product_type", "target", "sl")
        sig_payload = {
            "p": [{k: pos.get(k) for k in sig_keys} for pos in positions],
            "b": [b.get("id") or b.get("symbol") for b in booked_positions],
        }
        sig = json.dumps(sig_payload, sort_keys=True, default=str)
        if not force and sig == self._live_snapshot_last_sig and (now - self._live_snapshot_last_saved_ts) < 180.0:
            self._live_snapshot_last_fast_sig = fast_sig
            return

        ist = datetime.utcnow() + timedelta(hours=5, minutes=30)
        payload = {
            "saved_at": now,
            "saved_at_text": ist.strftime("%d %b %Y, %H:%M:%S IST"),
            "saved_date": ist.strftime("%Y-%m-%d"),
            "positions": positions,
            "booked_positions": booked_positions,
        }
        if closing_sync_label:
            payload["closing_sync_label"] = closing_sync_label
            payload["is_adjusted_close"] = True
        self._write_json_atomic(self.live_positions_snapshot_file, payload)
        daily_file = self.data_dir / f"live_positions_{ist.strftime('%Y-%m-%d')}.json"
        self._write_json_atomic(daily_file, payload)
        self._live_snapshot_last_sig = sig
        self._live_snapshot_last_fast_sig = fast_sig
        self._live_snapshot_last_saved_ts = now
        self._live_snapshot_cache = {
            "available": True,
            "positions": positions,
            "booked_positions": booked_positions,
            "saved_at": now,
            "saved_at_text": payload["saved_at_text"],
            "closing_sync_label": closing_sync_label or "",
            "is_adjusted_close": bool(closing_sync_label),
        }

    def get_live_snapshot_payload(self) -> Dict[str, Any]:
        """Returns the saved live positions snapshot and XTS fetch status for the UI."""
        if self._live_snapshot_cache is None:
            loaded = None
            try:
                if self.live_positions_snapshot_file.exists():
                    with open(self.live_positions_snapshot_file, "r", encoding="utf-8") as f:
                        loaded = json.load(f)
            except Exception as e:
                print(f"[LIVE SNAPSHOT] Load error: {e}")
            if isinstance(loaded, dict) and loaded.get("positions"):
                self._live_snapshot_cache = {
                    "available": True,
                    "positions": loaded.get("positions", []),
                    "booked_positions": loaded.get("booked_positions", []),
                    "saved_at": loaded.get("saved_at", 0.0),
                    "saved_at_text": loaded.get("saved_at_text", ""),
                }
            else:
                self._live_snapshot_cache = {
                    "available": False,
                    "positions": [],
                    "booked_positions": [],
                    "saved_at": 0.0,
                    "saved_at_text": "",
                }
        cache = self._live_snapshot_cache or {}
        return {
            "available": bool(cache.get("available")),
            "positions": cache.get("positions", []),
            "booked_positions": cache.get("booked_positions", []),
            "saved_at": cache.get("saved_at", 0.0),
            "saved_at_text": cache.get("saved_at_text", ""),
            "fetch_status": getattr(self.xts_client, "last_positions_status", "UNKNOWN") if self.xts_client else "UNKNOWN",
            "fetch_error": getattr(self.xts_client, "last_positions_error", "") if self.xts_client else "",
            "xts_connected": bool(getattr(self.xts_client, "is_connected", False)) if self.xts_client else False,
        }

    def _resolve_live_strategy_tag(self, symbol: str, instrument: str, strike: Optional[int], opt_type: str) -> str:
        """Resolves strategy tag for a live XTS symbol across active engines and recent order logs."""
        strat_tag = "MANUAL"
        try:
            from rangeflow_engine import rangeflow_engine
            if rangeflow_engine.active_trade:
                m_sym = rangeflow_engine.active_trade.get("main_leg", {}).get("symbol", "")
                h_sym = rangeflow_engine.active_trade.get("hedge_leg", {}).get("symbol", "")
                if symbol in (m_sym, h_sym):
                    return "RANGEFLOW"
        except Exception:
            pass
        try:
            from sensex_vwap_engine import sensex_vwap_engine
            if sensex_vwap_engine and getattr(sensex_vwap_engine, "positions", None):
                for p_rec in sensex_vwap_engine.positions.values():
                    if p_rec and p_rec.get("symbol") == symbol:
                        return "VWAP"
        except Exception:
            pass
        try:
            from nifty_martingale_engine import nifty_martingale_engine
            for leg in (getattr(nifty_martingale_engine, "ce_leg", None), getattr(nifty_martingale_engine, "pe_leg", None)):
                if leg and leg.get("state") == "IN_TRADE":
                    if symbol == leg.get("symbol") or (
                        instrument == "NIFTY"
                        and strike is not None
                        and int(strike) == int(leg.get("strike") or 0)
                        and opt_type == leg.get("side")
                    ):
                        return "MARTINGALE"
        except Exception:
            pass
        try:
            from delta_neutral_engine import delta_neutral_engines
            for dn_eng in delta_neutral_engines.values():
                for leg_key in ("short_ce", "short_pe", "hedge_ce", "hedge_pe"):
                    leg = dn_eng.legs.get(leg_key)
                    if leg and leg.get("symbol") == symbol:
                        return "DELTA_NEUTRAL"
        except Exception:
            pass
        if hasattr(self, "order_logs"):
            for log in self.order_logs[:150]:
                if log.get("symbol") == symbol:
                    ltag = (log.get("tag") or "").upper()
                    if "DELTA_NEUTRAL" in ltag:
                        return "DELTA_NEUTRAL"
                    if "STRADDLE" in ltag:
                        return "STRADDLE"
                    if "STRANGLE" in ltag:
                        return "STRANGLE"
                    if "RANGEFLOW" in ltag:
                        return "RANGEFLOW"
                    if "MARTINGALE" in ltag:
                        return "MARTINGALE"
                    if "VWAP" in ltag:
                        return "VWAP"
        return strat_tag

    def get_booked_positions(self, is_paper: bool = True) -> List[Dict[str, Any]]:
        """Returns realized (partially or fully closed) booked positions for display at the bottom of Net Positions."""
        if is_paper:
            items: List[Dict[str, Any]] = []
            for sym, rec in self.paper_booked_positions.items():
                item = dict(rec)
                is_still_open = sym in self.paper_positions
                item["status"] = "PARTIAL" if is_still_open else "CLOSED"
                if is_still_open:
                    item["ltp"] = round(float(self.paper_positions[sym].ltp or item.get("ltp") or 0.0), 2)
                items.append(item)
            return items

        if not (self.xts_client and self.xts_client.is_connected and self.xts_client.cached_positions):
            self._booked_live_cache = []
            self._booked_live_cache_sig = None
            return []

        now_ts = time.time()
        raw_sig = tuple(
            (
                p.get("TradingSymbol") or p.get("ExchangeInstrumentID"),
                p.get("OpenBuyQuantity"),
                p.get("OpenSellQuantity"),
                p.get("Quantity", p.get("OpenPositionQuantity")),
                p.get("BuyAveragePrice"),
                p.get("SellAveragePrice"),
                p.get("ProductType"),
            )
            for p in self.xts_client.cached_positions
        )
        if raw_sig == self._booked_live_cache_sig and (now_ts - self._booked_live_cache_ts) < 1.5:
            return self._booked_live_cache

        booked: List[Dict[str, Any]] = []
        for p in self.xts_client.cached_positions:
            try:
                buy_qty = int(float(p.get("OpenBuyQuantity", 0) or 0))
                sell_qty = int(float(p.get("OpenSellQuantity", 0) or 0))
                closed_qty = min(buy_qty, sell_qty)
                if closed_qty <= 0:
                    continue

                buy_avg = float(p.get("BuyAveragePrice", 0.0) or p.get("ActualBuyAveragePrice", 0.0) or 0.0)
                sell_avg = float(p.get("SellAveragePrice", 0.0) or p.get("ActualSellAveragePrice", 0.0) or 0.0)
                net_qty = int(float(p.get("Quantity", p.get("OpenPositionQuantity", 0)) or 0))
                symbol = str(p.get("TradingSymbol", p.get("ExchangeInstrumentID", "")))
                segment = str(p.get("ExchangeSegment", "NSEFO"))
                instrument = "SENSEX" if "SENSEX" in symbol or "BSE" in segment else "NIFTY"
                lot_size = self.get_lot_size(instrument, symbol=symbol)
                strike, opt_type = self._parse_strike_and_opt(symbol)
                realized = round(closed_qty * (sell_avg - buy_avg), 2)

                ltp = 0.0
                try:
                    from option_chain_engine import option_chain_engine
                    resolved_ltp = option_chain_engine.get_position_ltp(instrument, strike, opt_type, symbol)
                    if resolved_ltp is not None and resolved_ltp > 0:
                        ltp = float(resolved_ltp)
                except Exception:
                    pass
                if ltp <= 0:
                    ltp = float(p.get("LTP") or p.get("LastTradedPrice") or sell_avg or buy_avg or 0.0)

                side = "SELL" if net_qty < 0 else ("BUY" if net_qty > 0 else "BOOKED")
                if side == "BOOKED" and hasattr(self, "order_logs"):
                    for log in self.order_logs[:150]:
                        if log.get("symbol") == symbol and log.get("action") in ("BUY", "SELL"):
                            side = str(log.get("action")).upper()
                            break

                booked.append({
                    "id": f"BOOKED_{symbol}_{p.get('ProductType', 'NRML')}",
                    "symbol": symbol,
                    "instrument": instrument,
                    "option_type": opt_type,
                    "strike": strike,
                    "side": side,
                    "booked_qty": closed_qty,
                    "booked_lots": max(1, int(closed_qty / lot_size)),
                    "buy_avg": round(buy_avg, 2),
                    "sell_avg": round(sell_avg, 2),
                    "ltp": round(ltp, 2),
                    "realized_pnl": realized,
                    "status": "CLOSED" if net_qty == 0 else "PARTIAL",
                    "is_paper": False,
                    "strategy_tag": self._resolve_live_strategy_tag(symbol, instrument, strike, opt_type),
                })
            except Exception as e:
                print(f"[XTS BOOKED PARSE] Error: {e}")
        self._booked_live_cache = booked
        self._booked_live_cache_sig = raw_sig
        self._booked_live_cache_ts = now_ts
        return booked

    def get_mtm_summary(self, is_paper: bool = True, positions_cache: Optional[List[PositionItem]] = None) -> Dict:
        if is_paper:
            positions = positions_cache if positions_cache is not None else self.get_positions(is_paper)
            unrealized = sum(p.pnl for p in positions)
            realized = self.paper_realized_pnl
            total_pnl = unrealized + realized

            # Virtual RMS Calculation for authentic Paper Trading feel
            virtual_starting_capital = getattr(self, "paper_initial_capital", 1000000.0)
            margin_utilized = sum(abs(p.lots) * (120000.0 if p.action == "SELL" else 20000.0) for p in positions)
            net_margin = max(0.0, virtual_starting_capital - margin_utilized + total_pnl)

            return {
                "unrealized_pnl": round(unrealized, 2),
                "realized_pnl": round(realized, 2),
                "total_pnl": round(total_pnl, 2),
                "open_positions_count": len(positions),
                "initial_capital": round(virtual_starting_capital, 2),
                "net_margin_available": round(net_margin, 2),
                "margin_utilized": round(margin_utilized, 2),
                "cash_available": round(virtual_starting_capital + realized, 2),
                "is_paper": True
            }
        else:
            # Live XTS MTM & Margins (computed tick-by-tick from live market option LTP)
            xts_bal = self.xts_client.cached_balance if self.xts_client else {}
            positions = positions_cache if positions_cache is not None else self.get_positions(is_paper=False)
            calc_pnl = sum(p.pnl for p in positions)
            unrealized = calc_pnl

            # Realized PnL: Exact calculation from all traded contracts in XTS
            # For each position (both closed and open contracts):
            # closed_qty = min(OpenBuyQuantity, OpenSellQuantity)
            # Realized PnL on closed portion = closed_qty * (SellAveragePrice - BuyAveragePrice)
            realized = 0.0
            if self.xts_client and self.xts_client.cached_positions:
                for p in self.xts_client.cached_positions:
                    try:
                        buy_qty = int(float(p.get("OpenBuyQuantity", 0)))
                        sell_qty = int(float(p.get("OpenSellQuantity", 0)))
                        buy_avg = float(p.get("BuyAveragePrice", 0.0) or p.get("ActualBuyAveragePrice", 0.0) or 0.0)
                        sell_avg = float(p.get("SellAveragePrice", 0.0) or p.get("ActualSellAveragePrice", 0.0) or 0.0)
                        closed_qty = min(buy_qty, sell_qty)
                        if closed_qty > 0:
                            pos_realized = closed_qty * (sell_avg - buy_avg)
                            realized += pos_realized
                    except Exception:
                        pass

            # Fallback to RMS balance RealizedMTM if present
            rms_realized = float(xts_bal.get("realized_mtm") or 0.0)
            if realized == 0.0 and rms_realized != 0.0:
                realized = rms_realized

            total = round(unrealized + realized, 2)
            return {
                "unrealized_pnl": round(unrealized, 2),
                "realized_pnl": round(realized, 2),
                "total_pnl": round(total, 2),
                "open_positions_count": len(positions),
                "net_margin_available": xts_bal.get("net_margin_available", 0.0),
                "margin_utilized": xts_bal.get("margin_utilized", 0.0),
                "cash_available": xts_bal.get("cash_available", 0.0),
                "is_paper": False
            }

    def set_paper_margin(self, margin_amount: float) -> Dict:
        """Updates the virtual paper trading margin / capital and persists it to disk."""
        if margin_amount <= 0:
            return {"success": False, "message": "Margin amount must be greater than 0"}
        self.paper_initial_capital = float(margin_amount)
        self._save_persisted_paper_state()
        print(f"[ExecutionEngine] Paper initial capital updated to ₹{self.paper_initial_capital:,.2f}")
        return {
            "success": True,
            "initial_capital": self.paper_initial_capital,
            "message": f"Paper Margin updated to ₹{self.paper_initial_capital:,.2f}"
        }

    def get_global_mtm_target_sl(self, is_paper: bool = False) -> Dict:
        """Returns global Total Net MTM Target and Stop Loss config for the requested mode."""
        mode = "paper" if is_paper else "live"
        cfg = self.global_targets_sl[mode]
        return {
            "target_mtm": cfg.get("target_mtm"),
            "sl_mtm": cfg.get("sl_mtm"),
            "target_pct": int(cfg.get("target_pct") or 100),
            "sl_pct": int(cfg.get("sl_pct") or 100),
        }

    def set_global_mtm_target_sl(
        self,
        target_mtm: Optional[float],
        sl_mtm: Optional[float],
        target_pct: Optional[int] = 100,
        sl_pct: Optional[int] = 100,
        is_paper: bool = False,
    ) -> Dict:
        """Sets global Total Net MTM Target and Stop Loss with percentage allocation for auto booking."""
        mode = "paper" if is_paper else "live"
        cfg = self.global_targets_sl[mode]
        cfg["target_mtm"] = float(target_mtm) if target_mtm is not None else None
        cfg["sl_mtm"] = float(sl_mtm) if sl_mtm is not None else None
        if target_pct is not None:
            cfg["target_pct"] = int(target_pct)
        if sl_pct is not None:
            cfg["sl_pct"] = int(sl_pct)
        self._sync_legacy_global_attrs()
        self._save_persisted_global_targets_sl()
        print(f"[ExecutionEngine] [{mode.upper()}] Global MTM Target set to: {cfg['target_mtm']} ({cfg['target_pct']}%), SL set to: {cfg['sl_mtm']} ({cfg['sl_pct']}%)")
        return {
            "success": True,
            "target_mtm": cfg["target_mtm"],
            "sl_mtm": cfg["sl_mtm"],
            "target_pct": cfg["target_pct"],
            "sl_pct": cfg["sl_pct"],
            "is_paper": is_paper,
            "message": "Global Total MTM Target and Stop Loss configured."
        }

    def get_global_atm_price_rule(self, is_paper: bool = False) -> Dict[str, Any]:
        """Returns global Lowest-ATM Straddle Price auto-book rule for the requested mode."""
        mode = "paper" if is_paper else "live"
        return dict(self.global_atm_price_rules[mode])

    def set_global_atm_price_rule(
        self,
        enabled: bool,
        instrument: str = "NIFTY",
        direction: str = "BELOW",
        trigger_price: Optional[float] = None,
        pct: Optional[int] = 100,
        scope: str = "ALL",
        is_paper: bool = False,
    ) -> Dict[str, Any]:
        """Sets or clears the one-shot Lowest-ATM Straddle Price auto-book rule."""
        mode = "paper" if is_paper else "live"
        rule = self._normalize_atm_rule({
            "enabled": enabled,
            "instrument": instrument,
            "direction": direction,
            "trigger_price": trigger_price,
            "pct": pct,
            "scope": scope,
        })
        self.global_atm_price_rules[mode] = rule
        self._save_persisted_global_atm_price_rules()
        if rule["enabled"]:
            op = "<=" if rule["direction"] == "BELOW" else ">="
            scope_lbl = f"{rule['instrument']} only" if rule["scope"] == "INDEX" else "ALL positions"
            print(f"[ExecutionEngine] [{mode.upper()}] Global ATM Price Rule SET: {rule['instrument']} ATM {op} ₹{rule['trigger_price']:.2f} → Book {rule['pct']}% ({scope_lbl})")
        else:
            print(f"[ExecutionEngine] [{mode.upper()}] Global ATM Price Rule CLEARED.")
        return {
            "success": True,
            "is_paper": is_paper,
            **rule,
            "message": "Global ATM Price auto-book rule updated.",
        }

    def clear_global_atm_price_rule(self, is_paper: bool = False) -> Dict[str, Any]:
        """Disables the ATM Price rule after firing while preserving last-used preferences."""
        mode = "paper" if is_paper else "live"
        cur = dict(self.global_atm_price_rules[mode])
        cur["enabled"] = False
        cur["trigger_price"] = None
        self.global_atm_price_rules[mode] = cur
        self._save_persisted_global_atm_price_rules()
        return cur

    async def _ensure_live_positions_and_ltps(self) -> None:
        """Refreshes XTS positions only if empty/stale (>3s) and syncs missing LTPs before live exits."""
        if self.xts_client:
            if not self.xts_client.is_connected and self.xts_client.app_key and self.xts_client.secret_key:
                await self.xts_client.login()
            if self.xts_client.is_connected:
                cache_age = time.time() - float(getattr(self.xts_client, "_last_positions_time", 0.0) or 0.0)
                if not self.xts_client.cached_positions or cache_age > 3.0:
                    await self.xts_client.get_positions(force=True)

        if self.fyers_client and self.xts_client and self.xts_client.cached_positions:
            try:
                from option_chain_engine import option_chain_engine
                missing_fyers = []
                for p in self.xts_client.cached_positions:
                    net_qty = int(float(p.get("Quantity", p.get("OpenPositionQuantity", 0)) or 0))
                    if net_qty == 0:
                        continue
                    sym = str(p.get("TradingSymbol", ""))
                    seg = str(p.get("ExchangeSegment", "NSEFO"))
                    inst = "SENSEX" if "SENSEX" in sym or "BSE" in seg else "NIFTY"
                    stk, opt = self._parse_strike_and_opt(sym)
                    cur_ltp = option_chain_engine.get_position_ltp(inst, stk, opt, sym)
                    if not cur_ltp or cur_ltp <= 0:
                        fyers_sym = option_chain_engine.resolve_fyers_symbol_for_position(inst, stk, opt, sym)
                        if fyers_sym:
                            missing_fyers.append(fyers_sym)
                if missing_fyers:
                    await asyncio.to_thread(option_chain_engine.sync_extra_position_quotes, self.fyers_client, missing_fyers)
            except Exception as e:
                print(f"[ExecutionEngine] Pre-exit live LTP sync warning: {e}")

    @staticmethod
    def _collect_order_failures(results: List[Any]) -> List[str]:
        errs: List[str] = []
        for r in results:
            if isinstance(r, dict):
                if not r.get("success"):
                    errs.append(str(r.get("message") or r.get("symbol") or "Order rejected at broker"))
            else:
                errs.append(str(r))
        return errs

    async def _execute_bulk_square_off(
        self,
        pos_targets: List[Tuple[PositionItem, Optional[int]]],
        pct_val: Optional[int],
        is_paper: bool,
        tag: str,
        empty_message: str,
        success_message: str,
        failure_prefix: str,
    ) -> Dict:
        """Closes a list of (PositionItem, optional_custom_lots) safely: short legs first, then long hedges."""
        if not pos_targets:
            return {"success": False, "pct": pct_val, "message": empty_message, "count": 0, "details": []}

        def _build_req(pos: PositionItem, custom_lots: Optional[int]) -> OrderRequest:
            opposing_action = "SELL" if pos.qty > 0 else "BUY"
            lot_size = self.get_lot_size(pos.instrument, strike=pos.strike, symbol=pos.symbol)
            abs_qty = abs(int(pos.qty or 0))
            total_lots = abs(int(pos.lots or 0))
            if total_lots <= 0 and abs_qty > 0:
                total_lots = max(1, abs_qty // lot_size)
            if custom_lots is not None:
                lots_to_close = min(total_lots, max(1, int(custom_lots)))
                qty_to_close = abs_qty if (lots_to_close >= total_lots and abs_qty > 0) else lots_to_close * lot_size
            elif pct_val is None or pct_val >= 100:
                lots_to_close = total_lots
                qty_to_close = abs_qty if abs_qty > 0 else lots_to_close * lot_size
            else:
                lots_to_close = int((total_lots * pct_val) / 100.0 + 0.5)
                lots_to_close = min(total_lots, max(1, lots_to_close))
                qty_to_close = lots_to_close * lot_size
            return OrderRequest(
                symbol=pos.symbol,
                action=opposing_action,
                qty=qty_to_close,
                lots=lots_to_close,
                current_ltp=pos.ltp,
                instrument=pos.instrument,
                strike=pos.strike,
                opt_type=pos.option_type if pos.option_type in ("CE", "PE") else None,
                product_type=pos.product_type,
                is_paper=is_paper,
                tag=tag,
            )

        short_reqs = [_build_req(p, lots) for p, lots in pos_targets if p.qty < 0]
        long_reqs = [_build_req(p, lots) for p, lots in pos_targets if p.qty >= 0]

        results: List[Any] = []
        if short_reqs:
            short_results = list(await asyncio.gather(*[self.execute_order(r) for r in short_reqs], return_exceptions=True))
            results.extend(short_results)
            short_errs = self._collect_order_failures(short_results)
            if short_errs and long_reqs:
                if not is_paper and self.xts_client and self.xts_client.is_connected:
                    await self.xts_client.get_positions(force=True)
                return {
                    "success": False,
                    "pct": pct_val,
                    "message": f"Short leg exit failed ({' | '.join(short_errs)}). Protective long hedges kept open.",
                    "count": len(pos_targets),
                    "details": [r if isinstance(r, dict) else {"success": False, "message": str(r)} for r in results],
                }
            if long_reqs:
                # Brief socket-ordering yield (20ms live / 0ms paper) instead of polling orderbook for 1.2s+
                await asyncio.sleep(0 if is_paper else 0.02)

        if long_reqs:
            long_results = list(await asyncio.gather(*[self.execute_order(r) for r in long_reqs], return_exceptions=True))
            results.extend(long_results)

        if not is_paper and self.xts_client and self.xts_client.is_connected:
            await self.xts_client.get_positions(force=True)
            asyncio.create_task(self.xts_client.get_balance(force=True))

        all_errs = self._collect_order_failures(results)
        overall_ok = len(results) > 0 and len(all_errs) == 0
        return {
            "success": overall_ok,
            "pct": pct_val,
            "message": success_message if overall_ok else f"{failure_prefix}: {' | '.join(all_errs)}",
            "count": len(pos_targets),
            "details": [r if isinstance(r, dict) else {"success": False, "message": str(r)} for r in results],
        }

    async def square_off_all(self, is_paper: bool = True, pct: int = 100, instrument: Optional[str] = None) -> Dict:
        """
        Emergency / Auto / Instant partial square off open positions (pct: 1..100):
        1. Optionally filters to a single index ('NIFTY' or 'SENSEX') when instrument is provided.
        2. In live mode, forces fresh XTS positions + live option LTPs first so quantities & MPOs are never stale.
        3. Fires ALL SHORT legs concurrently first, verifies fills if long hedges exist, then fires LONG legs.
        4. Never closes protective hedges if short buy-back failed; reports real success/error status.
        """
        pct_val = max(1, min(100, int(pct or 100)))
        inst_filter = str(instrument or "").upper().strip() or None
        if inst_filter not in ("NIFTY", "SENSEX"):
            inst_filter = None
        if not is_paper:
            await self._ensure_live_positions_and_ltps()

        positions = self.get_positions(is_paper)
        if inst_filter:
            positions = [p for p in positions if str(p.instrument or "").upper() == inst_filter]
        scope_label = f"{inst_filter} " if inst_filter else ""
        return await self._execute_bulk_square_off(
            pos_targets=[(p, None) for p in positions],
            pct_val=pct_val,
            is_paper=is_paper,
            tag=f"AUTO_BOOK_{pct_val}PCT" if pct_val < 100 else "PANIC_SQUARE_OFF",
            empty_message=f"No open {scope_label}positions to square off.",
            success_message=f"Successfully booked {pct_val}% across {len(positions)} {scope_label}position(s).",
            failure_prefix=f"Booking {pct_val}% failed",
        )

    async def square_off_selected(self, req: SquareOffSelectedRequest) -> Dict:
        """
        Selectively books user-checked positions from the Net Position table (by pct or per-position lots).
        Closes SHORT legs first and verifies fills before closing selected LONG hedges.
        """
        is_paper = bool(req.is_paper)
        pct_val = max(1, min(100, int(req.pct))) if req.pct is not None else None
        if not is_paper:
            await self._ensure_live_positions_and_ltps()

        positions = self.get_positions(is_paper)
        if not positions:
            return {"success": False, "pct": pct_val, "message": "No open positions to book.", "count": 0, "details": []}

        id_lots: Dict[str, Optional[int]] = {}
        sym_lots: Dict[str, Optional[int]] = {}
        for item in req.items:
            if item.id:
                id_lots[item.id] = item.lots
            if item.symbol:
                sym_lots[item.symbol] = item.lots
        for sym in req.symbols:
            if sym and sym not in sym_lots:
                sym_lots[sym] = None

        matched: List[Tuple[PositionItem, Optional[int]]] = []
        for p in positions:
            if p.id in id_lots:
                matched.append((p, id_lots[p.id] if pct_val is None else None))
            elif p.symbol in sym_lots:
                matched.append((p, sym_lots[p.symbol] if pct_val is None else None))

        if not matched:
            return {"success": False, "pct": pct_val, "message": "None of the selected positions are currently open.", "count": 0, "details": []}

        label = f"{pct_val}%" if pct_val is not None else "custom lots"
        tag = f"SELECTED_BOOK_{pct_val}PCT" if pct_val is not None else "SELECTED_BOOK_LOTS"
        return await self._execute_bulk_square_off(
            pos_targets=matched,
            pct_val=pct_val,
            is_paper=is_paper,
            tag=tag,
            empty_message="No matching open positions selected.",
            success_message=f"Successfully booked {label} across {len(matched)} selected position(s).",
            failure_prefix=f"Selected booking ({label}) failed",
        )

    async def square_off_strategy(self, strategy: str, is_paper: bool = True) -> Dict:
        """
        Strategy-specific square off:
        Squares off only open positions matching the specified strategy_tag concurrently.
        """
        target_tag = strategy.upper()
        if not is_paper:
            await self._ensure_live_positions_and_ltps()
        positions = self.get_positions(is_paper)
        matching = [p for p in positions if getattr(p, "strategy_tag", "MANUAL") == target_tag]
        return await self._execute_bulk_square_off(
            pos_targets=[(p, None) for p in matching],
            pct_val=100,
            is_paper=is_paper,
            tag=f"SQUARE_OFF_{target_tag}",
            empty_message=f"No open positions found for strategy '{target_tag}'.",
            success_message=f"Successfully squared off {len(matching)} {target_tag} position(s).",
            failure_prefix=f"Square off {target_tag} failed",
        )

    def _resolve_live_product_type(self, symbol: str, requested_product_type: Optional[str]) -> str:
        """Resolves XTS productType (NRML/MIS/CNC), matching open position's ProductType on exits."""
        req_pt = (requested_product_type or "").strip().upper()
        if req_pt in ("NRML", "MIS", "CNC"):
            return req_pt
        norm_sym = (symbol or "").strip().upper()
        if self.xts_client and self.xts_client.cached_positions:
            for p in self.xts_client.cached_positions:
                p_sym = str(p.get("TradingSymbol", "")).strip().upper()
                p_tok = str(p.get("ExchangeInstrumentId") or p.get("ExchangeInstrumentID") or "")
                if p_sym == norm_sym or p_tok == norm_sym:
                    pos_pt = str(p.get("ProductType", "")).strip().upper()
                    if pos_pt in ("NRML", "MIS", "CNC"):
                        return pos_pt
        return "NRML"

    async def _place_live_order(
        self,
        symbol: str,
        action: str,
        qty: int,
        limit_price: float,
        product_type: str,
        order_id: str,
        instrument: str = "NIFTY",
        strike: Optional[int] = None,
        opt_type: Optional[str] = None
    ) -> Dict:
        """Routes live order to XTS Interactive Gateway (or FYERS fallback)."""
        # Primary: XTS Gateway (auto-reconnect if credentials are configured)
        if self.xts_client and not self.xts_client.is_connected and self.xts_client.app_key and self.xts_client.secret_key:
            await self.xts_client.login()

        if self.xts_client and self.xts_client.is_connected:
            real_inst = self.resolve_instrument(instrument, strike=strike, symbol=symbol)
            segment = "BSEFO" if real_inst == "SENSEX" else "NSEFO"
            token = 0
            norm_sym = (symbol or "").strip().upper()

            # 1. Check if symbol itself is numeric token
            if str(symbol).strip().isdigit():
                token = int(str(symbol).strip())

            # 2. Check existing XTS live positions (exact match for exits, rolls, SL/Target)
            if not token and self.xts_client and self.xts_client.cached_positions:
                for p in self.xts_client.cached_positions:
                    p_sym = str(p.get("TradingSymbol", "")).strip().upper()
                    p_token = p.get("ExchangeInstrumentId") or p.get("ExchangeInstrumentID")
                    if (p_sym == norm_sym or str(p_token) == norm_sym) and p_token:
                        token = int(p_token)
                        segment = str(p.get("ExchangeSegment", segment))
                        break

            # 3. Resolve from InstrumentMaster
            if not token:
                token, master_seg = instrument_master.resolve_token(symbol, real_inst, strike=strike, opt_type=opt_type)
                if master_seg:
                    segment = master_seg

            if not token:
                msg = f"Unable to resolve valid ExchangeInstrumentID for symbol '{symbol}'. Order rejected."
                print(f"[ExecutionEngine] ❌ {msg}")
                return {
                    "order_id": order_id,
                    "symbol": symbol,
                    "action": action,
                    "qty": qty,
                    "status": "FAILED",
                    "gateway": "XTS",
                    "message": msg
                }

            xts_product = self._resolve_live_product_type(symbol, product_type)
            print(f"[ExecutionEngine] 🚀 Routing live XTS order: {symbol} => Segment: {segment}, ExchangeInstrumentID: {token}, Side: {action}, Qty: {qty}, Product: {xts_product}, Limit: ₹{limit_price}")

            xts_res = await self.xts_client.place_order(
                exchange_segment=segment,
                exchange_instrument_id=token,
                order_side=action,
                order_quantity=qty,
                limit_price=limit_price,
                product_type=xts_product,
                order_type="LIMIT",
                symbol_name=symbol
            )
            if xts_res.get("success"):
                asyncio.create_task(self.xts_client.get_positions(force=True))
                asyncio.create_task(self.xts_client.get_balance(force=True))

            return {
                "order_id": xts_res.get("order_id", order_id),
                "symbol": symbol,
                "action": action,
                "qty": qty,
                "mpo_price": limit_price,
                "status": "PLACED" if xts_res.get("success") else "FAILED",
                "gateway": "XTS",
                "message": xts_res.get("message", "XTS order submitted"),
                "xts_response": xts_res
            }

        # Fallback: FYERS
        if self.fyers_client:
            return await self._place_fyers_live_order(symbol, action, qty, limit_price, product_type, order_id)

        return {
            "order_id": order_id,
            "symbol": symbol,
            "status": "REJECTED",
            "message": "Neither XTS nor FYERS is connected for live execution."
        }

    async def _place_fyers_live_order(
        self,
        symbol: str,
        action: str,
        qty: int,
        limit_price: float,
        product_type: str,
        order_id: str
    ) -> Dict:
        """Calls FYERS live order placement."""
        if not self.fyers_client:
            return {
                "order_id": order_id,
                "symbol": symbol,
                "status": "REJECTED",
                "message": "FYERS client not connected or authenticated."
            }
        
        try:
            side = 1 if action.upper() == "BUY" else -1
            data = {
                "symbol": symbol,
                "qty": qty,
                "type": 1,
                "side": side,
                "productType": product_type,
                "limitPrice": limit_price,
                "stopPrice": 0,
                "validity": "DAY",
                "disclosedQty": 0,
                "offlineOrder": False,
                "stopLoss": 0,
                "takeProfit": 0
            }
            response = self.fyers_client.place_order(data=data)
            return {
                "order_id": response.get("id", order_id),
                "symbol": symbol,
                "action": action,
                "qty": qty,
                "mpo_price": limit_price,
                "status": "PLACED" if response.get("s") == "ok" else "FAILED",
                "gateway": "FYERS",
                "message": response.get("message", "Live order submitted"),
                "fyers_response": response
            }
        except Exception as e:
            return {
                "order_id": order_id,
                "symbol": symbol,
                "action": action,
                "status": "ERROR",
                "message": str(e)
            }

    def _fetch_live_positions(self) -> List[PositionItem]:
        """Fetches live positions from XTS (or cached FYERS fallback without blocking the stream loop)."""
        import re
        if self.xts_client and self.xts_client.is_connected:
            if not self.xts_client.cached_positions:
                return []
            items = []
            for p in self.xts_client.cached_positions:
                try:
                    net_qty = int(float(p.get("Quantity", p.get("OpenPositionQuantity", 0))))
                    if net_qty == 0:
                        continue
                    symbol = str(p.get("TradingSymbol", p.get("ExchangeInstrumentID", "")))
                    segment = str(p.get("ExchangeSegment", "NSEFO"))
                    instrument = "SENSEX" if "SENSEX" in symbol or "BSE" in segment else "NIFTY"
                    lot_size = self.get_lot_size(instrument, symbol=symbol)
                    
                    # Extract Option Type and Strike
                    strike, opt_type = self._parse_strike_and_opt(symbol)

                    # Determine open position execution average price:
                    # If long (net_qty > 0): BuyAveragePrice
                    # If short (net_qty < 0): SellAveragePrice
                    open_avg = 0.0
                    try:
                        if net_qty > 0:
                            open_avg = float(p.get("BuyAveragePrice") or p.get("ActualBuyAveragePrice") or 0.0)
                        else:
                            open_avg = float(p.get("SellAveragePrice") or p.get("ActualSellAveragePrice") or 0.0)
                    except (ValueError, TypeError):
                        open_avg = 0.0

                    if open_avg <= 0:
                        try:
                            raw_bep = p.get("BEP")
                            if raw_bep is not None and float(raw_bep) > 0:
                                open_avg = float(raw_bep)
                        except (ValueError, TypeError):
                            pass

                    if open_avg <= 0:
                        try:
                            open_avg = float(p.get("NetPrice") or 0.0)
                        except (ValueError, TypeError):
                            open_avg = 0.0

                    avg_price = open_avg

                    # Calculate Breakeven Price (BEP)
                    bep_val = 0.0
                    try:
                        raw_bep = p.get("BEP")
                        if raw_bep is not None and float(raw_bep) > 0:
                            bep_val = float(raw_bep)
                    except (ValueError, TypeError):
                        pass

                    if bep_val <= 0:
                        try:
                            net_amt = float(p.get("NetAmount", 0.0) or 0.0)
                            if net_qty > 0 and net_amt != 0.0:
                                calc_bep = -net_amt / net_qty
                                if calc_bep > 0:
                                    bep_val = round(calc_bep, 2)
                            elif net_qty < 0 and net_amt != 0.0:
                                calc_bep = net_amt / abs(net_qty)
                                if calc_bep > 0:
                                    bep_val = round(calc_bep, 2)
                        except Exception:
                            pass

                    if bep_val <= 0:
                        bep_val = avg_price
                    
                    # Fetch live LTP from option_chain_engine (checks active chain AND out-of-range OTM hedges)
                    ltp = 0.0
                    try:
                        from option_chain_engine import option_chain_engine
                        resolved_ltp = option_chain_engine.get_position_ltp(instrument, strike, opt_type, symbol)
                        if resolved_ltp is not None and resolved_ltp > 0:
                            ltp = float(resolved_ltp)
                    except Exception:
                        pass

                    if ltp <= 0:
                        ltp = float(p.get("LTP") or p.get("LastTradedPrice") or avg_price)

                    # Calculate PnL tick-by-tick from live market option LTP
                    if net_qty > 0:
                        pnl = round(net_qty * (ltp - avg_price), 2)
                    else:
                        pnl = round(abs(net_qty) * (avg_price - ltp), 2)

                    cost = abs(net_qty) * avg_price
                    pnl_pct = round((pnl / cost * 100), 2) if cost > 0 else 0.0

                    target_val = None
                    target_lots_val = None
                    sl_val = None
                    sl_lots_val = None
                    if hasattr(self, "live_targets_sl") and self.live_targets_sl:
                        rule = self.live_targets_sl.get(symbol)
                        if not rule:
                            for k, v in self.live_targets_sl.items():
                                if k in symbol or symbol in k or (strike and str(strike) in k and opt_type in k):
                                    rule = v
                                    break
                        if rule:
                            target_val = rule.get("target")
                            target_lots_val = rule.get("target_lots")
                            sl_val = rule.get("sl")
                            sl_lots_val = rule.get("sl_lots")

                    strat_tag = self._resolve_live_strategy_tag(symbol, instrument, strike, opt_type)

                    prod_type = p.get("ProductType", "NRML")
                    pos_id = symbol if not any(it.symbol == symbol for it in items) else f"{symbol}_{prod_type}"
                    items.append(PositionItem(
                        id=pos_id,
                        symbol=symbol,
                        instrument=instrument,
                        option_type=opt_type,
                        strike=strike,
                        action="BUY" if net_qty > 0 else "SELL",
                        qty=net_qty,
                        lots=int(net_qty / lot_size),
                        avg_price=round(avg_price, 2),
                        bep=round(bep_val, 2),
                        ltp=round(ltp, 2),
                        pnl=round(pnl, 2),
                        pnl_pct=pnl_pct,
                        product_type=prod_type,
                        is_paper=False,
                        strategy_tag=strat_tag,
                        target=target_val,
                        target_lots=target_lots_val,
                        sl=sl_val,
                        sl_lots=sl_lots_val
                    ))
                except Exception as e:
                    print(f"[XTS PARSE] Error: {e}")
            if items:
                return items
            return []
        
        if not self.fyers_client:
            return []
        now = time.time()
        if (now - self._fyers_positions_cached_at) < 5.0:
            return list(self._fyers_positions_cache)
        try:
            self._fyers_positions_cached_at = now
            res = self.fyers_client.positions()
            if res.get("s") != "ok":
                return list(self._fyers_positions_cache)
            
            net_positions = res.get("netPositions", [])
            items = []
            for p in net_positions:
                net_qty = p.get("netQty", 0)
                if net_qty == 0:
                    continue
                symbol = p.get("symbol", "")
                instrument = "SENSEX" if "SENSEX" in symbol or "BSE" in symbol else "NIFTY"
                lot_size = self.get_lot_size(instrument, symbol=symbol)
                strike, opt_type = self._parse_strike_and_opt(symbol)
                
                items.append(PositionItem(
                    id=symbol,
                    symbol=symbol,
                    instrument=instrument,
                    option_type=opt_type,
                    strike=strike,
                    action="BUY" if net_qty > 0 else "SELL",
                    qty=net_qty,
                    lots=int(net_qty / lot_size),
                    avg_price=p.get("netAvg", 0.0),
                    ltp=p.get("ltp", 0.0),
                    pnl=p.get("pl", 0.0),
                    pnl_pct=0.0,
                    product_type=p.get("productType", "INTRADAY"),
                    is_paper=False
                ))
            self._fyers_positions_cache = items
            return items
        except Exception as e:
            print(f"[POSITIONS] Error fetching live positions: {e}")
            return list(self._fyers_positions_cache)

    async def roll_position(self, req: RollPositionRequest) -> Dict:
        """
        Adjusts/Rolls (switches) a position instantly (Move Closer / Move Away):
        1. Resolves LTPs strictly from in-memory chain/position cache (falls back to UI LTP — zero blocking HTTP lookup).
        2. Fires the BUY leg FIRST immediately, then dispatches the SELL leg immediately right after
           (20ms live / 0ms paper socket-ordering yield — zero orderbook fill polling delay).
        3. Gathers both broker responses and reports exact success/failure details for each leg.
        """
        from option_chain_engine import option_chain_engine

        t0 = time.perf_counter()
        instrument = self.resolve_instrument(req.instrument, symbol=req.symbol)
        lot_size = self.get_lot_size(instrument, symbol=req.symbol)
        roll_qty = req.lots * lot_size

        close_strike, close_opt = self._parse_strike_and_opt(req.symbol)
        open_strike, open_opt = self._parse_strike_and_opt(req.target_symbol)

        # Resolve accurate live LTPs from in-memory cache (0ms, no blocking REST round-trip)
        close_ltp = option_chain_engine.get_position_ltp(instrument, close_strike, close_opt, req.symbol)
        if not close_ltp or close_ltp <= 0:
            close_ltp = max(0.5, float(req.current_ltp or 0.5))

        open_ltp = option_chain_engine.get_position_ltp(instrument, open_strike, open_opt, req.target_symbol)
        if not open_ltp or open_ltp <= 0:
            open_ltp = max(0.5, float(req.target_ltp or 0.5))

        pos_product = None if req.is_paper else self._resolve_live_product_type(req.symbol, None)

        # Closing action opposes existing position; opening action matches existing direction
        close_action = "BUY" if req.action.upper() == "SELL" else "SELL"
        open_action = req.action.upper()

        close_order = OrderRequest(
            symbol=req.symbol,
            action=close_action,
            qty=roll_qty,
            lots=req.lots,
            current_ltp=close_ltp,
            instrument=instrument,
            strike=close_strike,
            opt_type=close_opt if close_opt in ("CE", "PE") else None,
            product_type=pos_product,
            is_paper=req.is_paper,
            tag=f"ROLL_CLOSE_{req.symbol}",
        )

        open_order = OrderRequest(
            symbol=req.target_symbol,
            action=open_action,
            qty=roll_qty,
            lots=req.lots,
            current_ltp=open_ltp,
            instrument=instrument,
            strike=open_strike,
            opt_type=open_opt if open_opt in ("CE", "PE") else None,
            product_type=pos_product,
            is_paper=req.is_paper,
            tag=f"ROLL_OPEN_{req.target_symbol}",
        )

        # ALWAYS fire BUY leg FIRST immediately, then fire SELL leg immediately without waiting for fill polling
        if close_action == "BUY":
            buy_order, sell_order = close_order, open_order
        else:
            buy_order, sell_order = open_order, close_order

        print(f"[ExecutionEngine] ⚡ ROLL INSTANT: Firing BUY {buy_order.symbol} FIRST, dispatching SELL {sell_order.symbol} immediately ({roll_qty} qty)...")
        buy_task = asyncio.create_task(self.execute_order(buy_order))
        # Yield event loop briefly (20ms live / 0ms paper) so BUY HTTP request leaves socket strictly before SELL
        await asyncio.sleep(0 if req.is_paper else 0.02)
        gap_ms = (time.perf_counter() - t0) * 1000.0
        sell_task = asyncio.create_task(self.execute_order(sell_order))

        raw_buy_res, raw_sell_res = await asyncio.gather(buy_task, sell_task, return_exceptions=True)

        def _normalize_res(res: Any, order: OrderRequest) -> Dict:
            if isinstance(res, dict):
                return res
            return {
                "success": False,
                "symbol": order.symbol,
                "action": order.action,
                "slices": [],
                "message": str(res),
            }

        buy_res = _normalize_res(raw_buy_res, buy_order)
        sell_res = _normalize_res(raw_sell_res, sell_order)

        if close_action == "BUY":
            close_res, open_res = buy_res, sell_res
        else:
            close_res, open_res = sell_res, buy_res

        close_slices = close_res.get("slices", []) if isinstance(close_res, dict) else []
        open_slices = open_res.get("slices", []) if isinstance(open_res, dict) else []
        close_ok = bool(close_res.get("success")) and bool(close_slices)
        open_ok = bool(open_res.get("success")) and bool(open_slices)
        overall_ok = close_ok and open_ok

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        print(
            f"[ExecutionEngine] ⚡ ROLL dispatched in {elapsed_ms:.1f}ms (BUY→SELL gap: {gap_ms:.1f}ms) | "
            f"{close_action} {req.symbol} ok={close_ok} | {open_action} {req.target_symbol} ok={open_ok}"
        )

        # Invalidate positions and margin cache immediately in background so fresh state is fetched with 0ms delay
        if not req.is_paper and self.xts_client and self.xts_client.is_connected:
            self.xts_client._last_positions_time = 0.0
            asyncio.create_task(self.xts_client.get_positions(force=True))
            asyncio.create_task(self.xts_client.get_balance(force=True))

        if not overall_ok:
            close_err = close_res.get("message", "Closing leg failed at broker")
            open_err = open_res.get("message", "New strike order rejected by broker")
            if close_ok and not open_ok:
                msg = f"Closed {req.symbol}, BUT new {open_action} {req.target_symbol} failed: {open_err}"
            elif not close_ok and open_ok:
                msg = f"Opened {req.target_symbol}, BUT closing {close_action} {req.symbol} failed: {close_err}"
            else:
                msg = f"Roll failed: {close_action} {req.symbol} ({close_err}) | {open_action} {req.target_symbol} ({open_err})"
            print(f"[ExecutionEngine] ❌ {msg}")
            return {
                "success": False,
                "message": msg,
                "close_res": close_res,
                "open_res": open_res,
            }

        # Telegram notification (non-blocking)
        asyncio.create_task(telegram_notifier.send_message(
            f"🔄 <b>Position Rolled / Shifted</b>\n"
            f"From: <code>{req.symbol}</code> ({close_action} @ ₹{close_ltp:.2f})\n"
            f"To: <b>{req.target_symbol}</b> ({open_action} @ ₹{open_ltp:.2f})\n"
            f"Lots: <b>{req.lots}</b> ({roll_qty} Qty) | Mode: {'PAPER' if req.is_paper else 'LIVE'}"
        ))

        return {
            "success": True,
            "message": f"Successfully rolled {req.lots} lots from {req.symbol} to {req.target_symbol}",
            "close_res": close_res,
            "open_res": open_res
        }

    def set_target_sl(self, req: TargetSLRequest) -> Dict:
        """Sets, updates, or clears Target and/or Stop Loss for a position."""
        if req.is_paper:
            pos = self.paper_positions.get(req.symbol)
            if not pos:
                for p in self.paper_positions.values():
                    if p.symbol == req.symbol or p.id == req.symbol:
                        pos = p
                        break
            if pos:
                if req.clear_target or (req.target is not None and req.target <= 0):
                    pos.target = None
                    pos.target_lots = None
                elif req.target is not None:
                    pos.target = req.target
                    pos.target_lots = req.target_lots

                if req.clear_sl or (req.sl is not None and req.sl <= 0):
                    pos.sl = None
                    pos.sl_lots = None
                elif req.sl is not None:
                    pos.sl = req.sl
                    pos.sl_lots = req.sl_lots

                self._save_persisted_paper_state()
                return {
                    "success": True,
                    "symbol": pos.symbol,
                    "target": pos.target,
                    "target_lots": pos.target_lots,
                    "sl": pos.sl,
                    "sl_lots": pos.sl_lots
                }
        else:
            if not hasattr(self, "live_targets_sl") or self.live_targets_sl is None:
                self.live_targets_sl = {}

            rule_key = req.symbol
            existing = self.live_targets_sl.get(rule_key)
            if existing is None:
                for k, v in self.live_targets_sl.items():
                    if k == req.symbol or k in req.symbol or req.symbol in k:
                        rule_key = k
                        existing = v
                        break
            existing = existing or {}

            if req.clear_target or (req.target is not None and req.target <= 0):
                new_target = None
                new_target_lots = None
            elif req.target is not None:
                new_target = req.target
                new_target_lots = req.target_lots if req.target_lots is not None else existing.get("target_lots")
            else:
                new_target = existing.get("target")
                new_target_lots = existing.get("target_lots")

            if req.clear_sl or (req.sl is not None and req.sl <= 0):
                new_sl = None
                new_sl_lots = None
            elif req.sl is not None:
                new_sl = req.sl
                new_sl_lots = req.sl_lots if req.sl_lots is not None else existing.get("sl_lots")
            else:
                new_sl = existing.get("sl")
                new_sl_lots = existing.get("sl_lots")

            if new_target is None and new_sl is None:
                self.live_targets_sl.pop(rule_key, None)
            else:
                self.live_targets_sl[rule_key] = {
                    "target": new_target,
                    "target_lots": new_target_lots,
                    "sl": new_sl,
                    "sl_lots": new_sl_lots
                }
            self._save_persisted_live_targets_sl()
            print(f"[ExecutionEngine] ✓ Updated Live Target/SL for {rule_key}: Target={new_target} ({new_target_lots}L), SL={new_sl} ({new_sl_lots}L)")
            return {
                "success": True,
                "symbol": rule_key,
                "target": new_target,
                "target_lots": new_target_lots,
                "sl": new_sl,
                "sl_lots": new_sl_lots
            }
        return {"success": False, "message": "Position not found"}

    @staticmethod
    def _normalize_strategy_tag_label(tag: Optional[str]) -> str:
        if not tag:
            return "MANUAL"
        u_tag = str(tag).upper()
        if "RANGEFLOW" in u_tag:
            return "RANGEFLOW"
        if "DELTA_NEUTRAL" in u_tag:
            return "DELTA_NEUTRAL"
        if "STRADDLE" in u_tag:
            return "STRADDLE"
        if "STRANGLE" in u_tag:
            return "STRANGLE"
        if "MARTINGALE" in u_tag:
            return "MARTINGALE"
        if "VWAP" in u_tag:
            return "VWAP"
        if "MANUAL" in u_tag or "OPTALGOFLOW" in u_tag:
            return "MANUAL"
        return u_tag

    def _load_paper_trade_records(self, scope: str = "today") -> List[Dict[str, Any]]:
        records: List[Dict[str, Any]] = []
        if self.paper_trades_file.exists():
            try:
                with open(self.paper_trades_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, list):
                    records = [r for r in data if isinstance(r, dict)]
            except Exception as e:
                print(f"[ExecutionEngine] Error reading paper_trades.json: {e}")

        if not records and self.order_logs:
            records = [r for r in self.order_logs if str(r.get("mode", "")).upper() == "PAPER"]

        if str(scope or "today").lower() == "today":
            today_str = datetime.now().strftime("%Y-%m-%d")
            has_any_dated = any(bool(r.get("date")) for r in records)
            if has_any_dated:
                records = [r for r in records if r.get("date") == today_str]
        return records

    def _resolve_order_strategy_tag(self, symbol: str, instrument: str, strike: Optional[int], opt_type: str, app_order_id: int = 0) -> str:
        if app_order_id and self.order_logs:
            for log in self.order_logs[:300]:
                try:
                    if int(log.get("order_id") or 0) == int(app_order_id) and log.get("tag"):
                        return self._normalize_strategy_tag_label(log.get("tag"))
                except (ValueError, TypeError):
                    continue
        return self._resolve_live_strategy_tag(symbol, instrument, strike, opt_type)

    async def get_order_book(self, is_paper: bool = False, force: bool = False, scope: str = "today") -> List[Dict[str, Any]]:
        """Returns normalized Order Book rows for Paper or Live (XTS) mode."""
        if is_paper:
            records = self._load_paper_trade_records(scope=scope)
            rows: List[Dict[str, Any]] = []
            for rec in records:
                sym = str(rec.get("symbol") or "")
                inst = self.resolve_instrument(rec.get("instrument"), symbol=sym)
                strike, opt_type = self._parse_strike_and_opt(sym)
                lot_size = self.get_lot_size(inst, strike, sym)
                qty = int(float(rec.get("qty") or 0))
                lots = max(1, int(qty / lot_size)) if (lot_size and qty > 0) else 0
                status = str(rec.get("status") or "FILLED").upper()
                filled_qty = qty if status in ("FILLED", "PARTIALLY_FILLED") else 0
                leaves_qty = max(0, qty - filled_qty)
                rows.append({
                    "order_id": str(rec.get("order_id") or ""),
                    "exchange_order_id": "",
                    "time": str(rec.get("timestamp") or ""),
                    "date": str(rec.get("date") or ""),
                    "symbol": sym,
                    "instrument": inst,
                    "strike": strike,
                    "option_type": opt_type,
                    "side": str(rec.get("action") or "").upper(),
                    "order_qty": qty,
                    "filled_qty": filled_qty,
                    "leaves_qty": leaves_qty,
                    "lots": lots,
                    "filled_lots": lots if status == "FILLED" else 0,
                    "order_price": round(float(rec.get("mpo_price") or 0.0), 2),
                    "avg_price": round(float(rec.get("filled_price") or 0.0), 2),
                    "order_type": "MPO",
                    "product_type": str(rec.get("product_type") or settings.PRODUCT_TYPES.get(inst, "INTRADAY")).upper(),
                    "exchange_segment": "BSEFO" if inst == "SENSEX" else "NSEFO",
                    "status": status,
                    "raw_status": status,
                    "reason": str(rec.get("message") or ""),
                    "strategy_tag": self._normalize_strategy_tag_label(rec.get("tag")),
                    "can_cancel": False,
                    "is_paper": True,
                })
            return rows

        if not (self.xts_client and self.xts_client.is_connected):
            return []

        raw_orders = await self.xts_client.get_orders(force=force)
        rows = []
        for o in raw_orders:
            try:
                parsed = self.xts_client.parse_order_record(o)
                sym = parsed["symbol"] or str(o.get("ExchangeInstrumentID") or "")
                inst = self.resolve_instrument(symbol=sym)
                strike, opt_type = self._parse_strike_and_opt(sym)
                lot_size = self.get_lot_size(inst, strike, sym)
                order_qty = parsed["order_qty"]
                filled_qty = parsed["filled_qty"]
                leaves_qty = parsed["leaves_qty"]
                lots = max(1, int(order_qty / lot_size)) if (lot_size and order_qty > 0) else 0
                filled_lots = int(filled_qty / lot_size) if (lot_size and filled_qty > 0) else 0
                status = parsed["status"]
                app_oid = parsed["app_order_id"]
                rows.append({
                    "order_id": str(app_oid) if app_oid else "",
                    "exchange_order_id": parsed.get("exchange_order_id", ""),
                    "time": parsed.get("order_time", ""),
                    "date": "",
                    "symbol": sym,
                    "instrument": inst,
                    "strike": strike,
                    "option_type": opt_type,
                    "side": parsed["side"],
                    "order_qty": order_qty,
                    "filled_qty": filled_qty,
                    "leaves_qty": leaves_qty,
                    "lots": lots,
                    "filled_lots": filled_lots,
                    "order_price": round(float(parsed["limit_price"] or 0.0), 2),
                    "avg_price": round(float(parsed["avg_price"] or 0.0), 2),
                    "order_type": parsed.get("order_type") or "LIMIT",
                    "product_type": parsed.get("product_type") or "NRML",
                    "exchange_segment": parsed.get("exchange_segment") or ("BSEFO" if inst == "SENSEX" else "NSEFO"),
                    "status": status,
                    "raw_status": parsed["raw_status"],
                    "reason": parsed["reject_reason"],
                    "strategy_tag": self._resolve_order_strategy_tag(sym, inst, strike, opt_type, app_oid),
                    "can_cancel": status in ("OPEN", "PARTIALLY_FILLED") and leaves_qty > 0 and app_oid > 0,
                    "is_paper": False,
                })
            except Exception as e:
                print(f"[ExecutionEngine] OrderBook parse error: {e}")
        return rows

    async def get_trade_book(self, is_paper: bool = False, force: bool = False, scope: str = "today") -> List[Dict[str, Any]]:
        """Returns normalized Trade Book rows (executed fills) for Paper or Live (XTS) mode."""
        if is_paper:
            records = self._load_paper_trade_records(scope=scope)
            rows: List[Dict[str, Any]] = []
            for rec in records:
                status = str(rec.get("status") or "FILLED").upper()
                if status not in ("FILLED", "PARTIALLY_FILLED"):
                    continue
                sym = str(rec.get("symbol") or "")
                inst = self.resolve_instrument(rec.get("instrument"), symbol=sym)
                strike, opt_type = self._parse_strike_and_opt(sym)
                lot_size = self.get_lot_size(inst, strike, sym)
                qty = int(float(rec.get("qty") or 0))
                lots = max(1, int(qty / lot_size)) if (lot_size and qty > 0) else 0
                fill_px = float(rec.get("filled_price") or 0.0)
                oid = str(rec.get("order_id") or "")
                trade_id = oid.replace("ORD-", "TRD-") if oid.startswith("ORD-") else f"TRD-{oid}"
                rows.append({
                    "trade_id": trade_id,
                    "order_id": oid,
                    "exchange_order_id": "",
                    "time": str(rec.get("timestamp") or ""),
                    "date": str(rec.get("date") or ""),
                    "symbol": sym,
                    "instrument": inst,
                    "strike": strike,
                    "option_type": opt_type,
                    "side": str(rec.get("action") or "").upper(),
                    "filled_qty": qty,
                    "lots": lots,
                    "trade_price": round(fill_px, 2),
                    "trade_value": round(qty * fill_px, 2),
                    "order_type": "MPO",
                    "product_type": str(rec.get("product_type") or settings.PRODUCT_TYPES.get(inst, "INTRADAY")).upper(),
                    "exchange_segment": "BSEFO" if inst == "SENSEX" else "NSEFO",
                    "strategy_tag": self._normalize_strategy_tag_label(rec.get("tag")),
                    "is_paper": True,
                })
            return rows

        if not (self.xts_client and self.xts_client.is_connected):
            return []

        raw_trades = await self.xts_client.get_trades(force=force)
        rows = []
        for t in raw_trades:
            try:
                parsed = self.xts_client.parse_trade_record(t)
                sym = parsed["symbol"] or str(t.get("ExchangeInstrumentID") or "")
                inst = self.resolve_instrument(symbol=sym)
                strike, opt_type = self._parse_strike_and_opt(sym)
                lot_size = self.get_lot_size(inst, strike, sym)
                qty = parsed["filled_qty"]
                lots = max(1, int(qty / lot_size)) if (lot_size and qty > 0) else 0
                app_oid = parsed["app_order_id"]
                rows.append({
                    "trade_id": parsed["trade_id"] or str(app_oid),
                    "order_id": str(app_oid) if app_oid else "",
                    "exchange_order_id": parsed.get("exchange_order_id", ""),
                    "time": parsed.get("trade_time", ""),
                    "date": "",
                    "symbol": sym,
                    "instrument": inst,
                    "strike": strike,
                    "option_type": opt_type,
                    "side": parsed["side"],
                    "filled_qty": qty,
                    "lots": lots,
                    "trade_price": round(float(parsed["trade_price"] or 0.0), 2),
                    "trade_value": round(float(parsed["trade_value"] or 0.0), 2),
                    "order_type": parsed.get("order_type") or "LIMIT",
                    "product_type": parsed.get("product_type") or "NRML",
                    "exchange_segment": parsed.get("exchange_segment") or ("BSEFO" if inst == "SENSEX" else "NSEFO"),
                    "strategy_tag": self._resolve_order_strategy_tag(sym, inst, strike, opt_type, app_oid),
                    "is_paper": False,
                })
            except Exception as e:
                print(f"[ExecutionEngine] TradeBook parse error: {e}")
        return rows

    async def cancel_live_order(self, order_id: int) -> Dict[str, Any]:
        """Cancels a single open order on XTS Interactive API."""
        if not (self.xts_client and self.xts_client.is_connected):
            return {"success": False, "message": "XTS is not connected."}
        res = await self.xts_client.cancel_order(int(order_id))
        if res.get("success"):
            await self.xts_client.get_orders(force=True)
        return res

    async def cancel_all_open_orders(self) -> Dict[str, Any]:
        """Cancels all OPEN / PARTIALLY_FILLED live orders on XTS concurrently."""
        if not (self.xts_client and self.xts_client.is_connected):
            return {"success": False, "message": "XTS is not connected."}

        raw_orders = await self.xts_client.get_orders(force=True)
        open_ids: List[int] = []
        for o in raw_orders:
            parsed = self.xts_client.parse_order_record(o)
            if parsed["status"] in ("OPEN", "PARTIALLY_FILLED") and parsed["leaves_qty"] > 0 and parsed["app_order_id"] > 0:
                open_ids.append(parsed["app_order_id"])

        if not open_ids:
            return {
                "success": True,
                "total_open": 0,
                "cancelled_count": 0,
                "failed_count": 0,
                "message": "No open orders to cancel.",
            }

        results = await asyncio.gather(
            *[self.xts_client.cancel_order(oid) for oid in open_ids],
            return_exceptions=True,
        )
        cancelled = 0
        failed_msgs: List[str] = []
        for idx, r in enumerate(results):
            if isinstance(r, dict) and r.get("success"):
                cancelled += 1
            else:
                err = r.get("message", "Cancel failed") if isinstance(r, dict) else str(r)
                failed_msgs.append(f"#{open_ids[idx]}: {err}")

        await self.xts_client.get_orders(force=True)
        return {
            "success": failed_msgs == [],
            "total_open": len(open_ids),
            "cancelled_count": cancelled,
            "failed_count": len(failed_msgs),
            "errors": failed_msgs,
            "message": f"Cancelled {cancelled}/{len(open_ids)} open order(s)." + (f" Errors: {'; '.join(failed_msgs)}" if failed_msgs else ""),
        }

    def _resolve_live_leg_ltp(
        self,
        instrument: str,
        strike: Optional[int],
        opt_type: str,
        symbol: str,
        price_map: Optional[Dict[str, float]] = None,
        raw_pos: Optional[Dict[str, Any]] = None,
        fallback_ltp: float = 0.0,
    ) -> float:
        """Resolves live LTP for an option leg from option_chain_engine, price_map, or XTS position."""
        ltp = 0.0
        try:
            from option_chain_engine import option_chain_engine
            resolved = option_chain_engine.get_position_ltp(instrument, strike, opt_type, symbol)
            if resolved is not None and resolved > 0:
                ltp = float(resolved)
        except Exception:
            pass
        if ltp <= 0 and price_map and symbol in price_map:
            ltp = float(price_map.get(symbol) or 0.0)
        if ltp <= 0 and raw_pos:
            ltp = float(raw_pos.get("LTP") or raw_pos.get("LastTradedPrice") or raw_pos.get("NetPrice") or 0.0)
        if ltp <= 0 and fallback_ltp > 0:
            ltp = float(fallback_ltp)
        return ltp

    def _find_live_short_pair_legs(
        self,
        instrument: str,
        ce_strike: int,
        pe_strike: int,
    ) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
        """Finds open live XTS short CE (at ce_strike) and short PE (at pe_strike) raw positions."""
        if not self.xts_client or not self.xts_client.cached_positions:
            return None, None
        ce_pos = None
        pe_pos = None
        target_inst = instrument.upper()
        target_ce = int(ce_strike)
        target_pe = int(pe_strike)
        for p in self.xts_client.cached_positions:
            net_qty = int(float(p.get("Quantity", p.get("OpenPositionQuantity", 0))))
            if net_qty >= 0:
                continue
            sym = str(p.get("TradingSymbol", p.get("ExchangeInstrumentID", "")))
            seg = str(p.get("ExchangeSegment", "NSEFO"))
            pos_inst = "SENSEX" if "SENSEX" in sym.upper() or "BSE" in seg.upper() else "NIFTY"
            if pos_inst != target_inst:
                continue
            stk, opt_type = self._parse_strike_and_opt(sym)
            if stk is None:
                continue
            if opt_type == "CE" and stk == target_ce and ce_pos is None:
                ce_pos = p
            elif opt_type == "PE" and stk == target_pe and pe_pos is None:
                pe_pos = p
        return ce_pos, pe_pos

    def _find_live_short_straddle_legs(self, instrument: str, strike: int) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
        """Finds open live XTS short CE and short PE raw positions for (instrument, strike)."""
        return self._find_live_short_pair_legs(instrument, ce_strike=strike, pe_strike=strike)

    def _find_live_pair_hedge_legs(
        self,
        instrument: str,
        ce_strike: int,
        pe_strike: int,
        hedge_distance: int = 20,
        hedge_ce_symbol: Optional[str] = None,
        hedge_pe_symbol: Optional[str] = None,
    ) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
        """Finds open live XTS LONG OTM hedge CE (> ce_strike) and PE (< pe_strike) positions."""
        if not self.xts_client or not self.xts_client.cached_positions:
            return None, None
        target_inst = instrument.upper()
        step = 100 if target_inst == "SENSEX" else 50
        expected_ce_strike = int(ce_strike) + (int(hedge_distance or 20) * step)
        expected_pe_strike = int(pe_strike) - (int(hedge_distance or 20) * step)

        long_ces: List[Tuple[int, Dict[str, Any]]] = []
        long_pes: List[Tuple[int, Dict[str, Any]]] = []
        for p in self.xts_client.cached_positions:
            net_qty = int(float(p.get("Quantity", p.get("OpenPositionQuantity", 0))))
            if net_qty <= 0:
                continue
            sym = str(p.get("TradingSymbol", p.get("ExchangeInstrumentID", "")))
            seg = str(p.get("ExchangeSegment", "NSEFO"))
            pos_inst = "SENSEX" if "SENSEX" in sym.upper() or "BSE" in seg.upper() else "NIFTY"
            if pos_inst != target_inst:
                continue
            stk, opt_type = self._parse_strike_and_opt(sym)
            if stk is None:
                continue
            if opt_type == "CE" and stk > int(ce_strike):
                long_ces.append((stk, p))
            elif opt_type == "PE" and stk < int(pe_strike):
                long_pes.append((stk, p))

        def _pick(candidates: List[Tuple[int, Dict[str, Any]]], pref_sym: Optional[str], pref_stk: int) -> Optional[Dict[str, Any]]:
            if not candidates:
                return None
            if pref_sym:
                pref_u = pref_sym.strip().upper()
                for _, pos in candidates:
                    if str(pos.get("TradingSymbol", "")).strip().upper() == pref_u:
                        return pos
            for stk_val, pos in candidates:
                if stk_val == pref_stk:
                    return pos
            candidates_sorted = sorted(candidates, key=lambda x: abs(x[0] - pref_stk))
            return candidates_sorted[0][1]

        return (
            _pick(long_ces, hedge_ce_symbol, expected_ce_strike),
            _pick(long_pes, hedge_pe_symbol, expected_pe_strike),
        )

    def _find_live_hedge_legs(
        self,
        instrument: str,
        strike: int,
        hedge_distance: int = 20,
        hedge_ce_symbol: Optional[str] = None,
        hedge_pe_symbol: Optional[str] = None,
    ) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
        """Finds open live XTS LONG OTM hedge CE and PE positions matching a short straddle."""
        return self._find_live_pair_hedge_legs(
            instrument,
            ce_strike=strike,
            pe_strike=strike,
            hedge_distance=hedge_distance,
            hedge_ce_symbol=hedge_ce_symbol,
            hedge_pe_symbol=hedge_pe_symbol,
        )

    def get_live_straddle_rules(self) -> List[Dict[str, Any]]:
        """Returns active live combined straddle Target/SL rules."""
        return list(self.live_straddle_rules)

    def get_live_strangle_rules(self) -> List[Dict[str, Any]]:
        """Returns active live combined strangle Target/SL rules."""
        return list(self.live_strangle_rules)

    def _add_live_pair_rule(
        self,
        *,
        pair_kind: str,
        instrument: str,
        ce_strike: int,
        pe_strike: int,
        ce_symbol: str,
        pe_symbol: str,
        rule_type: str,
        trigger_price: float,
        lots: int,
        book_hedges: bool,
        hedge_distance: Optional[int],
        hedge_ce_symbol: Optional[str],
        hedge_pe_symbol: Optional[str],
        is_paper: bool,
    ) -> Dict[str, Any]:
        """Validates and persists a combined Straddle or Strangle Target/SL rule (Live mode only)."""
        label_title = "Straddle" if pair_kind == "STRADDLE" else "Strangle"
        if is_paper:
            return {"success": False, "message": f"Combined {label_title} Target/SL is available in Live mode only."}

        rtype = (rule_type or "").strip().upper()
        if rtype not in ("TARGET", "SL"):
            return {"success": False, "message": "rule_type must be TARGET or SL."}

        if lots <= 0 or trigger_price <= 0:
            return {"success": False, "message": "Lots and trigger price must be positive."}

        real_inst = self.resolve_instrument(instrument, ce_strike or pe_strike, ce_symbol or pe_symbol)
        ce_raw, pe_raw = self._find_live_short_pair_legs(real_inst, ce_strike=ce_strike, pe_strike=pe_strike)
        pair_desc = f"{real_inst} {ce_strike}" if pair_kind == "STRADDLE" else f"{real_inst} {pe_strike}PE+{ce_strike}CE"
        if not ce_raw or not pe_raw:
            return {"success": False, "message": f"No open live short {label_title.lower()} found at {pair_desc}."}

        lot_size = self.get_lot_size(real_inst, ce_strike or pe_strike, ce_symbol or pe_symbol)
        ce_lots = abs(int(int(float(ce_raw.get("Quantity", ce_raw.get("OpenPositionQuantity", 0)))) / lot_size))
        pe_lots = abs(int(int(float(pe_raw.get("Quantity", pe_raw.get("OpenPositionQuantity", 0)))) / lot_size))
        paired_lots = min(ce_lots, pe_lots)
        if paired_lots <= 0:
            return {"success": False, "message": f"No paired short lots open at {pair_desc}."}

        ce_ltp = self._resolve_live_leg_ltp(real_inst, ce_strike, "CE", ce_symbol, raw_pos=ce_raw)
        pe_ltp = self._resolve_live_leg_ltp(real_inst, pe_strike, "PE", pe_symbol, raw_pos=pe_raw)
        live_combined = round(ce_ltp + pe_ltp, 2) if (ce_ltp > 0 and pe_ltp > 0) else 0.0
        trig = round_to_tick(float(trigger_price), 0.05)

        if live_combined > 0:
            if rtype == "TARGET" and trig >= live_combined:
                return {
                    "success": False,
                    "message": f"Combined Target (₹{trig:.2f}) must be below current {label_title} LTP (₹{live_combined:.2f})."
                }
            if rtype == "SL" and trig <= live_combined:
                return {
                    "success": False,
                    "message": f"Combined SL (₹{trig:.2f}) must be above current {label_title} LTP (₹{live_combined:.2f})."
                }

        id_prefix = "STR" if pair_kind == "STRADDLE" else "STG"
        rule: Dict[str, Any] = {
            "id": f"{id_prefix}-{uuid.uuid4().hex[:8].upper()}",
            "instrument": real_inst,
            "ce_strike": int(ce_strike),
            "pe_strike": int(pe_strike),
            "ce_symbol": ce_symbol,
            "pe_symbol": pe_symbol,
            "rule_type": rtype,
            "trigger_price": trig,
            "lots": min(int(lots), paired_lots),
            "book_hedges": bool(book_hedges),
            "hedge_distance": int(hedge_distance or settings.DEFAULT_HEDGE_OFFSET_STRIKES),
            "hedge_ce_symbol": hedge_ce_symbol,
            "hedge_pe_symbol": hedge_pe_symbol,
            "created_at": datetime.now().strftime("%H:%M:%S"),
        }
        if pair_kind == "STRADDLE":
            rule["strike"] = int(ce_strike)
            self.live_straddle_rules.append(rule)
            self._save_persisted_live_straddle_rules()
            rules_out = self.get_live_straddle_rules()
        else:
            self.live_strangle_rules.append(rule)
            self._save_persisted_live_strangle_rules()
            rules_out = self.get_live_strangle_rules()

        print(
            f"[ExecutionEngine] ✓ Added Live {label_title} {rtype}: "
            f"{pair_desc} | {rule['lots']}L @ ₹{trig:.2f} | Hedges={rule['book_hedges']}"
        )
        return {"success": True, "rule": rule, "rules": rules_out}

    def add_live_straddle_rule(self, req: StraddleRuleRequest) -> Dict[str, Any]:
        """Validates and persists a combined straddle Target or SL rule (Live mode only)."""
        return self._add_live_pair_rule(
            pair_kind="STRADDLE",
            instrument=req.instrument,
            ce_strike=req.strike,
            pe_strike=req.strike,
            ce_symbol=req.ce_symbol,
            pe_symbol=req.pe_symbol,
            rule_type=req.rule_type,
            trigger_price=req.trigger_price,
            lots=req.lots,
            book_hedges=req.book_hedges,
            hedge_distance=req.hedge_distance,
            hedge_ce_symbol=req.hedge_ce_symbol,
            hedge_pe_symbol=req.hedge_pe_symbol,
            is_paper=req.is_paper,
        )

    def add_live_strangle_rule(self, req: StrangleRuleRequest) -> Dict[str, Any]:
        """Validates and persists a combined strangle Target or SL rule (Live mode only)."""
        return self._add_live_pair_rule(
            pair_kind="STRANGLE",
            instrument=req.instrument,
            ce_strike=req.ce_strike,
            pe_strike=req.pe_strike,
            ce_symbol=req.ce_symbol,
            pe_symbol=req.pe_symbol,
            rule_type=req.rule_type,
            trigger_price=req.trigger_price,
            lots=req.lots,
            book_hedges=req.book_hedges,
            hedge_distance=req.hedge_distance,
            hedge_ce_symbol=req.hedge_ce_symbol,
            hedge_pe_symbol=req.hedge_pe_symbol,
            is_paper=req.is_paper,
        )

    def delete_live_straddle_rule(self, rule_id: str) -> Dict[str, Any]:
        """Removes a live straddle Target/SL rule by id."""
        before = len(self.live_straddle_rules)
        self.live_straddle_rules = [r for r in self.live_straddle_rules if r.get("id") != rule_id]
        if len(self.live_straddle_rules) == before:
            return {"success": False, "message": "Straddle rule not found."}
        self._save_persisted_live_straddle_rules()
        return {"success": True, "rules": self.get_live_straddle_rules()}

    def delete_live_strangle_rule(self, rule_id: str) -> Dict[str, Any]:
        """Removes a live strangle Target/SL rule by id."""
        before = len(self.live_strangle_rules)
        self.live_strangle_rules = [r for r in self.live_strangle_rules if r.get("id") != rule_id]
        if len(self.live_strangle_rules) == before:
            return {"success": False, "message": "Strangle rule not found."}
        self._save_persisted_live_strangle_rules()
        return {"success": True, "rules": self.get_live_strangle_rules()}

    async def book_live_straddle_now(self, req: StraddleBookNowRequest) -> Dict[str, Any]:
        """Immediately books partial/full lots of a live short straddle via MPO (optionally closing hedges)."""
        if req.is_paper:
            return {"success": False, "message": "Combined Straddle booking is available in Live mode only."}
        real_inst = self.resolve_instrument(req.instrument, req.strike, req.ce_symbol or req.pe_symbol)
        return await self._execute_pair_book(
            pair_kind="STRADDLE",
            instrument=real_inst,
            ce_strike=req.strike,
            pe_strike=req.strike,
            ce_symbol=req.ce_symbol,
            pe_symbol=req.pe_symbol,
            requested_lots=int(req.lots),
            book_hedges=bool(req.book_hedges),
            hedge_distance=int(req.hedge_distance or settings.DEFAULT_HEDGE_OFFSET_STRIKES),
            hedge_ce_symbol=req.hedge_ce_symbol,
            hedge_pe_symbol=req.hedge_pe_symbol,
            kind="BOOK",
            trigger_price=None,
            fallback_ce_ltp=float(req.ce_ltp or 0.0),
            fallback_pe_ltp=float(req.pe_ltp or 0.0),
        )

    async def book_live_strangle_now(self, req: StrangleBookNowRequest) -> Dict[str, Any]:
        """Immediately books partial/full lots of a live short strangle via MPO (optionally closing hedges)."""
        if req.is_paper:
            return {"success": False, "message": "Combined Strangle booking is available in Live mode only."}
        real_inst = self.resolve_instrument(req.instrument, req.ce_strike or req.pe_strike, req.ce_symbol or req.pe_symbol)
        return await self._execute_pair_book(
            pair_kind="STRANGLE",
            instrument=real_inst,
            ce_strike=req.ce_strike,
            pe_strike=req.pe_strike,
            ce_symbol=req.ce_symbol,
            pe_symbol=req.pe_symbol,
            requested_lots=int(req.lots),
            book_hedges=bool(req.book_hedges),
            hedge_distance=int(req.hedge_distance or settings.DEFAULT_HEDGE_OFFSET_STRIKES),
            hedge_ce_symbol=req.hedge_ce_symbol,
            hedge_pe_symbol=req.hedge_pe_symbol,
            kind="BOOK",
            trigger_price=None,
            fallback_ce_ltp=float(req.ce_ltp or 0.0),
            fallback_pe_ltp=float(req.pe_ltp or 0.0),
        )

    def _evaluate_live_pair_rules(self, pair_kind: str, price_map: Dict[str, float]) -> None:
        """Checks live combined Straddle or Strangle Target & SL rules on each tick and schedules MPO exits."""
        rules_list = self.live_straddle_rules if pair_kind == "STRADDLE" else self.live_strangle_rules
        for rule in list(rules_list):
            rule_id = rule.get("id", "")
            flight_key = f"{pair_kind}_RULE:{rule_id}"
            if flight_key in self._target_sl_in_flight:
                continue

            inst = rule["instrument"]
            if pair_kind == "STRADDLE":
                ce_stk = int(rule.get("ce_strike") or rule["strike"])
                pe_stk = int(rule.get("pe_strike") or rule["strike"])
            else:
                ce_stk = int(rule["ce_strike"])
                pe_stk = int(rule["pe_strike"])

            ce_raw, pe_raw = self._find_live_short_pair_legs(inst, ce_strike=ce_stk, pe_strike=pe_stk)
            if not ce_raw or not pe_raw:
                continue

            ce_ltp = self._resolve_live_leg_ltp(inst, ce_stk, "CE", rule.get("ce_symbol", ""), price_map, ce_raw)
            pe_ltp = self._resolve_live_leg_ltp(inst, pe_stk, "PE", rule.get("pe_symbol", ""), price_map, pe_raw)
            if ce_ltp <= 0 or pe_ltp <= 0:
                continue

            combined_ltp = round(ce_ltp + pe_ltp, 2)
            trig = float(rule["trigger_price"])
            rtype = rule["rule_type"]
            hit = (rtype == "TARGET" and combined_ltp <= trig) or (rtype == "SL" and combined_ltp >= trig)
            if not hit:
                continue

            self._target_sl_in_flight.add(flight_key)
            pair_desc = f"{inst} {ce_stk}" if pair_kind == "STRADDLE" else f"{inst} {pe_stk}PE+{ce_stk}CE"
            print(
                f"[LIVE {pair_kind} {rtype} HIT] {pair_desc} hit ₹{combined_ltp:.2f} "
                f"(Trigger: ₹{trig:.2f})! Booking {rule['lots']}L via MPO."
            )

            async def _exec_rule(
                r=rule,
                p_kind=pair_kind,
                f_key=flight_key,
                c_stk=ce_stk,
                p_stk=pe_stk,
                c_ltp=ce_ltp,
                p_ltp=pe_ltp,
                s_ltp=combined_ltp,
            ):
                try:
                    res = await self._execute_pair_book(
                        pair_kind=p_kind,
                        instrument=r["instrument"],
                        ce_strike=c_stk,
                        pe_strike=p_stk,
                        ce_symbol=r.get("ce_symbol", ""),
                        pe_symbol=r.get("pe_symbol", ""),
                        requested_lots=int(r["lots"]),
                        book_hedges=bool(r.get("book_hedges", True)),
                        hedge_distance=int(r.get("hedge_distance") or settings.DEFAULT_HEDGE_OFFSET_STRIKES),
                        hedge_ce_symbol=r.get("hedge_ce_symbol"),
                        hedge_pe_symbol=r.get("hedge_pe_symbol"),
                        kind=r["rule_type"],
                        trigger_price=float(r["trigger_price"]),
                        fallback_ce_ltp=c_ltp,
                        fallback_pe_ltp=p_ltp,
                        live_combined_ltp=s_ltp,
                    )
                    if res.get("success"):
                        if p_kind == "STRADDLE":
                            self.live_straddle_rules = [x for x in self.live_straddle_rules if x.get("id") != r["id"]]
                            self._save_persisted_live_straddle_rules()
                        else:
                            self.live_strangle_rules = [x for x in self.live_strangle_rules if x.get("id") != r["id"]]
                            self._save_persisted_live_strangle_rules()
                except Exception as ex:
                    print(f"[LIVE {p_kind} {r.get('rule_type')} ERROR] {ex}")
                finally:
                    self._target_sl_in_flight.discard(f_key)

            asyncio.create_task(_exec_rule())

    def _evaluate_live_straddle_rules(self, price_map: Dict[str, float]) -> None:
        self._evaluate_live_pair_rules("STRADDLE", price_map)

    def _evaluate_live_strangle_rules(self, price_map: Dict[str, float]) -> None:
        self._evaluate_live_pair_rules("STRANGLE", price_map)

    async def _execute_pair_book(
        self,
        *,
        pair_kind: str,
        instrument: str,
        ce_strike: int,
        pe_strike: int,
        ce_symbol: str,
        pe_symbol: str,
        requested_lots: int,
        book_hedges: bool,
        hedge_distance: int,
        hedge_ce_symbol: Optional[str] = None,
        hedge_pe_symbol: Optional[str] = None,
        kind: str = "BOOK",
        trigger_price: Optional[float] = None,
        fallback_ce_ltp: float = 0.0,
        fallback_pe_ltp: float = 0.0,
        live_combined_ltp: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Books paired live short Straddle/Strangle legs via MPO first, then optionally sells matching hedges."""
        if not self.xts_client or not self.xts_client.is_connected:
            return {"success": False, "message": "XTS is not connected."}

        label_title = "Straddle" if pair_kind == "STRADDLE" else "Strangle"
        pair_desc = f"{instrument} {ce_strike}" if pair_kind == "STRADDLE" else f"{instrument} {pe_strike}PE+{ce_strike}CE"
        lock_key = f"{pair_kind}:{instrument}:{pe_strike}:{ce_strike}"
        lock = self._straddle_book_locks.setdefault(lock_key, asyncio.Lock())
        async with lock:
            if not self.xts_client.cached_positions:
                await self.xts_client.get_positions(force=True)

            ce_raw, pe_raw = self._find_live_short_pair_legs(instrument, ce_strike=ce_strike, pe_strike=pe_strike)
            if not ce_raw or not pe_raw:
                return {"success": False, "message": f"No open live short {label_title.lower()} found at {pair_desc}."}

            ce_xts_sym = str(ce_raw.get("TradingSymbol", ce_symbol))
            pe_xts_sym = str(pe_raw.get("TradingSymbol", pe_symbol))
            lot_size = self.get_lot_size(instrument, strike=ce_strike or pe_strike, symbol=ce_xts_sym)
            ce_open_lots = abs(int(int(float(ce_raw.get("Quantity", ce_raw.get("OpenPositionQuantity", 0)))) / lot_size))
            pe_open_lots = abs(int(int(float(pe_raw.get("Quantity", pe_raw.get("OpenPositionQuantity", 0)))) / lot_size))
            exit_lots = min(max(1, int(requested_lots)), ce_open_lots, pe_open_lots)
            if exit_lots <= 0:
                return {"success": False, "message": f"No paired short {label_title.lower()} lots remaining at {pair_desc}."}

            exit_qty = exit_lots * lot_size
            ce_ltp = max(0.5, self._resolve_live_leg_ltp(instrument, ce_strike, "CE", ce_symbol or ce_xts_sym, raw_pos=ce_raw, fallback_ltp=fallback_ce_ltp))
            pe_ltp = max(0.5, self._resolve_live_leg_ltp(instrument, pe_strike, "PE", pe_symbol or pe_xts_sym, raw_pos=pe_raw, fallback_ltp=fallback_pe_ltp))
            combined_ltp = round(live_combined_ltp if (live_combined_ltp and live_combined_ltp > 0) else (ce_ltp + pe_ltp), 2)

            ce_prod = str(ce_raw.get("ProductType", "")).strip().upper() or settings.PRODUCT_TYPES.get(instrument, "NRML")
            pe_prod = str(pe_raw.get("ProductType", "")).strip().upper() or settings.PRODUCT_TYPES.get(instrument, "NRML")
            tag_prefix = f"STRADDLE_{kind}_{ce_strike}" if pair_kind == "STRADDLE" else f"STRANGLE_{kind}_{pe_strike}_{ce_strike}"

            # 1. Close Short Legs FIRST (concurrent BUY CE + BUY PE with MPO)
            ce_slices, pe_slices = await asyncio.gather(
                self._execute_single_leg(
                    symbol=ce_xts_sym,
                    action="BUY",
                    qty=exit_qty,
                    ltp=ce_ltp,
                    product_type=ce_prod,
                    instrument=instrument,
                    is_paper=False,
                    tag=f"{tag_prefix}_CE",
                    strike=ce_strike,
                    opt_type="CE",
                ),
                self._execute_single_leg(
                    symbol=pe_xts_sym,
                    action="BUY",
                    qty=exit_qty,
                    ltp=pe_ltp,
                    product_type=pe_prod,
                    instrument=instrument,
                    is_paper=False,
                    tag=f"{tag_prefix}_PE",
                    strike=pe_strike,
                    opt_type="PE",
                ),
            )

            ce_failed = [s for s in (ce_slices or []) if s.get("status") in ("FAILED", "REJECTED")]
            pe_failed = [s for s in (pe_slices or []) if s.get("status") in ("FAILED", "REJECTED")]
            ce_ok = bool(ce_slices) and len(ce_failed) == 0
            pe_ok = bool(pe_slices) and len(pe_failed) == 0
            legs_ok = ce_ok and pe_ok

            # 2. Close Matching Hedges ONLY AFTER both short legs succeeded (20ms yield prevents margin spike)
            hedge_closed_msgs: List[str] = []
            hedge_err_msgs: List[str] = []
            if legs_ok and book_hedges:
                await asyncio.sleep(0.02)
                h_ce_raw, h_pe_raw = self._find_live_pair_hedge_legs(
                    instrument, ce_strike=ce_strike, pe_strike=pe_strike,
                    hedge_distance=hedge_distance,
                    hedge_ce_symbol=hedge_ce_symbol,
                    hedge_pe_symbol=hedge_pe_symbol,
                )
                hedge_tasks = []
                hedge_meta = []
                for h_opt, h_raw in (("CE", h_ce_raw), ("PE", h_pe_raw)):
                    if not h_raw:
                        continue
                    h_sym = str(h_raw.get("TradingSymbol", ""))
                    h_stk, _ = self._parse_strike_and_opt(h_sym)
                    h_open_qty = int(float(h_raw.get("Quantity", h_raw.get("OpenPositionQuantity", 0))))
                    h_open_lots = int(h_open_qty / lot_size)
                    h_lots = min(exit_lots, h_open_lots)
                    if h_lots <= 0:
                        continue
                    h_qty = h_lots * lot_size
                    h_ltp = max(0.5, self._resolve_live_leg_ltp(instrument, h_stk, h_opt, h_sym, raw_pos=h_raw))
                    h_prod = str(h_raw.get("ProductType", "")).strip().upper() or ce_prod
                    hedge_meta.append((h_opt, h_sym, h_lots, h_stk))
                    hedge_tasks.append(
                        self._execute_single_leg(
                            symbol=h_sym,
                            action="SELL",
                            qty=h_qty,
                            ltp=h_ltp,
                            product_type=h_prod,
                            instrument=instrument,
                            is_paper=False,
                            tag=f"{tag_prefix}_HEDGE_{h_opt}",
                            strike=h_stk,
                            opt_type=h_opt,
                        )
                    )
                if hedge_tasks:
                    h_results = await asyncio.gather(*hedge_tasks, return_exceptions=True)
                    for (h_opt, h_sym, h_lots, _), h_res in zip(hedge_meta, h_results):
                        if isinstance(h_res, list):
                            h_fail = [s for s in h_res if s.get("status") in ("FAILED", "REJECTED")]
                            if h_res and not h_fail:
                                hedge_closed_msgs.append(f"{h_lots}L {h_opt} Hedge")
                            else:
                                msg = h_fail[0].get("message", "Hedge exit rejected") if h_fail else "Hedge exit failed"
                                hedge_err_msgs.append(f"{h_sym}: {msg}")
                        else:
                            hedge_err_msgs.append(f"{h_sym}: {h_res}")

            if legs_ok:
                await self.xts_client.get_positions(force=True)

            kind_upper = kind.upper()
            if kind_upper == "TARGET":
                kind_icon, kind_label, ev_kind = "🎯", f"{pair_kind} TARGET", f"{pair_kind}_TARGET"
            elif kind_upper == "SL":
                kind_icon, kind_label, ev_kind = "🛑", f"{pair_kind} SL", f"{pair_kind}_SL"
            else:
                kind_icon, kind_label, ev_kind = "⚡", f"{pair_kind} BOOK", f"{pair_kind}_BOOK"

            hedge_note = f" + Closed {', '.join(hedge_closed_msgs)}" if hedge_closed_msgs else ""
            hedge_warn = f" | Hedge warning: {'; '.join(hedge_err_msgs)}" if hedge_err_msgs else ""
            if legs_ok:
                trig_str = f" | Trigger: ₹{trigger_price:.2f}" if trigger_price is not None else ""
                title = f"{kind_icon} ⚡ [LIVE] {kind_label} • {pair_desc}"
                message = (
                    f"Booked {exit_lots}L CE+PE ({exit_qty} Qty/leg){hedge_note} via XTS MPO. "
                    f"{label_title} LTP: ₹{combined_ltp:.2f} (CE ₹{ce_ltp:.2f} + PE ₹{pe_ltp:.2f}){trig_str}{hedge_warn}"
                )
            else:
                errs = []
                if not ce_ok:
                    errs.append(f"CE: {ce_failed[0].get('message', 'Failed') if ce_failed else 'Failed'}")
                if not pe_ok:
                    errs.append(f"PE: {pe_failed[0].get('message', 'Failed') if pe_failed else 'Failed'}")
                title = f"{kind_icon} ⚡ [LIVE] {kind_label} Failed • {pair_desc}"
                message = " | ".join(errs)

            sym_label = f"{instrument} {ce_strike} STRADDLE" if pair_kind == "STRADDLE" else f"{instrument} {pe_strike}P+{ce_strike}C STRANGLE"
            self.record_ui_order_event({
                "kind": ev_kind,
                "is_paper": False,
                "success": legs_ok,
                "action": kind_label,
                "symbol": sym_label,
                "qty": exit_qty,
                "lots": exit_lots,
                "price": combined_ltp,
                "title": title,
                "message": message,
            })

            if kind_upper in ("TARGET", "SL"):
                tg_status = "Booked" if legs_ok else "FAILED"
                strike_tg = f"{instrument} {ce_strike} CE+PE" if pair_kind == "STRADDLE" else f"{instrument} {pe_strike}PE + {ce_strike}CE"
                asyncio.create_task(telegram_notifier.send_message(
                    f"{kind_icon} <b>{label_title} {kind_upper} {tg_status}!</b>\n"
                    f"Strike: <b>{strike_tg}</b>\n"
                    f"Booked: <b>{exit_lots} Lot(s)</b> ({exit_qty} Qty/leg){hedge_note}\n"
                    f"Trigger: <b>₹{trigger_price:.2f}</b> | Live {label_title}: <b>₹{combined_ltp:.2f}</b>"
                    + (f"\n⚠️ {'; '.join(hedge_err_msgs)}" if hedge_err_msgs else "")
                ))

            out: Dict[str, Any] = {
                "success": legs_ok,
                "lots_booked": exit_lots if legs_ok else 0,
                "hedges_closed": hedge_closed_msgs,
                "hedge_errors": hedge_err_msgs,
                "message": message,
            }
            if pair_kind == "STRADDLE":
                out["straddle_ltp"] = combined_ltp
            else:
                out["strangle_ltp"] = combined_ltp
            return out

execution_engine = ExecutionEngine()
