import asyncio
import hashlib
import json
import os
import time
from datetime import datetime, date
from pathlib import Path
from typing import Optional, Tuple
import pyotp
import httpx

from config import settings
from fyers_http import build_ssl_context, resilient_fyers_request

TOKEN_FILE = Path(__file__).resolve().parent / ".fyers_token.json"

class FyersAuthManager:
    def __init__(self):
        self.access_token: Optional[str] = None
        self.token_date: Optional[str] = None
        self.load_cached_token()

    def load_cached_token(self) -> Optional[str]:
        """Loads cached token if it was generated today."""
        if TOKEN_FILE.exists():
            try:
                with open(TOKEN_FILE, "r") as f:
                    data = json.load(f)
                    saved_date = data.get("date")
                    saved_token = data.get("access_token")
                    today_str = str(date.today())
                    if saved_date == today_str and saved_token:
                        self.access_token = saved_token
                        self.token_date = saved_date
                        return saved_token
            except Exception as e:
                print(f"[AUTH] Error reading cached token: {e}")
        return None

    def save_token(self, token: str):
        self.access_token = token
        self.token_date = str(date.today())
        with open(TOKEN_FILE, "w") as f:
            json.dump({
                "access_token": token,
                "date": self.token_date,
                "created_at": datetime.now().isoformat()
            }, f, indent=2)
        print(f"[AUTH] Token cached successfully for {self.token_date}")

    async def generate_token_automated(
        self,
        app_id: Optional[str] = None,
        secret_key: Optional[str] = None,
        user_id: Optional[str] = None,
        pin: Optional[str] = None,
        totp_key: Optional[str] = None,
        redirect_uri: Optional[str] = None
    ) -> Tuple[bool, str]:
        """
        Automates FYERS 2FA TOTP login flow:
        1. Generates TOTP code using pyotp.
        2. Sends login credentials and TOTP to FYERS auth API.
        3. Obtains auth code from redirect URI.
        4. Exchanges auth code for access token via FyersModel.
        """
        app_id = app_id or settings.FYERS_APP_ID
        secret_key = secret_key or settings.FYERS_SECRET_KEY
        user_id = user_id or settings.FYERS_USER_ID
        pin = pin or settings.FYERS_PIN
        totp_key = totp_key or settings.FYERS_TOTP_KEY
        redirect_uri = redirect_uri or settings.FYERS_REDIRECT_URI

        if not (app_id and secret_key and user_id and pin and totp_key):
            return False, "Missing credentials. Required: App ID, Secret Key, User ID, PIN, and TOTP Key."

        # Clean app id (strip -100 if present for some endpoints)
        client_id_prefix = app_id.split("-")[0] if "-" in app_id else app_id

        try:
            totp = pyotp.TOTP(totp_key.replace(" ", "").strip())
            totp_code = totp.now()

            async with httpx.AsyncClient(timeout=15.0, verify=build_ssl_context()) as client:
                # Step 1: Send Login OTP / Verify TOTP
                verify_totp_url = "https://api-t2.fyers.in/vagator/v2/verify_otp"
                headers = {
                    "Content-Type": "application/json",
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
                }
                payload_totp = {
                    "fy_id": user_id,
                    "app_id": "2",
                    "otp": totp_code
                }
                
                resp_totp = await client.post(verify_totp_url, json=payload_totp, headers=headers)
                totp_data = resp_totp.json()
                
                if totp_data.get("s") != "ok":
                    return False, f"TOTP Verification failed: {totp_data.get('message', 'Unknown error')}"

                request_key = totp_data.get("request_key")

                # Step 2: Verify PIN
                verify_pin_url = "https://api-t2.fyers.in/vagator/v2/verify_pin"
                payload_pin = {
                    "fyers_id": user_id,
                    "app_id": "2",
                    "pin": pin,
                    "request_key": request_key,
                    "identity_type": "pin"
                }
                resp_pin = await client.post(verify_pin_url, json=payload_pin, headers=headers)
                pin_data = resp_pin.json()

                if pin_data.get("s") != "ok":
                    return False, f"PIN Verification failed: {pin_data.get('message', 'Unknown error')}"

                access_token_bearer = pin_data.get("data", {}).get("access_token")

                # Step 3: Get Auth Code using session token
                token_url = "https://api-t1.fyers.in/api/v3/token"
                headers_token = {
                    "Authorization": f"Bearer {access_token_bearer}",
                    "Content-Type": "application/json"
                }
                payload_token = {
                    "fyers_id": user_id,
                    "app_id": client_id_prefix,
                    "redirect_uri": redirect_uri,
                    "appType": "100",
                    "code_challenge": "",
                    "state": "OptAlgoFlowState",
                    "scope": "",
                    "nonce": "",
                    "response_type": "code",
                    "create_cookie": True
                }
                resp_token = await client.post(token_url, json=payload_token, headers=headers_token)
                token_res = resp_token.json()
                
                auth_code = token_res.get("Url", "").split("auth_code=")[-1].split("&")[0]
                if not auth_code:
                    return False, f"Failed to retrieve auth_code: {token_res.get('message', 'Empty auth code')}"

                # Step 4: Exchange auth_code for final API access token
                response = await asyncio.to_thread(
                    self._exchange_auth_code,
                    auth_code,
                    app_id,
                    secret_key,
                )
                
                if response.get("s") == "ok":
                    final_token = response.get("access_token")
                    self.save_token(final_token)
                    return True, final_token
                else:
                    return False, f"Token generation failed: {response.get('message', 'Error exchanging code')}"

        except Exception as e:
            return False, f"Automated authentication failed with exception: {str(e)}"

    def _exchange_auth_code(self, auth_code: str, app_id: str, secret_key: str) -> dict:
        """Exchanges a FYERS OAuth auth_code for an access token via resilient HTTPS."""
        url = "https://api-t1.fyers.in/api/v3/validate-authcode"
        app_id_hash = hashlib.sha256(f"{app_id}:{secret_key}".encode()).hexdigest()
        payload = {
            "grant_type": "authorization_code",
            "appIdHash": app_id_hash,
            "code": auth_code,
        }
        return resilient_fyers_request("POST", url, json_data=payload, timeout=15.0, retry_on_read_error=True)

    def exchange_manual_auth_code(self, auth_code: str, app_id: Optional[str] = None, secret_key: Optional[str] = None) -> Tuple[bool, str]:
        """Direct exchange if user prefers web login redirect."""
        try:
            resolved_app_id = app_id or settings.FYERS_APP_ID
            resolved_secret = secret_key or settings.FYERS_SECRET_KEY
            res = self._exchange_auth_code(auth_code, resolved_app_id, resolved_secret)
            if res.get("s") == "ok":
                token = res.get("access_token")
                if not token:
                    return False, "FYERS returned ok status without an access_token"
                self.save_token(token)
                return True, token
            return False, res.get("message", "Error exchanging code")
        except Exception as e:
            return False, str(e)

auth_manager = FyersAuthManager()
