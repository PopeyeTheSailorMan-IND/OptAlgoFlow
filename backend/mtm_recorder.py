"""
OptAlgoFlow - Intraday MTM Recorder Engine
Records MTM (Total, Unrealized, Realized, Open Legs) continuously throughout the intraday session.
Persists history to disk so that browser refreshes, reconnects, or server restarts preserve
the full intraday trajectory. Automatically archives and rotates on date change.
"""

import os
import json
import time
import threading
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Dict, List, Optional

IST = timezone(timedelta(hours=5, minutes=30))

class MtmRecorder:
    def __init__(self, data_dir: Optional[Path] = None):
        if data_dir is None:
            self.data_dir = Path(__file__).resolve().parent / "data"
        else:
            self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)

        self.history_file = self.data_dir / "mtm_history.json"
        self._lock = threading.Lock()
        self._disk_write_lock = threading.Lock()

        self.live_points: List[Dict] = []
        self.paper_points: List[Dict] = []
        self.current_date: str = datetime.now(IST).strftime("%Y-%m-%d")

        self.last_recorded_ts: float = 0.0
        self.min_recording_interval_sec: float = 2.0  # Record at most every 2 seconds
        self.heartbeat_interval_sec: float = 15.0     # Record at least every 15s even if MTM is unchanged
        self.last_disk_flush_ts: float = 0.0
        self.disk_flush_interval_sec: float = 30.0    # Persist to disk every 30s (full buffer stays in RAM)

        # Last values to detect meaningful changes
        self._last_live_total: Optional[float] = None
        self._last_paper_total: Optional[float] = None
        self._last_live_legs: int = 0
        self._last_paper_legs: int = 0

        self._load_from_disk()

    def _get_current_ist(self) -> datetime:
        return datetime.now(IST)

    def _archive_previous_day_and_reset(self, new_date: str):
        """Archives existing file to mtm_history_{prev_date}.json and resets for new day."""
        if self.live_points or self.paper_points:
            archive_path = self.data_dir / f"mtm_history_{self.current_date}.json"
            try:
                payload = {
                    "date": self.current_date,
                    "archived_at": self._get_current_ist().isoformat(),
                    "live": self.live_points,
                    "paper": self.paper_points
                }
                with open(archive_path, "w", encoding="utf-8") as f:
                    json.dump(payload, f, indent=2)
                print(f"[MtmRecorder] Archived previous day ({self.current_date}) MTM history to {archive_path.name}")
            except Exception as e:
                print(f"[MtmRecorder] Error archiving previous day MTM history: {e}")

        self.current_date = new_date
        self.live_points = []
        self.paper_points = []
        self._last_live_total = None
        self._last_paper_total = None
        self._last_live_legs = 0
        self._last_paper_legs = 0
        self.flush_to_disk(force=True)

    def _load_from_disk(self):
        """Loads intraday MTM history from disk on startup."""
        today_date = self._get_current_ist().strftime("%Y-%m-%d")
        if not self.history_file.exists():
            self.current_date = today_date
            self.live_points = []
            self.paper_points = []
            return

        try:
            with open(self.history_file, "r", encoding="utf-8") as f:
                data = json.load(f)

            file_date = data.get("date", today_date)
            if file_date != today_date:
                # Previous day data -> archive and start fresh
                self.current_date = file_date
                self.live_points = data.get("live", [])
                self.paper_points = data.get("paper", [])
                self._archive_previous_day_and_reset(today_date)
            else:
                self.current_date = today_date
                self.live_points = data.get("live", [])
                self.paper_points = data.get("paper", [])
                print(f"[MtmRecorder] Restored intraday MTM history: {len(self.live_points)} live points, {len(self.paper_points)} paper points for {today_date}")
        except Exception as e:
            print(f"[MtmRecorder] Warning: Could not parse {self.history_file}: {e}")
            self.current_date = today_date
            self.live_points = []
            self.paper_points = []

    def flush_to_disk(self, force: bool = False):
        """Writes current memory buffers to mtm_history.json atomically and thread-safely."""
        with self._lock:
            now = time.time()
            if not force and (now - self.last_disk_flush_ts) < self.disk_flush_interval_sec:
                return
            self.last_disk_flush_ts = now
            payload = {
                "date": self.current_date,
                "updated_at": self._get_current_ist().isoformat(),
                "live": list(self.live_points),
                "paper": list(self.paper_points)
            }

        with self._disk_write_lock:
            tmp_file = self.data_dir / "mtm_history.tmp"
            try:
                with open(tmp_file, "w", encoding="utf-8") as f:
                    json.dump(payload, f)
                os.replace(tmp_file, self.history_file)
            except Exception as e:
                if tmp_file.exists():
                    try:
                        tmp_file.unlink()
                    except Exception:
                        pass
                print(f"[MtmRecorder] Error writing to {self.history_file}: {e}")

    def record_snapshot(self, mtm_live: Dict, mtm_paper: Dict, force: bool = False, flush: bool = True) -> Optional[Dict]:
        """
        Records a snapshot of MTM for both Live broker and Paper trading.
        Throttled to avoid unnecessary storage while maintaining high granularity.
        Returns the new snapshot dict if recorded, else None.
        """
        now_dt = self._get_current_ist()
        today_date = now_dt.strftime("%Y-%m-%d")

        # Check date rollover
        if today_date != self.current_date:
            self._archive_previous_day_and_reset(today_date)

        now_ts = time.time()
        time_elapsed = now_ts - self.last_recorded_ts

        live_total = float(mtm_live.get("total_pnl", 0.0) or 0.0)
        paper_total = float(mtm_paper.get("total_pnl", 0.0) or 0.0)
        live_legs = int(mtm_live.get("open_positions_count", 0) or 0)
        paper_legs = int(mtm_paper.get("open_positions_count", 0) or 0)

        # Determine if we should record:
        # 1. Force requested (e.g. on order fill, square off)
        # 2. Or at least min_recording_interval_sec has passed AND:
        #    a) Live or paper MTM changed by >= Rs 1.0
        #    b) Open position legs count changed
        #    c) Or heartbeat_interval_sec has passed (to keep chart moving)
        should_record = False
        if force or not self.live_points:
            should_record = True
        elif time_elapsed >= self.min_recording_interval_sec:
            live_diff = abs(live_total - (self._last_live_total if self._last_live_total is not None else live_total))
            paper_diff = abs(paper_total - (self._last_paper_total if self._last_paper_total is not None else paper_total))
            legs_changed = (live_legs != self._last_live_legs) or (paper_legs != self._last_paper_legs)

            if live_diff >= 1.0 or paper_diff >= 1.0 or legs_changed or time_elapsed >= self.heartbeat_interval_sec:
                should_record = True

        if not should_record:
            return None

        self.last_recorded_ts = now_ts
        self._last_live_total = live_total
        self._last_paper_total = paper_total
        self._last_live_legs = live_legs
        self._last_paper_legs = paper_legs

        time_str = now_dt.strftime("%H:%M:%S")
        ts_sec = int(now_dt.timestamp())

        live_point = {
            "t": time_str,
            "ts": ts_sec,
            "total": round(live_total, 2),
            "unrealized": round(float(mtm_live.get("unrealized_pnl", 0.0) or 0.0), 2),
            "realized": round(float(mtm_live.get("realized_pnl", 0.0) or 0.0), 2),
            "open_legs": live_legs
        }

        paper_point = {
            "t": time_str,
            "ts": ts_sec,
            "total": round(paper_total, 2),
            "unrealized": round(float(mtm_paper.get("unrealized_pnl", 0.0) or 0.0), 2),
            "realized": round(float(mtm_paper.get("realized_pnl", 0.0) or 0.0), 2),
            "open_legs": paper_legs
        }

        with self._lock:
            self.live_points.append(live_point)
            self.paper_points.append(paper_point)

        # Trigger periodic disk flush when requested
        if flush:
            self.flush_to_disk()

        return {
            "time": time_str,
            "ts": ts_sec,
            "live": live_point,
            "paper": paper_point
        }

    def record_closing_snapshot(self, mtm_live: Dict, mtm_paper: Dict, label: str = "CLOSE") -> Dict:
        """
        Overwrites the day's final closing MTM point (post-market NSE/BSE adjusted price sync).
        Replaces the last point if it is already a closing sync point or >= 15:45:00 IST,
        otherwise appends a new closing point, then flushes immediately to disk.
        """
        now_dt = self._get_current_ist()
        today_date = now_dt.strftime("%Y-%m-%d")
        if today_date != self.current_date:
            self._archive_previous_day_and_reset(today_date)

        time_str = now_dt.strftime("%H:%M:%S")
        ts_sec = int(now_dt.timestamp())

        def _build_point(mtm_obj: Dict) -> Dict:
            return {
                "t": time_str,
                "ts": ts_sec,
                "total": round(float(mtm_obj.get("total_pnl", 0.0) or 0.0), 2),
                "unrealized": round(float(mtm_obj.get("unrealized_pnl", 0.0) or 0.0), 2),
                "realized": round(float(mtm_obj.get("realized_pnl", 0.0) or 0.0), 2),
                "open_legs": int(mtm_obj.get("open_positions_count", 0) or 0),
                "is_closing_sync": True,
                "closing_label": label,
            }

        live_point = _build_point(mtm_live)
        paper_point = _build_point(mtm_paper)

        def _upsert_last(arr: List[Dict], pt: Dict) -> None:
            if arr:
                last = arr[-1]
                last_t = str(last.get("t") or "")
                if last.get("is_closing_sync") or last_t >= "15:45:00":
                    arr[-1] = pt
                    return
            arr.append(pt)

        with self._lock:
            _upsert_last(self.live_points, live_point)
            _upsert_last(self.paper_points, paper_point)
            self._last_live_total = live_point["total"]
            self._last_paper_total = paper_point["total"]
            self._last_live_legs = live_point["open_legs"]
            self._last_paper_legs = paper_point["open_legs"]
            self.last_recorded_ts = time.time()

        self.flush_to_disk(force=True)
        return {
            "time": time_str,
            "ts": ts_sec,
            "live": live_point,
            "paper": paper_point,
        }

    def get_history(self, is_paper: bool = False, limit: Optional[int] = None) -> Dict:
        """
        Retrieves full intraday history for live or paper trading along with summary KPIs.
        """
        points = self.paper_points if is_paper else self.live_points
        if limit is not None and limit > 0 and len(points) > limit:
            points = points[-limit:]

        current_val = points[-1]["total"] if points else 0.0
        max_profit = max((p["total"] for p in points), default=0.0)
        max_drawdown = min((p["total"] for p in points), default=0.0)
        realized_val = points[-1]["realized"] if points else 0.0
        unrealized_val = points[-1]["unrealized"] if points else 0.0
        open_legs = points[-1]["open_legs"] if points else 0
        start_time = points[0]["t"] if points else "--"
        last_time = points[-1]["t"] if points else "--"

        return {
            "success": True,
            "date": self.current_date,
            "is_paper": is_paper,
            "count": len(points),
            "data": points,
            "summary": {
                "current": current_val,
                "max_profit": max_profit,
                "max_drawdown": max_drawdown,
                "realized": realized_val,
                "unrealized": unrealized_val,
                "open_legs": open_legs,
                "start_time": start_time,
                "last_time": last_time
            }
        }

    def clear_history(self, is_paper: Optional[bool] = None) -> Dict:
        """
        Clears intraday points if user requests a fresh intraday record.
        """
        if is_paper is None:
            self.live_points = []
            self.paper_points = []
        elif is_paper:
            self.paper_points = []
        else:
            self.live_points = []

        self.flush_to_disk(force=True)
        return {
            "success": True,
            "message": "Intraday MTM history cleared.",
            "date": self.current_date
        }

# Global singleton instance
mtm_recorder = MtmRecorder()
