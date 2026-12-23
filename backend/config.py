import os
from pathlib import Path
from pydantic_settings import BaseSettings

BASE_DIR = Path(__file__).resolve().parent

class Settings(BaseSettings):
    # FYERS API Credentials (Market Data Only)
    FYERS_APP_ID: str = "PYDZW1ZA0M-100"
    FYERS_SECRET_KEY: str = "T80R52J8OM"
    FYERS_USER_ID: str = ""
    FYERS_PIN: str = ""
    FYERS_TOTP_KEY: str = ""
    FYERS_REDIRECT_URI: str = "http://127.0.0.1:8000/api/fyers/callback"
    
    # XTS Interactive API Credentials (Execution, Positions, Margins & MTM)
    XTS_INTERACTIVE_BASE_URL: str = "http://136.233.190.210:3000/interactive"
    XTS_INTERACTIVE_API_KEY: str = "3212da4f26a95621614312"
    XTS_INTERACTIVE_API_SECRET: str = "Kqsq434#Qe"
    XTS_CLIENT_ID: str = "PRO61"
    XTS_SOURCE: str = "WEBAPI"
    XTS_IX_PRO_PLACEHOLDER_CLIENT_ID: str = "*****"
    
    # Global per-order Telegram Alerts (OFF so orders don't spam; Bias Coach uses its own TG toggle)
    TELEGRAM_BOT_TOKEN: str = "8963862998:AAFNEp3mBDCdOKYszzCJds_zdusvCar37ms"
    TELEGRAM_CHAT_ID: str = "8380241417"
    TELEGRAM_ENABLED: bool = False

    # App Settings
    HOST: str = "127.0.0.1"
    PORT: int = 8000
    DEBUG: bool = True
    
    # Trading Defaults
    DEFAULT_UNIVERSAL_LOTS: int = 1
    MPO_PERCENTAGE: float = 0.15  # 15% Market Protection buffer
    
    # Lot Sizes & Freeze Limits
    LOT_SIZES: dict = {
        "NIFTY": 65,     # Revised NIFTY Lot Size: 65
        "SENSEX": 20     # Revised SENSEX Lot Size: 20
    }
    
    FREEZE_LIMITS: dict = {
        "NIFTY": 1625,   # Auto-slicing threshold: single order up to 1625 qty (25 lots * 65); sliced only above 1625
        "SENSEX": 1000   # Auto-slicing threshold: single order up to 1000 qty (50 lots * 20); sliced only above 1000
    }
    
    # Product Types requested by user
    # NIFTY: DAY (INTRADAY)
    # SENSEX: EOS (INTRADAY)
    PRODUCT_TYPES: dict = {
        "NIFTY": "INTRADAY",
        "SENSEX": "INTRADAY"
    }
    
    # Hedge Offset (Strikes away from ATM for margin benefit)
    DEFAULT_HEDGE_OFFSET_STRIKES: int = 20

    class Config:
        env_file = str(BASE_DIR / ".env")
        env_file_encoding = "utf-8"
        extra = "allow"

settings = Settings()
