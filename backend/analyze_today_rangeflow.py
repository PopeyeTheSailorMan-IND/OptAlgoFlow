import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))

import json
from datetime import datetime, timezone, timedelta
from fyers_client import fyers_client_wrapper
from instrument_master import instrument_master

IST = timezone(timedelta(hours=5, minutes=30))

def main():
    print("=== Initializing FYERS and Instrument Master ===")
    fyers_client_wrapper.initialize()
    if not fyers_client_wrapper.is_connected:
        print("ERROR: Could not connect to FYERS API")
        return

    today_str = datetime.now(IST).strftime("%Y-%m-%d")
    print(f"Date: {today_str}")

    # 1. Fetch 15-minute candles
    res15 = fyers_client_wrapper.fyers.history(data={
        "symbol": "BSE:SENSEX-INDEX",
        "resolution": "15",
        "date_format": "1",
        "range_from": today_str,
        "range_to": today_str,
        "cont_flag": "1"
    })
    raw_15 = res15.get("candles", [])
    print(f"Total 15m candles received: {len(raw_15)}")

    # 2. Fetch 1-minute candles for precise high-resolution simulation
    res1 = fyers_client_wrapper.fyers.history(data={
        "symbol": "BSE:SENSEX-INDEX",
        "resolution": "1",
        "date_format": "1",
        "range_from": today_str,
        "range_to": today_str,
        "cont_flag": "1"
    })
    raw_1 = res1.get("candles", [])
    print(f"Total 1m candles received: {len(raw_1)}")

    # Parse 15m candles
    parsed_15 = []
    for c in raw_15:
        dt = datetime.fromtimestamp(c[0], IST)
        t_str = dt.strftime("%H:%M")
        if "09:15" <= t_str <= "15:30":
            parsed_15.append({
                "timestamp": c[0],
                "time": t_str,
                "open": round(float(c[1]), 2),
                "high": round(float(c[2]), 2),
                "low": round(float(c[3]), 2),
                "close": round(float(c[4]), 2),
                "volume": int(c[5])
            })

    print("\n--- 15M SENSEX CANDLES TODAY ---")
    for idx, c in enumerate(parsed_15):
        print(f"{idx+1:2d}. {c['time']} | O: {c['open']} | H: {c['high']} | L: {c['low']} | C: {c['close']} | Gap: {round(c['high']-c['low'], 2)}")

    # Parse 1m candles
    parsed_1 = []
    for c in raw_1:
        dt = datetime.fromtimestamp(c[0], IST)
        t_str = dt.strftime("%H:%M")
        if "09:15" <= t_str <= "15:30":
            parsed_1.append({
                "timestamp": c[0],
                "time": t_str,
                "open": round(float(c[1]), 2),
                "high": round(float(c[2]), 2),
                "low": round(float(c[3]), 2),
                "close": round(float(c[4]), 2),
                "volume": int(c[5])
            })

    # Save to json for detailed analysis
    with open("backend/data/today_sensex_candles.json", "w") as f:
        json.dump({"candles_15m": parsed_15, "candles_1m": parsed_1}, f, indent=2)

    print("\nCandles saved to backend/data/today_sensex_candles.json")

if __name__ == "__main__":
    main()
