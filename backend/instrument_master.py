"""
Instrument Master Module for OptAlgoFlow
Maps NIFTY and SENSEX Option Chain symbols and strikes to their official ExchangeInstrumentID
required by the XTS Interactive Order Execution Gateway.
"""

import os
import json
import time
import re
import urllib.request
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from datetime import datetime

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
CACHE_FILE = DATA_DIR / "instrument_master.json"

SCRIP_MASTER_URL = "https://images.dhan.co/api-data/api-scrip-master.csv"


class InstrumentMaster:
    def __init__(self):
        self.catalog: Dict[str, List[Dict]] = {}
        self.exact_map: Dict[str, Dict] = {}
        self._is_loaded = False
        DATA_DIR.mkdir(parents=True, exist_ok=True)

    def is_cache_valid(self) -> bool:
        """Returns True if the disk cache exists and is less than 20 hours old."""
        if not CACHE_FILE.exists():
            return False
        try:
            mtime = CACHE_FILE.stat().st_mtime
            return (time.time() - mtime) < 20 * 3600
        except Exception:
            return False

    def load_from_disk(self, allow_stale: bool = False) -> bool:
        """Loads master catalog from JSON cache file."""
        if not CACHE_FILE.exists():
            return False
        if not allow_stale and not self.is_cache_valid():
            return False
        try:
            with open(CACHE_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                self.catalog = data.get("catalog", {})
                self.exact_map = data.get("exact_map", {})
                self._is_loaded = True
                print(f"[InstrumentMaster] Loaded {len(self.catalog)} strike series from cache.")
                return True
        except Exception as e:
            print(f"[InstrumentMaster] Error reading cache file: {e}")
            return False

    def save_to_disk(self):
        """Saves current catalog to JSON cache file atomically."""
        try:
            payload = {
                "timestamp": time.time(),
                "updated_at": datetime.now().isoformat(),
                "catalog": self.catalog,
                "exact_map": self.exact_map
            }
            tmp_file = CACHE_FILE.with_suffix(".tmp")
            with open(tmp_file, "w", encoding="utf-8") as f:
                json.dump(payload, f)
            os.replace(tmp_file, CACHE_FILE)
            print(f"[InstrumentMaster] Saved {len(self.catalog)} strike series to {CACHE_FILE}.")
        except Exception as e:
            print(f"[InstrumentMaster] Failed to save cache: {e}")

    def sync_master(self, force: bool = False) -> bool:
        """
        Downloads latest scrip master and indexes NIFTY & SENSEX option contracts.
        Fast streaming parser (~5-8 seconds).
        """
        if not force and self.load_from_disk():
            return True

        print(f"[InstrumentMaster] Downloading fresh Scrip Master from {SCRIP_MASTER_URL}...")
        try:
            start_time = time.time()
            req = urllib.request.Request(
                SCRIP_MASTER_URL,
                headers={"User-Agent": "OptAlgoFlow/1.0 (Mozilla/5.0)"}
            )

            new_catalog: Dict[str, List[Dict]] = {}
            new_exact_map: Dict[str, Dict] = {}

            with urllib.request.urlopen(req, timeout=35) as resp:
                for line in resp:
                    decoded = line.decode("utf-8", errors="ignore")
                    # Quick filter for index options in BSE and NSE
                    if ("BSE,D" in decoded or "NSE,D" in decoded) and "OPTIDX" in decoded:
                        parts = decoded.strip().split(",")
                        if len(parts) >= 11:
                            exch_code = parts[0].strip()
                            exch_segment = "BSEFO" if exch_code == "BSE" else "NSEFO"
                            try:
                                sec_id = int(parts[2].strip())
                                tsym = parts[5].strip()
                                custom_sym = parts[7].strip() if len(parts) > 7 else ""
                                exp_date_str = parts[8].strip().split(" ")[0]
                                strike_val = int(float(parts[9].strip()))
                                opt_type = parts[10].strip().upper()
                            except (ValueError, IndexError):
                                continue

                            # Identify underlying (specifically exclude SENSEX50, BANKNIFTY, FINNIFTY, MIDCPNIFTY)
                            und = None
                            if "SENSEX" in tsym and "SENSEX50" not in tsym:
                                und = "SENSEX"
                            elif "NIFTY" in tsym and not any(x in tsym for x in ["BANK", "FIN", "MID", "NIFTY50", "NIFTY 50"]):
                                und = "NIFTY"

                            if not und:
                                continue

                            item = {
                                "token": sec_id,
                                "expiry": exp_date_str,
                                "segment": exch_segment,
                                "tsym": tsym,
                                "underlying": und,
                                "strike": strike_val,
                                "opt_type": opt_type
                            }

                            # 1. Index by standardized key: UNDERLYING_STRIKE_OPTTYPE
                            key = f"{und}_{strike_val}_{opt_type}"
                            if key not in new_catalog:
                                new_catalog[key] = []
                            new_catalog[key].append(item)

                            # 2. Index by exact symbols for direct string lookup
                            # For tsym, ensure we map to the earliest (nearest weekly) active contract
                            tsym_key = tsym.upper()
                            if tsym_key not in new_exact_map or item["expiry"] < new_exact_map[tsym_key]["expiry"]:
                                new_exact_map[tsym_key] = item
                            if custom_sym:
                                new_exact_map[custom_sym.upper()] = item

            # Sort each option series by expiry date ascending
            for k in new_catalog:
                new_catalog[k].sort(key=lambda x: x["expiry"])

            self.catalog = new_catalog
            self.exact_map = new_exact_map
            self._is_loaded = True
            self.save_to_disk()
            print(f"[InstrumentMaster] Sync complete in {time.time() - start_time:.2f}s! Indexed {len(new_catalog)} strike series.")
            return True
        except Exception as e:
            print(f"[InstrumentMaster] Sync failed: {e}")
            if CACHE_FILE.exists():
                try:
                    with open(CACHE_FILE, "r", encoding="utf-8") as f:
                        data = json.load(f)
                        self.catalog = data.get("catalog", {})
                        self.exact_map = data.get("exact_map", {})
                        self._is_loaded = True
                        return True
                except Exception:
                    pass
            return False

    def ensure_loaded(self, non_blocking: bool = False):
        """Ensures the master data is loaded into memory. When non_blocking=True, never performs network I/O."""
        if self._is_loaded:
            return
        if self.load_from_disk(allow_stale=True):
            return
        if not non_blocking:
            self.sync_master(force=False)

    def refresh_if_stale(self) -> bool:
        """Loads disk cache immediately for instant orders, then refreshes from network in background if stale."""
        if not self._is_loaded:
            self.load_from_disk(allow_stale=True)
        if self.is_cache_valid() and self._is_loaded:
            return True
        return self.sync_master(force=True)

    def find_contract(
        self,
        underlying: str,
        strike: int,
        opt_type: str,
        expiry: Optional[str] = None
    ) -> Optional[Dict]:
        """
        Finds the active nearest weekly contract for given underlying, strike, and option type.
        Returns contract dict with 'token', 'tsym', 'TradingSymbol', 'segment', 'strike', 'opt_type', 'expiry'.
        """
        self.ensure_loaded(non_blocking=True)
        und = underlying.upper()
        opt = opt_type.upper()
        key = f"{und}_{strike}_{opt}"
        series = self.catalog.get(key, [])
        if not series:
            return None

        today_str = datetime.now().strftime("%Y-%m-%d")
        valid_series = [s for s in series if s.get("expiry", "") >= today_str]
        if not valid_series:
            valid_series = series

        if expiry:
            for item in valid_series:
                if expiry in item.get("expiry", ""):
                    res = dict(item)
                    res["TradingSymbol"] = res.get("tsym", "")
                    return res

        res = dict(valid_series[0])
        res["TradingSymbol"] = res.get("tsym", "")
        return res

    def parse_symbol(self, symbol: str) -> Tuple[Optional[str], Optional[int], Optional[str]]:
        """
        Parses underlying, strike, and option type (CE/PE) from arbitrary symbol formats:
        - 'SENSEX 26NOV2026 CE 85000'
        - 'SENSEX-Nov2026-85000-CE'
        - 'BSE:SENSEX26NOV84100CE'
        - 'NSE:NIFTY26NOV25800CE'
        - 'NIFTY 25800 PE'
        - 'HEDGE_NIFTY_24900_CE'
        - 'APEX_SENSEX_84100_PE'
        """
        sym = symbol.strip().upper() if symbol else ""
        und = "SENSEX" if "SENSEX" in sym else "NIFTY"
        opt = "CE" if ("CE" in sym or "CALL" in sym) else ("PE" if ("PE" in sym or "PUT" in sym) else "CE")

        # Match strike:
        # 1. Match numbers adjacent to CE/PE with optional spaces, hyphens, underscores
        m = re.search(r'(?:CE|PE|CALL|PUT)[\s\-_]*(\d{4,5})', sym)
        if not m:
            m = re.search(r'(\d{4,5})[\s\-_]*(?:CE|PE|CALL|PUT)', sym)
        if not m:
            m = re.search(r'[\s\-_](\d{4,5})[\s\-_]', sym)
        if not m:
            all_nums = re.findall(r'(\d{4,5})', sym)
            non_years = [int(n) for n in all_nums if n not in ["2024", "2025", "2026", "2027", "2028"]]
            strike = non_years[-1] if non_years else None
        else:
            strike = int(m.group(1))

        return und, strike, opt

    def resolve_token(
        self,
        symbol: str,
        instrument: Optional[str] = None,
        strike: Optional[int] = None,
        opt_type: Optional[str] = None,
        expiry: Optional[str] = None
    ) -> Tuple[int, str]:
        """
        Resolves the exact XTS exchangeInstrumentID and exchangeSegment for any symbol/strike.
        Returns (token: int, segment: str).
        Returns (0, '') if not found.
        """
        self.ensure_loaded(non_blocking=True)
        sym_clean = symbol.strip().upper() if symbol else ""

        # 1. Extract or use explicit components
        p_und, p_strike, p_opt = self.parse_symbol(sym_clean) if sym_clean else (None, None, None)
        und = (instrument or p_und or "NIFTY").upper()
        strk = strike or p_strike
        opt = (opt_type or p_opt or "CE").upper()

        # If strike and opt_type are resolvable, resolve directly to the nearest active weekly contract!
        if strk and opt:
            key = f"{und}_{strk}_{opt}"
            series = self.catalog.get(key, [])
            if series:
                today_str = datetime.now().strftime("%Y-%m-%d")
                valid_series = [s for s in series if s.get("expiry", "") >= today_str]
                if not valid_series:
                    valid_series = series

                # Match specific expiry if requested
                if expiry:
                    for item in valid_series:
                        if expiry in item.get("expiry", ""):
                            return item["token"], item["segment"]

                target = valid_series[0]
                return target["token"], target["segment"]

        # 2. Fallback to direct exact symbol lookup in exact_map
        if sym_clean and sym_clean in self.exact_map:
            item = self.exact_map[sym_clean]
            return item["token"], item["segment"]

        return 0, ""


# Singleton instance
instrument_master = InstrumentMaster()
