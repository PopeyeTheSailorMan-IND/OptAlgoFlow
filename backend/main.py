import os
import sys
from pathlib import Path

# Ensure backend directory is in sys.path
backend_dir = Path(__file__).resolve().parent
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

import json
import re
import asyncio
from typing import Optional, Dict, Any
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from config import settings, BASE_DIR
from models import (
    CredentialsPayload,
    OrderRequest,
    StraddleOrderRequest,
    PositionItem,
    MarketOverview,
    StrikeRow,
    RollPositionRequest,
    TargetSLRequest,
    PaperMarginRequest,
    GlobalMtmTargetSLRequest,
    GlobalAtmPriceRuleRequest,
    StraddleRuleRequest,
    StraddleRuleDeleteRequest,
    StraddleBookNowRequest,
    StrangleOrderRequest,
    StrangleRuleRequest,
    StrangleRuleDeleteRequest,
    StrangleBookNowRequest,
    SquareOffSelectedRequest,
)
from fyers_auth import auth_manager
from fyers_client import fyers_client_wrapper
from xts_client import xts_client
from execution_engine import execution_engine
from option_chain_engine import option_chain_engine
from feed_monitor import feed_monitor
from instrument_master import instrument_master
from fyers_ws_manager import fyers_ws_manager
from telegram_notifier import telegram_notifier
from rangeflow_engine import rangeflow_engine
from sensex_vwap_engine import sensex_vwap_engine
from nifty_martingale_engine import nifty_martingale_engine
from delta_neutral_engine import (
    delta_neutral_engine,
    nifty_delta_neutral_engine,
    sensex_delta_neutral_engine,
    delta_neutral_engines,
    get_delta_neutral_engine,
)
from rs555_engine import rs555_engine
from mtm_recorder import mtm_recorder
from market_bias_engine import market_bias_engine
from coach_watchdog import coach_watchdog
from fastapi.responses import HTMLResponse, Response

app = FastAPI(title="OptAlgoFlow API", version="1.0.0")

# Enable CORS for frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Attach fyers & xts clients to execution engine
execution_engine.fyers_client = fyers_client_wrapper.fyers
execution_engine.xts_client = xts_client

# Active WebSocket connections and per-client non-blocking send queues
ws_queues: Dict[WebSocket, asyncio.Queue] = {}
_latest_ws_payload: Optional[str] = None

@app.get("/api/fyers/login-url")
async def get_fyers_login_url():
    """Generates official FYERS OAuth login URL."""
    client_id = settings.FYERS_APP_ID
    redirect_uri = settings.FYERS_REDIRECT_URI
    url = f"https://api-t1.fyers.in/api/v3/generate-authcode?client_id={client_id}&redirect_uri={redirect_uri}&response_type=code&state=OptAlgoFlow"
    return {"url": url}

async def _complete_fyers_connection(access_token: str):
    """Initializes FYERS REST client, syncs option chain, and starts WebSocket stream without blocking OAuth."""
    try:
        connected = await asyncio.to_thread(fyers_client_wrapper.initialize, access_token)
        execution_engine.fyers_client = fyers_client_wrapper.fyers
        if connected:
            await asyncio.to_thread(option_chain_engine.sync_with_fyers, fyers_client_wrapper)
            pos_syms = await asyncio.to_thread(fyers_ws_manager._collect_position_fyers_symbols)
            if pos_syms:
                await asyncio.to_thread(option_chain_engine.sync_extra_position_quotes, fyers_client_wrapper, pos_syms)
            await asyncio.to_thread(fyers_ws_manager.start, access_token)
            if pos_syms:
                await asyncio.to_thread(fyers_ws_manager.sync_new_symbols)
            await asyncio.gather(
                asyncio.to_thread(rangeflow_engine.sync_with_fyers, fyers_client_wrapper),
                asyncio.to_thread(sensex_vwap_engine.sync_with_fyers, fyers_client_wrapper),
                asyncio.to_thread(nifty_martingale_engine.sync_with_fyers, fyers_client_wrapper),
                asyncio.to_thread(rs555_engine.sync_with_fyers, fyers_client_wrapper),
                return_exceptions=True,
            )
        else:
            await asyncio.to_thread(fyers_ws_manager.start, access_token)
    except Exception as exc:
        print(f"[FYERS] Post-auth background setup error: {exc}")

@app.get("/api/fyers/callback", response_class=HTMLResponse)
async def fyers_callback(
    auth_code: Optional[str] = None,
    s: Optional[str] = None,
    message: Optional[str] = None,
):
    """
    Receives auth_code from FYERS redirect URL:
    http://127.0.0.1:8000/api/fyers/callback?auth_code=...
    Exchanges code for access token and connects data socket.
    """
    if not auth_code:
        err_msg = message or (f"FYERS returned status '{s}'." if s else "No auth_code received from FYERS.")
        return HTMLResponse(f"<h3>Error: {err_msg}</h3>", status_code=400)
    
    success, res = await asyncio.to_thread(
        auth_manager.exchange_manual_auth_code,
        auth_code=auth_code,
        app_id=settings.FYERS_APP_ID,
        secret_key=settings.FYERS_SECRET_KEY
    )
    if success:
        asyncio.create_task(_complete_fyers_connection(res))
        return HTMLResponse("""
        <html>
            <head>
                <title>FYERS Connected | OptAlgoFlow</title>
                <style>
                    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; background: #f8fafc; color: #1e293b; margin: 0; }
                    .card { background: white; padding: 32px 48px; border-radius: 16px; box-shadow: 0 10px 30px rgba(0,0,0,0.06); text-align: center; border: 1px solid #e2e8f0; }
                    h2 { color: #059669; margin-top: 0; font-size: 22px; }
                    p { color: #64748b; font-size: 14px; margin-bottom: 24px; }
                    .btn { background: #2563eb; color: white; padding: 10px 20px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 13px; }
                </style>
            </head>
            <body>
                <div class="card">
                    <h2>✓ FYERS Connected Successfully!</h2>
                    <p>Live market data socket is now authorized for OptAlgoFlow.</p>
                    <a href="/" onclick="window.close(); return false;" class="btn">Return to Terminal</a>
                </div>
                <script>
                    try {
                        if (window.opener && !window.opener.closed) {
                            window.opener.postMessage({ type: "FYERS_CONNECTED" }, "*");
                        }
                    } catch (e) {}
                    setTimeout(function() { window.close(); }, 1200);
                </script>
            </body>
        </html>
        """)
    else:
        return HTMLResponse(f"<h3>Failed to exchange code: {res}</h3>", status_code=500)

class XTSCredentialsPayload(BaseModel):
    base_url: str
    app_key: str
    secret_key: str
    user_id: Optional[str] = ""

@app.post("/api/save-xts-credentials")
async def save_xts_credentials(creds: XTSCredentialsPayload):
    """Saves XTS credentials to .env file."""
    settings.XTS_BASE_URL = creds.base_url
    settings.XTS_APP_KEY = creds.app_key
    settings.XTS_SECRET_KEY = creds.secret_key
    settings.XTS_USER_ID = creds.user_id or ""
    xts_client.configure(creds.base_url, creds.app_key, creds.secret_key, creds.user_id or "")
    
    # Save to .env
    env_path = BASE_DIR / ".env"
    existing_lines = []
    if env_path.exists():
        with open(env_path, "r", encoding="utf-8") as f:
            existing_lines = f.readlines()
    
    # Update or append XTS keys
    new_vars = {
        "XTS_BASE_URL": creds.base_url,
        "XTS_APP_KEY": creds.app_key,
        "XTS_SECRET_KEY": creds.secret_key,
        "XTS_USER_ID": creds.user_id or ""
    }
    updated_lines = []
    found_keys = set()
    for line in existing_lines:
        line_clean = line.strip()
        matched = False
        for k, v in new_vars.items():
            if line_clean.startswith(f"{k}="):
                updated_lines.append(f"{k}={v}\n")
                found_keys.add(k)
                matched = True
                break
        if not matched:
            updated_lines.append(line)
    
    for k, v in new_vars.items():
        if k not in found_keys:
            updated_lines.append(f"{k}={v}\n")
            
    with open(env_path, "w", encoding="utf-8") as f:
        f.writelines(updated_lines)

    return {"success": True, "message": "XTS Credentials saved."}

@app.post("/api/connect-xts")
async def connect_xts():
    """Authenticates XTS Interactive Client."""
    res = await xts_client.login()
    return res

async def _init_xts_connection():
    try:
        xts_res = await xts_client.login()
        if xts_res.get("success"):
            print(f"[XTS] Connected automatically! User: {xts_res.get('user_id')} | Client: {settings.XTS_CLIENT_ID}")
            await xts_client.get_positions(force=True)
            pos_syms = fyers_ws_manager._collect_position_fyers_symbols()
            if pos_syms and fyers_client_wrapper.is_connected:
                await asyncio.to_thread(option_chain_engine.sync_extra_position_quotes, fyers_client_wrapper, pos_syms)
            if pos_syms:
                await asyncio.to_thread(fyers_ws_manager.sync_new_symbols)
        else:
            print(f"[XTS] Startup connection warning: {xts_res.get('message')}")
    except Exception as e:
        print(f"[XTS] Startup login error: {e}")

async def _init_fyers_connection():
    try:
        cached_token = auth_manager.load_cached_token()
        if cached_token:
            connected = await asyncio.to_thread(fyers_client_wrapper.initialize, cached_token)
            execution_engine.fyers_client = fyers_client_wrapper.fyers
            if connected:
                await asyncio.to_thread(option_chain_engine.sync_with_fyers, fyers_client_wrapper)
                pos_syms = await asyncio.to_thread(fyers_ws_manager._collect_position_fyers_symbols)
                if pos_syms:
                    await asyncio.to_thread(option_chain_engine.sync_extra_position_quotes, fyers_client_wrapper, pos_syms)
            # Start FYERS live tick-by-tick WebSocket stream in worker thread (connect() sleeps 2s)
            await asyncio.to_thread(fyers_ws_manager.start, cached_token)
            if connected:
                await asyncio.to_thread(fyers_ws_manager.sync_new_symbols)
            if connected:
                await asyncio.gather(
                    asyncio.to_thread(rangeflow_engine.sync_with_fyers, fyers_client_wrapper),
                    asyncio.to_thread(sensex_vwap_engine.sync_with_fyers, fyers_client_wrapper),
                    asyncio.to_thread(nifty_martingale_engine.sync_with_fyers, fyers_client_wrapper),
                    asyncio.to_thread(rs555_engine.sync_with_fyers, fyers_client_wrapper),
                    return_exceptions=True,
                )
    except Exception as e:
        print(f"[FYERS] Startup token error: {e}")

async def _init_broker_connections():
    await asyncio.gather(
        _init_xts_connection(),
        _init_fyers_connection(),
        return_exceptions=True,
    )

@app.on_event("startup")
async def startup_event():
    # Immediately load cached InstrumentMaster from disk (0 network wait) so first order is instant
    instrument_master.ensure_loaded(non_blocking=True)
    # Start streaming & watchdog immediately so UI never waits 30-40s on cold boot
    asyncio.create_task(background_tick_stream())
    asyncio.create_task(background_xts_sync())
    asyncio.create_task(fyers_ws_manager.run_watchdog_loop())
    asyncio.create_task(background_market_bias_loop())

    async def _boot_tasks():
        await asyncio.sleep(0.05)
        await asyncio.gather(
            asyncio.to_thread(instrument_master.refresh_if_stale),
            _init_broker_connections(),
            return_exceptions=True,
        )
    asyncio.create_task(_boot_tasks())

async def background_xts_sync():
    """Synchronizes XTS positions every 1 second, balance every 3 seconds, and keeps order HTTP socket warm."""
    import time
    last_login_retry = 0.0
    last_balance_sync = 0.0
    last_pos_syms: set = set()
    last_fyers_connected: bool = False
    while True:
        try:
            if xts_client.is_connected:
                sync_tasks = [
                    xts_client.get_positions(force=True),
                    xts_client.warm_order_client(),
                ]
                if (time.time() - last_balance_sync) >= 3.0:
                    last_balance_sync = time.time()
                    sync_tasks.append(xts_client.get_balance(force=True))
                await asyncio.gather(*sync_tasks, return_exceptions=True)
                cur_syms = {
                    str(p.get("TradingSymbol", ""))
                    for p in (xts_client.cached_positions or [])
                    if int(float(p.get("Quantity", p.get("OpenPositionQuantity", 0)) or 0)) != 0
                }
                fyers_now = bool(fyers_client_wrapper.is_connected)
                if cur_syms != last_pos_syms or (fyers_now and not last_fyers_connected and cur_syms):
                    last_pos_syms = cur_syms
                    last_fyers_connected = fyers_now
                    if cur_syms:
                        pos_fyers = await asyncio.to_thread(fyers_ws_manager._collect_position_fyers_symbols)
                        if pos_fyers and fyers_now:
                            await asyncio.to_thread(option_chain_engine.sync_extra_position_quotes, fyers_client_wrapper, pos_fyers)
                        if pos_fyers:
                            await asyncio.to_thread(fyers_ws_manager.sync_new_symbols)
                elif not fyers_now:
                    last_fyers_connected = False
            elif xts_client.app_key and xts_client.secret_key and (time.time() - last_login_retry) >= 5.0:
                last_login_retry = time.time()
                res = await xts_client.login()
                if res.get("success"):
                    print(f"[XTS] Auto-reconnected! User: {res.get('user_id')}")
        except Exception as e:
            print(f"[XTS] 1s Sync Error: {e}")
        await asyncio.sleep(1.0)

