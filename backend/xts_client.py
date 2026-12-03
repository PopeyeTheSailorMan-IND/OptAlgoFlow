import json
import time
import asyncio
import httpx
from typing import Optional, Dict, List
from config import settings
from telegram_notifier import telegram_notifier

class XTSInteractiveClient:
    """
    Symphony Fintech XTS Interactive API Client.
    Responsible for:
    - Order Execution (Limit / MPO, Auto-Slicing)
    - Net Positions & Square Off
    - Margins & Account Balance
    - Live MTM Tracking
    """
    def __init__(self):
        self.base_url: str = settings.XTS_INTERACTIVE_BASE_URL.rstrip("/")
        self.app_key: str = settings.XTS_INTERACTIVE_API_KEY
        self.secret_key: str = settings.XTS_INTERACTIVE_API_SECRET
        self.client_id: str = settings.XTS_CLIENT_ID
        self.source: str = settings.XTS_SOURCE or "WEBAPI"
        self.token: Optional[str] = None
        self.is_connected: bool = False
        self.session_data: Dict = {}
        
        # In-memory cached live balance & positions
        self.cached_balance: Dict = {}
        self.cached_positions: List[Dict] = []
        self._last_balance_time: float = 0.0
        self._last_positions_time: float = 0.0
        self._balance_lock = asyncio.Lock()
        self._positions_lock = asyncio.Lock()
        self._login_lock = asyncio.Lock()
        self._last_login_success_at: float = 0.0
        self._is_dealer_account: Optional[bool] = None
        self._order_lock = asyncio.Lock()
        self._last_order_time: float = 0.0
        self._min_order_interval: float = 0.12  # Minimum 120ms spacing (~8 req/s max) to strictly prevent HTTP 429
        self._http_client: Optional[httpx.AsyncClient] = None

    def _get_client(self) -> httpx.AsyncClient:
        if self._http_client is None or self._http_client.is_closed:
            self._http_client = httpx.AsyncClient(
                timeout=4.0,
                limits=httpx.Limits(max_keepalive_connections=15, max_connections=30)
            )
        return self._http_client

    def _get_interactive_url(self, endpoint: str) -> str:
        endpoint = endpoint.lstrip("/")
        base = self.base_url
        if base.endswith("/interactive"):
            return f"{base}/{endpoint}"
        return f"{base}/interactive/{endpoint}"

    def _get_headers(self) -> Dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.token:
            headers["Authorization"] = self.token
        return headers

    async def login(self) -> Dict:
        """Authenticates with XTS Interactive API (serialized to prevent concurrent login races)."""
        async with self._login_lock:
            if self.is_connected and self.token and (time.time() - self._last_login_success_at) < 2.0:
                return {
                    "success": True,
                    "token": self.token,
                    "user_id": self.session_data.get("userID", ""),
                    "client_codes": self.session_data.get("clientCodes", []),
                    "message": "XTS Already Connected"
                }

            url = self._get_interactive_url("user/session")
            payload = {
                "appKey": self.app_key,
                "secretKey": self.secret_key,
                "source": self.source
            }
            headers = {"Content-Type": "application/json"}

            try:
                client = self._get_client()
                res = await client.post(url, json=payload, headers=headers)
                data = res.json()
                
                if data.get("type") == "success" or res.status_code == 200:
                    token = data.get("result", {}).get("token")
                    if token:
                        self.token = token
                        self.is_connected = True
                        self._last_login_success_at = time.time()
                        self.session_data = data.get("result", {})
                        user_id = self.session_data.get("userID", "")
                        client_codes = self.session_data.get("clientCodes", [])
                        if self.session_data.get("isInvestorClient") is False or str(self.client_id).upper().startswith("PRO"):
                            self._is_dealer_account = True
                        print(f"[XTS] Connected! UserID: {user_id}, ClientCodes: {client_codes}")
                        
                        # Immediately fetch live balance & positions on login
                        await self.get_balance(force=True)
                        await self.get_positions(force=True)
                        
                        return {
                            "success": True,
                            "token": token,
                            "user_id": user_id,
                            "client_codes": client_codes,
                            "message": "XTS Connected Successfully"
                        }
                
                return {"success": False, "message": data.get("description", "Failed to login to XTS")}
            except Exception as e:
                return {"success": False, "message": f"XTS connection error: {str(e)}"}

    async def place_order(
        self,
        exchange_segment: str,        # "NSEFO" or "BSEFO"
        exchange_instrument_id: int,  # XTS Instrument token
        order_side: str,              # "BUY" or "SELL"
        order_quantity: int,
        limit_price: float,
        product_type: str = "NRML",   # "NRML" configured for NSEFO/BSEFO
        order_type: str = "LIMIT",
        symbol_name: str = ""
    ) -> Dict:
        """Places single order on XTS Interactive Gateway."""
        if not self.is_connected or not self.token:
            await self.login()
            if not self.is_connected:
                return {"success": False, "message": "XTS is not authenticated."}

        url = self._get_interactive_url("orders")
        
        # PRO order resolution:
        # In Symphony XTS, PRO logins must use placeholder (*****) for order placement (POST/PUT/DELETE).
        # Passing real ID (e.g. PRO61) causes exchange gateway to treat it as a retail CLI order and reject it.
        is_pro = (
            getattr(self, "is_pro_client", False)
            or str(self.client_id).upper().startswith("PRO")
            or settings.XTS_IX_PRO_PLACEHOLDER_CLIENT_ID == "*****"
        )
        client_code = "*****" if is_pro else (settings.XTS_IX_PRO_PLACEHOLDER_CLIENT_ID or self.client_id)

        # Validity: SENSEX (BSEFO) requires EOS (End of Session) per exchange rules; NIFTY (NSEFO) uses DAY
        tif = "EOS" if (exchange_segment == "BSEFO" or "SENSEX" in (symbol_name or "").upper()) else "DAY"

        payload = {
            "exchangeSegment": exchange_segment,
            "exchangeInstrumentID": exchange_instrument_id,
            "productType": product_type,
            "orderType": order_type,
            "orderSide": order_side.upper(),
            "timeInForce": tif,
            "disclosedQuantity": 0,
            "orderQuantity": order_quantity,
            "limitPrice": limit_price,
            "stopPrice": 0,
            "orderUniqueIdentifier": "OptAlgoFlow",
            "clientID": client_code
        }

        try:
            client = self._get_client()
            
            # Strict Rate Limiting / Queue Lock: Prevents HTTP 429 rate limit errors
            async with self._order_lock:
                now = time.time()
                elapsed = now - self._last_order_time
                if elapsed < self._min_order_interval:
                    await asyncio.sleep(self._min_order_interval - elapsed)
                
                res = await client.post(url, json=payload, headers=self._get_headers())
                self._last_order_time = time.time()

            data = res.json()
            if data.get("type") == "success":
                app_order_id = data.get("result", {}).get("AppOrderID")
                self._last_positions_time = 0.0  # Immediately bust positions cache on order placement
                
                # Send instant Telegram Alert in background without blocking order execution
                asyncio.create_task(telegram_notifier.send_message(
                    f"⚡ <b>XTS Order Placed</b>\n"
                    f"Symbol: <b>{symbol_name or exchange_instrument_id}</b>\n"
                    f"Side: <b>{order_side.upper()}</b> | Qty: <code>{order_quantity}</code>\n"
                    f"MPO Limit Price: <b>₹{limit_price:.2f}</b>\n"
                    f"AppOrderID: <code>{app_order_id}</code>"
                ))
                
                return {
                    "success": True,
                    "order_id": app_order_id,
                    "data": data
                }
            return {"success": False, "message": data.get("description", "Order placement failed")}
        except Exception as e:
            return {"success": False, "message": str(e)}

    async def get_positions(self, force: bool = False) -> List[Dict]:
        """
        Fetches live net positions from XTS Interactive API.
        Cached with 2.5s TTL to prevent broker API flooding and latency spikes.
        """
        now = time.time()
        if not force and (now - self._last_positions_time < 2.5):
            return self.cached_positions

        if not self.is_connected or not self.token:
            await self.login()
            if not self.is_connected:
                return self.cached_positions

        if self._positions_lock.locked():
            return self.cached_positions

        async with self._positions_lock:
            # Check again inside lock
            if not force and (time.time() - self._last_positions_time < 2.5):
                return self.cached_positions

            client = self._get_client()

            def _is_token_error(resp_obj, data_obj):
                return (
                    resp_obj.status_code == 401
                    or data_obj.get("code") in ("e-token-0002", "e-session-0001", "e-token-0001", "e-token-0003")
                    or "token" in str(data_obj.get("description", "")).lower()
                )

            # 1. Try dealer positions endpoint first (for dealer/admin users like SB01)
            dealer_failed_transiently = False
            dealer_url = self._get_interactive_url("portfolio/dealerpositions?dayOrNet=NetWise")
            try:
                res = await client.get(dealer_url, headers=self._get_headers())
                data = res.json()

                if _is_token_error(res, data):
                    print("[XTS] Token invalid in get_positions (dealer). Re-authenticating...")
                    login_res = await self.login()
                    if login_res.get("success"):
                        res = await client.get(dealer_url, headers=self._get_headers())
                        data = res.json()

                if data.get("type") == "success":
                    self._is_dealer_account = True
                    positions = data.get("result", {}).get("positionList", [])
                    if self.client_id:
                        target_cid = str(self.client_id).strip().upper()
                        positions = [
                            p for p in positions
                            if not p.get("AccountID") or str(p.get("AccountID")).strip().upper() == target_cid
                        ]
                    self.cached_positions = positions
                    self._last_positions_time = time.time()
                    return positions
                if data.get("code") == "e-portfolio-0005":
                    self._is_dealer_account = True
                    self.cached_positions = []
                    self._last_positions_time = time.time()
                    return []
                dealer_failed_transiently = True
            except Exception as e:
                dealer_failed_transiently = True
                print(f"[XTS] Dealer positions error: {e}")

            # If this is known to be a dealer account, never fall back to client endpoint
            # (which returns e-portfolio-0005 and would wipe valid cached_positions on transient errors).
            if self._is_dealer_account or dealer_failed_transiently and self.cached_positions:
                return self.cached_positions

            # 2. Fallback to standard client positions endpoint (only for non-dealer accounts)
            url = self._get_interactive_url("portfolio/positions?dayOrNet=NetWise")
            try:
                res = await client.get(url, headers=self._get_headers())
                data = res.json()

                if _is_token_error(res, data):
                    print("[XTS] Token invalid in get_positions (client). Re-authenticating...")
                    login_res = await self.login()
                    if login_res.get("success"):
                        res = await client.get(url, headers=self._get_headers())
                        data = res.json()
                
                # Check for "Data Not Available" (which means 0 open positions)
                if data.get("code") == "e-portfolio-0005":
                    if not dealer_failed_transiently:
                        self.cached_positions = []
                        self._last_positions_time = time.time()
                    return self.cached_positions if dealer_failed_transiently else []
                
                if data.get("type") == "success":
                    self._is_dealer_account = False
                    positions = data.get("result", {}).get("positionList", [])
                    self.cached_positions = positions
                    self._last_positions_time = time.time()
                    return positions
            except Exception as e:
                print(f"[XTS] Positions error: {e}")

            return self.cached_positions

    async def get_balance(self, force: bool = False) -> Dict:
        """
        Fetches live margin and account balance from XTS Interactive API.
        Cached with 1.0s TTL to ensure ultra-fast instantaneous responses and real-time accuracy.
        """
        now = time.time()
        if not force and self.cached_balance and (now - self._last_balance_time < 1.0):
            return self.cached_balance

        if not self.is_connected or not self.token:
            await self.login()
            if not self.is_connected:
                return self.cached_balance

        if self._balance_lock.locked():
            return self.cached_balance

        async with self._balance_lock:
            if not force and self.cached_balance and (time.time() - self._last_balance_time < 1.0):
                return self.cached_balance

            client = self._get_client()
            url = self._get_interactive_url(f"user/balance?clientID={self.client_id}")
            try:
                res = await client.get(url, headers=self._get_headers())
                data = res.json()

                if (
                    res.status_code == 401
                    or data.get("code") in ("e-token-0002", "e-session-0001", "e-token-0001", "e-token-0003")
                    or "token" in str(data.get("description", "")).lower()
                ):
                    print("[XTS] Token invalid in get_balance. Re-authenticating...")
                    login_res = await self.login()
                    if login_res.get("success"):
                        res = await client.get(url, headers=self._get_headers())
                        data = res.json()

                if data.get("type") == "success":
                    balance_list = data.get("result", {}).get("BalanceList", [])
                    if balance_list:
                        raw = balance_list[0].get("limitObject", {})
                        rms = raw.get("RMSSubLimits", {})
                        
                        parsed = {
                            "cash_available": float(rms.get("cashAvailable", 0)),
                            "net_margin_available": float(rms.get("netMarginAvailable", 0)),
                            "margin_utilized": float(rms.get("marginUtilized", 0)),
                            "mtm": float(rms.get("MTM", 0)),
                            "unrealized_mtm": float(rms.get("UnrealizedMTM", 0)),
                            "realized_mtm": float(rms.get("RealizedMTM", 0)),
                            "account_id": self.client_id
                        }
                        self.cached_balance = parsed
                        self._last_balance_time = time.time()
                        return parsed
            except Exception as e:
                print(f"[XTS] Balance error: {e}")

            return self.cached_balance

xts_client = XTSInteractiveClient()
