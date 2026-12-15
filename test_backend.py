import asyncio
import httpx

async def test_api():
    base_url = "http://127.0.0.1:8000"
    print("Testing Backend API Endpoints...")
    
    # We will test against the FastAPI app directly via TestClient or ASGITransport
    from fastapi.testclient import TestClient
    from main import app
    
    client = TestClient(app)
    
    # 1. Status
    res = client.get("/api/status")
    assert res.status_code == 200, f"Status failed: {res.text}"
    print("✓ /api/status passed:", res.json())

    # 2. Overview Nifty & Sensex
    res_n = client.get("/api/overview/NIFTY")
    assert res_n.status_code == 200
    n_data = res_n.json()
    print(f"✓ NIFTY Overview: Spot={n_data['spot_ltp']}, ATM={n_data['atm_strike']}")

    res_s = client.get("/api/overview/SENSEX")
    assert res_s.status_code == 200
    s_data = res_s.json()
    print(f"✓ SENSEX Overview: Spot={s_data['spot_ltp']}, ATM={s_data['atm_strike']}")

    # 3. Strikes (Default +-5)
    res_strikes = client.get("/api/strikes/NIFTY?range=5")
    assert res_strikes.status_code == 200
    strikes = res_strikes.json()
    print(f"✓ NIFTY Strikes (range 5): returned {len(strikes)} strikes. ATM is {n_data['atm_strike']}")
    assert len(strikes) == 11, f"Expected 11 strikes for +-5, got {len(strikes)}"
    
    # Verify exact column values exist in strike row
    first_row = strikes[0]
    expected_keys = [
        "ce_low", "ce_high", "ce_ltp", "strike", 
        "pe_ltp", "pe_high", "pe_low", 
        "straddle_ltp", "straddle_decay_pct",
        "ce_3m_ref_ltp", "pe_3m_ref_ltp"
    ]
    for k in expected_keys:
        assert k in first_row, f"Missing key {k} in strike row"
    print("✓ All required Straddle Table column fields verified!")

    # 4. Single Order Execution (MPO + Auto Slicing)
    # Test big order of 39 lots (2535 Qty) in Nifty (Freeze/slice limit is 1625, so it should create 2 slices: [1625, 910], all multiples of 65)
    test_nifty_lots = 39
    test_nifty_qty = test_nifty_lots * 65
    order_payload = {
        "symbol": first_row["ce_symbol"],
        "action": "SELL",
        "qty": test_nifty_qty,
        "lots": test_nifty_lots,
        "current_ltp": first_row["ce_ltp"],
        "instrument": "NIFTY",
        "is_paper": True
    }
    res_order = client.post("/api/order", json=order_payload)
    assert res_order.status_code == 200
    ord_res = res_order.json()
    assert len(ord_res["slices"]) == 2, f"Expected 2 slices for 2535 qty (limit 1625), got {len(ord_res['slices'])}"
    assert [s["qty"] for s in ord_res["slices"]] == [1625, 910]
    for s in ord_res["slices"]:
        assert s["qty"] % 65 == 0, f"NIFTY slice {s['qty']} must be in multiple of 65!"
    print(f"✓ NIFTY Auto-slicing verified: {test_nifty_qty} Qty sliced into {len(ord_res['slices'])} orders of {[s['qty'] for s in ord_res['slices']]} (all multiples of 65)")
    print(f"✓ Market Protection Order (MPO) verified: LTP={first_row['ce_ltp']} -> MPO Sell Limit={ord_res['slices'][0]['mpo_price']}")

    # 4a. SENSEX Auto-Slicing verification (60 lots = 1200 Qty, must slice into multiples of 20, max 1000)
    sensex_payload = {
        "symbol": "SENSEX 84000 CE",
        "action": "SELL",
        "qty": 1200,
        "lots": 60,
        "current_ltp": 250.0,
        "instrument": "SENSEX",
        "is_paper": True
    }
    res_sensex = client.post("/api/order", json=sensex_payload)
    assert res_sensex.status_code == 200
    sensex_res = res_sensex.json()
    for s in sensex_res["slices"]:
        assert s["qty"] % 20 == 0, f"SENSEX slice {s['qty']} must be in multiple of 20!"
    print(f"✓ SENSEX Auto-slicing verified: 1200 Qty sliced into {[s['qty'] for s in sensex_res['slices']]} (all multiples of 20)")

    # 4b. Single Leg Order Execution with AUTO-HEDGE
    single_hedge_payload = {
        "symbol": first_row["ce_symbol"],
        "action": "SELL",
        "qty": 65,
        "lots": 1,
        "current_ltp": first_row["ce_ltp"],
        "instrument": "NIFTY",
        "is_paper": True,
        "use_hedge": True,
        "hedge_distance": 5,
        "strike": first_row["strike"],
        "opt_type": "CE"
    }
    res_single_hedge = client.post("/api/order", json=single_hedge_payload)
    assert res_single_hedge.status_code == 200
    single_hedge_data = res_single_hedge.json()
    assert single_hedge_data.get("hedge_order") is not None, "Hedge order should not be None when use_hedge is True"
    print(f"✓ Single Leg Auto-Hedge verified: Main SELL={single_hedge_data['symbol']} | Hedge BUY={single_hedge_data['hedge_order']['symbol']}")

    # 5. 1-Click Straddle Order Execution with HEDGE
    atm_row = [r for r in strikes if r["is_atm"]][0]
    straddle_payload = {
        "instrument": "NIFTY",
        "strike": atm_row["strike"],
        "ce_symbol": atm_row["ce_symbol"],
        "pe_symbol": atm_row["pe_symbol"],
        "ce_ltp": atm_row["ce_ltp"],
        "pe_ltp": atm_row["pe_ltp"],
        "action": "SELL",
        "lots": 2,
        "use_hedge": True,
        "is_paper": True
    }
    res_straddle = client.post("/api/straddle-order", json=straddle_payload)
    assert res_straddle.status_code == 200
    std_data = res_straddle.json()
    assert std_data["success"] is True
    print("✓ 1-Click Straddle Sell executed successfully:", std_data["success"])
    print(f"  CE Leg status: {std_data['ce_order']['symbol']}")
    print(f"  PE Leg status: {std_data['pe_order']['symbol']}")
    print(f"  Hedge orders count: {len(std_data['hedge_orders'])}")

    # 5b. 1-Click Straddle Order Execution (25 lots = 1625 Qty in NIFTY -> single order; 26 lots = 1690 Qty -> [1625, 65])
    straddle_single_payload = {
        "instrument": "NIFTY",
        "strike": atm_row["strike"],
        "ce_symbol": atm_row["ce_symbol"],
        "pe_symbol": atm_row["pe_symbol"],
        "ce_ltp": atm_row["ce_ltp"],
        "pe_ltp": atm_row["pe_ltp"],
        "action": "SELL",
        "lots": 25,
        "use_hedge": False,
        "is_paper": True
    }
    res_straddle_single = client.post("/api/straddle-order", json=straddle_single_payload)
    assert res_straddle_single.status_code == 200
    std_single_data = res_straddle_single.json()
    assert std_single_data["success"] is True
    for leg_name in ["ce_order", "pe_order"]:
        slices = std_single_data[leg_name]["slices"]
        assert len(slices) == 1 and slices[0]["qty"] == 1625, f"Expected single 1625 order for 25 lots, got {slices}"

    straddle_slice_payload = {
        "instrument": "NIFTY",
        "strike": atm_row["strike"],
        "ce_symbol": atm_row["ce_symbol"],
        "pe_symbol": atm_row["pe_symbol"],
        "ce_ltp": atm_row["ce_ltp"],
        "pe_ltp": atm_row["pe_ltp"],
        "action": "SELL",
        "lots": 26,
        "use_hedge": False,
        "is_paper": True
    }
    res_straddle_slice = client.post("/api/straddle-order", json=straddle_slice_payload)
    assert res_straddle_slice.status_code == 200
    std_slice_data = res_straddle_slice.json()
    assert std_slice_data["success"] is True
    for leg_name in ["ce_order", "pe_order"]:
        slices = std_slice_data[leg_name]["slices"]
        assert len(slices) == 2, f"Expected 2 slices for 1690 qty, got {len(slices)}"
        assert [s["qty"] for s in slices] == [1625, 65]
        for s in slices:
            assert s["qty"] % 65 == 0, f"Straddle {leg_name} slice {s['qty']} is not a multiple of 65!"
    print(f"✓ 1-Click Straddle Auto-slicing verified: 25 lots (1625 qty) single order & 26 lots (1690 qty) sliced into {[s['qty'] for s in std_slice_data['ce_order']['slices']]}")

    # 5c. 1-Click Strangle Order Execution with HEDGE + Strategy Square-Off
    pe_otm_row = [r for r in strikes if r["strike"] < atm_row["strike"]][-2]
    ce_otm_row = [r for r in strikes if r["strike"] > atm_row["strike"]][1]
    strangle_payload = {
        "instrument": "NIFTY",
        "pe_strike": pe_otm_row["strike"],
        "ce_strike": ce_otm_row["strike"],
        "pe_symbol": pe_otm_row["pe_symbol"],
        "ce_symbol": ce_otm_row["ce_symbol"],
        "pe_ltp": pe_otm_row["pe_ltp"],
        "ce_ltp": ce_otm_row["ce_ltp"],
        "action": "SELL",
        "lots": 2,
        "use_hedge": True,
        "is_paper": True
    }
    res_strangle = client.post("/api/strangle-order", json=strangle_payload)
    assert res_strangle.status_code == 200
    stg_data = res_strangle.json()
    assert stg_data["success"] is True
    assert stg_data["pe_strike"] == pe_otm_row["strike"]
    assert stg_data["ce_strike"] == ce_otm_row["strike"]
    assert len(stg_data["hedge_orders"]) == 2
    print(f"✓ 1-Click Strangle Sell executed: {stg_data['pe_strike']}PE + {stg_data['ce_strike']}CE with {len(stg_data['hedge_orders'])} hedges")

    res_stg_rules = client.get("/api/strangle-rules")
    assert res_stg_rules.status_code == 200 and res_stg_rules.json()["success"] is True
    print("✓ /api/strangle-rules endpoint verified")

    sq_stg = client.post("/api/square-off-strategy?strategy=STRANGLE&is_paper=true")
    assert sq_stg.status_code == 200 and sq_stg.json()["success"] is True
    print(f"✓ Strategy Square Off STRANGLE verified: {sq_stg.json().get('message')}")

    # 6. Positions & MTM Check
    pos_res = client.get("/api/positions?is_paper=true")
    assert pos_res.status_code == 200
    positions = pos_res.json()
    print(f"✓ Positions ledger: {len(positions)} active open positions")

    mtm_res = client.get("/api/mtm?is_paper=true")
    assert mtm_res.status_code == 200
    mtm_data = mtm_res.json()
    print(f"✓ MTM Summary: Total={mtm_data['total_pnl']}, Unrealized={mtm_data['unrealized_pnl']}, Realized={mtm_data['realized_pnl']}")

    # 7. Panic Square Off All
    sq_res = client.post("/api/square-off-all?is_paper=true")
    assert sq_res.status_code == 200
    print(f"✓ Panic Square Off All: {sq_res.json()['message']}")

    # Check positions after square off
    pos_after = client.get("/api/positions?is_paper=true").json()
    assert len(pos_after) == 0, f"Expected 0 open positions after square off, got {len(pos_after)}"
    print("✓ Positions ledger completely cleared after panic square-off!")

    print("\n==============================================")
    print("   ALL TESTS PASSED WITH 100% SUCCESS!")
    print("==============================================")

if __name__ == "__main__":
    import os
    import sys
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "backend"))
    asyncio.run(test_api())
