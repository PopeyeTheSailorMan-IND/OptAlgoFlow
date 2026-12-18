#!/usr/bin/env python3
"""
Feed Diagnostics & Rectification Inspector for OptAlgoFlow.
Run this script anytime to diagnose live tick feed issues or auto-rectify stalled rates.

Usage:
    python backend/diagnose_feed.py
    python backend/diagnose_feed.py --reconnect
    python backend/diagnose_feed.py --events 25
"""

import sys
import json
import time
import argparse
from datetime import datetime, timezone, timedelta
from pathlib import Path
import httpx

# Ensure backend path
backend_dir = Path(__file__).resolve().parent
if str(backend_dir) not in sys.path:
    sys.path.insert(0, str(backend_dir))

SERVER_URL = "http://127.0.0.1:8000"
_IST_TZ = timezone(timedelta(hours=5, minutes=30))

def get_ist_str(ts: float) -> str:
    if not ts:
        return "Never"
    return datetime.fromtimestamp(ts, _IST_TZ).strftime("%Y-%m-%d %H:%M:%S IST")

def run_diagnostics(show_events_count: int = 10, trigger_reconnect: bool = False):
    print("=" * 70)
    print("          OptAlgoFlow - Live Rate Feed Diagnostics Inspector")
    print("=" * 70)

    # 1. Check if backend server is responsive
    server_online = False
    status_data = None
    try:
        with httpx.Client(timeout=3.0) as client:
            res = client.get(f"{SERVER_URL}/api/diagnostics/feed-status")
            if res.status_code == 200:
                server_online = True
                status_data = res.json()
    except Exception:
        server_online = False

    # 2. Check token file on disk
    token_file = backend_dir / ".fyers_token.json"
    token_valid = False
    token_exp_str = "None"
    token_ttl_hours = 0.0
    token_str = ""

    if token_file.exists():
        try:
            with open(token_file, "r") as f:
                t_json = json.load(f)
                token_str = t_json.get("access_token", "")
                if token_str and token_str.count(".") == 2:
                    import base64
                    payload_b64 = token_str.split(".")[1]
                    payload = json.loads(base64.urlsafe_b64decode(payload_b64 + "===").decode())
                    exp = payload.get("exp", 0)
                    now = time.time()
                    if exp > now:
                        token_valid = True
                        token_ttl_hours = round((exp - now) / 3600, 1)
                        token_exp_str = get_ist_str(exp)
                    else:
                        token_exp_str = f"Expired at {get_ist_str(exp)}"
        except Exception as e:
            token_exp_str = f"Error reading token: {e}"

    print(f"\n[1] AUTHENTICATION & TOKEN STATUS")
    print(f"    - Token Cached:    {'YES' if token_str else 'NO'}")
    print(f"    - Token Status:    {'VALID (OK)' if token_valid else 'EXPIRED or INVALID'}")
    print(f"    - Token Expires:   {token_exp_str} (TTL: ~{token_ttl_hours}h remaining)")

    # 3. Connection & Feed State
    print(f"\n[2] LIVE FEED & WEBSOCKET ENGINE")
    if not server_online:
        print("    [!] Backend server is currently NOT RUNNING on port 8000.")
        print("        Diagnosing from local flight-recorder logs...")
        
        diag_log = backend_dir / "data" / "feed_diagnostics.jsonl"
        if diag_log.exists():
            lines = diag_log.read_text(encoding="utf-8").strip().splitlines()
            print(f"    - Total Logged Lifecycle Events: {len(lines)}")
            if lines:
                last_event = json.loads(lines[-1])
                print(f"    - Last Recorded Event: {last_event.get('event')} at {last_event.get('timestamp')}")
        else:
            print("    - No diagnostic logs found yet.")
        print("\n" + "=" * 70)
        print("                      Diagnostic Verdict")
        print("=" * 70)
        if not token_valid:
            print("❌ CRITICAL: FYERS token is expired or missing. Connect FYERS via UI or 2FA.")
        else:
            print("ℹ️  Backend server is offline. Start the backend with: uvicorn main:app --port 8000")
        print("=" * 70 + "\n")
        return

    # Server is online
    status = status_data.get("status", "UNKNOWN")
    total_ticks = status_data.get("total_ticks_received", 0)
    current_tps = status_data.get("current_tps", 0.0)
    last_tick_iso = status_data.get("last_tick_iso", "None")
    sec_since_tick = status_data.get("seconds_since_last_tick")
    sym_count = status_data.get("subscribed_symbols_count", 0)
    reconnect_cnt = status_data.get("reconnect_count", 0)
    is_stalled = status_data.get("is_stalled", False)

    status_icon = "🟢" if status == "CONNECTED" and not is_stalled else ("🟡" if status == "CONNECTING" else "🔴")
    print(f"    - Feed State:       {status_icon} {status}")
    print(f"    - Total Ticks:      {total_ticks:,}")
    print(f"    - Current Rate:     {current_tps} ticks/sec")
    print(f"    - Last Tick Time:   {last_tick_iso}")
    print(f"    - Elapsed Since:    {sec_since_tick}s ago")
    print(f"    - Subscribed Syms:  {sym_count} active contracts")
    print(f"    - Reconnect Count:  {reconnect_cnt}")

    # 4. Check for stalls or errors
    recent_errors = status_data.get("recent_errors", [])
    recent_stalls = status_data.get("recent_stalls", [])
    
    print(f"\n[3] HEALTH & ANOMALY LOGS")
    if is_stalled:
        print(f"    ⚠️  [ALERT: FEED STALLED] No ticks received for {sec_since_tick} seconds while socket was connected!")
    else:
        print("    ✓  Feed is responsive.")

    if recent_errors:
        print(f"    - Recent Errors ({len(recent_errors)}):")
        for err in recent_errors[-3:]:
            print(f"       * [{err.get('timestamp')}] {err.get('error')}")
    else:
        print("    ✓  No recent socket errors reported.")

    if recent_stalls:
        print(f"    - Recent Stalls Detected ({len(recent_stalls)}):")
        for st in recent_stalls[-3:]:
            print(f"       * [{st.get('timestamp')}] Stalled for {st.get('elapsed_seconds')}s -> {st.get('action')}")

    # 5. Flight Recorder Events
    if show_events_count > 0:
        print(f"\n[4] FLIGHT RECORDER (Last {show_events_count} Events)")
        try:
            with httpx.Client(timeout=3.0) as client:
                res_rec = client.get(f"{SERVER_URL}/api/diagnostics/flight-recorder?limit={show_events_count}")
                if res_rec.status_code == 200:
                    events = res_rec.json()
                    for ev in events:
                        t = ev.get("timestamp", "").split("T")[-1][:12]
                        print(f"    [{t}] {ev.get('event'):<24} State: {ev.get('status')} | {json.dumps(ev.get('details', {}))[:60]}")
        except Exception as e:
            print(f"    Could not fetch flight recorder: {e}")

    # 6. Action / Rectification
    if trigger_reconnect:
        print("\n[5] INITIATING AUTO-RECTIFICATION...")
        try:
            with httpx.Client(timeout=5.0) as client:
                res_recon = client.post(f"{SERVER_URL}/api/diagnostics/reconnect")
                print(f"    Result: {res_recon.json()}")
        except Exception as e:
            print(f"    Failed to trigger reconnect: {e}")

    print("\n" + "=" * 70)
    print("                      Diagnostic Verdict")
    print("=" * 70)
    if not token_valid:
        print("❌ CRITICAL: FYERS token is expired or missing. Please login via FYERS OAuth or 2FA.")
    elif is_stalled:
        print("⚠️  WARNING: Feed is STALLED. Run `python backend/diagnose_feed.py --reconnect` to auto-rectify.")
    elif status == "CONNECTED" and total_ticks > 0:
        print("✅ OPTIMAL: FYERS WebSocket v3 is actively connected and streaming tick-by-tick!")
    elif status == "CONNECTED" and total_ticks == 0:
        print("⚠️  WARNING: WebSocket reports CONNECTED but 0 ticks received yet.")
    else:
        print(f"ℹ️  STATUS: {status}. Awaiting market session or broker connection.")
    print("=" * 70 + "\n")

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="OptAlgoFlow Live Feed Diagnostics")
    parser.add_argument("--reconnect", action="store_true", help="Trigger socket auto-reconnect and symbol resubscription")
    parser.add_argument("--events", type=int, default=8, help="Number of flight-recorder events to display")
    args = parser.parse_args()

    run_diagnostics(show_events_count=args.events, trigger_reconnect=args.reconnect)
