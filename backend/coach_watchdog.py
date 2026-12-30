"""
Coach Watchdog & Discipline Journal for OptAlgoFlow (Phase 1)
-------------------------------------------------------------
100% deterministic, ₹0-LLM position guard & accountability tracker.
Reads live + paper positions from `execution_engine.get_positions()`
(catches both OptAlgoFlow orders AND manual XTS entries appearing in the Net Position table).

Features:
  - Per-instrument Net Delta calculation (Black-Scholes approximation + LTP-skew fallback)
  - "Against the Wind" detection:
      * Mild UI badge at |score| >= mild_threshold (default 35)
      * Loud alert + Telegram push at |score| >= strong_threshold (default 55)
      * 5-minute per-(instrument, side) cooldown so Telegram never spams
  - EOD Anti-Overnight Warning:
      * 15:20 IST warning + 15:25 IST urgent alert if any intraday losing leg is open
  - Persistent Accountability Journal (`backend/data/bias_journal.json`):
      * Logs every position episode and computes With-the-Wind vs Against-the-Wind Scorecard
"""

import asyncio
import json
import math
import os
import threading
import time
from collections import deque
from datetime import datetime, time as dt_time, timezone, timedelta
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional, Tuple

from config import settings
from telegram_notifier import telegram_notifier

IST = timezone(timedelta(hours=5, minutes=30))
BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)
JOURNAL_FILE = DATA_DIR / "bias_journal.json"
CONFIG_FILE = DATA_DIR / "bias_config.json"


def _norm_cdf(x: float) -> float:
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))


def _approx_option_delta(spot: float, strike: float, opt_type: str, iv: float = 0.14, dte_days: float = 3.0) -> float:
    """Fast Black-Scholes delta approximation (pure stdlib). Returns signed delta in [-1, +1]."""
    if spot <= 0 or strike <= 0:
        return 0.5 if opt_type == "CE" else -0.5
    T = max(dte_days / 365.0, 1.0 / (365.0 * 10.0))
    sigma = max(iv, 0.05)
    try:
        d1 = (math.log(spot / strike) + (0.065 + 0.5 * sigma * sigma) * T) / (sigma * math.sqrt(T))
    except (ValueError, ZeroDivisionError):
        return 0.5 if opt_type == "CE" else -0.5
    return _norm_cdf(d1) if opt_type == "CE" else (_norm_cdf(d1) - 1.0)


