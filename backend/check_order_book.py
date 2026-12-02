import asyncio
import sys
sys.path.insert(0, 'backend')
from xts_client import xts_client

async def main():
    await xts_client.login()
    url = xts_client._get_interactive_url('orders/dealerorderbook')
    res = await xts_client._get_client().get(url, headers=xts_client._get_headers())
    data = res.json()
    orders = data.get('result', []) or []
    print(f'Total orders found: {len(orders)}')
    for idx, o in enumerate(orders):
        t = o.get('OrderGeneratedDateTime')
        side = o.get('OrderSide')
        qty = o.get('OrderQuantity')
        sym = o.get('TradingSymbol') or o.get('ExchangeInstrumentID')
        st = o.get('OrderStatus')
        rej = o.get('CancelRejectReason')
        app_id = o.get('AppOrderID')
        print(f"#{idx+1:03d} | {app_id} | {t} | {side:4} | {qty:3} | {sym} | {st} | {rej}")

if __name__ == '__main__':
    asyncio.run(main())