async def _ws_sender_loop(ws: WebSocket, q: asyncio.Queue) -> None:
    """Dedicated per-client WebSocket writer so a slow/stalled client never delays others."""
    try:
        while True:
            payload = await q.get()
            await asyncio.wait_for(ws.send_text(payload), timeout=4.0)
    except asyncio.CancelledError:
        raise
    except Exception:
        try:
            await asyncio.wait_for(ws.close(), timeout=0.5)
        except Exception:
            pass

# Post-market NSE/BSE adjusted closing price sync checkpoints (IST, Mon-Fri)
CLOSING_SYNC_CHECKPOINTS = [(15, 55), (16, 5), (16, 15), (16, 30), (17, 0)]
_closing_sync_completed_keys: set = set()
_last_closing_sync_info: Dict[str, Any] = {
    "synced_at": "",
    "date": "",
    "reason": "",
    "fyers_ok": False,
    "xts_ok": False,
    "live_total_pnl": None,
    "paper_total_pnl": None,
}
_closing_sync_lock: Optional[asyncio.Lock] = None


def _get_closing_sync_lock() -> asyncio.Lock:
    global _closing_sync_lock
    if _closing_sync_lock is None:
        _closing_sync_lock = asyncio.Lock()
    return _closing_sync_lock


async def sync_closing_prices(reason: str = "MANUAL", label: str = "CLOSE") -> Dict[str, Any]:
    """
    Post-market adjusted closing price sync (FYERS + XTS).
    Refreshes NSE/BSE closing quotes and XTS live position prices/MTM,
    overwrites last_saved_market_data.json, live_positions_YYYY-MM-DD.json,
    and today's final mtm_history closing point.
    NEVER triggers Target/SL/ATM auto-exit orders or strategy signals.
    """
    global _last_closing_sync_info
    async with _get_closing_sync_lock():
        from datetime import datetime as _dt, timezone as _tz, timedelta as _td
        ist_now = _dt.now(_tz(_td(hours=5, minutes=30)))
        today_str = ist_now.strftime("%Y-%m-%d")
        time_str = ist_now.strftime("%H:%M:%S")
        fyers_ok = False
        xts_ok = False

        # 1. Refresh FYERS closing quotes (option chain + extra position hedges)
        if fyers_client_wrapper.is_connected:
            try:
                fyers_ok = bool(await asyncio.to_thread(option_chain_engine.sync_with_fyers, fyers_client_wrapper))
                pos_syms = fyers_ws_manager._collect_position_fyers_symbols()
                if pos_syms:
                    await asyncio.to_thread(option_chain_engine.sync_extra_position_quotes, fyers_client_wrapper, pos_syms)
            except Exception as e:
                print(f"[ClosingSync] FYERS quote sync error: {e}")

        # 2. Rebuild price map and update paper position LTPs with adjusted quotes
        price_map = dict(option_chain_engine.extra_symbol_ltps)
        for inst in ["NIFTY", "SENSEX"]:
            chain = option_chain_engine.chain_cache.get(inst, {})
            for row in chain.values():
                price_map[row.ce_symbol] = row.ce_ltp
                price_map[row.pe_symbol] = row.pe_ltp
        execution_engine.update_live_position_prices(price_map)

        # 3. Force refresh XTS live positions & balance (broker bill closing values)
        if xts_client.is_connected:
            try:
                await xts_client.get_positions(force=True)
                await xts_client.get_balance(force=True)
                xts_ok = getattr(xts_client, "last_positions_status", "UNKNOWN") in ("OK", "EMPTY")
            except Exception as e:
                print(f"[ClosingSync] XTS positions sync error: {e}")

        # 4. Recompute positions & MTM from freshly synced FYERS + XTS data
        live_pos_objs = execution_engine.get_positions(is_paper=False)
        paper_pos_objs = execution_engine.get_positions(is_paper=True)
        mtm_live = execution_engine.get_mtm_summary(is_paper=False, positions_cache=live_pos_objs)
        mtm_paper = execution_engine.get_mtm_summary(is_paper=True, positions_cache=paper_pos_objs)
        booked_live = execution_engine.get_booked_positions(is_paper=False)

        # 5. Persist adjusted market state, overwrite daily live_positions snapshot, overwrite final MTM point
        try:
            await asyncio.to_thread(option_chain_engine.save_market_state)
        except Exception as e:
            print(f"[ClosingSync] Market state save error: {e}")

        sync_tag = f"{label} ({ist_now.strftime('%H:%M')} IST)"
        try:
            execution_engine.sync_live_positions_snapshot(
                live_pos_objs,
                booked_live,
                force=True,
                closing_sync_label=sync_tag,
            )
        except Exception as e:
            print(f"[ClosingSync] Live snapshot save error: {e}")

        try:
            mtm_recorder.record_closing_snapshot(mtm_live, mtm_paper, label=sync_tag)
        except Exception as e:
            print(f"[ClosingSync] MTM closing snapshot error: {e}")

        _last_closing_sync_info = {
            "synced_at": f"{time_str} IST",
            "date": today_str,
            "reason": reason,
            "label": sync_tag,
            "fyers_ok": fyers_ok,
            "xts_ok": xts_ok,
            "live_total_pnl": round(float(mtm_live.get("total_pnl", 0.0) or 0.0), 2),
            "paper_total_pnl": round(float(mtm_paper.get("total_pnl", 0.0) or 0.0), 2),
        }
        print(
            f"[ClosingSync] {reason} complete @ {time_str} IST | "
            f"FYERS={fyers_ok} XTS={xts_ok} | "
            f"Live MTM=₹{_last_closing_sync_info['live_total_pnl']:,.2f} | "
            f"Paper MTM=₹{_last_closing_sync_info['paper_total_pnl']:,.2f}"
        )
        return {"success": True, **_last_closing_sync_info}


def _sync_chain_and_ws() -> bool:
    """Syncs FYERS option chain + any out-of-range position hedges and subscribes them on WS."""
    ok = option_chain_engine.sync_with_fyers(fyers_client_wrapper)
    pos_syms = fyers_ws_manager._collect_position_fyers_symbols()
    if pos_syms and fyers_client_wrapper.is_connected:
        option_chain_engine.sync_extra_position_quotes(fyers_client_wrapper, pos_syms)
    if ok or pos_syms:
        fyers_ws_manager.sync_new_symbols()
    return ok


async def _auto_book_global_mtm(
    is_paper: bool,
    pct: int,
    kind: str,
    pnl_val: float,
    level_val: float,
) -> None:
    """Executes global MTM Target/SL square-off and records a UI order confirmation event."""
    mode_tag = "📝 [PAPER] " if is_paper else "⚡ [LIVE] "
    icon = "🎯" if kind == "TARGET" else "🛑"
    label = "TARGET MTM" if kind == "TARGET" else "STOP LOSS MTM"
    try:
        res = await execution_engine.square_off_all(is_paper=is_paper, pct=pct)
        ok = bool(res.get("success", True)) if isinstance(res, dict) else True
        msg = (res.get("message") if isinstance(res, dict) else "") or f"Auto squared off {pct}% of portfolio (MTM: ₹{pnl_val:,.2f} vs {kind}: ₹{level_val:,.2f})"
        execution_engine.record_ui_order_event({
            "kind": f"GLOBAL_{kind}",
            "is_paper": is_paper,
            "success": ok,
            "action": f"{kind} BOOK {pct}%",
            "symbol": "ALL POSITIONS",
            "qty": 0,
            "lots": 0,
            "price": 0.0,
            "title": f"{icon} {mode_tag}{label} REACHED!" if ok else f"{icon} {mode_tag}{label} Failed",
            "message": msg,
        })
    except Exception as ex:
        execution_engine.record_ui_order_event({
            "kind": f"GLOBAL_{kind}",
            "is_paper": is_paper,
            "success": False,
            "action": f"{kind} BOOK {pct}%",
            "symbol": "ALL POSITIONS",
            "qty": 0,
            "lots": 0,
            "price": 0.0,
            "title": f"{icon} {mode_tag}{label} Error",
            "message": str(ex),
        })


async def _auto_book_global_atm_price(
    is_paper: bool,
    pct: int,
    instrument: str,
    direction: str,
    trigger_price: float,
    current_atm_price: float,
    atm_strike: int,
    scope: str,
) -> None:
    """Executes one-shot Lowest-ATM Straddle Price auto-book and records a UI notification event."""
    mode_tag = "📝 [PAPER] " if is_paper else "⚡ [LIVE] "
    op = "≤" if direction == "BELOW" else "≥"
    scope_inst = instrument if scope == "INDEX" else None
    scope_label = f"{instrument} ONLY" if scope_inst else "ALL POSITIONS"
    try:
        res = await execution_engine.square_off_all(is_paper=is_paper, pct=pct, instrument=scope_inst)
        ok = bool(res.get("success", True)) if isinstance(res, dict) else True
        msg = (res.get("message") if isinstance(res, dict) else "") or (
            f"Booked {pct}% of {scope_label} ({instrument} Lowest ATM {atm_strike} @ ₹{current_atm_price:.2f} {op} ₹{trigger_price:.2f})"
        )
        execution_engine.record_ui_order_event({
            "kind": "GLOBAL_ATM_PRICE",
            "is_paper": is_paper,
            "success": ok,
            "action": f"ATM BOOK {pct}%",
            "symbol": scope_label,
            "qty": 0,
            "lots": 0,
            "price": round(current_atm_price, 2),
            "title": f"🎯 {mode_tag}ATM PRICE HIT ({instrument} {op} ₹{trigger_price:,.2f})" if ok else f"🎯 {mode_tag}ATM PRICE BOOK Failed",
            "message": msg,
        })
    except Exception as ex:
        execution_engine.record_ui_order_event({
            "kind": "GLOBAL_ATM_PRICE",
            "is_paper": is_paper,
            "success": False,
            "action": f"ATM BOOK {pct}%",
            "symbol": scope_label,
            "qty": 0,
            "lots": 0,
            "price": round(current_atm_price, 2),
            "title": f"🎯 {mode_tag}ATM PRICE BOOK Error",
            "message": str(ex),
        })


