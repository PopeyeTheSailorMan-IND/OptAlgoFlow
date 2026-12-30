from typing import List, Optional, Dict
from pydantic import BaseModel, Field

class CredentialsPayload(BaseModel):
    app_id: str
    secret_key: str
    user_id: Optional[str] = ""
    pin: Optional[str] = ""
    totp_key: Optional[str] = ""
    redirect_uri: Optional[str] = "https://trade.fyers.in/api-login/redirect-uri/index.html"
    auth_code: Optional[str] = None
    access_token: Optional[str] = None

class OrderRequest(BaseModel):
    symbol: str
    action: str  # "BUY" or "SELL"
    qty: int
    lots: int
    order_type: str = "LIMIT"   # Will use MPO (Market Protection Order)
    limit_price: Optional[float] = None
    current_ltp: float
    instrument: str  # "NIFTY" or "SENSEX"
    product_type: Optional[str] = None
    is_paper: bool = False
    tag: Optional[str] = "OptAlgoFlow"
    # Auto-Hedge parameters for SELL orders
    use_hedge: bool = False
    hedge_distance: Optional[int] = 20  # Number of strikes OTM
    strike: Optional[int] = None
    opt_type: Optional[str] = None     # "CE" or "PE"
    hedge_symbol: Optional[str] = None
    hedge_ltp: Optional[float] = 0.0

class StraddleOrderRequest(BaseModel):
    instrument: str  # "NIFTY" or "SENSEX"
    strike: int
    ce_symbol: str
    pe_symbol: str
    ce_ltp: float
    pe_ltp: float
    action: str = "SELL"  # "SELL" or "BUY"
    lots: int
    qty: Optional[int] = None
    use_hedge: bool = False
    hedge_distance: Optional[int] = 20  # Number of strikes OTM from ATM
    hedge_ce_symbol: Optional[str] = None
    hedge_pe_symbol: Optional[str] = None
    hedge_ce_ltp: Optional[float] = 0.0
    hedge_pe_ltp: Optional[float] = 0.0
    is_paper: bool = False

class StrangleOrderRequest(BaseModel):
    instrument: str  # "NIFTY" or "SENSEX"
    pe_strike: int
    ce_strike: int
    pe_symbol: str
    ce_symbol: str
    pe_ltp: float
    ce_ltp: float
    action: str = "SELL"  # "SELL" or "BUY"
    lots: int
    qty: Optional[int] = None
    use_hedge: bool = False
    hedge_distance: Optional[int] = 20  # Number of strikes OTM from each short leg
    hedge_ce_symbol: Optional[str] = None
    hedge_pe_symbol: Optional[str] = None
    hedge_ce_ltp: Optional[float] = 0.0
    hedge_pe_ltp: Optional[float] = 0.0
    is_paper: bool = False

class StrikeRow(BaseModel):
    strike: int
    is_atm: bool = False
    
    # CE Side
    ce_symbol: str
    ce_low: float
    ce_high: float
    ce_ltp: float
    ce_prev_close: float
    ce_atp: float = 0.0
    ce_volume: int = 0
    ce_oi: int = 0
    
    # PE Side
    pe_symbol: str
    pe_low: float
    pe_high: float
    pe_ltp: float
    pe_prev_close: float
    pe_atp: float = 0.0
    pe_volume: int = 0
    pe_oi: int = 0
    
    # Straddle Metrics
    straddle_ltp: float
    straddle_vwap: float = 0.0
    straddle_prev_close: float
    straddle_decay_pts: float
    straddle_decay_pct: float
    straddle_3m_change_pts: float = 0.0
    straddle_3m_change_pct: float = 0.0
    straddle_3m_ref_ltp: float = 0.0
    straddle_3m_ref_time: str = ""
    straddle_3m_window_sec: int = 0
    ce_3m_ref_ltp: float = 0.0
    pe_3m_ref_ltp: float = 0.0

class PositionItem(BaseModel):
    id: str
    symbol: str
    instrument: str
    option_type: str  # "CE", "PE", or "FUT"
    strike: Optional[int] = None
    action: str       # "BUY" or "SELL"
    qty: int
    lots: int
    avg_price: float
    bep: Optional[float] = None
    ltp: float
    pnl: float
    pnl_pct: float
    product_type: str
    is_paper: bool = True
    strategy_tag: Optional[str] = "MANUAL"
    target: Optional[float] = None
    target_lots: Optional[int] = None
    sl: Optional[float] = None
    sl_lots: Optional[int] = None

class RollPositionRequest(BaseModel):
    symbol: str
    target_symbol: str
    action: str  # "BUY" or "SELL"
    qty: int
    lots: int
    current_ltp: float
    target_ltp: float
    instrument: str
    is_paper: bool = False

