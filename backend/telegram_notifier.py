import httpx
from typing import Optional
from config import settings

class TelegramNotifier:
    def __init__(self):
        self.bot_token = settings.TELEGRAM_BOT_TOKEN
        self.chat_id = settings.TELEGRAM_CHAT_ID
        self.enabled = settings.TELEGRAM_ENABLED

    async def send_message(self, text: str) -> bool:
        if not self.enabled:
            return False
        if not (self.bot_token and self.chat_id):
            return False
        
        url = f"https://api.telegram.org/bot{self.bot_token}/sendMessage"
        payload = {
            "chat_id": self.chat_id,
            "text": text,
            "parse_mode": "HTML"
        }
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                res = await client.post(url, json=payload)
                return res.status_code == 200
        except Exception as e:
            print(f"[TELEGRAM] Failed to send alert: {e}")
            return False

    def notify_trade_event(self, event_title: str, details: dict):
        if not self.enabled:
            return
        lines = [f"⚡ <b>{event_title}</b>"]
        for k, v in details.items():
            lines.append(f"• <b>{k}</b>: {v}")
        html = "\n".join(lines)
        import asyncio
        try:
            asyncio.create_task(self.send_message(html))
        except Exception:
            pass

telegram_notifier = TelegramNotifier()