async def background_tick_stream():
    """Event-driven tick stream: wakes on FYERS ticks (up to ~10-12 Hz) with 1.5s heartbeat."""
    global _latest_ws_payload
    import time
    tick_event = asyncio.Event()
    option_chain_engine.set_tick_notifier(asyncio.get_running_loop(), tick_event)

    chain_sync_task: Optional[asyncio.Task] = None
    strategy_sync_task: Optional[asyncio.Task] = None
    mtm_flush_task: Optional[asyncio.Task] = None
    checkpoints_flush_task: Optional[asyncio.Task] = None
    last_strategy_payload_at: float = 0.0
    last_slow_payload_at: float = 0.0
    last_booked_live_sig: Any = None
    last_booked_paper_sig: Any = None
    last_snapshot_sig: Any = None
    last_bias_alerts_count: int = -1
    last_ui_push_at: float = 0.0
    last_ui_tick_seq: int = -1
    last_ui_event_seq: int = 0
    last_err_log_at = 0.0

    while True:
        loop_started_at = time.time()
        try:
            now = loop_started_at
            market_open = option_chain_engine.is_market_open()
            feed_health = feed_monitor.get_health_report(market_open=market_open)
            ws_streaming = (
                fyers_ws_manager.is_running
                and feed_health.get("is_connected")
                and not feed_health.get("is_stalled")
                and not feed_health.get("is_quiet")
                and feed_monitor.total_ticks > 0
            )

            # During market hours, sync option chain periodically (45s when WS live, 4s when WS quiet/stalled)
            # When market is closed, do NOT poll FYERS REST every 6s endlessly.
            if fyers_client_wrapper.is_connected and market_open:
                sync_interval = 45.0 if ws_streaming else 4.0
                if (now - getattr(background_tick_stream, "last_fyers_sync", 0)) > sync_interval:
                    if chain_sync_task is None or chain_sync_task.done():
                        background_tick_stream.last_fyers_sync = now
                        chain_sync_task = asyncio.create_task(
                            asyncio.to_thread(_sync_chain_and_ws)
                        )

                # Strategy historical reconciliation every 120s (candles update live from WS ticks in RAM)
                if (now - getattr(background_tick_stream, "last_strategy_sync", 0)) > 120.0:
                    if strategy_sync_task is None or strategy_sync_task.done():
                        background_tick_stream.last_strategy_sync = now
                        strategy_sync_task = asyncio.create_task(asyncio.gather(
                            asyncio.to_thread(rangeflow_engine.sync_with_fyers, fyers_client_wrapper),
                            asyncio.to_thread(sensex_vwap_engine.sync_with_fyers, fyers_client_wrapper),
                            asyncio.to_thread(nifty_martingale_engine.sync_with_fyers, fyers_client_wrapper),
                            asyncio.to_thread(rs555_engine.sync_with_fyers, fyers_client_wrapper),
                            return_exceptions=True,
                        ))

            # Simulate slight drift ONLY when market is open AND live broker is not connected AND WS is not streaming
            option_chain_engine.simulate_tick_drift("NIFTY", fyers_connected=(fyers_client_wrapper.is_connected or ws_streaming))
            option_chain_engine.simulate_tick_drift("SENSEX", fyers_connected=(fyers_client_wrapper.is_connected or ws_streaming))
            
            # Feed SENSEX Spot into RangeFlow & VWAP Breakdown Engines (isolated so one strategy never stalls ticks)
            sensex_spot = option_chain_engine.spot_prices.get("SENSEX")
            if sensex_spot:
                if not rangeflow_engine.is_simulation:
                    try:
                        await rangeflow_engine.on_spot_tick(sensex_spot)
                    except Exception as e:
                        if (now - last_err_log_at) >= 5.0:
                            last_err_log_at = now
                            print(f"[Stream] RangeFlow tick error: {e}")
                try:
                    sensex_chain = option_chain_engine.chain_cache.get("SENSEX", {})
                    await sensex_vwap_engine.on_market_tick(sensex_spot, sensex_chain)
                except Exception as e:
                    if (now - last_err_log_at) >= 5.0:
                        last_err_log_at = now
                        print(f"[Stream] SensexVWAP tick error: {e}")
            
            # Feed Spot & Chain into NIFTY Martingale Ladder Engine
            try:
                nifty_spot = option_chain_engine.spot_prices.get("NIFTY")
                if nifty_spot:
                    nifty_chain = option_chain_engine.chain_cache.get("NIFTY", {})
                    await nifty_martingale_engine.on_market_tick(nifty_spot, nifty_chain)
            except Exception as e:
                if (now - last_err_log_at) >= 5.0:
                    last_err_log_at = now
                    print(f"[Stream] NiftyMartingale tick error: {e}")

            # Feed Live Market Tick into both independent Delta Neutral Strangle Engines (NIFTY & SENSEX)
            for dn_inst, dn_eng in delta_neutral_engines.items():
                try:
                    await dn_eng.on_market_tick(fyers_client_wrapper=fyers_client_wrapper)
                except Exception as e:
                    if (now - last_err_log_at) >= 5.0:
                        last_err_log_at = now
                        print(f"[Stream] DeltaNeutral ({dn_inst}) tick error: {e}")

            # Feed Live Spot Ticks into RS555 Rolling Straddle Engine
            for rs_inst in ("NIFTY", "SENSEX"):
                rs_spot = option_chain_engine.spot_prices.get(rs_inst)
                if rs_spot:
                    try:
                        await rs555_engine.on_spot_tick(rs_inst, rs_spot)
                    except Exception as e:
                        if (now - last_err_log_at) >= 5.0:
                            last_err_log_at = now
                            print(f"[Stream] RS555 ({rs_inst}) tick error: {e}")
            
            # Build current price map for position updates (active chain + extra OTM position/hedge ticks)
            price_map = dict(option_chain_engine.extra_symbol_ltps)
            for inst in ["NIFTY", "SENSEX"]:
                chain = option_chain_engine.chain_cache.get(inst, {})
                for row in chain.values():
                    price_map[row.ce_symbol] = row.ce_ltp
                    price_map[row.pe_symbol] = row.pe_ltp

            # Update paper positions
            execution_engine.update_live_position_prices(price_map)

            # 5-minute periodic auto-save of live market data snapshot to disk
            last_market_save = getattr(background_tick_stream, "last_market_save", None)
            if last_market_save is None:
                background_tick_stream.last_market_save = now
            elif (now - last_market_save) >= 300.0:  # 5 minutes
                background_tick_stream.last_market_save = now
                try:
                    asyncio.create_task(asyncio.to_thread(option_chain_engine.save_market_state))
                except Exception as e:
                    print(f"[Main] 5-min market save error: {e}")

            # Compute positions ONCE per cycle and reuse for MTM summaries
            live_pos_objs = execution_engine.get_positions(is_paper=False)
            paper_pos_objs = execution_engine.get_positions(is_paper=True)
            mtm_live = execution_engine.get_mtm_summary(is_paper=False, positions_cache=live_pos_objs)
            mtm_paper = execution_engine.get_mtm_summary(is_paper=True, positions_cache=paper_pos_objs)

            # Continuously record intraday MTM line chart points to memory and flush asynchronously to disk
            mtm_snapshot = mtm_recorder.record_snapshot(mtm_live, mtm_paper, flush=False)
            if (now - mtm_recorder.last_disk_flush_ts) >= mtm_recorder.disk_flush_interval_sec:
                if mtm_flush_task is None or mtm_flush_task.done():
                    mtm_flush_task = asyncio.create_task(asyncio.to_thread(mtm_recorder.flush_to_disk))

            if option_chain_engine._checkpoints_dirty and (now - option_chain_engine._last_checkpoints_save_ts) >= 60.0:
                if checkpoints_flush_task is None or checkpoints_flush_task.done():
                    checkpoints_flush_task = asyncio.create_task(asyncio.to_thread(option_chain_engine.flush_straddle_checkpoints_if_dirty))

            booked_positions_live = execution_engine.get_booked_positions(is_paper=False)
            booked_positions_paper = execution_engine.get_booked_positions(is_paper=True)

            # Persist last known LIVE XTS positions snapshot (fast signature check avoids per-frame json.dumps)
            try:
                execution_engine.sync_live_positions_snapshot(live_pos_objs, booked_positions_live)
            except Exception as snap_err:
                print(f"[LIVE SNAPSHOT] Sync error: {snap_err}")

            # Post-market scheduled adjusted closing price sync (Mon-Fri: 15:55, 16:05, 16:15, 16:30, 17:00 IST)
            if not market_open:
                from datetime import datetime as _dt, timezone as _tz, timedelta as _td
                _ist_now = _dt.now(_tz(_td(hours=5, minutes=30)))
                if _ist_now.weekday() < 5:
                    _today_key = _ist_now.strftime("%Y-%m-%d")
                    _cur_hm = (_ist_now.hour, _ist_now.minute)
                    for _ch, _cm in CLOSING_SYNC_CHECKPOINTS:
                        _ck_key = f"{_today_key}_{_ch:02d}:{_cm:02d}"
                        # Fire once within a 3-minute window of each checkpoint
                        _diff_min = (_cur_hm[0] * 60 + _cur_hm[1]) - (_ch * 60 + _cm)
                        if 0 <= _diff_min <= 2 and _ck_key not in _closing_sync_completed_keys:
                            _closing_sync_completed_keys.add(_ck_key)
                            if fyers_client_wrapper.is_connected or xts_client.is_connected:
                                asyncio.create_task(
                                    sync_closing_prices(reason=f"SCHEDULED {_ch:02d}:{_cm:02d}", label="ADJUSTED CLOSE")
                                )

            # Global Total MTM Target & Stop-Loss Auto-Book Watchdog (isolated per Live vs Paper mode)
            # Single authoritative executor: strictly gated to market_open so post-market adjusted prices NEVER fire orders!
            if market_open:
                live_cfg = execution_engine.get_global_mtm_target_sl(is_paper=False)
                live_tgt = live_cfg["target_mtm"]
                live_sl = live_cfg["sl_mtm"]
                live_tgt_pct = live_cfg["target_pct"]
                live_sl_pct = live_cfg["sl_pct"]

                if len(live_pos_objs) > 0 and (live_tgt is not None or live_sl is not None):
                    live_pnl = mtm_live.get("total_pnl", 0.0)
                    if live_tgt is not None and live_pnl >= live_tgt:
                        execution_engine.set_global_mtm_target_sl(None, live_sl, live_tgt_pct, live_sl_pct, is_paper=False)
                        print(f"🎯 [AUTO BOOK LIVE] Target MTM Hit! PnL: ₹{live_pnl:,.2f} >= Target: ₹{live_tgt:,.2f}. Squaring off {live_tgt_pct}% of live positions!")
                        asyncio.create_task(_auto_book_global_mtm(False, live_tgt_pct, "TARGET", live_pnl, live_tgt))
                        asyncio.create_task(telegram_notifier.send_message(
                            f"🎯 <b>TARGET MTM REACHED!</b>\n"
                            f"Total Net MTM reached <b>+₹{live_pnl:,.2f}</b> (Target: +₹{live_tgt:,.2f}).\n"
                            f"⚡ <b>Auto booking {live_tgt_pct}% of portfolio</b> - legs squared off immediately!"
                        ))
                    elif live_sl is not None and live_pnl <= live_sl:
                        execution_engine.set_global_mtm_target_sl(live_tgt, None, live_tgt_pct, live_sl_pct, is_paper=False)
                        print(f"🛑 [AUTO BOOK LIVE] Stop Loss MTM Hit! PnL: ₹{live_pnl:,.2f} <= SL: ₹{live_sl:,.2f}. Squaring off {live_sl_pct}% of live positions!")
                        asyncio.create_task(_auto_book_global_mtm(False, live_sl_pct, "SL", live_pnl, live_sl))
                        asyncio.create_task(telegram_notifier.send_message(
                            f"🛑 <b>STOP LOSS MTM REACHED!</b>\n"
                            f"Total Net MTM dropped to <b>₹{live_pnl:,.2f}</b> (SL: ₹{live_sl:,.2f}).\n"
                            f"⚡ <b>Auto booking {live_sl_pct}% of portfolio</b> - legs squared off immediately to cap risk!"
                        ))

                paper_cfg = execution_engine.get_global_mtm_target_sl(is_paper=True)
                paper_tgt = paper_cfg["target_mtm"]
                paper_sl = paper_cfg["sl_mtm"]
                paper_tgt_pct = paper_cfg["target_pct"]
                paper_sl_pct = paper_cfg["sl_pct"]

                if len(paper_pos_objs) > 0 and (paper_tgt is not None or paper_sl is not None):
                    paper_pnl = mtm_paper.get("total_pnl", 0.0)
                    if paper_tgt is not None and paper_pnl >= paper_tgt:
                        execution_engine.set_global_mtm_target_sl(None, paper_sl, paper_tgt_pct, paper_sl_pct, is_paper=True)
                        print(f"🎯 [AUTO BOOK PAPER] Target MTM Hit! PnL: ₹{paper_pnl:,.2f} >= Target: ₹{paper_tgt:,.2f}. Squaring off {paper_tgt_pct}% of paper positions!")
                        asyncio.create_task(_auto_book_global_mtm(True, paper_tgt_pct, "TARGET", paper_pnl, paper_tgt))
                        asyncio.create_task(telegram_notifier.send_message(
                            f"🎯 <b>[PAPER] TARGET MTM REACHED!</b>\n"
                            f"Total Net MTM reached <b>+₹{paper_pnl:,.2f}</b> (Target: +₹{paper_tgt:,.2f}).\n"
                            f"⚡ Auto squared off {paper_tgt_pct}% of paper positions!"
                        ))
                    elif paper_sl is not None and paper_pnl <= paper_sl:
                        execution_engine.set_global_mtm_target_sl(paper_tgt, None, paper_tgt_pct, paper_sl_pct, is_paper=True)
                        print(f"🛑 [AUTO BOOK PAPER] Stop Loss MTM Hit! PnL: ₹{paper_pnl:,.2f} <= SL: ₹{paper_sl:,.2f}. Squaring off {paper_sl_pct}% of paper positions!")
                        asyncio.create_task(_auto_book_global_mtm(True, paper_sl_pct, "SL", paper_pnl, paper_sl))
                        asyncio.create_task(telegram_notifier.send_message(
                            f"🛑 <b>[PAPER] STOP LOSS MTM REACHED!</b>\n"
                            f"Total Net MTM dropped to <b>₹{paper_pnl:,.2f}</b> (SL: ₹{paper_sl:,.2f}).\n"
                            f"⚡ Auto squared off {paper_sl_pct}% of paper positions!"
                        ))

                # Global Lowest-ATM Straddle Price Auto-Book Watchdog (isolated per Live vs Paper mode)
                atm_overview_cache: Dict[str, Any] = {}
                for _is_paper_atm, _pos_objs_atm in ((False, live_pos_objs), (True, paper_pos_objs)):
                    atm_rule = execution_engine.get_global_atm_price_rule(is_paper=_is_paper_atm)
                    if not atm_rule.get("enabled") or atm_rule.get("trigger_price") is None:
                        continue
                    r_inst = atm_rule["instrument"]
                    r_dir = atm_rule["direction"]
                    r_trigger = float(atm_rule["trigger_price"])
                    r_pct = int(atm_rule["pct"])
                    r_scope = atm_rule["scope"]
                    scoped_positions = (
                        [p for p in _pos_objs_atm if str(p.instrument or "").upper() == r_inst]
                        if r_scope == "INDEX"
                        else _pos_objs_atm
                    )
                    if not scoped_positions:
                        continue
                    if not _is_paper_atm:
                        if not fyers_client_wrapper.is_connected or feed_health.get("is_stalled", False):
                            continue
                    if r_inst not in atm_overview_cache:
                        atm_overview_cache[r_inst] = option_chain_engine.get_market_overview(r_inst)
                    _ov = atm_overview_cache[r_inst]
                    _cur_atm_price = _ov.lowest_atm_straddle_ltp
                    _cur_atm_strike = int(_ov.lowest_atm_strike or _ov.atm_strike or 0)
                    if _cur_atm_price is None or float(_cur_atm_price) <= 0:
                        continue
                    _cur_atm_price = float(_cur_atm_price)
                    _hit = (_cur_atm_price <= r_trigger) if r_dir == "BELOW" else (_cur_atm_price >= r_trigger)
                    if _hit:
                        execution_engine.clear_global_atm_price_rule(is_paper=_is_paper_atm)
                        _op_txt = "≤" if r_dir == "BELOW" else "≥"
                        _mode_lbl = "PAPER" if _is_paper_atm else "LIVE"
                        _scope_txt = f"{r_inst} positions only" if r_scope == "INDEX" else "ALL open positions"
                        print(
                            f"🎯 [AUTO BOOK {_mode_lbl} ATM] {r_inst} Lowest ATM {_cur_atm_strike} "
                            f"₹{_cur_atm_price:.2f} {_op_txt} ₹{r_trigger:.2f}. "
                            f"Squaring off {r_pct}% of {_scope_txt}!"
                        )
                        asyncio.create_task(
                            _auto_book_global_atm_price(
                                is_paper=_is_paper_atm,
                                pct=r_pct,
                                instrument=r_inst,
                                direction=r_dir,
                                trigger_price=r_trigger,
                                current_atm_price=_cur_atm_price,
                                atm_strike=_cur_atm_strike,
                                scope=r_scope,
                            )
                        )
                        asyncio.create_task(
                            telegram_notifier.send_message(
                                f"🎯 <b>{'[PAPER] ' if _is_paper_atm else ''}ATM PRICE TARGET REACHED!</b>\n"
                                f"<b>{r_inst}</b> Lowest ATM ({_cur_atm_strike}) hit <b>₹{_cur_atm_price:,.2f}</b> "
                                f"({_op_txt} ₹{r_trigger:,.2f}).\n"
                                f"⚡ <b>Auto booking {r_pct}% of {_scope_txt}</b> — shorts exited first!"
                            )
                        )

            cur_seq = option_chain_engine.get_tick_seq()
            cur_event_seq = execution_engine._ui_order_event_seq
            has_new_order_event = cur_event_seq != last_ui_event_seq
            should_push_ui = (
                ws_queues
                and (
                    has_new_order_event
                    or (
                        (now - last_ui_push_at) >= 0.10
                        and (cur_seq != last_ui_tick_seq or (now - last_ui_push_at) >= 1.5)
                    )
                )
            )
            if should_push_ui:
                last_ui_push_at = now
                last_ui_tick_seq = cur_seq
                last_ui_event_seq = cur_event_seq
                positions_live = [p.dict() for p in live_pos_objs]
                positions_paper = [p.dict() for p in paper_pos_objs]
                nifty_overview = option_chain_engine.get_market_overview("NIFTY").dict()
                sensex_overview = option_chain_engine.get_market_overview("SENSEX").dict()
                
                # Stream active strike range (default ATM +- 10, matching fast smooth cadence)
                # Always include strikes that have open live positions or active straddle/strangle rules
                stream_range = max(10, option_chain_engine.active_strike_range)
                extra_nifty = {int(r["strike"]) for r in execution_engine.live_straddle_rules if r.get("instrument") == "NIFTY" and r.get("strike")}
                extra_sensex = {int(r["strike"]) for r in execution_engine.live_straddle_rules if r.get("instrument") == "SENSEX" and r.get("strike")}
                for r in execution_engine.live_strangle_rules:
                    target_set = extra_nifty if r.get("instrument") == "NIFTY" else extra_sensex if r.get("instrument") == "SENSEX" else None
                    if target_set is not None:
                        if r.get("ce_strike"):
                            target_set.add(int(r["ce_strike"]))
                        if r.get("pe_strike"):
                            target_set.add(int(r["pe_strike"]))
                for p in (positions_live + positions_paper):
                    if p.get("strike"):
                        if p.get("instrument") == "NIFTY":
                            extra_nifty.add(int(p["strike"]))
                        elif p.get("instrument") == "SENSEX":
                            extra_sensex.add(int(p["strike"]))
                nifty_strikes = [s.dict() for s in option_chain_engine.get_strikes("NIFTY", strike_range=stream_range, include_strikes=extra_nifty)]
                sensex_strikes = [s.dict() for s in option_chain_engine.get_strikes("SENSEX", strike_range=stream_range, include_strikes=extra_sensex)]

                include_strategy_full = (now - last_strategy_payload_at) >= 2.0
                if include_strategy_full:
                    last_strategy_payload_at = now
                include_slow_full = (now - last_slow_payload_at) >= 3.0
                if include_slow_full:
                    last_slow_payload_at = now
                rf_active = bool(rangeflow_engine.is_active or rangeflow_engine.active_trade or rangeflow_engine.is_simulation)
                vwap_active = bool(sensex_vwap_engine.is_active or any(sensex_vwap_engine.positions.values()) or sensex_vwap_engine.is_simulation)
                dn_nifty_active = bool(nifty_delta_neutral_engine.is_active or nifty_delta_neutral_engine.has_open_legs())
                dn_sensex_active = bool(sensex_delta_neutral_engine.is_active or sensex_delta_neutral_engine.has_open_legs())
                rs555_active = bool(rs555_engine.is_active or rs555_engine.active_straddles or rs555_engine.pending_action)

                payload_dict = {
                    "type": "TICK_UPDATE",
                    "nifty": nifty_overview,
                    "sensex": sensex_overview,
                    "nifty_strikes": nifty_strikes,
                    "sensex_strikes": sensex_strikes,
                    "positions_live": positions_live,
                    "positions_paper": positions_paper,
                    "mtm_live": mtm_live,
                    "mtm_paper": mtm_paper,
                    "mtm_snapshot": mtm_snapshot,
                    "margin": xts_client.cached_balance,
                    "global_target_mtm": execution_engine.global_target_mtm,
                    "global_sl_mtm": execution_engine.global_sl_mtm,
                    "global_target_pct": execution_engine.global_target_pct,
                    "global_sl_pct": execution_engine.global_sl_pct,
                    "global_mtm_live": execution_engine.get_global_mtm_target_sl(is_paper=False),
                    "global_mtm_paper": execution_engine.get_global_mtm_target_sl(is_paper=True),
                    "global_atm_price_live": execution_engine.get_global_atm_price_rule(is_paper=False),
                    "global_atm_price_paper": execution_engine.get_global_atm_price_rule(is_paper=True),
                    "straddle_rules_live": execution_engine.get_live_straddle_rules(),
                    "strangle_rules_live": execution_engine.get_live_strangle_rules(),
                    "order_events": execution_engine.get_ui_order_events(limit=20),
                    "feed_health": {
                        "status": feed_health.get("status"),
                        "feed_mode": feed_health.get("feed_mode"),
                        "is_connected": feed_health.get("is_connected"),
                        "is_quiet": feed_health.get("is_quiet"),
                        "is_stalled": feed_health.get("is_stalled"),
                        "total_ticks_received": feed_health.get("total_ticks_received"),
                        "last_tick_iso": feed_health.get("last_tick_iso"),
                        "last_tick_epoch": feed_health.get("last_tick_epoch"),
                        "last_rest_sync_epoch": feed_health.get("last_rest_sync_epoch"),
                        "seconds_since_last_tick": feed_health.get("seconds_since_last_tick"),
                        "last_rest_sync_seconds_ago": feed_health.get("last_rest_sync_seconds_ago"),
                        "seconds_since_last_update": feed_health.get("seconds_since_last_update"),
                        "current_tps": feed_health.get("current_tps"),
                        "fyers_connected": fyers_client_wrapper.is_connected,
                        "xts_connected": xts_client.is_connected,
                    }
                }
                # Only include bulky booked positions & saved snapshot when changed or on 3s slow refresh
                cur_booked_live_sig = (len(booked_positions_live), tuple((b.get("id"), b.get("booked_qty"), b.get("realized_pnl"), b.get("status")) for b in booked_positions_live))
                if include_slow_full or has_new_order_event or cur_booked_live_sig != last_booked_live_sig:
                    last_booked_live_sig = cur_booked_live_sig
                    payload_dict["booked_positions_live"] = booked_positions_live
                cur_booked_paper_sig = (len(booked_positions_paper), tuple((b.get("id"), b.get("booked_qty"), b.get("realized_pnl"), b.get("status")) for b in booked_positions_paper))
                if include_slow_full or has_new_order_event or cur_booked_paper_sig != last_booked_paper_sig:
                    last_booked_paper_sig = cur_booked_paper_sig
                    payload_dict["booked_positions_paper"] = booked_positions_paper
                live_snapshot = execution_engine.get_live_snapshot_payload()
                cur_snap_sig = (live_snapshot.get("available"), live_snapshot.get("saved_at"), live_snapshot.get("fetch_status"), live_snapshot.get("xts_connected"))
                if include_slow_full or has_new_order_event or cur_snap_sig != last_snapshot_sig:
                    last_snapshot_sig = cur_snap_sig
                    payload_dict["live_positions_snapshot"] = {
                        "available": live_snapshot.get("available", False),
                        "positions": live_snapshot.get("positions", []),
                        "booked_positions": live_snapshot.get("booked_positions", []),
                        "saved_at": live_snapshot.get("saved_at", 0.0),
                        "saved_at_text": live_snapshot.get("saved_at_text", ""),
                        "fetch_status": live_snapshot.get("fetch_status", "UNKNOWN"),
                        "fetch_error": live_snapshot.get("fetch_error", ""),
                        "xts_connected": live_snapshot.get("xts_connected", False),
                    }
                if include_strategy_full or rf_active:
                    payload_dict["rangeflow"] = rangeflow_engine.get_status()
                if include_strategy_full or vwap_active:
                    payload_dict["sensex_vwap"] = sensex_vwap_engine.get_status()
                # Always stream NIFTY Martingale rates live so strike picker & LTP cards update tick-by-tick even in Standby
                payload_dict["nifty_martingale"] = nifty_martingale_engine.get_status()
                if include_strategy_full or dn_nifty_active:
                    payload_dict["delta_neutral_nifty"] = nifty_delta_neutral_engine.get_status()
                if include_strategy_full or dn_sensex_active:
                    payload_dict["delta_neutral_sensex"] = sensex_delta_neutral_engine.get_status()
                if include_strategy_full or rs555_active:
                    payload_dict["rs555"] = rs555_engine.get_status()
                cur_alerts_cnt = len(coach_watchdog._recent_alerts)
                include_bias_alerts = include_slow_full or (cur_alerts_cnt != last_bias_alerts_count)
                if include_bias_alerts:
                    last_bias_alerts_count = cur_alerts_cnt
                payload_dict["market_bias"] = {
                    **market_bias_engine.get_ws_status(),
                    "coach": coach_watchdog.get_status_payload(include_alerts=include_bias_alerts),
                }

                payload = json.dumps(payload_dict)
                _latest_ws_payload = payload

                # Non-blocking per-client fan-out: slow/stalled clients drop stale frames and never block the stream
                for q in list(ws_queues.values()):
                    if q.full():
                        try:
                            q.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                    try:
                        q.put_nowait(payload)
                    except asyncio.QueueFull:
                        pass
        except Exception as e:
            err_now = time.time()
            if (err_now - last_err_log_at) >= 5.0:
                last_err_log_at = err_now
                print(f"[Stream] background_tick_stream error: {e}")

        # Coalesce rapid tick bursts (~8-10 Hz smooth cadence) while waking immediately on quiet ticks, 1.5s heartbeat, or exact Delta Neutral entry/EOD boundary
        elapsed = time.time() - loop_started_at
        if elapsed < 0.045:
            await asyncio.sleep(0.045 - elapsed)
        wait_timeout = 1.5
        dn_waits = [eng.seconds_until_next_boundary() for eng in delta_neutral_engines.values()]
        dn_waits = [w for w in dn_waits if w is not None]
        if dn_waits:
            secs_to_dn = min(dn_waits)
            if secs_to_dn < wait_timeout:
                wait_timeout = max(0.01, secs_to_dn)
        try:
            await asyncio.wait_for(tick_event.wait(), timeout=wait_timeout)
        except asyncio.TimeoutError:
            pass
        tick_event.clear()