class TargetSLRequest(BaseModel):
    symbol: str
    target: Optional[float] = None
    target_lots: Optional[int] = None
    sl: Optional[float] = None
    sl_lots: Optional[int] = None
    clear_target: bool = False
    clear_sl: bool = False
    is_paper: bool = False

class PaperMarginRequest(BaseModel):
    margin: float

class GlobalMtmTargetSLRequest(BaseModel):
    target_mtm: Optional[float] = None
    sl_mtm: Optional[float] = None
    target_pct: Optional[int] = 100
    sl_pct: Optional[int] = 100
    is_paper: bool = False

class GlobalAtmPriceRuleRequest(BaseModel):
    enabled: bool = True
    instrument: str = "NIFTY"  # "NIFTY" or "SENSEX"
    direction: str = "BELOW"   # "BELOW" (<=) or "ABOVE" (>=)
    trigger_price: Optional[float] = None
    pct: Optional[int] = 100   # 1..100
    scope: str = "ALL"         # "ALL" or "INDEX"
    is_paper: bool = False

class StraddleRuleRequest(BaseModel):
    instrument: str  # "NIFTY" or "SENSEX"
    strike: int
    ce_symbol: str
    pe_symbol: str
    rule_type: str  # "TARGET" or "SL"
    trigger_price: float
    lots: int
    book_hedges: bool = True
    hedge_distance: Optional[int] = 20
    hedge_ce_symbol: Optional[str] = None
    hedge_pe_symbol: Optional[str] = None
    is_paper: bool = False

class StraddleRuleDeleteRequest(BaseModel):
    rule_id: str

class StraddleBookNowRequest(BaseModel):
    instrument: str
    strike: int
    ce_symbol: str
    pe_symbol: str
    lots: int
    ce_ltp: Optional[float] = 0.0
    pe_ltp: Optional[float] = 0.0
    book_hedges: bool = True
    hedge_distance: Optional[int] = 20
    hedge_ce_symbol: Optional[str] = None
    hedge_pe_symbol: Optional[str] = None
    is_paper: bool = False

class StrangleRuleRequest(BaseModel):
    instrument: str  # "NIFTY" or "SENSEX"
    pe_strike: int
    ce_strike: int
    ce_symbol: str
    pe_symbol: str
    rule_type: str  # "TARGET" or "SL"
    trigger_price: float
    lots: int
    book_hedges: bool = True
    hedge_distance: Optional[int] = 20
    hedge_ce_symbol: Optional[str] = None
    hedge_pe_symbol: Optional[str] = None
    is_paper: bool = False

class StrangleRuleDeleteRequest(BaseModel):
    rule_id: str

class StrangleBookNowRequest(BaseModel):
    instrument: str
    pe_strike: int
    ce_strike: int
    ce_symbol: str
    pe_symbol: str
    lots: int
    ce_ltp: Optional[float] = 0.0
    pe_ltp: Optional[float] = 0.0
    book_hedges: bool = True
    hedge_distance: Optional[int] = 20
    hedge_ce_symbol: Optional[str] = None
    hedge_pe_symbol: Optional[str] = None
    is_paper: bool = False

class SelectedPositionBookItem(BaseModel):
    id: Optional[str] = None
    symbol: str
    lots: Optional[int] = None

class SquareOffSelectedRequest(BaseModel):
    items: List[SelectedPositionBookItem] = []
    symbols: List[str] = []
    pct: Optional[int] = None
    is_paper: bool = True

class MarketOverview(BaseModel):
    instrument: str   # "NIFTY" or "SENSEX"
    spot_symbol: str
    spot_ltp: float
    spot_change: float
    spot_change_pct: float
    spot_high: float
    spot_low: float
    atm_strike: int
    spot_atm_strike: Optional[int] = None
    synthetic_future: Optional[float] = None
    atm_straddle_ltp: Optional[float] = None
    atm_ce_ltp: Optional[float] = None
    atm_pe_ltp: Optional[float] = None
    lowest_atm_strike: Optional[int] = None
    lowest_atm_straddle_ltp: Optional[float] = None
    lowest_atm_ce_ltp: Optional[float] = None
    lowest_atm_pe_ltp: Optional[float] = None
    lowest_atm_straddle_3m_change_pts: Optional[float] = 0.0
    lowest_atm_straddle_3m_change_pct: Optional[float] = 0.0
    lowest_atm_straddle_3m_ref_ltp: Optional[float] = 0.0
    lowest_atm_straddle_3m_ref_time: Optional[str] = ""
    lowest_atm_straddle_3m_window_sec: Optional[int] = 0
    lowest_atm_straddle_day_low: Optional[float] = None
    lowest_atm_straddle_day_low_strike: Optional[int] = None
    lowest_atm_straddle_day_low_time: Optional[str] = ""
    lowest_atm_straddle_is_day_low: bool = False
    expiry: str
    available_expiries: List[str] = []
    is_market_closed: bool = False
    last_saved_time: Optional[str] = None
