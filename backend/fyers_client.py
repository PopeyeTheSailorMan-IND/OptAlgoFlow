import asyncio
import time
from typing import Optional, Dict, List
from fyers_apiv3 import fyersModel
from fyers_apiv3.FyersWebsocket import data_ws, order_ws

from config import settings
from fyers_auth import auth_manager
from fyers_http import ResilientFyersService

class FyersClientWrapper:
    def __init__(self):
        self.fyers: Optional[fyersModel.FyersModel] = None
        self.is_connected: bool = False
        self.user_profile: Dict = {}
        self.data_socket = None
        self.order_socket = None

    def initialize(self, access_token: Optional[str] = None) -> bool:
        token = access_token or auth_manager.access_token or auth_manager.load_cached_token()
        if not token:
            self.is_connected = False
            return False

        try:
            self.fyers = fyersModel.FyersModel(
                client_id=settings.FYERS_APP_ID,
                token=token,
                is_async=False,
                log_path=""
            )
            self.fyers.service = ResilientFyersService(self.fyers.api_logger, self.fyers.request_logger)
            profile_res = {}
            for attempt in range(3):
                profile_res = self.fyers.get_profile()
                if profile_res.get("s") == "ok" or profile_res.get("code") != -99:
                    break
                if attempt < 2:
                    time.sleep(0.4 * (attempt + 1))

            if profile_res.get("s") == "ok":
                self.user_profile = profile_res.get("data", {})
                self.is_connected = True
                print(f"[FYERS] Connected successfully as {self.user_profile.get('name', 'User')}")
                return True
            else:
                self.is_connected = False
                print(f"[FYERS] Failed to fetch profile: {profile_res}")
                return False
        except Exception as e:
            self.is_connected = False
            print(f"[FYERS] Initialization error: {e}")
            return False

    def get_quotes(self, symbols: List[str]) -> Dict:
        if not self.is_connected or not self.fyers:
            return {}
        try:
            data = {"symbols": ",".join(symbols)}
            return self.fyers.quotes(data=data)
        except Exception as e:
            print(f"[FYERS] Error getting quotes: {e}")
            return {}

fyers_client_wrapper = FyersClientWrapper()