# -------------------------------------------------------------
# Live Feed Health & Telemetry Diagnostics Endpoints
# -------------------------------------------------------------
@app.get("/api/diagnostics/feed-status")
async def get_feed_status():
    """Returns complete real-time telemetry and health report of the live feed."""
    return feed_monitor.get_health_report(market_open=option_chain_engine.is_market_open())

@app.get("/api/diagnostics/overview")
async def get_diagnostics_overview():
    """Returns 1-shot pre-market & live-feed diagnostic snapshot for the UI Diagnostics Dashboard."""
    import base64
    import time as _time
    from datetime import datetime, timezone, timedelta

    market_open = option_chain_engine.is_market_open()
    feed_report = feed_monitor.get_health_report(market_open=market_open)

    token_info = {
        "has_token": False,
        "is_valid": False,
        "expires_at": "Not found",
        "ttl_hours": 0.0,
    }
    token_str = auth_manager.access_token or auth_manager.load_cached_token() or ""
    if not token_str:
        token_file = BASE_DIR / ".fyers_token.json"
        if token_file.exists():
            try:
                with open(token_file, "r", encoding="utf-8") as f:
                    token_str = json.load(f).get("access_token", "")
            except Exception:
                token_str = ""
    if token_str:
        token_info["has_token"] = True
        if token_str.count(".") == 2:
            try:
                payload_b64 = token_str.split(".")[1]
                payload = json.loads(base64.urlsafe_b64decode(payload_b64 + "===").decode("utf-8"))
                exp = float(payload.get("exp", 0) or 0)
                now_ts = _time.time()
                ist_tz = timezone(timedelta(hours=5, minutes=30))
                exp_str = datetime.fromtimestamp(exp, ist_tz).strftime("%d-%b %H:%M IST") if exp > 0 else "Unknown"
                token_info["expires_at"] = exp_str
                if exp > now_ts:
                    token_info["is_valid"] = True
                    token_info["ttl_hours"] = round((exp - now_ts) / 3600.0, 1)
            except Exception:
                token_info["is_valid"] = bool(fyers_client_wrapper.is_connected)
                token_info["expires_at"] = "Active session"
        else:
            token_info["is_valid"] = bool(fyers_client_wrapper.is_connected)
            token_info["expires_at"] = "Active session"

    events = list(reversed(feed_monitor.get_flight_recorder_events(limit=30)))

    return {
        "market_open": market_open,
        "feed": feed_report,
        "token": token_info,
        "brokers": {
            "fyers_connected": fyers_client_wrapper.is_connected,
            "fyers_user": fyers_client_wrapper.user_profile.get("name", ""),
            "fyers_id": fyers_client_wrapper.user_profile.get("fy_id", settings.FYERS_USER_ID or ""),
            "xts_connected": xts_client.is_connected,
            "xts_user_id": xts_client.session_data.get("userID", "SB01"),
            "xts_client_code": settings.XTS_CLIENT_ID,
        },
        "events": events,
    }

