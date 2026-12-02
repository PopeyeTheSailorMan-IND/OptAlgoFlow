import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))

import json
from datetime import datetime, timezone, timedelta
from fyers_client import fyers_client_wrapper

IST = timezone(timedelta(hours=5, minutes=30))

def run_deduped_simulation(use_mid_sl: bool = False, use_hedge: bool = True, lots: int = 1):
    lot_size = 20
    qty = lots * lot_size

    with open("backend/data/today_sensex_candles.json") as f:
        data = json.load(f)

    # Deduplicate 15m candles
    seen_15 = set()
    candles_15m = []
    for c in data["candles_15m"]:
        if c["time"] not in seen_15:
            seen_15.add(c["time"])
            candles_15m.append(c)

    # Deduplicate 1m candles
    seen_1 = set()
    candles_1m = []
    for c in data["candles_1m"]:
        if c["time"] not in seen_1:
            seen_1.add(c["time"])
            candles_1m.append(c)

    # Sort sequentially by time
    candles_15m.sort(key=lambda x: x["time"])
    candles_1m.sort(key=lambda x: x["time"])

    m1_dict = {c["time"]: c for c in candles_1m}
    c_15_by_time = {c["time"]: c for c in candles_15m}

    option_cache = {}

    def get_option_candles(symbol):
        if not symbol:
            return {}
        if symbol in option_cache:
            return option_cache[symbol]
        today_str = datetime.now(IST).strftime("%Y-%m-%d")
        res = fyers_client_wrapper.fyers.history(data={
            "symbol": symbol,
            "resolution": "1",
            "date_format": "1",
            "range_from": today_str,
            "range_to": today_str,
            "cont_flag": "1"
        })
        candles = res.get("candles", [])
        cdict = {}
        for c in candles:
            t = datetime.fromtimestamp(c[0], IST).strftime("%H:%M")
            if t not in cdict:
                cdict[t] = {
                    "open": round(float(c[1]), 2),
                    "high": round(float(c[2]), 2),
                    "low": round(float(c[3]), 2),
                    "close": round(float(c[4]), 2),
                }
        option_cache[symbol] = cdict
        return cdict

    # Initial 4 candles (09:15 to 10:15)
    closed_15m = []
    initial_times = ["09:15", "09:30", "09:45", "10:00"]
    for t in initial_times:
        if t in c_15_by_time:
            closed_15m.append(c_15_by_time[t])

    def calc_range(bars):
        last4 = bars[-4:]
        r_high = max(b["high"] for b in last4)
        r_low = min(b["low"] for b in last4)
        r_mid = round((r_high + r_low) / 2, 2)
        r_gap = round(r_high - r_low, 2)
        return r_high, r_low, r_mid, r_gap

    r_high, r_low, r_mid, r_gap = calc_range(closed_15m)

    trades = []
    active_trade = None

    # Sim minutes: unique minutes from 10:15 to 15:30
    sim_minutes = [c["time"] for c in candles_1m if "10:15" <= c["time"] <= "15:30"]

    for current_time in sim_minutes:
        bar1m = m1_dict.get(current_time)
        if not bar1m:
            continue

        spot_open = bar1m["open"]
        spot_high = bar1m["high"]
        spot_low = bar1m["low"]
        spot_close = bar1m["close"]

        # Roll 15m candle at candle close boundaries
        if current_time in ["10:30", "10:45", "11:00", "11:15", "11:30", "11:45", 
                            "12:00", "12:15", "12:30", "12:45", "13:00", "13:15", 
                            "13:30", "13:45", "14:00", "14:15", "14:30", "14:45"]:
            prev_15_time = (datetime.strptime(current_time, "%H:%M") - timedelta(minutes=15)).strftime("%H:%M")
            if prev_15_time in c_15_by_time:
                closed_15m.append(c_15_by_time[prev_15_time])
                r_high, r_low, r_mid, r_gap = calc_range(closed_15m)

        # 1. EOD Exit (15:15 IST)
        if current_time >= "15:15":
            if active_trade:
                main_opt = get_option_candles(active_trade["main_symbol"]).get(current_time, {})
                hedge_opt = get_option_candles(active_trade["hedge_symbol"]).get(current_time, {}) if active_trade["hedge_symbol"] else {}
                exit_main_p = main_opt.get("close", active_trade["entry_main_price"])
                exit_hedge_p = hedge_opt.get("close", active_trade["entry_hedge_price"]) if active_trade["hedge_symbol"] else 0.0

                active_trade["exit_time"] = current_time
                active_trade["exit_spot"] = spot_close
                active_trade["exit_main_price"] = exit_main_p
                active_trade["exit_hedge_price"] = exit_hedge_p
                active_trade["exit_reason"] = "EOD_CUTOFF_15_15"
                
                main_pnl = (active_trade["entry_main_price"] - exit_main_p) * qty
                hedge_pnl = (exit_hedge_p - active_trade["entry_hedge_price"]) * qty if active_trade["hedge_symbol"] else 0.0
                active_trade["main_pnl"] = round(main_pnl, 2)
                active_trade["hedge_pnl"] = round(hedge_pnl, 2)
                active_trade["total_pnl"] = round(main_pnl + hedge_pnl, 2)
                trades.append(active_trade)
                active_trade = None
            continue

        # 2. In Active Trade: Check exits
        if active_trade:
            main_opt = get_option_candles(active_trade["main_symbol"]).get(current_time, {})
            hedge_opt = get_option_candles(active_trade["hedge_symbol"]).get(current_time, {}) if active_trade["hedge_symbol"] else {}
            
            opt_low = main_opt.get("low", main_opt.get("close", active_trade["entry_main_price"]))
            opt_high = main_opt.get("high", main_opt.get("close", active_trade["entry_main_price"]))
            opt_close = main_opt.get("close", active_trade["entry_main_price"])

            trade_type = active_trade["type"]

            # Trailing SL Trigger Check (25% decay -> SL to Cost-to-Cost)
            if not active_trade["is_trailed"]:
                if opt_low <= active_trade["trail_trigger"]:
                    active_trade["is_trailed"] = True
                    active_trade["current_sl"] = active_trade["entry_main_price"]

            # Target Check (50% decay)
            if opt_low <= active_trade["target_price"]:
                exit_main_p = active_trade["target_price"]
                exit_hedge_p = hedge_opt.get("close", 0.0) if active_trade["hedge_symbol"] else 0.0
                active_trade["exit_time"] = current_time
                active_trade["exit_spot"] = spot_close
                active_trade["exit_main_price"] = exit_main_p
                active_trade["exit_hedge_price"] = exit_hedge_p
                active_trade["exit_reason"] = "TARGET_HIT_50%"

                main_pnl = (active_trade["entry_main_price"] - exit_main_p) * qty
                hedge_pnl = (exit_hedge_p - active_trade["entry_hedge_price"]) * qty if active_trade["hedge_symbol"] else 0.0
                active_trade["main_pnl"] = round(main_pnl, 2)
                active_trade["hedge_pnl"] = round(hedge_pnl, 2)
                active_trade["total_pnl"] = round(main_pnl + hedge_pnl, 2)
                trades.append(active_trade)
                active_trade = None
                continue

            # Stop Loss Check (40% rise or Cost-to-Cost)
            if opt_high >= active_trade["current_sl"]:
                exit_main_p = active_trade["current_sl"]
                exit_hedge_p = hedge_opt.get("close", 0.0) if active_trade["hedge_symbol"] else 0.0
                active_trade["exit_time"] = current_time
                active_trade["exit_spot"] = spot_close
                active_trade["exit_main_price"] = exit_main_p
                active_trade["exit_hedge_price"] = exit_hedge_p
                active_trade["exit_reason"] = "COST_TO_COST_SL_HIT" if active_trade["is_trailed"] else "STOP_LOSS_HIT_40%"

                main_pnl = (active_trade["entry_main_price"] - exit_main_p) * qty
                hedge_pnl = (exit_hedge_p - active_trade["entry_hedge_price"]) * qty if active_trade["hedge_symbol"] else 0.0
                active_trade["main_pnl"] = round(main_pnl, 2)
                active_trade["hedge_pnl"] = round(hedge_pnl, 2)
                active_trade["total_pnl"] = round(main_pnl + hedge_pnl, 2)
                trades.append(active_trade)
                active_trade = None
                continue

            # Mid SL Check (if enabled)
            if use_mid_sl:
                if (trade_type == "BULLISH" and spot_low <= active_trade["range_mid"]) or \
                   (trade_type == "BEARISH" and spot_high >= active_trade["range_mid"]):
                    exit_main_p = opt_close
                    exit_hedge_p = hedge_opt.get("close", 0.0) if active_trade["hedge_symbol"] else 0.0
                    active_trade["exit_time"] = current_time
                    active_trade["exit_spot"] = active_trade["range_mid"]
                    active_trade["exit_main_price"] = exit_main_p
                    active_trade["exit_hedge_price"] = exit_hedge_p
                    active_trade["exit_reason"] = "MID_SL_HIT"

                    main_pnl = (active_trade["entry_main_price"] - exit_main_p) * qty
                    hedge_pnl = (exit_hedge_p - active_trade["entry_hedge_price"]) * qty if active_trade["hedge_symbol"] else 0.0
                    active_trade["main_pnl"] = round(main_pnl, 2)
                    active_trade["hedge_pnl"] = round(hedge_pnl, 2)
                    active_trade["total_pnl"] = round(main_pnl + hedge_pnl, 2)
                    trades.append(active_trade)
                    active_trade = None
                    continue

            # Opposite Boundary Breach (NO FLIP)
            if (trade_type == "BULLISH" and spot_low < r_low) or \
               (trade_type == "BEARISH" and spot_high > r_high):
                exit_main_p = opt_close
                exit_hedge_p = hedge_opt.get("close", 0.0) if active_trade["hedge_symbol"] else 0.0
                active_trade["exit_time"] = current_time
                active_trade["exit_spot"] = spot_close
                active_trade["exit_main_price"] = exit_main_p
                active_trade["exit_hedge_price"] = exit_hedge_p
                active_trade["exit_reason"] = "OPPOSITE_BOUNDARY_BREACH"

                main_pnl = (active_trade["entry_main_price"] - exit_main_p) * qty
                hedge_pnl = (exit_hedge_p - active_trade["entry_hedge_price"]) * qty if active_trade["hedge_symbol"] else 0.0
                active_trade["main_pnl"] = round(main_pnl, 2)
                active_trade["hedge_pnl"] = round(hedge_pnl, 2)
                active_trade["total_pnl"] = round(main_pnl + hedge_pnl, 2)
                trades.append(active_trade)
                active_trade = None
                continue

            continue

        # 3. Entry Window Cutoff: strictly block new entries after 14:45
        if current_time >= "14:45":
            continue

        if r_gap < 50:
            continue

        # Bullish Breakout
        if spot_high > r_high:
            atm_strike = int(round(spot_high / 100.0) * 100)
            hedge_strike = atm_strike - 1500
            main_sym = f"BSE:SENSEX26NOV{atm_strike}PE"
            hedge_sym = f"BSE:SENSEX26NOV{hedge_strike}PE" if use_hedge else ""

            main_opt = get_option_candles(main_sym).get(current_time, {})
            entry_main_p = main_opt.get("open", main_opt.get("close", 200.0))
            hedge_opt = get_option_candles(hedge_sym).get(current_time, {}) if hedge_sym else {}
            entry_hedge_p = hedge_opt.get("open", hedge_opt.get("close", 0.05)) if hedge_sym else 0.0

            target_p = round(entry_main_p * 0.50, 2)
            sl_p = round(entry_main_p * 1.40, 2)
            trail_p = round(entry_main_p * 0.75, 2)

            active_trade = {
                "type": "BULLISH",
                "entry_time": current_time,
                "entry_spot": spot_high,
                "range_high": r_high,
                "range_low": r_low,
                "range_mid": r_mid,
                "range_gap": r_gap,
                "atm_strike": atm_strike,
                "main_symbol": main_sym,
                "entry_main_price": entry_main_p,
                "hedge_symbol": hedge_sym,
                "entry_hedge_price": entry_hedge_p,
                "target_price": target_p,
                "initial_sl": sl_p,
                "current_sl": sl_p,
                "trail_trigger": trail_p,
                "is_trailed": False
            }

        # Bearish Breakdown
        elif spot_low < r_low:
            atm_strike = int(round(spot_low / 100.0) * 100)
            hedge_strike = atm_strike + 1500
            main_sym = f"BSE:SENSEX26NOV{atm_strike}CE"
            hedge_sym = f"BSE:SENSEX26NOV{hedge_strike}CE" if use_hedge else ""

            main_opt = get_option_candles(main_sym).get(current_time, {})
            entry_main_p = main_opt.get("open", main_opt.get("close", 200.0))
            hedge_opt = get_option_candles(hedge_sym).get(current_time, {}) if hedge_sym else {}
            entry_hedge_p = hedge_opt.get("open", hedge_opt.get("close", 0.05)) if hedge_sym else 0.0

            target_p = round(entry_main_p * 0.50, 2)
            sl_p = round(entry_main_p * 1.40, 2)
            trail_p = round(entry_main_p * 0.75, 2)

            active_trade = {
                "type": "BEARISH",
                "entry_time": current_time,
                "entry_spot": spot_low,
                "range_high": r_high,
                "range_low": r_low,
                "range_mid": r_mid,
                "range_gap": r_gap,
                "atm_strike": atm_strike,
                "main_symbol": main_sym,
                "entry_main_price": entry_main_p,
                "hedge_symbol": hedge_sym,
                "entry_hedge_price": entry_hedge_p,
                "target_price": target_p,
                "initial_sl": sl_p,
                "current_sl": sl_p,
                "trail_trigger": trail_p,
                "is_trailed": False
            }

    net_pnl = round(sum(t["total_pnl"] for t in trades), 2)
    win_trades = [t for t in trades if t["total_pnl"] > 0]
    loss_trades = [t for t in trades if t["total_pnl"] < 0]
    win_rate = round(len(win_trades) / len(trades) * 100, 1) if trades else 0.0

    print(f"\n==========================================================================================")
    print(f"CONFIGURATION: Mid SL = {use_mid_sl} | Hedge = {use_hedge} | Lots = {lots} (Qty = {qty})")
    print(f"Total Trades: {len(trades)} | Wins: {len(win_trades)} | Losses: {len(loss_trades)} | Win Rate: {win_rate}%")
    print(f"NET P&L: ₹{net_pnl:+,.2f}")
    print(f"==========================================================================================")
    for idx, t in enumerate(trades):
        sign = "+" if t['total_pnl'] >= 0 else ""
        print(f"Trade #{idx+1:02d}: {t['type']:7s} | {t['main_symbol']:25s} | In: {t['entry_time']} @ ₹{t['entry_main_price']:6.2f} | Out: {t['exit_time']} @ ₹{t['exit_main_price']:6.2f} | Reason: {t['exit_reason']:22s} | PnL: ₹{sign}{t['total_pnl']:+8.2f}")

    return {
        "use_mid_sl": use_mid_sl,
        "use_hedge": use_hedge,
        "lots": lots,
        "qty": qty,
        "total_trades": len(trades),
        "wins": len(win_trades),
        "losses": len(loss_trades),
        "win_rate": win_rate,
        "net_pnl": net_pnl,
        "trades": trades
    }

if __name__ == "__main__":
    fyers_client_wrapper.initialize()
    res_default = run_deduped_simulation(use_mid_sl=False, use_hedge=True, lots=1)
    res_midsl = run_deduped_simulation(use_mid_sl=True, use_hedge=True, lots=1)
    res_2lots = run_deduped_simulation(use_mid_sl=False, use_hedge=True, lots=2)
    
    with open("backend/data/today_rangeflow_results.json", "w") as f:
        json.dump({
            "default": res_default,
            "mid_sl": res_midsl,
            "lots_2": res_2lots
        }, f, indent=2)
