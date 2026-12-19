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
        # Last positions fetch outcome: "UNKNOWN" | "OK" | "EMPTY" | "FAILED"
        self.last_positions_status: str = "UNKNOWN"
        self.last_positions_error: str = ""
        self.last_positions_success_at: float = 0.0
        self._last_orders_time: float = 0.0
        self.cached_orders: List[Dict] = []
        self._last_trades_time: float = 0.0
        self.cached_trades: List[Dict] = []
        self._balance_lock = asyncio.Lock()
        self._positions_lock = asyncio.Lock()
        self._orders_lock = asyncio.Lock()
        self._trades_lock = asyncio.Lock()
        self._login_lock = asyncio.Lock()
        self._last_login_success_at: float = 0.0
        self._is_dealer_account: Optional[bool] = None
        self._http_client: Optional[httpx.AsyncClient] = None
        self._order_http_client: Optional[httpx.AsyncClient] = None
        self._order_warm_lock = asyncio.Lock()
        self._last_order_http_at: float = 0.0

    def _get_client(self) -> httpx.AsyncClient:
        if self._http_client is None or self._http_client.is_closed:
            self._http_client = httpx.AsyncClient(
                timeout=httpx.Timeout(connect=2.0, read=6.0, write=3.0, pool=3.0),
                limits=httpx.Limits(max_keepalive_connections=15, max_connections=30, keepalive_expiry=300.0)
            )
        return self._http_client

    def _get_order_client(self) -> httpx.AsyncClient:
        if self._order_http_client is None or self._order_http_client.is_closed:
            self._order_http_client = httpx.AsyncClient(
                timeout=httpx.Timeout(connect=1.5, read=6.0, write=2.0, pool=2.0),
                limits=httpx.Limits(max_keepalive_connections=25, max_connections=50, keepalive_expiry=300.0)
            )
        return self._order_http_client

    async def warm_order_client(self, force: bool = False) -> bool:
        """
        Pre-warms the dedicated order HTTP connection pool so the very first order
        (including 09:15:01 market open) fires immediately over an already-open TCP socket.
        """
        if not self.is_connected or not self.token:
            return False
        now = time.time()
        if (
            not force
            and self._order_http_client is not None
            and not self._order_http_client.is_closed
            and (now - self._last_order_http_at) < 45.0
        ):
            return True
        if self._order_warm_lock.locked():
            return False
        async with self._order_warm_lock:
            now = time.time()
            if (
                not force
                and self._order_http_client is not None
                and not self._order_http_client.is_closed
                and (now - self._last_order_http_at) < 45.0
            ):
                return True
            try:
                client = self._get_order_client()
                url = self._get_interactive_url(f"user/balance?clientID={self.client_id}")
                res = await client.get(url, headers=self._get_headers())
                self._last_order_http_at = time.time()
                return res.status_code == 200
            except Exception:
                await self._reset_order_client()
                return False

    async def _reset_order_client(self) -> None:
        old = self._order_http_client
        self._order_http_client = None
        if old is not None and not old.is_closed:
            try:
                await old.aclose()
            except Exception:
                pass

    @staticmethod
    def _safe_json(res: httpx.Response) -> Dict:
        try:
            data = res.json()
            return data if isinstance(data, dict) else {"raw": data}
        except Exception:
            return {
                "type": "error",
                "description": f"HTTP {res.status_code}: {(res.text or '').strip()[:200] or 'Invalid JSON response'}"
            }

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
                        
                        # Refresh balance & positions and pre-warm order HTTP pool in background
                        asyncio.create_task(self.get_balance(force=True))
                        asyncio.create_task(self.get_positions(force=True))
                        asyncio.create_task(self.warm_order_client(force=True))
                        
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

    def _get_order_client_code(self) -> str:
        """Resolves clientID for XTS order placement/cancellation (PRO logins use '*****')."""
        is_pro = (
            getattr(self, "is_pro_client", False)
            or str(self.client_id).upper().startswith("PRO")
            or settings.XTS_IX_PRO_PLACEHOLDER_CLIENT_ID == "*****"
        )
        return "*****" if is_pro else (settings.XTS_IX_PRO_PLACEHOLDER_CLIENT_ID or self.client_id)

    @staticmethod
    def _is_token_error(resp_obj, data_obj: Dict) -> bool:
        return (
            resp_obj.status_code == 401
            or data_obj.get("code") in ("e-token-0002", "e-session-0001", "e-token-0001", "e-token-0003")
            or "token" in str(data_obj.get("description", "")).lower()
        )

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
        client_code = self._get_order_client_code()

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

        t0 = time.perf_counter()
        try:
            res = None
            data: Dict = {}
            for attempt in range(3):
                client = self._get_order_client()
                try:
                    res = await client.post(url, json=payload, headers=self._get_headers())
                    self._last_order_http_at = time.time()
                except (
                    httpx.ConnectError,
                    httpx.ConnectTimeout,
                    httpx.RemoteProtocolError,
                    httpx.WriteTimeout,
                    httpx.PoolTimeout,
                ) as net_err:
                    # Stale keepalive socket or transient connect drop: reset pool and retry immediately (0ms wait)
                    await self._reset_order_client()
                    if attempt < 2:
                        continue
                    elapsed_ms = (time.perf_counter() - t0) * 1000.0
                    print(f"[XTS] Order connect failed in {elapsed_ms:.1f}ms: {type(net_err).__name__}: {net_err}")
                    return {"success": False, "message": f"XTS connection error: {type(net_err).__name__}: {net_err}"}

                data = self._safe_json(res)
                if res.status_code == 429 and attempt < 2:
                    await asyncio.sleep(0.12 * (attempt + 1))
                    continue
                if self._is_token_error(res, data) and attempt < 2:
                    login_res = await self.login()
                    if login_res.get("success"):
                        continue
                break

            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            if data.get("type") == "success":
                app_order_id = data.get("result", {}).get("AppOrderID")
                self._last_positions_time = 0.0  # Immediately bust positions cache on order placement
                self._last_orders_time = 0.0
                print(
                    f"[XTS] Order placed in {elapsed_ms:.1f}ms: "
                    f"{symbol_name or exchange_instrument_id} {order_side.upper()} {order_quantity} (AppOrderID={app_order_id})"
                )
                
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
                    "elapsed_ms": round(elapsed_ms, 1),
                    "data": data
                }
            err_msg = data.get("description") or (f"HTTP {res.status_code}" if res is not None else "Order placement failed")
            print(f"[XTS] Order rejected in {elapsed_ms:.1f}ms: {symbol_name or exchange_instrument_id} -> {err_msg}")
            return {"success": False, "message": err_msg, "elapsed_ms": round(elapsed_ms, 1), "data": data}
        except Exception as e:
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            print(f"[XTS] Order exception in {elapsed_ms:.1f}ms: {type(e).__name__}: {e}")
            return {"success": False, "message": f"{type(e).__name__}: {e}" if str(e) == "" else str(e)}

    @staticmethod
    def parse_order_record(order: Dict) -> Dict:
        """Normalizes raw XTS orderbook record into standard status, filled qty, and avg fill price."""
        raw_status = str(order.get("OrderStatus") or "").strip()
        upper_status = raw_status.upper().replace(" ", "")
        order_qty = int(float(order.get("OrderQuantity") or 0))
        filled_qty = int(float(order.get("CumulativeQuantity") or order.get("TradedQuantity") or 0))
        leaves_qty = int(float(order.get("LeavesQuantity") or max(0, order_qty - filled_qty)))
        avg_price = float(
            order.get("OrderAverageTradedPrice")
            or order.get("AverageTradedPrice")
            or 0.0
        )
        limit_price = float(order.get("OrderPrice") or 0.0)

        if upper_status in ("FILLED", "COMPLETE", "TRADED"):
            norm_status = "FILLED"
        elif upper_status in ("PARTIALLYFILLED", "PARTIALLYTRADED"):
            norm_status = "PARTIALLY_FILLED"
        elif upper_status in ("CANCELLED", "CANCELED"):
            norm_status = "CANCELLED"
        elif upper_status in ("REJECTED", "FAILED"):
            norm_status = "REJECTED"
        elif upper_status in ("NEW", "OPEN", "PENDINGNEW", "REPLACED", "PENDINGREPLACE", "TRIGGERPENDING"):
            norm_status = "OPEN"
        else:
            norm_status = upper_status or "UNKNOWN"

        return {
            "app_order_id": int(order.get("AppOrderID") or 0),
            "exchange_order_id": str(order.get("ExchangeOrderID") or ""),
            "symbol": str(order.get("TradingSymbol") or ""),
            "exchange_segment": str(order.get("ExchangeSegment") or ""),
            "side": str(order.get("OrderSide") or "").upper(),
            "order_type": str(order.get("OrderType") or "").upper(),
            "product_type": str(order.get("ProductType") or "").upper(),
            "status": norm_status,
            "raw_status": raw_status,
            "order_qty": order_qty,
            "filled_qty": filled_qty,
            "leaves_qty": leaves_qty,
            "avg_price": round(avg_price, 4),
            "limit_price": round(limit_price, 4),
            "order_time": str(
                order.get("LastUpdateDateTime")
                or order.get("OrderGeneratedDateTime")
                or order.get("ExchangeTransactTime")
                or ""
            ),
            "reject_reason": str(order.get("CancelRejectReason") or ""),
            "raw": order,
        }

    @staticmethod
    def parse_trade_record(trade: Dict) -> Dict:
        """Normalizes raw XTS tradebook record into standard trade execution fields."""
        traded_qty = int(
            float(
                trade.get("LastTradedQuantity")
                or trade.get("TradedQuantity")
                or trade.get("CumulativeQuantity")
                or trade.get("OrderQuantity")
                or 0
            )
        )
        traded_price = float(
            trade.get("LastTradedPrice")
            or trade.get("ExecutionPrice")
            or trade.get("TradedPrice")
            or trade.get("OrderAverageTradedPrice")
            or trade.get("OrderPrice")
            or 0.0
        )
        return {
            "trade_id": str(
                trade.get("ExecutionID")
                or trade.get("TradeID")
                or trade.get("ExchangeTradeID")
                or ""
            ),
            "app_order_id": int(trade.get("AppOrderID") or 0),
            "exchange_order_id": str(trade.get("ExchangeOrderID") or ""),
            "symbol": str(trade.get("TradingSymbol") or ""),
            "exchange_segment": str(trade.get("ExchangeSegment") or ""),
            "side": str(trade.get("OrderSide") or "").upper(),
            "order_type": str(trade.get("OrderType") or "").upper(),
            "product_type": str(trade.get("ProductType") or "").upper(),
            "filled_qty": traded_qty,
            "trade_price": round(traded_price, 4),
            "trade_value": round(traded_qty * traded_price, 2),
            "trade_time": str(
                trade.get("LastUpdateDateTime")
                or trade.get("ExchangeTransactTime")
                or trade.get("OrderGeneratedDateTime")
                or ""
            ),
            "raw": trade,
        }

    async def get_orders(self, force: bool = False) -> List[Dict]:
        """Fetches live order book from XTS Interactive API (supports dealer & client accounts)."""
        now = time.time()
        if not force and self.cached_orders and (now - self._last_orders_time < 0.35):
            return self.cached_orders

        if not self.is_connected or not self.token:
            await self.login()
            if not self.is_connected:
                return self.cached_orders

        async with self._orders_lock:
            if not force and self.cached_orders and (time.time() - self._last_orders_time < 0.35):
                return self.cached_orders

            client = self._get_client()
            dealer_failed = False

            if self._is_dealer_account is not False:
                dealer_url = self._get_interactive_url("orders/dealerorderbook")
                try:
                    res = await client.get(dealer_url, headers=self._get_headers())
                    data = res.json()
                    if self._is_token_error(res, data):
                        login_res = await self.login()
                        if login_res.get("success"):
                            res = await client.get(dealer_url, headers=self._get_headers())
                            data = res.json()
                    if data.get("type") == "success":
                        self._is_dealer_account = True
                        orders = data.get("result", []) or []
                        if self.client_id:
                            target_cid = str(self.client_id).strip().upper()
                            orders = [
                                o for o in orders
                                if not o.get("ClientID") or str(o.get("ClientID")).strip().upper() in (target_cid, "*****")
                            ]
                        self.cached_orders = orders
                        self._last_orders_time = time.time()
                        return orders
                    if data.get("code") in ("e-orders-0001", "e-portfolio-0005") or "no data" in str(data.get("description", "")).lower():
                        self._is_dealer_account = True
                        self.cached_orders = []
                        self._last_orders_time = time.time()
                        return []
                    dealer_failed = True
                except Exception as e:
                    dealer_failed = True
                    print(f"[XTS] Dealer orderbook error: {e}")

            if self._is_dealer_account and dealer_failed:
                return self.cached_orders

            url = self._get_interactive_url(f"orders?clientID={self._get_order_client_code()}")
            try:
                res = await client.get(url, headers=self._get_headers())
                data = res.json()
                if self._is_token_error(res, data):
                    login_res = await self.login()
                    if login_res.get("success"):
                        res = await client.get(url, headers=self._get_headers())
                        data = res.json()
                if data.get("type") == "success":
                    orders = data.get("result", []) or []
                    if isinstance(orders, dict):
                        orders = [orders]
                    self.cached_orders = orders
                    self._last_orders_time = time.time()
                    return orders
            except Exception as e:
                print(f"[XTS] Orderbook error: {e}")

            return self.cached_orders

    async def get_trades(self, force: bool = False) -> List[Dict]:
        """Fetches live trade book from XTS Interactive API (supports dealer & client accounts)."""
        now = time.time()
        if not force and self.cached_trades and (now - self._last_trades_time < 0.35):
            return self.cached_trades

        if not self.is_connected or not self.token:
            await self.login()
            if not self.is_connected:
                return self.cached_trades

        async with self._trades_lock:
            if not force and self.cached_trades and (time.time() - self._last_trades_time < 0.35):
                return self.cached_trades

            client = self._get_client()

            if self._is_dealer_account is not False:
                dealer_url = self._get_interactive_url("orders/dealertradebook")
                try:
                    res = await client.get(dealer_url, headers=self._get_headers())
                    data = self._safe_json(res)
                    if self._is_token_error(res, data):
                        login_res = await self.login()
                        if login_res.get("success"):
                            res = await client.get(dealer_url, headers=self._get_headers())
                            data = self._safe_json(res)
                    if data.get("type") == "success":
                        self._is_dealer_account = True
                        trades = data.get("result", []) or []
                        if isinstance(trades, dict):
                            trades = [trades]
                        if self.client_id:
                            target_cid = str(self.client_id).strip().upper()
                            trades = [
                                t for t in trades
                                if not t.get("ClientID") or str(t.get("ClientID")).strip().upper() in (target_cid, "*****")
                            ]
                        self.cached_trades = trades
                        self._last_trades_time = time.time()
                        return trades
                    if data.get("code") in ("e-orders-0001", "e-portfolio-0005") or "no data" in str(data.get("description", "")).lower():
                        self._is_dealer_account = True
                        self.cached_trades = []
                        self._last_trades_time = time.time()
                        return []
                except Exception as e:
                    print(f"[XTS] Dealer tradebook error: {e}")

            url = self._get_interactive_url(f"orders/trades?clientID={self._get_order_client_code()}")
            try:
                res = await client.get(url, headers=self._get_headers())
                data = self._safe_json(res)
                if self._is_token_error(res, data):
                    login_res = await self.login()
                    if login_res.get("success"):
                        res = await client.get(url, headers=self._get_headers())
                        data = self._safe_json(res)
                if data.get("type") == "success":
                    trades = data.get("result", []) or []
                    if isinstance(trades, dict):
                        trades = [trades]
                    self.cached_trades = trades
                    self._last_trades_time = time.time()
                    return trades
                if data.get("code") in ("e-orders-0001", "e-portfolio-0005") or "no data" in str(data.get("description", "")).lower():
                    self.cached_trades = []
                    self._last_trades_time = time.time()
                    return []
            except Exception as e:
                print(f"[XTS] Tradebook error: {e}")

            return self.cached_trades

    async def get_order_details(self, app_order_id: int, force: bool = True) -> Optional[Dict]:
        """Fetches normalized status and fill details for a single AppOrderID."""
        orders = await self.get_orders(force=force)
        target_id = int(app_order_id)
        for o in orders:
            try:
                if int(o.get("AppOrderID") or 0) == target_id:
                    return self.parse_order_record(o)
            except Exception:
                continue
        return None

    async def cancel_order(self, app_order_id: int) -> Dict:
        """Cancels an open order on XTS Interactive Gateway by AppOrderID."""
        if not self.is_connected or not self.token:
            await self.login()
            if not self.is_connected:
                return {"success": False, "message": "XTS is not authenticated."}

        client_code = self._get_order_client_code()
        url = self._get_interactive_url(f"orders?appOrderID={int(app_order_id)}&clientID={client_code}")

        try:
            res = None
            data: Dict = {}
            for attempt in range(3):
                client = self._get_order_client()
                try:
                    res = await client.delete(url, headers=self._get_headers())
                except (httpx.ConnectError, httpx.ConnectTimeout, httpx.RemoteProtocolError) as net_err:
                    await self._reset_order_client()
                    if attempt < 2:
                        continue
                    return {"success": False, "order_id": int(app_order_id), "message": f"{type(net_err).__name__}: {net_err}"}

                data = self._safe_json(res)
                if res.status_code == 429 and attempt < 2:
                    await asyncio.sleep(0.12 * (attempt + 1))
                    continue
                if self._is_token_error(res, data) and attempt < 2:
                    login_res = await self.login()
                    if login_res.get("success"):
                        continue
                break

            if data.get("type") == "success":
                self._last_orders_time = 0.0
                return {"success": True, "order_id": int(app_order_id), "data": data}
            return {
                "success": False,
                "order_id": int(app_order_id),
                "message": data.get("description", "Cancel order failed"),
                "data": data,
            }
        except Exception as e:
            return {"success": False, "order_id": int(app_order_id), "message": f"{type(e).__name__}: {e}" if str(e) == "" else str(e)}

    async def get_positions(self, force: bool = False) -> List[Dict]:
        """
        Fetches live net positions from XTS Interactive API.
        Cached with 2.5s TTL to prevent broker API flooding and latency spikes.
        """
        now = time.time()
        if not force and (now - self._last_positions_time < 0.9):
            return self.cached_positions

        if not self.is_connected or not self.token:
            await self.login()
            if not self.is_connected:
                self.last_positions_status = "FAILED"
                self.last_positions_error = "XTS broker server unreachable / not connected"
                return self.cached_positions

        if not force and self._positions_lock.locked():
            return self.cached_positions

        async with self._positions_lock:
            # Check again inside lock
            if not force and (time.time() - self._last_positions_time < 0.9):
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
                    self.last_positions_status = "OK" if positions else "EMPTY"
                    self.last_positions_success_at = time.time()
                    self.last_positions_error = ""
                    return positions
                if data.get("code") == "e-portfolio-0005":
                    self._is_dealer_account = True
                    self.cached_positions = []
                    self._last_positions_time = time.time()
                    self.last_positions_status = "EMPTY"
                    self.last_positions_success_at = time.time()
                    self.last_positions_error = ""
                    return []
                dealer_failed_transiently = True
            except Exception as e:
                dealer_failed_transiently = True
                print(f"[XTS] Dealer positions error: {e}")

            # If this is known to be a dealer account, never fall back to client endpoint
            # (which returns e-portfolio-0005 and would wipe valid cached_positions on transient errors).
            if self._is_dealer_account or dealer_failed_transiently and self.cached_positions:
                self.last_positions_status = "FAILED"
                self.last_positions_error = "XTS positions request failed (broker server off or unreachable)"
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
                        self.last_positions_status = "EMPTY"
                        self.last_positions_success_at = time.time()
                        self.last_positions_error = ""
                    return self.cached_positions if dealer_failed_transiently else []
                
                if data.get("type") == "success":
                    self._is_dealer_account = False
                    positions = data.get("result", {}).get("positionList", [])
                    self.cached_positions = positions
                    self._last_positions_time = time.time()
                    self.last_positions_status = "OK" if positions else "EMPTY"
                    self.last_positions_success_at = time.time()
                    self.last_positions_error = ""
                    return positions
            except Exception as e:
                print(f"[XTS] Positions error: {e}")

            self.last_positions_status = "FAILED"
            self.last_positions_error = "XTS positions request failed (broker server off or unreachable)"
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

        if not force and self._balance_lock.locked():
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