@app.get("/api/diagnostics/flight-recorder")
async def get_flight_recorder(limit: int = Query(default=150, ge=1, le=1000)):
    """Returns blackbox rolling event buffer for troubleshooting."""
    return feed_monitor.get_flight_recorder_events(limit=limit)

@app.post("/api/diagnostics/reconnect")
async def force_feed_reconnect():
    """Forces an immediate graceful reconnect and symbol resubscription."""
    fyers_ws_manager.trigger_reconnect()
    return {"success": True, "message": "WebSocket reconnect triggered."}

@app.get("/api/status")
async def get_system_status():
    cached = auth_manager.access_token or auth_manager.load_cached_token()
    return {
        "fyers_connected": fyers_client_wrapper.is_connected,
        "token_available": bool(cached or auth_manager.access_token),
        "xts_connected": xts_client.is_connected,
        "xts_user_id": xts_client.session_data.get("userID", "SB01"),
        "xts_client_code": settings.XTS_CLIENT_ID,
        "user_name": fyers_client_wrapper.user_profile.get("name", "Trader"),
        "user_id": fyers_client_wrapper.user_profile.get("fy_id", settings.FYERS_USER_ID or "FYERS-USER"),
        "has_credentials": True
    }

@app.post("/api/save-credentials")
async def save_credentials(creds: CredentialsPayload):
    """Saves FYERS credentials to .env file for permanent reuse."""
    env_path = BASE_DIR / ".env"
    lines = [
        f"FYERS_APP_ID={creds.app_id}",
        f"FYERS_SECRET_KEY={creds.secret_key}",
        f"FYERS_USER_ID={creds.user_id or ''}",
        f"FYERS_PIN={creds.pin or ''}",
        f"FYERS_TOTP_KEY={creds.totp_key or ''}",
        f"FYERS_REDIRECT_URI={creds.redirect_uri or settings.FYERS_REDIRECT_URI}"
    ]
    with open(env_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    
    # Reload settings
    settings.FYERS_APP_ID = creds.app_id
    settings.FYERS_SECRET_KEY = creds.secret_key
    settings.FYERS_USER_ID = creds.user_id or ""
    settings.FYERS_PIN = creds.pin or ""
    settings.FYERS_TOTP_KEY = creds.totp_key or ""
    settings.FYERS_REDIRECT_URI = creds.redirect_uri or settings.FYERS_REDIRECT_URI

    return {"success": True, "message": "Credentials saved to .env"}

@app.post("/api/connect-fyers")
async def connect_fyers():
    """
    Automates 1-Click FYERS connection using saved TOTP/PIN credentials.
    Generates token, saves it, and connects client.
    """
    success, res = await auth_manager.generate_token_automated()
    if not success:
        return {"success": False, "message": res}

    connected = await asyncio.to_thread(fyers_client_wrapper.initialize, res)
    execution_engine.fyers_client = fyers_client_wrapper.fyers
    if connected:
        asyncio.create_task(_complete_fyers_connection(res))
    
    return {
        "success": connected,
        "message": "Connected to FYERS successfully!" if connected else "Token obtained but profile initialization failed."
    }

@app.get("/api/overview/{instrument}")
async def get_overview(instrument: str):
    overview = option_chain_engine.get_market_overview(instrument.upper())
    return overview

@app.get("/api/strikes/{instrument}")
async def get_strikes(instrument: str, range_count: int = Query(5, alias="range")):
    """Returns strikes filtered around ATM (default UI +-5, baseline fetch +-10, expandable via dropdown)."""
    if option_chain_engine.set_requested_strike_range(range_count) and fyers_client_wrapper.is_connected:
        await asyncio.to_thread(_sync_chain_and_ws)
    strikes = option_chain_engine.get_strikes(instrument.upper(), strike_range=range_count)
    return strikes

@app.get("/api/strikes-all")
async def get_all_strikes(range_count: int = Query(5, alias="range"), expand: bool = Query(True)):
    """Returns strikes for both NIFTY and SENSEX simultaneously, expanding FYERS WS on demand when expand=True."""
    if expand:
        if option_chain_engine.set_requested_strike_range(range_count) and fyers_client_wrapper.is_connected:
            await asyncio.to_thread(_sync_chain_and_ws)
    return {
        "NIFTY": option_chain_engine.get_strikes("NIFTY", strike_range=range_count),
        "SENSEX": option_chain_engine.get_strikes("SENSEX", strike_range=range_count)
    }

@app.post("/api/order")
async def execute_order(req: OrderRequest):
    """Executes single leg order with Market Protection Order (MPO), Auto-Hedge and Auto-Slicing."""
    import time
    t0 = time.perf_counter()
    inst = execution_engine.resolve_instrument(req.instrument, req.strike, req.symbol)
    req.instrument = inst
    if req.use_hedge and req.action.upper() == "SELL" and not req.hedge_symbol:
        step = option_chain_engine.strike_steps.get(inst, 100 if inst == "SENSEX" else 50)
        offset = req.hedge_distance or settings.DEFAULT_HEDGE_OFFSET_STRIKES
        
        parsed_strike, parsed_opt = execution_engine._parse_strike_and_opt(req.symbol)
        opt_type = req.opt_type or (parsed_opt if parsed_opt in ("CE", "PE") else "CE")
        strike = req.strike or parsed_strike or option_chain_engine.get_atm_strike(inst)
            
        hedge_strike = strike + (offset * step) if opt_type == "CE" else strike - (offset * step)
        req.strike = strike
        req.opt_type = opt_type
        
        chain = option_chain_engine.chain_cache.get(inst, {})
        if hedge_strike in chain:
            row = chain[hedge_strike]
            if opt_type == "CE":
                req.hedge_symbol = row.ce_symbol
                req.hedge_ltp = max(0.5, row.ce_ltp)
            else:
                req.hedge_symbol = row.pe_symbol
                req.hedge_ltp = max(0.5, row.pe_ltp)
        else:
            contract = instrument_master.find_contract(inst, hedge_strike, opt_type)
            req.hedge_symbol = contract["tsym"] if contract else f"{inst} {hedge_strike} {opt_type}"
            req.hedge_ltp = execution_engine._resolve_hedge_ltp_fast(inst, hedge_strike, opt_type, None)

    result = await execution_engine.execute_order(req)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    print(f"[API] /api/order {req.action} {req.symbol} ({req.qty} qty) completed in {elapsed_ms:.1f}ms (success={result.get('success')})")
    asyncio.create_task(asyncio.to_thread(fyers_ws_manager.sync_new_symbols))
    return result

def _resolve_pair_hedge_legs(req, inst: str, ce_strike: int, pe_strike: int) -> None:
    """Populates missing OTM hedge symbols and LTPs on a Straddle/Strangle order request."""
    if not (req.use_hedge and req.action.upper() == "SELL"):
        return
    offset = req.hedge_distance or settings.DEFAULT_HEDGE_OFFSET_STRIKES
    ce_hedge_strike, _ = option_chain_engine.get_hedge_strike(inst, ce_strike, req.action, offset_strikes=offset)
    _, pe_hedge_strike = option_chain_engine.get_hedge_strike(inst, pe_strike, req.action, offset_strikes=offset)
    chain = option_chain_engine.chain_cache.get(inst, {})

    if not req.hedge_ce_symbol:
        if ce_hedge_strike in chain:
            req.hedge_ce_symbol = chain[ce_hedge_strike].ce_symbol
            req.hedge_ce_ltp = max(0.5, chain[ce_hedge_strike].ce_ltp)
        else:
            contract_ce = instrument_master.find_contract(req.instrument, ce_hedge_strike, "CE")
            req.hedge_ce_symbol = contract_ce["tsym"] if contract_ce else f"{req.instrument} {ce_hedge_strike} CE"
            req.hedge_ce_ltp = execution_engine._resolve_hedge_ltp_fast(inst, ce_hedge_strike, "CE", None)

    if not req.hedge_pe_symbol:
        if pe_hedge_strike in chain:
            req.hedge_pe_symbol = chain[pe_hedge_strike].pe_symbol
            req.hedge_pe_ltp = max(0.5, chain[pe_hedge_strike].pe_ltp)
        else:
            contract_pe = instrument_master.find_contract(req.instrument, pe_hedge_strike, "PE")
            req.hedge_pe_symbol = contract_pe["tsym"] if contract_pe else f"{req.instrument} {pe_hedge_strike} PE"
            req.hedge_pe_ltp = execution_engine._resolve_hedge_ltp_fast(inst, pe_hedge_strike, "PE", None)

@app.post("/api/straddle-order")
async def execute_straddle_order(req: StraddleOrderRequest):
    """
    1-Click Straddle Order:
    - If HEDGE active: fires BUY hedge orders FIRST, then dispatches CE and PE SELL legs immediately in microseconds.
    - Auto-slices only above instrument freeze threshold (NIFTY > 1625, SENSEX > 1000).
    """
    import time
    t0 = time.perf_counter()
    inst = execution_engine.resolve_instrument(req.instrument, req.strike, req.ce_symbol or req.pe_symbol)
    req.instrument = inst
    _resolve_pair_hedge_legs(req, inst, req.strike, req.strike)

    result = await execution_engine.execute_straddle_order(req)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    print(f"[API] /api/straddle-order {req.action} {req.instrument} {req.strike} completed in {elapsed_ms:.1f}ms (success={result.get('success')})")
    asyncio.create_task(asyncio.to_thread(fyers_ws_manager.sync_new_symbols))
    return result

@app.post("/api/strangle-order")
async def execute_strangle_order(req: StrangleOrderRequest):
    """
    1-Click Strangle Order (distinct PE & CE strikes):
    - If HEDGE active: fires BUY OTM hedge legs relative to each short leg FIRST, then dispatches CE and PE legs concurrently.
    """
    import time
    t0 = time.perf_counter()
    inst = execution_engine.resolve_instrument(req.instrument, req.ce_strike or req.pe_strike, req.ce_symbol or req.pe_symbol)
    req.instrument = inst
    _resolve_pair_hedge_legs(req, inst, req.ce_strike, req.pe_strike)

    result = await execution_engine.execute_strangle_order(req)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    print(f"[API] /api/strangle-order {req.action} {req.instrument} {req.pe_strike}P+{req.ce_strike}C completed in {elapsed_ms:.1f}ms (success={result.get('success')})")
    asyncio.create_task(asyncio.to_thread(fyers_ws_manager.sync_new_symbols))
    return result

@app.get("/api/positions")
async def get_positions(is_paper: bool = False):
    if not is_paper:
        if xts_client.is_connected:
            await xts_client.get_positions(force=False)
    positions = execution_engine.get_positions(is_paper=is_paper)
    return positions

@app.get("/api/live-positions-snapshot")
async def get_live_positions_snapshot():
    """Returns last known live XTS positions snapshot (used when broker server is off)."""
    return execution_engine.get_live_snapshot_payload()

@app.get("/api/booked-positions")
async def get_booked_positions(is_paper: bool = False):
    if not is_paper and xts_client.is_connected:
        await xts_client.get_positions(force=False)
    return execution_engine.get_booked_positions(is_paper=is_paper)

@app.get("/api/order-book")
async def get_order_book(is_paper: bool = False, force: bool = False, scope: str = "today"):
    """Returns normalized Order Book for Paper or Live (XTS) mode."""
    return await execution_engine.get_order_book(is_paper=is_paper, force=force, scope=scope)

@app.get("/api/trade-book")
async def get_trade_book(is_paper: bool = False, force: bool = False, scope: str = "today"):
    """Returns normalized Trade Book (executed fills) for Paper or Live (XTS) mode."""
    return await execution_engine.get_trade_book(is_paper=is_paper, force=force, scope=scope)

@app.post("/api/orders/cancel")
async def cancel_order(payload: Dict[str, Any]):
    """Cancels a single open live order on XTS by AppOrderID."""
    raw_id = payload.get("order_id") if isinstance(payload, dict) else None
    try:
        order_id = int(raw_id)
    except (TypeError, ValueError):
        return {"success": False, "message": "Invalid order_id"}
    return await execution_engine.cancel_live_order(order_id)

@app.post("/api/orders/cancel-all")
async def cancel_all_orders():
    """Cancels all open/pending live orders on XTS concurrently."""
    return await execution_engine.cancel_all_open_orders()

@app.get("/api/mtm")
async def get_mtm(is_paper: bool = False):
    if not is_paper:
        if xts_client.is_connected:
            await xts_client.get_balance(force=False)
    return execution_engine.get_mtm_summary(is_paper=is_paper)

@app.get("/api/mtm-history")
async def get_mtm_history(is_paper: bool = False, limit: Optional[int] = Query(default=None, ge=10, le=20000)):
    """Returns persistent intraday MTM line chart history with statistics."""
    return mtm_recorder.get_history(is_paper=is_paper, limit=limit)

@app.post("/api/mtm-history/clear")
async def clear_mtm_history(is_paper: Optional[bool] = None):
    """Resets intraday MTM history points."""
    return mtm_recorder.clear_history(is_paper=is_paper)

@app.post("/api/sync-closing-prices")
async def manual_sync_closing_prices():
    """Manually fetches adjusted NSE/BSE closing prices from FYERS + XTS and overwrites daily EOD snapshot & final MTM point."""
    return await sync_closing_prices(reason="MANUAL", label="ADJUSTED CLOSE")

@app.get("/api/closing-sync-status")
async def get_closing_sync_status():
    """Returns last post-market adjusted closing sync metadata and schedule."""
    return {
        "checkpoints": [f"{h:02d}:{m:02d}" for h, m in CLOSING_SYNC_CHECKPOINTS],
        "last_sync": _last_closing_sync_info,
    }

@app.get("/api/margin")
async def get_margin():
    """Fetches real-time RMS Margins directly from XTS broker."""
    if xts_client.is_connected:
        return await xts_client.get_balance(force=False)
    return xts_client.cached_balance

@app.post("/api/square-off-all")
async def square_off_all(is_paper: bool = True, pct: int = Query(100, description="Percentage of position to close (25, 50, 75, 100)")):
    """Panic / Kill Switch or partial booking: market closes positions immediately."""
    result = await execution_engine.square_off_all(is_paper=is_paper, pct=pct)
    return result

@app.post("/api/square-off-selected")
async def square_off_selected(req: SquareOffSelectedRequest):
    """Books selected open positions from the Net Positions table (by pct or per-position lots)."""
    result = await execution_engine.square_off_selected(req)
    return result

@app.post("/api/square-off-strategy")
async def square_off_strategy(strategy: str = Query(..., description="Strategy name e.g. RANGEFLOW, STRADDLE, MANUAL"), is_paper: bool = True):
    """Squares off only positions matching the specified strategy tag."""
    result = await execution_engine.square_off_strategy(strategy=strategy, is_paper=is_paper)
    return result

@app.post("/api/roll-position")
async def roll_position(req: RollPositionRequest):
    """Rolls/shifts position closer to ATM or farther OTM (instant BUY-first, then SELL)."""
    import time
    t0 = time.perf_counter()
    try:
        result = await execution_engine.roll_position(req)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        print(f"[API] /api/roll-position {req.symbol} -> {req.target_symbol} ({req.lots}L) completed in {elapsed_ms:.1f}ms (success={result.get('success')})")
        asyncio.create_task(asyncio.to_thread(fyers_ws_manager.sync_new_symbols))
        return result
    except Exception as e:
        print(f"[API] roll_position error: {e}")
        return {"success": False, "message": str(e)}

@app.post("/api/set-target-sl")
async def set_target_sl(req: TargetSLRequest):
    """Sets target and stop loss price for a position."""
    try:
        result = execution_engine.set_target_sl(req)
        return result
    except Exception as e:
        print(f"[API] set_target_sl error: {e}")
        return {"success": False, "message": str(e)}

@app.post("/api/paper-margin")
async def set_paper_margin(req: PaperMarginRequest):
    """Updates virtual paper margin / capital."""
    result = execution_engine.set_paper_margin(req.margin)
    return result

@app.post("/api/set-global-mtm-target-sl")
async def set_global_mtm_target_sl(req: GlobalMtmTargetSLRequest):
    """Sets global Total Net MTM Target and Stop Loss with percentage allocation for auto booking."""
    result = execution_engine.set_global_mtm_target_sl(
        target_mtm=req.target_mtm,
        sl_mtm=req.sl_mtm,
        target_pct=req.target_pct,
        sl_pct=req.sl_pct,
        is_paper=req.is_paper,
    )
    return result

@app.get("/api/get-global-mtm-target-sl")
async def get_global_mtm_target_sl(is_paper: bool = False):
    """Gets current global Total Net MTM Target and Stop Loss."""
    return execution_engine.get_global_mtm_target_sl(is_paper=is_paper)

@app.post("/api/set-global-atm-price-rule")
async def set_global_atm_price_rule(req: GlobalAtmPriceRuleRequest):
    """Sets or clears the one-shot Lowest-ATM Straddle Price auto-book rule."""
    return execution_engine.set_global_atm_price_rule(
        enabled=req.enabled,
        instrument=req.instrument,
        direction=req.direction,
        trigger_price=req.trigger_price,
        pct=req.pct,
        scope=req.scope,
        is_paper=req.is_paper,
    )

@app.get("/api/get-global-atm-price-rule")
async def get_global_atm_price_rule(is_paper: bool = False):
    """Gets current one-shot Lowest-ATM Straddle Price auto-book rule."""
    return execution_engine.get_global_atm_price_rule(is_paper=is_paper)

@app.get("/api/straddle-rules")
async def get_straddle_rules():
    """Returns active live combined straddle Target & SL rules."""
    return {"success": True, "rules": execution_engine.get_live_straddle_rules()}

@app.post("/api/straddle-rules")
async def add_straddle_rule(req: StraddleRuleRequest):
    """Creates a persisted live combined straddle Target or SL rule."""
    try:
        return execution_engine.add_live_straddle_rule(req)
    except Exception as e:
        print(f"[API] add_straddle_rule error: {e}")
        return {"success": False, "message": str(e)}

@app.post("/api/straddle-rules/delete")
async def delete_straddle_rule(req: StraddleRuleDeleteRequest):
    """Deletes a live combined straddle Target or SL rule."""
    return execution_engine.delete_live_straddle_rule(req.rule_id)

@app.delete("/api/straddle-rules/{rule_id}")
async def delete_straddle_rule_by_id(rule_id: str):
    """Deletes a live combined straddle Target or SL rule by ID."""
    return execution_engine.delete_live_straddle_rule(rule_id)

@app.post("/api/straddle-book-now")
async def book_straddle_now(req: StraddleBookNowRequest):
    """Immediately books partial/full lots of a live short straddle via MPO (optionally closing hedges)."""
    try:
        return await execution_engine.book_live_straddle_now(req)
    except Exception as e:
        print(f"[API] book_straddle_now error: {e}")
        return {"success": False, "message": str(e)}

@app.get("/api/strangle-rules")
async def get_strangle_rules():
    """Returns active live combined strangle Target & SL rules."""
    return {"success": True, "rules": execution_engine.get_live_strangle_rules()}

@app.post("/api/strangle-rules")
async def add_strangle_rule(req: StrangleRuleRequest):
    """Creates a persisted live combined strangle Target or SL rule."""
    try:
        return execution_engine.add_live_strangle_rule(req)
    except Exception as e:
        print(f"[API] add_strangle_rule error: {e}")
        return {"success": False, "message": str(e)}

@app.post("/api/strangle-rules/delete")
async def delete_strangle_rule(req: StrangleRuleDeleteRequest):
    """Deletes a live combined strangle Target or SL rule."""
    return execution_engine.delete_live_strangle_rule(req.rule_id)

@app.delete("/api/strangle-rules/{rule_id}")
async def delete_strangle_rule_by_id(rule_id: str):
    """Deletes a live combined strangle Target or SL rule by ID."""
    return execution_engine.delete_live_strangle_rule(rule_id)

@app.post("/api/strangle-book-now")
async def book_strangle_now(req: StrangleBookNowRequest):
    """Immediately books partial/full lots of a live short strangle via MPO (optionally closing hedges)."""
    try:
        return await execution_engine.book_live_strangle_now(req)
    except Exception as e:
        print(f"[API] book_strangle_now error: {e}")
        return {"success": False, "message": str(e)}

@app.post("/api/save-market-data")
async def save_market_data():
    """Manually triggers saving current market state & option chain snapshot to disk."""
    success = await asyncio.to_thread(option_chain_engine.save_market_state)
    return {
        "success": success,
        "last_saved_time": option_chain_engine.last_saved_time,
        "message": f"Market data snapshot saved at {option_chain_engine.last_saved_time}"
    }

# ==========================================
# RANGEFLOW STRATEGY REST ENDPOINTS
# ==========================================
@app.get("/api/rangeflow/status")
async def get_rangeflow_status():
    """Returns current live RangeFlow strategy status and channel metrics."""
    if fyers_client_wrapper.is_connected and len(rangeflow_engine.closed_candles) < 4:
        await asyncio.to_thread(rangeflow_engine.sync_with_fyers, fyers_client_wrapper)
    return rangeflow_engine.get_status()

@app.post("/api/rangeflow/config")
async def update_rangeflow_config(payload: Dict[str, Any]):
    """Updates RangeFlow configuration (is_active, lots, use_hedge, hedge_distance, use_mid_sl, is_simulation)."""
    updated = rangeflow_engine.update_config(payload)
    return {"success": True, "data": updated}

@app.post("/api/rangeflow/simulation-action")
async def trigger_rangeflow_simulation_action(payload: Dict[str, Any]):
    """Triggers an interactive simulation event (bullish_breakout, bearish_breakdown, mid_sl, reset, custom)."""
    action = payload.get("action", "")
    custom_spot = payload.get("spot")
    result = await rangeflow_engine.trigger_simulation_action(action, custom_spot=custom_spot)
    return {"success": True, "data": result}

@app.post("/api/rangeflow/exit")
async def exit_rangeflow_trade():
    """Manually squares off active RangeFlow trade positions."""
    result = await rangeflow_engine.exit_active_position(reason="MANUAL_UI_EXIT")
    return result

@app.post("/api/rangeflow/stop-and-square-off")
async def stop_and_square_off_rangeflow():
    """Squares off all active RangeFlow trade positions AND disables automation completely."""
    result = await rangeflow_engine.square_off_and_stop()
    return result

# ==========================================
# SENSEX 10m VWAP BREAKDOWN STRATEGY ENDPOINTS
# ==========================================
@app.get("/api/sensex-vwap/status")
async def get_sensex_vwap_status():
    """Returns current live status, Synthetic ATM selection, 10m candles and active positions."""
    if fyers_client_wrapper.is_connected and (not sensex_vwap_engine.candles_10m.get("CE") or not sensex_vwap_engine.atm_locked_today):
        await asyncio.to_thread(sensex_vwap_engine.sync_with_fyers, fyers_client_wrapper)
    return sensex_vwap_engine.get_status()

@app.post("/api/sensex-vwap/sync")
async def sync_sensex_vwap():
    """Forces re-sync of SENSEX 09:25 Synthetic ATM and 10m VWAP candles from FYERS."""
    if not fyers_client_wrapper.is_connected:
        return {"success": False, "message": "FYERS is not connected."}
    sensex_vwap_engine.atm_locked_today = False
    sensex_vwap_engine.atm_strike = None
    ok = await asyncio.to_thread(sensex_vwap_engine.sync_with_fyers, fyers_client_wrapper)
    return {"success": ok, "data": sensex_vwap_engine.get_status()}

@app.post("/api/sensex-vwap/config")
async def update_sensex_vwap_config(payload: Dict[str, Any]):
    """Updates SENSEX VWAP configuration (is_active, lots, fixed_sl_pts, fixed_target_pts, smart_target, max_daily_trades, is_simulation, is_paper, use_hedge, hedge_distance)."""
    updated = sensex_vwap_engine.update_config(payload)
    return {"success": True, "data": updated}

@app.post("/api/sensex-vwap/simulation-action")
async def trigger_sensex_vwap_simulation_action(payload: Dict[str, Any]):
    """Triggers interactive simulation actions (select_atm, ce_breakdown, pe_breakdown, hit_sl, reclaim_vwap, hit_target, eod_exit, reset_day)."""
    action = payload.get("action", "")
    params = {k: v for k, v in payload.items() if k != "action"}
    result = await sensex_vwap_engine.trigger_simulation_action(action, **params)
    return {"success": True, "data": result}

@app.post("/api/sensex-vwap/exit")
async def exit_sensex_vwap_trade(payload: Optional[Dict[str, Any]] = None):
    """Manually squares off active SENSEX VWAP trade positions."""
    leg = payload.get("leg") if payload else None
    if leg:
        pos = sensex_vwap_engine.positions.get(leg)
        if pos:
            await sensex_vwap_engine._close_position(leg, pos["current_ltp"], reason="MANUAL_EXIT")
    else:
        for l in ["CE", "PE"]:
            pos = sensex_vwap_engine.positions.get(l)
            if pos:
                await sensex_vwap_engine._close_position(l, pos["current_ltp"], reason="MANUAL_EXIT")
    return {"success": True, "data": sensex_vwap_engine.get_status()}

@app.post("/api/sensex-vwap/stop-and-square-off")
async def stop_and_square_off_sensex_vwap():
    """Squares off all active SENSEX VWAP positions AND pauses automation."""
    sensex_vwap_engine.is_active = False
    for l in ["CE", "PE"]:
        pos = sensex_vwap_engine.positions.get(l)
        if pos:
            await sensex_vwap_engine._close_position(l, pos["current_ltp"], reason="STOP_AND_SQUARE_OFF")
    sensex_vwap_engine.state = "IDLE"
    sensex_vwap_engine.last_status_message = "Strategy stopped and all open positions squared off."
    sensex_vwap_engine._save_persisted_state()
    return {"success": True, "data": sensex_vwap_engine.get_status()}

@app.post("/api/sensex-vwap/reset")
async def reset_sensex_vwap():
    """Resets daily state, counters, and positions without enabling simulation mode."""
    result = sensex_vwap_engine.reset_day()
    if fyers_client_wrapper.is_connected:
        await asyncio.to_thread(sensex_vwap_engine.sync_with_fyers, fyers_client_wrapper)
    return {"success": True, "data": sensex_vwap_engine.get_status(), "result": result}

@app.post("/api/backtest")
async def execute_backtest(payload: Dict[str, Any]):
    """
    Page 4 Specification REST API Payload:
    Executes Pure Baseline Strategy Backtest / Simulation Study.
    Payload:
    {
      "strategy_type": "sensex_vwap",
      "vwap_timeframe": "10m",
      "vwap_window_start": "09:25:00",
      "vwap_window_end": "12:05:00",
      "vwap_exit_time": "15:28:00",
      "vwap_sl_pts": 60.0,
      "vwap_target_pts": 328.0,
      "vwap_smart_target": true,
      "vwap_max_trades": 4,
      "vwap_reentry_filter": true,
      "vwap_half_sizing": false,
      "lot_size_sensex": 20,
      "num_lots": 10,
      "slippage_pts": 1.0,
      "brokerage_per_order": 20.0
    }
    """
    result = sensex_vwap_engine.run_backtest_simulation(payload)
    return result

# =============================================================
# NIFTY MARTINGALE BUY REST ENDPOINTS
# =============================================================

@app.get("/api/nifty-martingale/status")
async def get_nifty_martingale_status():
    """Returns current NIFTY MARTINGALE BUY status, telemetry and leg metrics."""
    return nifty_martingale_engine.get_status()

@app.post("/api/nifty-martingale/config")
async def update_nifty_martingale_config(payload: Dict[str, Any]):
    """Updates NIFTY MARTINGALE BUY configuration (is_paper, custom strikes, active/side flags)."""
    updated = nifty_martingale_engine.update_config(payload)
    if ("ce_custom_strike" in payload or "pe_custom_strike" in payload):
        locked_syms = nifty_martingale_engine.get_locked_fyers_symbols()
        if locked_syms and fyers_client_wrapper.is_connected:
            asyncio.create_task(asyncio.to_thread(option_chain_engine.sync_extra_position_quotes, fyers_client_wrapper, locked_syms))
        if fyers_ws_manager.is_running:
            asyncio.create_task(asyncio.to_thread(fyers_ws_manager.sync_new_symbols))
    return {"success": True, "data": updated}

@app.post("/api/nifty-martingale/mode")
async def set_nifty_martingale_mode(payload: Dict[str, Any]):
    """Switches active side trading mode (CE_ONLY, PE_ONLY, BOTH, START_CE, PAUSE_CE, START_PE, PAUSE_PE)."""
    mode = str(payload.get("mode", "BOTH"))
    updated = await nifty_martingale_engine.set_trade_mode(mode)
    locked_syms = nifty_martingale_engine.get_locked_fyers_symbols()
    if locked_syms and fyers_client_wrapper.is_connected:
        asyncio.create_task(asyncio.to_thread(option_chain_engine.sync_extra_position_quotes, fyers_client_wrapper, locked_syms))
    if fyers_ws_manager.is_running:
        asyncio.create_task(asyncio.to_thread(fyers_ws_manager.sync_new_symbols))
    return {"success": True, "data": updated}

@app.post("/api/nifty-martingale/simulation-action")
async def trigger_nifty_martingale_simulation_action(payload: Dict[str, Any]):
    """Triggers interactive simulation actions for NIFTY MARTINGALE BUY."""
    action = payload.get("action", "")
    params = payload.get("params", {})
    result = await nifty_martingale_engine.trigger_simulation_action(action, **params)
    return {"success": True, "data": result}

@app.post("/api/nifty-martingale/exit-leg")
async def exit_nifty_martingale_leg(payload: Dict[str, Any]):
    """Manually exits a specific leg (CE or PE or BOTH) and cancels its pending limits."""
    side = str(payload.get("side", "BOTH")).upper()
    result = await nifty_martingale_engine.exit_leg(side, reason="MANUAL_EXIT")
    return {"success": True, "data": result}

@app.post("/api/nifty-martingale/stop-and-square-off")
async def stop_and_square_off_nifty_martingale():
    """Stops automation, cancels pending BUY LIMIT orders, and squares off any open CE/PE positions."""
    result = await nifty_martingale_engine.stop_and_square_off()
    return {"success": True, "data": result}

@app.post("/api/nifty-martingale/reset")
async def reset_nifty_martingale():
    """Resets day session state."""
    result = await nifty_martingale_engine.trigger_simulation_action("reset_session")
    return {"success": True, "data": result}

# =============================================================
# DELTA NEUTRAL STRANGLE STRATEGY ENDPOINTS (Pure XTS Live)
# =============================================================

@app.get("/api/delta-neutral/status")
async def get_delta_neutral_status(instrument: Optional[str] = Query(default=None)):
    """Returns current Delta Neutral Strangle status, schedule, active legs, trigger metrics & P&L."""
    eng = get_delta_neutral_engine(instrument)
    return eng.get_status()

@app.post("/api/delta-neutral/config")
async def update_delta_neutral_config(payload: Dict[str, Any], instrument: Optional[str] = Query(default=None)):
    """Updates Delta Neutral Strangle config (lots, position_margin, margin_per_lot, profit_lock_margin_pct, tomorrow_is_holiday, custom_holidays)."""
    inst = payload.get("instrument") or instrument
    eng = get_delta_neutral_engine(inst)
    updated = eng.update_config(payload)
    return {"success": True, "data": updated}

@app.post("/api/delta-neutral/start")
async def start_delta_neutral_automation(payload: Dict[str, Any] = None, instrument: Optional[str] = Query(default=None)):
    """Starts Delta Neutral Strangle automation (waits for 09:16 IST or enters immediately if >= 09:16)."""
    body = payload or {}
    inst = body.get("instrument") or instrument
    eng = get_delta_neutral_engine(inst)
    lots = body.get("lots")
    tomorrow_is_holiday = body.get("tomorrow_is_holiday")
    result = await eng.start_automation(
        lots=lots,
        tomorrow_is_holiday=tomorrow_is_holiday,
        fyers_client_wrapper=fyers_client_wrapper,
    )
    if fyers_ws_manager.is_running:
        asyncio.create_task(asyncio.to_thread(fyers_ws_manager.sync_new_symbols))
    return result

@app.post("/api/delta-neutral/stop")
async def stop_delta_neutral_automation(payload: Dict[str, Any] = None, instrument: Optional[str] = Query(default=None)):
    """Stops Delta Neutral Strangle automation without closing open positions."""
    body = payload or {}
    eng = get_delta_neutral_engine(body.get("instrument") or instrument)
    return eng.stop_automation()

@app.post("/api/delta-neutral/square-off")
async def square_off_delta_neutral(payload: Dict[str, Any] = None, instrument: Optional[str] = Query(default=None)):
    """Immediately squares off all active Delta Neutral Strangle legs (Short legs first, then Fixed Hedges)."""
    body = payload or {}
    eng = get_delta_neutral_engine(body.get("instrument") or instrument)
    return await eng.square_off_all(reason="MANUAL_SQUARE_OFF", disable_automation=True)

@app.post("/api/delta-neutral/book")
async def book_delta_neutral_position(payload: Dict[str, Any] = None, instrument: Optional[str] = Query(default=None)):
    """Partially or fully books active Delta Neutral lots (25%, 50%, 100%, custom %, or custom lots)."""
    body = payload or {}
    eng = get_delta_neutral_engine(body.get("instrument") or instrument)
    mode = body.get("mode", "PCT")
    value = body.get("value", 100)
    return await eng.book_position(mode=mode, value=value)

@app.get("/api/delta-neutral/calendar")
async def get_delta_neutral_calendar(instrument: Optional[str] = Query(default=None)):
    """Returns saved daily P&L calendar entries and lifetime strategy totals for Delta Neutral."""
    eng = get_delta_neutral_engine(instrument)
    return {"success": True, **eng.get_calendar_data()}

@app.post("/api/delta-neutral/calendar/save")
async def save_delta_neutral_calendar(payload: Dict[str, Any] = None, instrument: Optional[str] = Query(default=None)):
    """Saves today's (or specified date's) Delta Neutral P&L & expenses into persistent calendar and syncs CSV."""
    body = payload or {}
    eng = get_delta_neutral_engine(body.get("instrument") or instrument)
    res = eng.save_day_to_calendar(body)
    return {**res, "status": eng.get_status()}

@app.delete("/api/delta-neutral/calendar/{date_str}")
async def delete_delta_neutral_calendar_entry(date_str: str, instrument: Optional[str] = Query(default=None)):
    """Deletes a specific date entry from the Delta Neutral P&L calendar."""
    eng = get_delta_neutral_engine(instrument)
    res = eng.delete_calendar_entry(date_str)
    return {**res, "status": eng.get_status()}

@app.get("/api/delta-neutral/trade-logs")
async def get_delta_neutral_trade_logs(
    date: Optional[str] = Query(default=None),
    instrument: Optional[str] = Query(default=None),
):
    """Returns historical + today's Delta Neutral trade logs with expense breakdown & summary."""
    eng = get_delta_neutral_engine(instrument)
    return {"success": True, **eng.get_historical_trade_logs(date_filter=date)}

@app.post("/api/delta-neutral/trade-logs/save-csv")
async def save_delta_neutral_trade_logs_csv(payload: Dict[str, Any] = None, instrument: Optional[str] = Query(default=None)):
    """Explicitly syncs today's Delta Neutral trade logs to persistent CSV on disk."""
    body = payload or {}
    eng = get_delta_neutral_engine(body.get("instrument") or instrument)
    return eng.save_trade_logs_csv()

@app.get("/api/delta-neutral/trade-logs/csv")
async def download_delta_neutral_trade_logs_csv(
    scope: str = Query(default="all"),
    date: Optional[str] = Query(default=None),
    instrument: Optional[str] = Query(default=None),
):
    """Downloads Delta Neutral historical or single-day trade logs as a properly formatted CSV file."""
    eng = get_delta_neutral_engine(instrument)
    csv_text, filename = eng.export_trade_logs_csv_text(scope=scope, date_str=date)
    return Response(
        content=csv_text,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )

@app.on_event("shutdown")
async def shutdown_event():
    try:
        print("[App] Saving market snapshot and flushing MTM history before shutdown...")
        option_chain_engine.save_market_state()
        mtm_recorder.flush_to_disk(force=True)
        coach_watchdog._save_journal()
        market_bias_engine._save_signal_history()
    except Exception as e:
        print(f"[App] Shutdown save error: {e}")


# -------------------------------------------------------------
# Market Bias Engine & "Against the Wind" Coach Endpoints
# -------------------------------------------------------------
def _bind_nifty_futures_hook() -> None:
    """Attaches O(1) NIFTY Futures + India VIX tick listeners to OptionChainEngine without touching hot path."""
    sym = market_bias_engine.get_futures_symbol()
    option_chain_engine._futures_symbol = sym
    option_chain_engine._futures_tick_callback = market_bias_engine.ingest_futures_tick
    option_chain_engine._vix_tick_callback = market_bias_engine.ingest_vix_tick


async def background_market_bias_loop():
    """
    Lightweight 1.5s background loop for Market Bias Engine + Coach Watchdog.
    Zero extra REST polling during market hours (one-time history warmup on FYERS connect only).
    """
    # Sync initial persisted coach config into bias engine
    try:
        cfg = coach_watchdog.config
        market_bias_engine.set_sensex_proxy_weight(0.10 if cfg.get("sensex_use_nifty_proxy") else 0.0)
        if cfg.get("nifty_fut_override"):
            market_bias_engine.set_futures_override(cfg["nifty_fut_override"])
    except Exception:
        pass

    _bind_nifty_futures_hook()
    warmed_for_date = ""
    last_warmup_attempt = 0.0

    while True:
        try:
            now_date = market_bias_engine._session_date
            now_ts = asyncio.get_event_loop().time()

            # One-time startup / new-day history warmup when FYERS connects
            if fyers_client_wrapper.is_connected and warmed_for_date != now_date and (now_ts - last_warmup_attempt) >= 15.0:
                last_warmup_attempt = now_ts
                res = await asyncio.to_thread(market_bias_engine.warmup_from_fyers, fyers_client_wrapper)
                _bind_nifty_futures_hook()
                if res.get("ok"):
                    warmed_for_date = market_bias_engine._session_date
                    # Subscribe the single resolved NIFTY Futures symbol on the existing WS
                    await asyncio.to_thread(fyers_ws_manager.sync_new_symbols)

            # Evaluate snapshot purely from RAM cache; offload JSON persistence to worker thread
            snapshot = market_bias_engine.compute_snapshot(option_chain_engine, defer_save=True)
            sig_dirty = snapshot.pop("_signal_history_dirty", False)
            if sig_dirty:
                asyncio.create_task(asyncio.to_thread(market_bias_engine._save_signal_history))
            new_flips = snapshot.pop("_new_flips", [])

            # Run Against-the-Wind & EOD Watchdog against Net Positions
            tg_messages = coach_watchdog.evaluate(snapshot, execution_engine, new_flips=new_flips)
            if tg_messages:
                asyncio.create_task(coach_watchdog.dispatch_telegram_messages(tg_messages))
        except Exception as e:
            print(f"[MarketBias] background loop error: {e}")
        await asyncio.sleep(1.5)


@app.get("/api/bias/status")
async def get_bias_status():
    """Returns live Market Bias verdicts, NIFTY Futures Orderflow, and Coach Watchdog state."""
    return {
        **market_bias_engine.get_status(),
        "coach": coach_watchdog.get_status_payload(),
    }


@app.get("/api/bias/journal")
async def get_bias_journal():
    """Returns Accountability Scorecard and episode/alert history."""
    return coach_watchdog.get_journal_payload()


@app.get("/api/bias/signals")
async def get_bias_signals(date: Optional[str] = None, instrument: Optional[str] = None):
    """Returns persisted full-timing Bias Coach signal change history."""
    return market_bias_engine.get_signal_history_payload(date_filter=date, instrument=instrument)


@app.post("/api/bias/config")
async def update_bias_config(payload: Dict[str, Any]):
    """Updates thresholds, cooldown, EOD times, Telegram toggle, or SENSEX proxy toggle."""
    cfg = coach_watchdog.update_config(payload or {})
    market_bias_engine.set_sensex_proxy_weight(0.10 if cfg.get("sensex_use_nifty_proxy") else 0.0)
    prev_sym = market_bias_engine.get_futures_symbol()
    market_bias_engine.set_futures_override(cfg.get("nifty_fut_override", ""))
    _bind_nifty_futures_hook()
    if market_bias_engine.get_futures_symbol() != prev_sym:
        asyncio.create_task(asyncio.to_thread(fyers_ws_manager.sync_new_symbols))
    return {"success": True, "config": cfg}


@app.post("/api/bias/warmup")
async def trigger_bias_warmup():
    """Manual one-shot 1-min history warmup & active NIFTY Futures symbol re-resolution."""
    if not fyers_client_wrapper.is_connected:
        return {"success": False, "error": "FYERS is not connected."}
    res = await asyncio.to_thread(market_bias_engine.warmup_from_fyers, fyers_client_wrapper)
    _bind_nifty_futures_hook()
    await asyncio.to_thread(fyers_ws_manager.sync_new_symbols)
    return {"success": bool(res.get("ok")), **res}


@app.post("/api/bias/test-telegram")
async def test_bias_telegram():
    """Sends a 1-shot test alert using Bias Coach's independent Telegram toggle."""
    if not (telegram_notifier.bot_token and telegram_notifier.chat_id):
        return {"success": False, "error": "Telegram bot token or chat ID missing in backend/.env"}
    prev = coach_watchdog.config.get("telegram_alerts_enabled", False)
    if not prev:
        return {"success": False, "error": "Turn TG: ON first to send a Bias Coach alert."}
    ok = await coach_watchdog._send_telegram(
        "✅ <b>OptAlgoFlow Bias Coach Test</b>\n"
        "• Against-the-Wind &amp; EOD (3:20 / 3:25 PM) alerts are active.\n"
        "• Global per-order Telegram spam remains OFF."
    )
    return {"success": ok, "error": None if ok else "Telegram API rejected the message."}

# ==============================================================================
# RS555 (Rolling Straddle 5-5-5) STRATEGY REST ENDPOINTS
# ==============================================================================
@app.get("/api/rs555/status")
async def get_rs555_status():
    return rs555_engine.get_status()

@app.post("/api/rs555/start")
async def start_rs555(payload: Dict[str, Any] = None):
    if fyers_client_wrapper.is_connected:
        await asyncio.to_thread(rs555_engine.sync_with_fyers, fyers_client_wrapper)
    return rs555_engine.start(config_updates=payload or None)

@app.post("/api/rs555/stop")
async def stop_rs555():
    return rs555_engine.stop()

@app.post("/api/rs555/config")
async def update_rs555_config(payload: Dict[str, Any]):
    return rs555_engine.update_config(payload or {})

@app.post("/api/rs555/sync-ema")
async def sync_rs555_ema():
    if not fyers_client_wrapper.is_connected:
        return {"success": False, "message": "FYERS is not connected.", "status": rs555_engine.get_status()}
    ok = await asyncio.to_thread(rs555_engine.sync_with_fyers, fyers_client_wrapper)
    return {"success": ok, "message": "1m 50 EMA synced from FYERS." if ok else "Failed to sync 1m candles.", "status": rs555_engine.get_status()}

@app.post("/api/rs555/approve")
async def approve_rs555_action():
    return await rs555_engine.approve_pending_action()

@app.post("/api/rs555/skip")
async def skip_rs555_action():
    return rs555_engine.skip_pending_action()

@app.post("/api/rs555/manual-roll")
async def manual_roll_rs555(payload: Dict[str, Any]):
    direction = str((payload or {}).get("direction", "")).upper()
    return await rs555_engine.manual_roll(direction)

@app.post("/api/rs555/book-strike")
async def book_rs555_strike(payload: Dict[str, Any]):
    strike = int((payload or {}).get("strike", 0))
    return await rs555_engine.book_single_strike(strike)

@app.post("/api/rs555/square-off")
async def square_off_rs555():
    return await rs555_engine.square_off_all(reason="MANUAL_SQUARE_OFF", mark_eod=False)

@app.post("/api/rs555/reset-day")
async def reset_rs555_day():
    return rs555_engine.reset_day()

@app.get("/api/rs555/export-csv")
async def export_rs555_csv():
    csv_text = rs555_engine.export_trade_logs_csv()
    filename = f"RS555_trades_{rs555_engine.session_date}.csv"
    return Response(
        content=csv_text,
        media_type="text/csv",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )

@app.websocket("/ws/stream")
async def websocket_stream(websocket: WebSocket):
    await websocket.accept()
    q: asyncio.Queue = asyncio.Queue(maxsize=1)
    if _latest_ws_payload is not None:
        try:
            q.put_nowait(_latest_ws_payload)
        except asyncio.QueueFull:
            pass
    ws_queues[websocket] = q
    sender_task = asyncio.create_task(_ws_sender_loop(websocket, q))

    async def _recv_loop():
        while True:
            await websocket.receive_text()

    recv_task = asyncio.create_task(_recv_loop())
    try:
        done, pending = await asyncio.wait(
            {sender_task, recv_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for t in pending:
            t.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
    except (WebSocketDisconnect, Exception):
        pass
    finally:
        ws_queues.pop(websocket, None)
        for t in (sender_task, recv_task):
            if not t.done():
                t.cancel()

# Mount frontend production build directly on FastAPI
from fastapi.staticfiles import StaticFiles
frontend_dist = BASE_DIR.parent / "frontend" / "dist"
if frontend_dist.exists():
    app.mount("/", StaticFiles(directory=str(frontend_dist), html=True), name="static_frontend")