def _atomic_write_json(path: Path, payload: Dict[str, Any]) -> None:
    tmp = path.with_suffix(".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2)
    os.replace(tmp, path)


class CoachWatchdog:
    """Monitors Net Positions against MarketBiasEngine verdicts & tracks discipline stats."""

    def __init__(self):
        self._lock = threading.RLock()

        # Configurable parameters (persisted to data/bias_config.json)
        self.config: Dict[str, Any] = {
            "mild_threshold": 35.0,
            "strong_threshold": 55.0,
            "cooldown_seconds": 300,
            "eod_warn_time": "15:20",
            "eod_urgent_time": "15:25",
            "telegram_alerts_enabled": True,
            "notify_regime_flips": False,
            "sensex_use_nifty_proxy": False,
            "nifty_fut_override": "",
            "monitor_paper": False,  # Also monitor paper positions when true or when viewing paper mode
        }

        # Runtime state
        self._last_alert_ts: Dict[str, float] = {}
        self._last_flip_alert_ts: Dict[str, float] = {}
        self._eod_sent_date: Dict[str, str] = {"warn": "", "urgent": ""}
        self._active_episodes: Dict[str, Dict[str, Any]] = {}  # key = f"{inst}|{mode}"
        self._pending_close_ts: Dict[str, float] = {}  # 20s debounce before closing an episode
        self._closed_episodes: List[Dict[str, Any]] = []
        self._recent_alerts: Deque[Dict[str, Any]] = deque(maxlen=60)
        self._latest_alignment: Dict[str, Any] = {
            "NIFTY": self._empty_alignment("NIFTY"),
            "SENSEX": self._empty_alignment("SENSEX"),
        }
        self._latest_eod_alert: Optional[Dict[str, Any]] = None
        self._session_date: str = datetime.now(IST).strftime("%Y-%m-%d")

        self._load_config()
        self._load_journal()

    @staticmethod
    def _empty_alignment(inst: str) -> Dict[str, Any]:
        return {
            "instrument": inst,
            "has_positions": False,
            "open_legs": 0,
            "net_delta": 0.0,
            "position_dir": "FLAT",  # BULLISH | BEARISH | NEUTRAL | FLAT
            "verdict_score": 0.0,
            "verdict_regime": "INITIALIZING",
            "status": "FLAT",        # FLAT | WITH_WIND | AGAINST_WIND_MILD | AGAINST_WIND_HIGH | NEUTRAL
            "severity": "NONE",      # NONE | INFO | MILD | HIGH
            "total_mtm": 0.0,
            "skew_ratio": 1.0,
            "tested_leg": None,
            "message": "No open positions.",
        }

    def _load_config(self) -> None:
        if not CONFIG_FILE.exists():
            return
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                saved = json.load(f)
            if isinstance(saved, dict):
                self.config.update(saved)
        except Exception as e:
            print(f"[CoachWatchdog] Failed loading bias_config.json: {e}")

    def _save_config(self) -> None:
        try:
            _atomic_write_json(CONFIG_FILE, self.config)
        except Exception as e:
            print(f"[CoachWatchdog] Failed saving bias_config.json: {e}")

    def _load_journal(self) -> None:
        if not JOURNAL_FILE.exists():
            return
        try:
            with open(JOURNAL_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                self._closed_episodes = list(data.get("closed_episodes", []))[-500:]
                self._active_episodes = dict(data.get("active_episodes", {}))
                for a in reversed(data.get("recent_alerts", [])[-40:]):
                    self._recent_alerts.appendleft(a)
        except Exception as e:
            print(f"[CoachWatchdog] Failed loading bias_journal.json: {e}")

    def _save_journal(self) -> None:
        try:
            with self._lock:
                payload = {
                    "updated_at": datetime.now(IST).isoformat(),
                    "active_episodes": dict(self._active_episodes),
                    "closed_episodes": self._closed_episodes[-500:],
                    "recent_alerts": list(self._recent_alerts)[:60],
                }
            _atomic_write_json(JOURNAL_FILE, payload)
        except Exception as e:
            print(f"[CoachWatchdog] Failed saving bias_journal.json: {e}")

    def update_config(self, updates: Dict[str, Any]) -> Dict[str, Any]:
        with self._lock:
            for k in (
                "mild_threshold", "strong_threshold", "cooldown_seconds",
                "eod_warn_time", "eod_urgent_time", "telegram_alerts_enabled",
                "notify_regime_flips", "sensex_use_nifty_proxy",
                "nifty_fut_override", "monitor_paper",
            ):
                if k in updates and updates[k] is not None:
                    self.config[k] = updates[k]
            # Sanity bounds
            self.config["mild_threshold"] = max(15.0, min(60.0, float(self.config["mild_threshold"])))
            self.config["strong_threshold"] = max(
                float(self.config["mild_threshold"]) + 5.0,
                min(90.0, float(self.config["strong_threshold"])),
            )
            self.config["cooldown_seconds"] = max(30, min(1800, int(self.config["cooldown_seconds"])))
            self.config["telegram_alerts_enabled"] = bool(self.config["telegram_alerts_enabled"])
            self.config["notify_regime_flips"] = bool(self.config["notify_regime_flips"])
            self.config["sensex_use_nifty_proxy"] = bool(self.config["sensex_use_nifty_proxy"])
            self.config["monitor_paper"] = bool(self.config["monitor_paper"])
            self.config["nifty_fut_override"] = str(self.config.get("nifty_fut_override") or "").strip().upper()
            cfg_copy = dict(self.config)
        self._save_config()
        return cfg_copy

    async def _send_telegram(self, html_text: str) -> bool:
        """
        Sends Bias Coach alerts using telegram_notifier credentials directly so
        global per-order alerts remain OFF with zero race window.
        """
        if not self.config.get("telegram_alerts_enabled"):
            return False
        token = telegram_notifier.bot_token
        chat_id = telegram_notifier.chat_id
        if not (token and chat_id):
            return False
        import httpx
        url = f"https://api.telegram.org/bot{token}/sendMessage"
        payload = {"chat_id": chat_id, "text": html_text, "parse_mode": "HTML"}
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                res = await client.post(url, json=payload)
                return res.status_code == 200
        except Exception as e:
            print(f"[CoachWatchdog] Failed to send Telegram alert: {e}")
            return False

    def _record_alert(self, kind: str, instrument: str, severity: str, title: str, message: str, meta: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        now_dt = datetime.now(IST)
        alert = {
            "id": f"{kind}_{instrument}_{int(time.time() * 1000)}",
            "ts": time.time(),
            "time": now_dt.strftime("%H:%M:%S"),
            "date": now_dt.strftime("%Y-%m-%d"),
            "kind": kind,
            "instrument": instrument,
            "severity": severity,
            "title": title,
            "message": message,
            "meta": meta or {},
        }
        with self._lock:
            self._recent_alerts.appendleft(alert)
        return alert

    @staticmethod
    def _parse_hhmm(hhmm: str, fallback: Tuple[int, int]) -> dt_time:
        try:
            parts = str(hhmm).strip().split(":")
            return dt_time(int(parts[0]), int(parts[1]))
        except Exception:
            return dt_time(fallback[0], fallback[1])

    def evaluate(
        self,
        bias_status: Dict[str, Any],
        execution_engine: Any,
        new_flips: Optional[List[Dict[str, Any]]] = None,
    ) -> List[str]:
        """
        Evaluates all open positions (Live + optional Paper) against MarketBiasEngine verdicts.
        Returns list of Telegram HTML messages to send asynchronously.
        """
        now_ts = time.time()
        now_dt = datetime.fromtimestamp(now_ts, IST)
        today_str = now_dt.strftime("%Y-%m-%d")
        if today_str != self._session_date:
            self._session_date = today_str
            self._eod_sent_date = {"warn": "", "urgent": ""}
            self._latest_eod_alert = None

        telegram_queue: List[str] = []
        journal_dirty = False

        # 1. Optional regime flip alerts (±55 crossings)
        if new_flips and self.config.get("notify_regime_flips"):
            cd = int(self.config["cooldown_seconds"])
            for fl in new_flips:
                inst = fl["instrument"]
                key = f"FLIP|{inst}|{fl['to_band']}"
                if (now_ts - self._last_flip_alert_ts.get(key, 0.0)) >= cd:
                    self._last_flip_alert_ts[key] = now_ts
                    self._record_alert(
                        "REGIME_FLIP", inst, "INFO",
                        f"{inst} Regime Flip → {fl['regime']}",
                        fl["headline"],
                        fl,
                    )
                    telegram_queue.append(
                        f"🧭 <b>{inst} REGIME FLIP: {fl['regime'].replace('_', ' ')} ({fl['score']:+.0f})</b>\n"
                        f"• {fl['headline']}"
                    )
                    journal_dirty = True

        # 2. Gather Net Positions (Live XTS + OptAlgoFlow; optionally Paper too)
        try:
            live_positions = list(execution_engine.get_positions(is_paper=False) or [])
        except Exception:
            live_positions = []
        paper_positions: List[Any] = []
        if self.config.get("monitor_paper") or not live_positions:
            try:
                paper_positions = list(execution_engine.get_positions(is_paper=True) or [])
            except Exception:
                paper_positions = []

        # Prefer live positions when present; otherwise fall back to paper so testing works seamlessly
        active_positions = live_positions if live_positions else paper_positions
        active_mode = "LIVE" if live_positions else ("PAPER" if paper_positions else "NONE")

        mild_thr = float(self.config["mild_threshold"])
        strong_thr = float(self.config["strong_threshold"])
        cd_sec = int(self.config["cooldown_seconds"])
        verdicts = bias_status.get("instruments", {})

        open_losing_legs: List[Dict[str, Any]] = []
        new_alignments: Dict[str, Any] = {}

        for inst in ("NIFTY", "SENSEX"):
            verdict = verdicts.get(inst) or {}
            score = float(verdict.get("score") or 0.0)
            regime = str(verdict.get("regime") or "INITIALIZING")
            spot = float(verdict.get("spot_ltp") or 0.0)
            inst_pos = [p for p in active_positions if str(getattr(p, "instrument", "")).upper() == inst and int(getattr(p, "qty", 0) or 0) != 0]

            ep_key = f"{inst}|{active_mode if inst_pos else 'LIVE'}"
            if not inst_pos:
                new_alignments[inst] = self._empty_alignment(inst)
                new_alignments[inst]["verdict_score"] = score
                new_alignments[inst]["verdict_regime"] = regime
                # 20s exit debounce prevents XTS micro-flickers from splitting 1 trade into 2 episodes
                for match_key in [k for k in list(self._active_episodes.keys()) if k.startswith(f"{inst}|")]:
                    if match_key not in self._pending_close_ts:
                        self._pending_close_ts[match_key] = now_ts
                    elif (now_ts - self._pending_close_ts[match_key]) >= 20.0:
                        self._pending_close_ts.pop(match_key, None)
                        ep = self._active_episodes.pop(match_key)
                        ep["exit_time"] = now_dt.strftime("%H:%M:%S")
                        ep["exit_iso"] = now_dt.isoformat()
                        ep["exit_score"] = score
                        self._closed_episodes.append(ep)
                        self._closed_episodes = self._closed_episodes[-500:]
                        journal_dirty = True
                continue
            else:
                self._pending_close_ts.pop(ep_key, None)

            # Compute Net Delta & Strangle skew across open legs
            net_delta = 0.0
            total_mtm = 0.0
            short_ce_ltp = 0.0
            short_pe_ltp = 0.0
            short_ce_leg = None
            short_pe_leg = None

            for p in inst_pos:
                qty = abs(int(getattr(p, "qty", 0) or 0))
                lots = abs(int(getattr(p, "lots", 1) or 1))
                action = str(getattr(p, "action", "")).upper()
                opt_type = str(getattr(p, "option_type", "")).upper()
                strike = float(getattr(p, "strike", 0) or 0.0)
                ltp = float(getattr(p, "ltp", 0) or 0.0)
                avg_price = float(getattr(p, "avg_price", 0) or 0.0)
                pnl = float(getattr(p, "pnl", 0) or 0.0)
                total_mtm += pnl

                if pnl < 0:
                    open_losing_legs.append({
                        "instrument": inst,
                        "symbol": getattr(p, "symbol", ""),
                        "action": action,
                        "avg_price": round(avg_price, 2),
                        "ltp": round(ltp, 2),
                        "pnl": round(pnl, 2),
                        "mode": active_mode,
                    })

                if opt_type in ("CE", "PE"):
                    raw_d = _approx_option_delta(spot, strike, opt_type)
                    signed_d = raw_d if action == "BUY" else -raw_d
                    net_delta += signed_d * lots
                elif opt_type == "FUT":
                    net_delta += (1.0 if action == "BUY" else -1.0) * lots

                if action == "SELL" and opt_type == "CE" and ltp > short_ce_ltp:
                    short_ce_ltp = ltp
                    short_ce_leg = p
                elif action == "SELL" and opt_type == "PE" and ltp > short_pe_ltp:
                    short_pe_ltp = ltp
                    short_pe_leg = p

            skew_ratio = 1.0
            tested_leg = None
            short_legs = [
                p for p in inst_pos
                if str(getattr(p, "action", "")).upper() == "SELL" and str(getattr(p, "option_type", "")).upper() in ("CE", "PE")
            ]
            if short_ce_ltp > 0 and short_pe_ltp > 0:
                hi = max(short_ce_ltp, short_pe_ltp)
                lo = max(min(short_ce_ltp, short_pe_ltp), 0.1)
                skew_ratio = round(hi / lo, 2)
            # Pick the biggest losing short leg (fallback to highest LTP short leg)
            if short_legs:
                worst = min(short_legs, key=lambda x: float(getattr(x, "pnl", 0) or 0))
                if float(getattr(worst, "pnl", 0) or 0) < 0:
                    t_obj = worst
                else:
                    t_obj = max(short_legs, key=lambda x: float(getattr(x, "ltp", 0) or 0))
                tested_leg = {
                    "symbol": getattr(t_obj, "symbol", ""),
                    "opt_type": getattr(t_obj, "option_type", ""),
                    "avg_price": round(float(getattr(t_obj, "avg_price", 0) or 0), 2),
                    "ltp": round(float(getattr(t_obj, "ltp", 0) or 0), 2),
                    "pnl": round(float(getattr(t_obj, "pnl", 0) or 0), 2),
                }

            # Classify net exposure direction (small deadband prevents noise on flat strangles)
            if net_delta >= 0.15:
                pos_dir = "BULLISH"
            elif net_delta <= -0.15:
                pos_dir = "BEARISH"
            elif short_pe_ltp > short_ce_ltp * 1.5 and short_pe_ltp > 0:
                pos_dir = "BULLISH"
            elif short_ce_ltp > short_pe_ltp * 1.5 and short_ce_ltp > 0:
                pos_dir = "BEARISH"
            else:
                pos_dir = "NEUTRAL"

            # Determine alignment against Verdict
            status = "NEUTRAL"
            severity = "NONE"
            message = f"{inst}: Position is delta-neutral / waiting for directional conviction."

            if pos_dir != "NEUTRAL":
                opposes = (pos_dir == "BULLISH" and score <= -mild_thr) or (pos_dir == "BEARISH" and score >= mild_thr)
                aligns = (pos_dir == "BULLISH" and score >= mild_thr) or (pos_dir == "BEARISH" and score <= -mild_thr)
                if opposes:
                    if abs(score) >= strong_thr:
                        status = "AGAINST_WIND_HIGH"
                        severity = "HIGH"
                        if total_mtm > 0:
                            message = (
                                f"💰 PROTECT PROFIT ({inst}): You're ₹{total_mtm:+,.0f} GREEN while leaning {pos_dir} "
                                f"(Δ {net_delta:+.2f}) against {regime.replace('_', ' ')} ({score:+.0f}). "
                                f"Consider trailing your SL or booking partial profit!"
                            )
                        else:
                            message = (
                                f"🌬️ HIGH RISK LOSS ({inst}): Verdict is {regime.replace('_', ' ')} ({score:+.0f}), "
                                f"yet your net exposure is {pos_dir} (Δ {net_delta:+.2f}, MTM ₹{total_mtm:+,.0f}). "
                                f"You are fighting the trend — consider SL/hedge instead of hoping!"
                            )
                    else:
                        status = "AGAINST_WIND_MILD"
                        severity = "MILD"
                        message = (
                            f"Mild caution ({inst}): Verdict is {regime.replace('_', ' ')} ({score:+.0f}) "
                            f"while your position is net {pos_dir} (Δ {net_delta:+.2f}, MTM ₹{total_mtm:+,.0f}). Monitor closely."
                        )
                elif aligns:
                    status = "WITH_WIND"
                    severity = "INFO"
                    message = f"With the Wind ({inst}): Net {pos_dir} (Δ {net_delta:+.2f}) aligns with {regime.replace('_', ' ')} ({score:+.0f})."

            # Update / create episode in Accountability Journal
            ep = self._active_episodes.get(ep_key)
            if not ep:
                align_entry = "AGAINST_WIND" if status.startswith("AGAINST_WIND") else ("WITH_WIND" if status == "WITH_WIND" else "NEUTRAL")
                ep = {
                    "trade_id": f"{inst}_{active_mode}_{int(now_ts)}",
                    "date": today_str,
                    "instrument": inst,
                    "mode": active_mode,
                    "entry_time": now_dt.strftime("%H:%M:%S"),
                    "entry_iso": now_dt.isoformat(),
                    "entry_score": score,
                    "entry_regime": regime,
                    "alignment_at_entry": align_entry,
                    "ever_against_wind": status == "AGAINST_WIND_HIGH",
                    "alerts_fired": 0,
                    "peak_adverse_mtm": round(min(total_mtm, 0.0), 2),
                    "max_profit_mtm": round(max(total_mtm, 0.0), 2),
                    "final_pnl": round(total_mtm, 2),
                    "carried_past_325": False,
                }
                self._active_episodes[ep_key] = ep
                journal_dirty = True
            else:
                ep["final_pnl"] = round(total_mtm, 2)
                if total_mtm < float(ep.get("peak_adverse_mtm", 0.0)):
                    ep["peak_adverse_mtm"] = round(total_mtm, 2)
                if total_mtm > float(ep.get("max_profit_mtm", 0.0)):
                    ep["max_profit_mtm"] = round(total_mtm, 2)
                if status == "AGAINST_WIND_HIGH":
                    ep["ever_against_wind"] = True
                if now_dt.time() >= dt_time(15, 25) and total_mtm < 0:
                    ep["carried_past_325"] = True

            # Fire loud alert + Telegram push with 5-min cooldown per (instrument, side)
            if status == "AGAINST_WIND_HIGH":
                alert_key = f"ATW|{inst}|{pos_dir}|{active_mode}"
                if (now_ts - self._last_alert_ts.get(alert_key, 0.0)) >= cd_sec:
                    self._last_alert_ts[alert_key] = now_ts
                    ep["alerts_fired"] = int(ep.get("alerts_fired", 0)) + 1
                    journal_dirty = True
                    tested_line = ""
                    if tested_leg:
                        tested_line = (
                            f"\n• <b>Tested Leg</b>: {tested_leg['symbol']} @ ₹{tested_leg['ltp']:.2f} "
                            f"(Avg ₹{tested_leg['avg_price']:.2f} | P&amp;L ₹{tested_leg['pnl']:+,.0f})"
                        )
                    skew_line = f"\n• <b>Strangle Skew</b>: {skew_ratio:.1f}×" if skew_ratio > 1.2 else ""
                    is_profit = total_mtm > 0
                    tg_title = f"💰 PROTECT PROFIT — {inst} ({active_mode})" if is_profit else f"🌬️ AGAINST THE WIND — {inst} ({active_mode})"
                    tg_action = (
                        "You are in profit but leaning against a strong move. Consider trailing SL or booking partial profit!"
                        if is_profit else
                        "You are fighting a confirmed trend while in loss. Avoid hoping for reversal — consider SL / hedge!"
                    )
                    self._record_alert(
                        "PROTECT_PROFIT" if is_profit else "AGAINST_THE_WIND",
                        inst,
                        "MILD" if is_profit else "HIGH",
                        f"{'PROTECT PROFIT' if is_profit else 'AGAINST THE WIND'} — {inst} ({active_mode})",
                        message,
                        {"score": score, "net_delta": round(net_delta, 2), "mtm": round(total_mtm, 2), "skew_ratio": skew_ratio, "is_profit": is_profit},
                    )
                    telegram_queue.append(
                        f"<b>{tg_title}</b>\n"
                        f"• <b>Verdict</b>: {regime.replace('_', ' ')} ({score:+.0f} / 100)\n"
                        f"• <b>Why</b>: {verdict.get('headline', '')}\n"
                        f"• <b>Your Exposure</b>: Net {pos_dir} (Δ {net_delta:+.2f} | MTM ₹{total_mtm:+,.0f})"
                        f"{tested_line}{skew_line}\n"
                        f"• <b>Action</b>: {tg_action}"
                    )

            new_alignments[inst] = {
                "instrument": inst,
                "mode": active_mode,
                "has_positions": True,
                "open_legs": len(inst_pos),
                "net_delta": round(net_delta, 2),
                "position_dir": pos_dir,
                "verdict_score": score,
                "verdict_regime": regime,
                "status": status,
                "severity": severity,
                "total_mtm": round(total_mtm, 2),
                "skew_ratio": skew_ratio,
                "tested_leg": tested_leg,
                "message": message,
            }

        # 3. EOD Anti-Overnight Warnings (15:20 warning & 15:25 urgent)
        if now_dt.weekday() < 5 and open_losing_legs:
            warn_t = self._parse_hhmm(self.config.get("eod_warn_time", "15:20"), (15, 20))
            urgent_t = self._parse_hhmm(self.config.get("eod_urgent_time", "15:25"), (15, 25))
            cur_t = now_dt.time()
            total_loss = sum(l["pnl"] for l in open_losing_legs)

            if cur_t >= urgent_t and cur_t <= dt_time(15, 35) and self._eod_sent_date["urgent"] != today_str:
                self._eod_sent_date["urgent"] = today_str
                leg_lines = "\n".join(
                    f"• {l['symbol']} ({l['action']}): ₹{l['avg_price']:.2f} → ₹{l['ltp']:.2f} (₹{l['pnl']:+,.0f})"
                    for l in open_losing_legs[:5]
                )
                msg = (
                    f"URGENT EOD ({self.config['eod_urgent_time']}): {len(open_losing_legs)} losing intraday leg(s) open "
                    f"(₹{total_loss:+,.0f}). Do NOT convert intraday loss into overnight gap risk!"
                )
                self._latest_eod_alert = {"severity": "URGENT", "time": now_dt.strftime("%H:%M:%S"), "message": msg, "legs": open_losing_legs[:5]}
                self._record_alert("EOD_URGENT", "ALL", "HIGH", "EOD URGENT — Do Not Carry Loss Overnight", msg)
                telegram_queue.append(
                    f"🚨 <b>EOD URGENT ({self.config['eod_urgent_time']}) — DO NOT CARRY LOSS OVERNIGHT</b>\n"
                    f"• Open Losing Legs: {len(open_losing_legs)} (Loss: ₹{total_loss:+,.0f})\n"
                    f"{leg_lines}\n"
                    f"• <b>Rule</b>: Overnight gap risk &gt; overnight theta. Close or hedge before close!"
                )
                journal_dirty = True
            elif cur_t >= warn_t and cur_t < urgent_t and self._eod_sent_date["warn"] != today_str:
                self._eod_sent_date["warn"] = today_str
                msg = (
                    f"EOD Warning ({self.config['eod_warn_time']}): {len(open_losing_legs)} losing intraday leg(s) open "
                    f"(₹{total_loss:+,.0f}). Plan exit or protective hedge before {self.config['eod_urgent_time']}."
                )
                self._latest_eod_alert = {"severity": "WARN", "time": now_dt.strftime("%H:%M:%S"), "message": msg, "legs": open_losing_legs[:5]}
                self._record_alert("EOD_WARN", "ALL", "MILD", "EOD Anti-Overnight Reminder", msg)
                telegram_queue.append(
                    f"⏰ <b>EOD WARNING ({self.config['eod_warn_time']})</b>\n"
                    f"• {len(open_losing_legs)} losing intraday leg(s) still open (₹{total_loss:+,.0f}).\n"
                    f"• Close or convert to a hedged spread before {self.config['eod_urgent_time']} IST."
                )
                journal_dirty = True

        with self._lock:
            self._latest_alignment = new_alignments

        if journal_dirty:
            self._save_journal()

        return telegram_queue

    async def dispatch_telegram_messages(self, messages: List[str]) -> None:
        for html in messages:
            try:
                await self._send_telegram(html)
            except Exception as e:
                print(f"[CoachWatchdog] Telegram dispatch error: {e}")

    def compute_scorecard(self) -> Dict[str, Any]:
        """Aggregates With-the-Wind vs Against-the-Wind proof stats from bias_journal.json."""
        with self._lock:
            all_eps = list(self._closed_episodes)

        def _stats(rows: List[Dict[str, Any]]) -> Dict[str, Any]:
            if not rows:
                return {"count": 0, "wins": 0, "losses": 0, "win_rate_pct": 0.0, "total_pnl": 0.0, "avg_pnl": 0.0, "max_loss": 0.0}
            pnls = [float(r.get("final_pnl") or 0.0) for r in rows]
            wins = sum(1 for x in pnls if x > 0)
            losses = sum(1 for x in pnls if x < 0)
            total = sum(pnls)
            return {
                "count": len(rows),
                "wins": wins,
                "losses": losses,
                "win_rate_pct": round((wins / len(rows)) * 100.0, 1),
                "total_pnl": round(total, 2),
                "avg_pnl": round(total / len(rows), 2),
                "max_loss": round(min(pnls), 2),
            }

        with_wind = [e for e in all_eps if e.get("alignment_at_entry") == "WITH_WIND" and not e.get("ever_against_wind")]
        against_wind = [e for e in all_eps if e.get("alignment_at_entry") == "AGAINST_WIND" or e.get("ever_against_wind")]
        carried = [e for e in all_eps if e.get("carried_past_325")]

        return {
            "with_wind": _stats(with_wind),
            "against_wind": _stats(against_wind),
            "carried_past_325": _stats(carried),
            "total_episodes": len(all_eps),
        }

    def get_status_payload(self, include_alerts: bool = True) -> Dict[str, Any]:
        with self._lock:
            payload: Dict[str, Any] = {
                "alignment": dict(self._latest_alignment),
                "eod_alert": self._latest_eod_alert,
                "config": dict(self.config),
                "scorecard": self.compute_scorecard(),
                "recent_alerts_count": len(self._recent_alerts),
                "telegram_configured": bool(telegram_notifier.bot_token and telegram_notifier.chat_id),
            }
            if include_alerts:
                payload["recent_alerts"] = list(self._recent_alerts)[:25]
            return payload

    def get_journal_payload(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "scorecard": self.compute_scorecard(),
                "active_episodes": list(self._active_episodes.values()),
                "closed_episodes": list(reversed(self._closed_episodes[-100:])),
                "recent_alerts": list(self._recent_alerts)[:50],
            }


# Global singleton
coach_watchdog = CoachWatchdog()
