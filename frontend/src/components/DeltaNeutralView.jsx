import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  Activity,
  AlertTriangle,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  Edit3,
  FileSpreadsheet,
  FileText,
  Lock,
  Play,
  Pause,
  Plus,
  Power,
  Receipt,
  Save,
  Shield,
  Sliders,
  Trash2,
  TrendingUp,
  XCircle,
  Zap
} from 'lucide-react';

export default function DeltaNeutralView({
  instrument = 'NIFTY',
  deltaNeutralData,
  apiBase = '',
  onStartAutomation,
  onStopAutomation,
  onSquareOffAll,
  onBookPosition,
  onUpdateConfig,
  showToast
}) {
  const dn = deltaNeutralData || {};
  const isActive = Boolean(dn.is_active);
  const state = dn.state || 'IDLE';
  const schedule = dn.schedule || {};
  const engineInst = String(instrument || dn.fixed_instrument || schedule.instrument || 'NIFTY').toUpperCase();
  const legs = dn.legs || {};
  const metrics = dn.metrics || { h_ltp: 0, l_ltp: 0, higher_side: null, lower_side: null, delta_diff_pct: 0, trigger_pct: 90 };
  const pnl = dn.pnl || { realized_pnl: 0, unrealized_pnl: 0, day_net_pnl: 0, total_expenses: 0, net_after_expenses: 0 };
  const expenses = dn.expenses || {
    total_expenses: 0,
    order_count: 0,
    trade_count: 0,
    total_turnover: 0,
    expense_rate_pct: dn.expense_rate_pct ?? 0.13935
  };
  const todayTradeLogs = dn.trade_logs || [];
  const calendarSummary = dn.calendar_summary || {
    total_days: 0,
    win_days: 0,
    loss_days: 0,
    win_rate_pct: 0,
    total_gross_pnl: 0,
    total_expenses: 0,
    total_net_pnl: 0,
    today_saved: false
  };
  const closedLegs = dn.closed_legs || [];
  const adjustmentHistory = dn.adjustment_history || [];
  const sessionHistory = dn.session_history || [];
  const builtinHolidays = dn.builtin_holidays || [];
  const customHolidays = dn.custom_holidays || [];

  const hasOpenLegs = Boolean(legs.short_ce || legs.short_pe || legs.hedge_ce || legs.hedge_pe);
  const inst = engineInst || schedule.instrument || 'NIFTY';
  const lotSize = schedule.lot_size || (inst === 'SENSEX' ? 20 : 65);
  const sessionDate = dn.session_date || new Date().toISOString().slice(0, 10);

  const [lotsInput, setLotsInput] = useState(dn.lots || 1);
  const [expenseRateInput, setExpenseRateInput] = useState(
    dn.expense_rate_pct !== undefined ? dn.expense_rate_pct : 0.13935
  );
  const [profitLockPctInput, setProfitLockPctInput] = useState(
    pnl.profit_lock_margin_pct !== undefined ? pnl.profit_lock_margin_pct : 0.75
  );
  const [positionMarginInput, setPositionMarginInput] = useState(
    pnl.deployed_margin !== undefined ? pnl.deployed_margin : (dn.lots || 1) * (pnl.margin_per_lot || 100000)
  );
  const marginInputFocusedRef = useRef(false);
  const [bookCustomMode, setBookCustomMode] = useState('PCT'); // 'PCT' | 'LOTS'
  const [bookCustomVal, setBookCustomVal] = useState('25');
  const [bookingBusy, setBookingBusy] = useState(false);
  const [showExpenseDetails, setShowExpenseDetails] = useState(false);
  const [historyTab, setHistoryTab] = useState('adjustments'); // 'adjustments' | 'trades' | 'calendar' | 'closed' | 'sessions'
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showHolidayModal, setShowHolidayModal] = useState(false);
  const [newHolidayDate, setNewHolidayDate] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Calendar & Historical Trade Logs state
  const [calendarData, setCalendarData] = useState({ entries: [], summary: calendarSummary });
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const parts = sessionDate.split('-');
    return {
      year: parseInt(parts[0], 10) || new Date().getFullYear(),
      month: (parseInt(parts[1], 10) || (new Date().getMonth() + 1)) - 1
    };
  });
  const [selectedCalDate, setSelectedCalDate] = useState(sessionDate);
  const [savingCalendar, setSavingCalendar] = useState(false);
  const [showManualCalModal, setShowManualCalModal] = useState(false);
  const [manualCalForm, setManualCalForm] = useState({
    date: sessionDate,
    instrument: inst,
    lots: 1,
    qty: lotSize,
    gross_pnl: 0,
    expenses: 0,
    max_profit: '',
    max_loss: '',
    max_profit_time: '',
    max_loss_time: '',
    adjustments: 0,
    notes: ''
  });

  const [historicalTrades, setHistoricalTrades] = useState([]);
  const [tradeDates, setTradeDates] = useState([]);
  const [tradeSummary, setTradeSummary] = useState(null);
  const [tradeDateFilter, setTradeDateFilter] = useState('ALL');
  const [loadingTrades, setLoadingTrades] = useState(false);
  const [savingCsv, setSavingCsv] = useState(false);

  useEffect(() => {
    if (dn.lots !== undefined) {
      setLotsInput(dn.lots);
    }
  }, [dn.lots, dn.config_updated_at]);

  useEffect(() => {
    if (dn.expense_rate_pct !== undefined) {
      setExpenseRateInput(dn.expense_rate_pct);
    }
  }, [dn.expense_rate_pct, dn.config_updated_at]);

  useEffect(() => {
    if (pnl.profit_lock_margin_pct !== undefined) {
      setProfitLockPctInput(pnl.profit_lock_margin_pct);
    }
  }, [pnl.profit_lock_margin_pct, dn.config_updated_at]);

  useEffect(() => {
    if (!marginInputFocusedRef.current && pnl.deployed_margin !== undefined) {
      setPositionMarginInput(pnl.deployed_margin);
    }
  }, [pnl.deployed_margin, dn.config_updated_at]);

  const fetchCalendarData = useCallback(async () => {
    try {
      const res = await fetch(`${apiBase}/api/delta-neutral/calendar?instrument=${encodeURIComponent(engineInst)}`);
      const json = await res.json();
      if (json.success) {
        setCalendarData({ entries: json.entries || [], summary: json.summary || calendarSummary });
      }
    } catch (err) {
      console.error('Failed to fetch Delta Neutral calendar:', err);
    }
  }, [apiBase, engineInst]);

  const fetchTradeLogs = useCallback(async (dateFilterVal = tradeDateFilter) => {
    setLoadingTrades(true);
    try {
      const params = new URLSearchParams();
      params.set('instrument', engineInst);
      if (dateFilterVal && dateFilterVal !== 'ALL') {
        params.set('date', dateFilterVal);
      }
      const res = await fetch(`${apiBase}/api/delta-neutral/trade-logs?${params.toString()}`);
      const json = await res.json();
      if (json.success) {
        setHistoricalTrades(json.trades || []);
        setTradeDates(json.dates || []);
        setTradeSummary(json.summary || null);
      }
    } catch (err) {
      console.error('Failed to fetch Delta Neutral trade logs:', err);
    } finally {
      setLoadingTrades(false);
    }
  }, [apiBase, engineInst, tradeDateFilter]);

  useEffect(() => {
    fetchCalendarData();
    fetchTradeLogs(tradeDateFilter);
  }, [fetchCalendarData, fetchTradeLogs, todayTradeLogs.length, calendarSummary.today_saved_at, dn.expense_rate_pct]);

  const formatInr = (val) => {
    const num = Number(val) || 0;
    const sign = num > 0 ? '+' : num < 0 ? '-' : '';
    return `${sign}₹${Math.abs(num).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };

  const pnlColor = (val) => {
    const num = Number(val) || 0;
    if (num > 0) return 'text-emerald-600';
    if (num < 0) return 'text-rose-600';
    return 'text-slate-700';
  };

  const stateBadge = () => {
    switch (state) {
      case 'IN_TRADE':
        return { cls: 'bg-emerald-100 text-emerald-800 border-emerald-300', label: 'IN TRADE' };
      case 'ARMED_WAITING_0916':
        return { cls: 'bg-sky-100 text-sky-800 border-sky-300', label: 'ARMED · 09:16 WAIT' };
      case 'PAUSED':
        return { cls: 'bg-amber-100 text-amber-800 border-amber-300', label: 'PAUSED (OPEN LEGS)' };
      case 'PROFIT_LOCKED':
        return { cls: 'bg-emerald-100 text-emerald-800 border-emerald-300', label: `${Number(pnl.profit_lock_margin_pct ?? 0.75)}% MARGIN LOCKED` };
      case 'EOD_SQUARED_OFF':
        return { cls: 'bg-indigo-100 text-indigo-800 border-indigo-300', label: '15:20 EOD EXIT' };
      case 'SQUARED_OFF':
        return { cls: 'bg-slate-200 text-slate-800 border-slate-300', label: 'SQUARED OFF' };
      default:
        return { cls: 'bg-slate-100 text-slate-700 border-slate-300', label: 'IDLE / STANDBY' };
    }
  };

  const badge = stateBadge();
  const diffPct = Number(metrics.delta_diff_pct || 0);
  const progressPct = Math.min(100, Math.max(0, (diffPct / 90) * 100));
  const adjCount = Number(dn.adjustment_count || 0);
  const lastAdjTime = dn.last_adjustment_time || (() => {
    const nonAdj = new Set(['INITIAL_ENTRY', 'PARTIAL_BOOK', 'MANUAL_SQUARE_OFF', 'PROFIT_LOCK_MARGIN', 'PROFIT_LOCK_75', 'EOD_1520']);
    const hit = adjustmentHistory.find((item) => item && !nonAdj.has(String(item.type || '')) && Number(item.step || 0) > 0 && item.time);
    return hit ? String(hit.time) : '';
  })();
  const premiumFloor = Number(metrics.premium_floor || 0);
  const floorActive = Boolean(metrics.floor_active);
  const profitLockTarget = Number(pnl.profit_lock_target || 0);
  const marginPerLot = Number(pnl.margin_per_lot || 100000);
  const deployedMargin = Number(pnl.deployed_margin || (lotsInput * marginPerLot));
  const profitLockMarginPct = Number(pnl.profit_lock_margin_pct ?? 0.75);
  const initialCredit = Number(pnl.initial_credit || 0);
  const profitLockProgress = Number(pnl.profit_lock_progress_pct || 0);

  const handleLotsChange = (nextVal) => {
    const clean = Math.max(1, parseInt(nextVal, 10) || 1);
    setLotsInput(clean);
    if (!hasOpenLegs && !isActive) {
      onUpdateConfig?.({ lots: clean });
    }
  };

  const handleStart = async () => {
    setSubmitting(true);
    try {
      await onStartAutomation?.({
        lots: lotsInput,
        tomorrow_is_holiday: Boolean(dn.tomorrow_is_holiday)
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStop = async () => {
    setSubmitting(true);
    try {
      await onStopAutomation?.();
    } finally {
      setSubmitting(false);
    }
  };

  const handleSquareOff = async () => {
    setSubmitting(true);
    try {
      await onSquareOffAll?.();
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleTomorrowHoliday = () => {
    const next = !dn.tomorrow_is_holiday;
    onUpdateConfig?.({ tomorrow_is_holiday: next });
    showToast?.(
      next ? 'Holiday Shift Enabled' : 'Holiday Shift Cleared',
      next ? 'Treating next trading day as holiday (prev-day shift applied where eligible).' : 'Restored standard NSE/BSE calendar.',
      'info'
    );
  };

  const handleAddCustomHoliday = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(newHolidayDate)) {
      showToast?.('Invalid Date', 'Select a valid YYYY-MM-DD holiday date.', 'error');
      return;
    }
    if (customHolidays.includes(newHolidayDate) || builtinHolidays.includes(newHolidayDate)) {
      showToast?.('Already Listed', `${newHolidayDate} is already in the holiday calendar.`, 'info');
      return;
    }
    onUpdateConfig?.({ custom_holidays: [...customHolidays, newHolidayDate].sort() });
    setNewHolidayDate('');
    showToast?.('Holiday Added', `${newHolidayDate} added to custom holiday list.`, 'success');
  };

  const handleRemoveCustomHoliday = (dateStr) => {
    onUpdateConfig?.({ custom_holidays: customHolidays.filter((d) => d !== dateStr) });
  };

  const activeOpenLots = Number(dn.active_lots || 0);

  const handleSavePositionMargin = async () => {
    const val = Number(positionMarginInput);
    if (!Number.isFinite(val) || val <= 0) {
      showToast?.('Invalid Margin', 'Enter a positive position margin in ₹.', 'error');
      return;
    }
    const clean = Math.round(val * 100) / 100;
    const projectedTarget = Math.round(clean * (profitLockMarginPct / 100) * 100) / 100;
    if (isActive && state === 'IN_TRADE' && hasOpenLegs && Number(pnl.day_net_pnl || 0) >= projectedTarget) {
      const ok = window.confirm(
        `Setting margin to ₹${clean.toLocaleString('en-IN')} gives a ${profitLockMarginPct}% target of ₹${projectedTarget.toLocaleString('en-IN')}, which is at/below your current Day Net P&L (₹${Number(pnl.day_net_pnl || 0).toLocaleString('en-IN')}).\n\nThis will immediately trigger full profit booking on the next tick. Continue?`
      );
      if (!ok) return;
    }
    await onUpdateConfig?.({ position_margin: clean });
    const peakLots = Math.max(1, Number(dn.entry_lots || dn.active_lots || lotsInput || 1));
    const perLot = Math.round(clean / peakLots);
    showToast?.(
      `${engineInst} Position Margin Updated`,
      `Margin set to ₹${clean.toLocaleString('en-IN')} (₹${perLot.toLocaleString('en-IN')}/Lot) · ${profitLockMarginPct}% Lock: ₹${projectedTarget.toLocaleString('en-IN')}.`,
      'success'
    );
  };

  const handleSaveProfitLockPct = async () => {
    const val = Number(profitLockPctInput);
    if (!Number.isFinite(val) || val < 0.01 || val > 100) {
      showToast?.('Invalid % Return', 'Enter a % return between 0.01% and 100%.', 'error');
      return;
    }
    const clean = Math.round(val * 10000) / 10000;
    const peakLots = Math.max(1, Number(dn.entry_lots || dn.active_lots || lotsInput || 1));
    const effectiveMargin = Number(pnl.deployed_margin || (peakLots * marginPerLot));
    const projectedTarget = Math.round(effectiveMargin * (clean / 100) * 100) / 100;
    if (isActive && state === 'IN_TRADE' && hasOpenLegs && Number(pnl.day_net_pnl || 0) >= projectedTarget) {
      const ok = window.confirm(
        `Setting target to ${clean}% (₹${projectedTarget.toLocaleString('en-IN')}) is at/below your current Day Net P&L (₹${Number(pnl.day_net_pnl || 0).toLocaleString('en-IN')}).\n\nThis will immediately trigger full profit booking on the next tick. Continue?`
      );
      if (!ok) return;
    }
    await onUpdateConfig?.({ profit_lock_margin_pct: clean });
    showToast?.(
      `${engineInst} Profit-Lock Updated`,
      `Daily target set to ${clean}% (₹${projectedTarget.toLocaleString('en-IN')} on ₹${effectiveMargin.toLocaleString('en-IN')} margin).`,
      'success'
    );
  };

  const handleBookClick = async (mode, rawVal) => {
    if (!hasOpenLegs || bookingBusy) return;
    const val = Number(rawVal);
    if (!Number.isFinite(val) || val <= 0) {
      showToast?.('Invalid Booking Input', mode === 'LOTS' ? 'Enter at least 1 lot.' : 'Enter a % between 1 and 100.', 'error');
      return;
    }
    if (mode === 'LOTS' && val > activeOpenLots) {
      showToast?.('Too Many Lots', `Only ${activeOpenLots} lot(s) open.`, 'error');
      return;
    }
    if (mode === 'PCT' && val > 100) {
      showToast?.('Invalid %', 'Booking % cannot exceed 100%.', 'error');
      return;
    }
    setBookingBusy(true);
    try {
      await onBookPosition?.(mode, val);
    } finally {
      setBookingBusy(false);
    }
  };

  const handleSaveExpenseRate = async () => {
    const val = Math.max(0, Number(expenseRateInput) || 0);
    await onUpdateConfig?.({ expense_rate_pct: val });
    await fetchCalendarData();
    await fetchTradeLogs(tradeDateFilter);
    showToast?.('Expense Rate Updated', `Expenses recalculated as Turnover × ${val}%.`, 'success');
  };

  const handleSaveDayToCalendar = async (customPayload = null) => {
    setSavingCalendar(true);
    try {
      const res = await fetch(`${apiBase}/api/delta-neutral/calendar/save?instrument=${encodeURIComponent(engineInst)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(customPayload || { date: sessionDate }), instrument: engineInst })
      });
      const json = await res.json();
      if (json.success) {
        if (json.calendar) setCalendarData(json.calendar);
        await fetchTradeLogs(tradeDateFilter);
        showToast?.('Saved to Calendar', json.message || 'Day P&L saved to Delta Neutral calendar.', 'success');
      } else {
        showToast?.('Save Failed', json.message || 'Could not save day P&L.', 'error');
      }
    } catch (err) {
      showToast?.('Save Error', err.message, 'error');
    } finally {
      setSavingCalendar(false);
    }
  };

  const handleDeleteCalendarEntry = async (dateStr) => {
    try {
      const res = await fetch(`${apiBase}/api/delta-neutral/calendar/${encodeURIComponent(dateStr)}?instrument=${encodeURIComponent(engineInst)}`, {
        method: 'DELETE'
      });
      const json = await res.json();
      if (json.success) {
        if (json.calendar) setCalendarData(json.calendar);
        showToast?.('Entry Removed', `Removed ${dateStr} from calendar.`, 'info');
      }
    } catch (err) {
      showToast?.('Delete Error', err.message, 'error');
    }
  };

  const handleSaveTradeLogsCsv = async () => {
    setSavingCsv(true);
    try {
      const res = await fetch(`${apiBase}/api/delta-neutral/trade-logs/save-csv?instrument=${encodeURIComponent(engineInst)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instrument: engineInst })
      });
      const json = await res.json();
      if (json.success) {
        await fetchTradeLogs(tradeDateFilter);
        showToast?.(
          'CSV Saved',
          `Saved ${json.today_count} trades for ${json.date} (${json.total_historical_count} total in CSV).`,
          'success'
        );
      }
    } catch (err) {
      showToast?.('CSV Save Error', err.message, 'error');
    } finally {
      setSavingCsv(false);
    }
  };

  const handleDownloadCsv = (scope = 'all', specificDate = null) => {
    const params = new URLSearchParams();
    params.set('instrument', engineInst);
    if (specificDate && specificDate !== 'ALL') {
      params.set('date', specificDate);
    } else {
      params.set('scope', scope);
    }
    const url = `${apiBase}/api/delta-neutral/trade-logs/csv?${params.toString()}`;
    const prefix = `delta_neutral_${engineInst.toLowerCase()}_trade_logs`;
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute(
      'download',
      specificDate && specificDate !== 'ALL'
        ? `${prefix}_${specificDate}.csv`
        : scope === 'today'
          ? `${prefix}_${sessionDate}.csv`
          : `${prefix}_all.csv`
    );
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const openManualCalendarModal = (dateStr) => {
    const existing = (calendarData.entries || []).find((e) => e.date === dateStr);
    if (existing) {
      setManualCalForm({
        date: existing.date,
        instrument: existing.instrument || inst,
        lots: existing.lots || 1,
        qty: existing.qty || lotSize,
        gross_pnl: existing.gross_pnl ?? 0,
        expenses: existing.expenses ?? 0,
        max_profit: existing.max_profit ?? '',
        max_loss: existing.max_loss ?? '',
        max_profit_time: existing.max_profit_time || '',
        max_loss_time: existing.max_loss_time || '',
        adjustments: existing.adjustments ?? 0,
        notes: existing.notes || ''
      });
    } else {
      setManualCalForm({
        date: dateStr || sessionDate,
        instrument: inst,
        lots: lotsInput || 1,
        qty: (lotsInput || 1) * lotSize,
        gross_pnl: dateStr === sessionDate ? Number(pnl.day_net_pnl || 0) : 0,
        expenses: dateStr === sessionDate ? Number(expenses.total_expenses || 0) : 0,
        max_profit: dateStr === sessionDate && pnl.max_profit != null ? pnl.max_profit : '',
        max_loss: dateStr === sessionDate && pnl.max_loss != null ? pnl.max_loss : '',
        max_profit_time: dateStr === sessionDate ? (pnl.max_profit_time || '') : '',
        max_loss_time: dateStr === sessionDate ? (pnl.max_loss_time || '') : '',
        adjustments: dateStr === sessionDate ? adjCount : 0,
        notes: ''
      });
    }
    setShowManualCalModal(true);
  };

  const calendarEntryMap = useMemo(() => {
    const map = {};
    (calendarData.entries || []).forEach((e) => {
      if (e?.date) map[e.date] = e;
    });
    return map;
  }, [calendarData.entries]);

  const monthStats = useMemo(() => {
    const ymPrefix = `${calendarMonth.year}-${String(calendarMonth.month + 1).padStart(2, '0')}`;
    const monthEntries = (calendarData.entries || []).filter((e) => String(e.date || '').startsWith(ymPrefix));
    const gross = monthEntries.reduce((a, e) => a + (Number(e.gross_pnl) || 0), 0);
    const exp = monthEntries.reduce((a, e) => a + (Number(e.expenses) || 0), 0);
    const net = monthEntries.reduce((a, e) => a + (Number(e.net_pnl_after_expenses ?? (Number(e.gross_pnl || 0) - Number(e.expenses || 0)))), 0);
    const wins = monthEntries.filter((e) => Number(e.net_pnl_after_expenses || 0) > 0).length;
    const losses = monthEntries.filter((e) => Number(e.net_pnl_after_expenses || 0) < 0).length;
    return {
      label: new Date(calendarMonth.year, calendarMonth.month, 1).toLocaleString('en-IN', { month: 'long', year: 'numeric' }),
      days: monthEntries.length,
      gross,
      expenses: exp,
      net,
      wins,
      losses
    };
  }, [calendarData.entries, calendarMonth]);

  const calendarCells = useMemo(() => {
    const firstDay = new Date(calendarMonth.year, calendarMonth.month, 1);
    const daysInMonth = new Date(calendarMonth.year, calendarMonth.month + 1, 0).getDate();
    // Monday-first grid (0 = Mon ... 6 = Sun)
    const startOffset = (firstDay.getDay() + 6) % 7;
    const cells = [];
    for (let i = 0; i < startOffset; i += 1) {
      cells.push(null);
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const dateStr = `${calendarMonth.year}-${String(calendarMonth.month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      cells.push({ day, dateStr, entry: calendarEntryMap[dateStr] || null });
    }
    return cells;
  }, [calendarMonth, calendarEntryMap]);

  const selectedCalEntry = calendarEntryMap[selectedCalDate] || null;

  const renderColoredLogDetails = (text) => {
    const raw = String(text || '');
    if (!raw) return null;
    // Highlight SELLING segments in Red and BUYING segments in Green
    const pattern = /(SELL\s+\d+(?:CE|PE)\s+₹[\d,.]+(?:\s*&\s*\d+(?:CE|PE)\s+₹[\d,.]+)?|Sold\s+\d+(?:CE|PE)\s+@\s*₹[\d,.]+|Stepped\s+\d+(?:CE|PE)\s+1\s+strike\s+OTM\s+to\s+\d+(?:CE|PE)\s+@\s*₹[\d,.]+|matched\s+\d+(?:CE|PE)\s+@\s*₹[\d,.]+|BUY\s+\d+(?:CE|PE)(?:\s*\([^)]+\))?(?:\s*@\s*₹[\d,.]+)?|Bought\s+\d+(?:CE|PE)\s+@\s*₹[\d,.]+|Closed\s+(?:\d+(?:CE|PE)\s+@\s*₹[\d,.]+|higher\s+short|both\s+shorts)|Hedges\s+\d+(?:CE|PE)\s*\/\s*\d+(?:CE|PE))/gi;
    const parts = raw.split(pattern);
    return parts.map((part, i) => {
      if (!part) return null;
      const isSell = /^(SELL|Sold|Stepped|matched)\b/i.test(part);
      const isBuy = /^(BUY|Bought|Closed|Hedges)\b/i.test(part);
      if (isSell) {
        return (
          <span
            key={i}
            className="inline-block px-1.5 py-0.5 mx-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 font-extrabold"
          >
            {part}
          </span>
        );
      }
      if (isBuy) {
        return (
          <span
            key={i}
            className="inline-block px-1.5 py-0.5 mx-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-extrabold"
          >
            {part}
          </span>
        );
      }
      return <span key={i}>{part}</span>;
    });
  };

  const renderLegCard = (title, leg, isHedge = false) => {
    const isHigher = !isHedge && leg && metrics.higher_side === leg.opt_type;
    const isLower = !isHedge && leg && metrics.lower_side === leg.opt_type;

    return (
      <div
        className={`rounded-xl border p-4 transition-all ${
          leg
            ? isHedge
              ? 'bg-sky-50/70 border-sky-200 shadow-xs'
              : isHigher
                ? 'bg-amber-50/60 border-amber-300 shadow-xs'
                : 'bg-white border-slate-200 shadow-xs'
            : 'bg-slate-50/70 border-dashed border-slate-200'
        }`}
      >
        <div className="flex items-center justify-between gap-2 mb-2.5">
          <div className="flex items-center gap-2">
            <span
              className={`text-[11px] font-black px-2.5 py-0.5 rounded uppercase tracking-wide ${
                isHedge
                  ? 'bg-emerald-600 text-white'
                  : 'bg-rose-600 text-white'
              }`}
            >
              {isHedge ? 'BUY HEDGE' : 'SELL SHORT'}
            </span>
            <span className="text-xs font-bold text-slate-800">{title}</span>
          </div>
          {isHedge && leg && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-sky-100 text-sky-800 px-2 py-0.5 rounded-full border border-sky-200">
              <Lock className="w-2.5 h-2.5" /> FIXED ALL DAY
            </span>
          )}
          {isHigher && (
            <span className="text-[10px] font-black bg-amber-500 text-white px-2 py-0.5 rounded-full">
              HIGHER (H)
            </span>
          )}
          {isLower && (
            <span className="text-[10px] font-black bg-indigo-600 text-white px-2 py-0.5 rounded-full">
              LOWER (L)
            </span>
          )}
        </div>

        {leg ? (
          <>
            <div className="flex items-baseline justify-between mb-3">
              <div>
                <div className="text-lg font-black text-slate-900 tracking-tight">
                  {leg.instrument} {leg.strike} {leg.opt_type}
                </div>
                <div className="text-xs font-mono text-slate-500 truncate max-w-[260px]">
                  {leg.symbol}
                </div>
              </div>
              <div className={`text-lg font-black font-mono ${pnlColor(leg.pnl)}`}>
                {formatInr(leg.pnl)}
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2.5 border-t border-slate-200/80">
              <div className="rounded-lg bg-white/95 border border-slate-200/90 px-3 py-2 shadow-2xs">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-0.5">
                  Qty
                </div>
                <div className="text-[15px] font-black font-mono text-slate-900 leading-tight whitespace-nowrap">
                  {leg.qty} <span className="text-xs font-bold text-slate-500">({leg.lots}L)</span>
                </div>
              </div>
              <div className="rounded-lg bg-white/95 border border-slate-200/90 px-3 py-2 shadow-2xs">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-0.5">
                  Entry
                </div>
                <div className="text-[15px] font-black font-mono text-slate-900 leading-tight whitespace-nowrap">
                  ₹{Number(leg.entry_price || 0).toFixed(2)}
                </div>
              </div>
              <div className="rounded-lg bg-white/95 border border-indigo-200/90 px-3 py-2 shadow-2xs">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-600 mb-0.5">
                  Live LTP
                </div>
                <div className="text-[15px] font-black font-mono text-indigo-700 leading-tight whitespace-nowrap">
                  ₹{Number(leg.current_ltp || 0).toFixed(2)}
                </div>
              </div>
              <div className="rounded-lg bg-white/95 border border-slate-200/90 px-3 py-2 shadow-2xs">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-0.5">
                  Time
                </div>
                <div className="text-[15px] font-black font-mono text-slate-800 leading-tight whitespace-nowrap">
                  {leg.entry_time || '--'}
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="py-5 text-center text-sm text-slate-400 font-medium">
            No active {title.toLowerCase()} leg
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top Hero & Controls Bar */}
      <div className="glass-panel rounded-2xl p-4 border border-slate-200/80 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <div className="p-2 rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm">
                <Activity className="w-5 h-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-black text-slate-900 tracking-tight">
                    {engineInst} Delta Neutral Strangle
                  </h2>
                  <span className={`text-[10px] font-black px-2 py-0.5 rounded-full tracking-wider ${
                    engineInst === 'SENSEX' ? 'bg-purple-600 text-white' : 'bg-blue-600 text-white'
                  }`}>
                    {engineInst}
                  </span>
                  <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-rose-600 text-white tracking-wider">
                    PURE XTS LIVE
                  </span>
                  <span className={`text-[10px] font-black px-2.5 py-0.5 rounded-full border ${badge.cls}`}>
                    {badge.label}
                  </span>
                  {!dn.xts_connected && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                      <AlertTriangle className="w-3 h-3" /> XTS DISCONNECTED
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-600 mt-0.5">
                  {dn.last_status_message || 'Weekly 4-Leg Hedged Strangle · Fixed Morning Hedges · Unlimited ±90% Adjustments'}
                </p>
              </div>
            </div>
          </div>

          {/* Primary Action Controls */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Lot Selector */}
            <div className="flex items-center gap-1.5 bg-slate-100 border border-slate-200 rounded-xl px-2.5 py-1.5">
              <span className="text-[11px] font-bold text-slate-600 uppercase">Lots:</span>
              <button
                type="button"
                disabled={hasOpenLegs || isActive || lotsInput <= 1}
                onClick={() => handleLotsChange(lotsInput - 1)}
                className="w-6 h-6 rounded-lg bg-white border border-slate-200 text-slate-700 font-black text-sm disabled:opacity-40 hover:bg-slate-50"
              >
                -
              </button>
              <input
                type="number"
                min={1}
                max={500}
                disabled={hasOpenLegs || isActive}
                value={lotsInput}
                onChange={(e) => handleLotsChange(e.target.value)}
                className="w-12 text-center bg-white border border-slate-200 rounded-lg py-0.5 text-xs font-black text-slate-900 disabled:bg-slate-100 disabled:text-slate-500"
              />
              <button
                type="button"
                disabled={hasOpenLegs || isActive}
                onClick={() => handleLotsChange(lotsInput + 1)}
                className="w-6 h-6 rounded-lg bg-white border border-slate-200 text-slate-700 font-black text-sm disabled:opacity-40 hover:bg-slate-50"
              >
                +
              </button>
              <span className="text-[10px] font-bold text-slate-500 ml-1">
                ({lotsInput * lotSize} qty)
              </span>
            </div>

            {/* Tomorrow Holiday Toggle */}
            <button
              type="button"
              onClick={handleToggleTomorrowHoliday}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-all ${
                dn.tomorrow_is_holiday
                  ? 'bg-amber-500 text-white border-amber-600 shadow-xs'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
              title="Toggle if tomorrow is an exchange holiday (shifts Mon->Tue or Wed->Thu or Fri->Mon)"
            >
              <Calendar className="w-3.5 h-3.5" />
              {dn.tomorrow_is_holiday ? 'Tomorrow Holiday: ON' : 'Tomorrow Holiday'}
            </button>

            {/* Start / Stop Automation */}
            {!isActive ? (
              <button
                type="button"
                disabled={submitting}
                onClick={handleStart}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition-all disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Start Automation
              </button>
            ) : (
              <button
                type="button"
                disabled={submitting}
                onClick={handleStop}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-sm transition-all disabled:opacity-50"
              >
                <Pause className="w-3.5 h-3.5 fill-current" />
                Stop Automation
              </button>
            )}

            {/* Square Off All */}
            <button
              type="button"
              disabled={submitting || !hasOpenLegs}
              onClick={handleSquareOff}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-sm transition-all disabled:opacity-40"
            >
              <Power className="w-3.5 h-3.5" />
              Square Off All
            </button>

            {/* Quick Save Day P&L to Calendar */}
            <button
              type="button"
              disabled={savingCalendar}
              onClick={() => handleSaveDayToCalendar()}
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-black border shadow-xs transition-all disabled:opacity-50 ${
                calendarSummary.today_saved
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100'
                  : 'bg-indigo-600 text-white border-indigo-700 hover:bg-indigo-700'
              }`}
              title="Save today's Delta Neutral Gross P&L, Expenses & Net Profit into P&L Calendar & CSV"
            >
              {calendarSummary.today_saved ? (
                <CheckCircle2 className="w-3.5 h-3.5" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              {savingCalendar
                ? 'Saving...'
                : calendarSummary.today_saved
                  ? 'Day Saved ✓'
                  : 'Save Day P&L'}
            </button>

            {/* Quick Download CSV */}
            <button
              type="button"
              onClick={() => handleDownloadCsv('all')}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold shadow-2xs"
              title="Download Historical Delta Neutral Trade Logs CSV"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
              CSV
            </button>

            {/* Rules & Holiday Buttons */}
            <button
              type="button"
              onClick={() => setShowHolidayModal(true)}
              className="p-2 rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              title="NSE/BSE Holiday Calendar"
            >
              <Sliders className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowRulesModal(true)}
              className="p-2 rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50"
              title="View Strategy Rules"
            >
              <FileText className="w-4 h-4" />
            </button>
          </div>
        </div>

        {dn.last_error && (
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{dn.last_error}</span>
          </div>
        )}
      </div>

      {/* Metrics Row: Schedule | ±90% Trigger Gauge | P&L Summary */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Card 1: Daily Schedule */}
        <div className="glass-panel rounded-2xl p-4 border border-slate-200/80">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-indigo-600" />
              <span className="text-xs font-black uppercase tracking-wider text-slate-700">
                Active Day Schedule
              </span>
            </div>
            {schedule.holiday_shifted && (
              <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                HOLIDAY SHIFTED
              </span>
            )}
          </div>
          <div className="flex items-baseline justify-between mb-2">
            <div>
              <div className="text-xl font-black text-slate-900">
                {dn.active_instrument || schedule.instrument || 'NIFTY'}
              </div>
              <div className="text-xs font-semibold text-slate-500">
                {schedule.rule_reason || '--'}
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10px] font-bold uppercase text-slate-400">Live Spot</div>
              <div className="text-lg font-black font-mono text-slate-900">
                {Number(dn.current_spot || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2 pt-2.5 border-t border-slate-200/70 text-xs">
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Entry Range</div>
              <div className="font-black text-slate-800">
                ₹{schedule.min_p ?? '--'} – ₹{schedule.max_p ?? '--'}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Fixed Hedge</div>
              <div className="font-black text-sky-700">±{schedule.hedge_offset ?? '--'} pts</div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Lot Size</div>
              <div className="font-black text-slate-800">{lotSize} / Lot</div>
            </div>
          </div>
        </div>

        {/* Card 2: ±90% Trigger & State Machine Gauge */}
        <div className="glass-panel rounded-2xl p-4 border border-slate-200/80">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-500" />
              <span className="text-xs font-black uppercase tracking-wider text-slate-700">
                ±90% Adjustment Trigger
              </span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap justify-end">
              <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                ADJ COUNT: {adjCount} (UNLIMITED)
              </span>
              <span
                className="inline-flex items-center gap-1 text-[10px] font-bold font-mono px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200"
                title="Time of last adjustment"
              >
                <Clock className="w-2.5 h-2.5" />
                {lastAdjTime || '--'}
              </span>
            </div>
          </div>

          <div className="flex items-baseline justify-between my-2">
            <div>
              <span className="text-2xl font-black font-mono text-slate-900">
                {diffPct.toFixed(1)}%
              </span>
              <span className="text-xs font-bold text-slate-400 ml-1.5">/ 90.0%</span>
            </div>
            <div className="text-right text-xs font-mono">
              <span className="text-amber-700 font-bold">H: ₹{Number(metrics.h_ltp || 0).toFixed(2)}</span>
              <span className="text-slate-300 mx-1.5">|</span>
              <span className="text-indigo-700 font-bold">L: ₹{Number(metrics.l_ltp || 0).toFixed(2)}</span>
            </div>
          </div>

          <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden border border-slate-200/80 mb-2.5">
            <div
              className={`h-full transition-all duration-300 ${
                diffPct >= 90
                  ? 'bg-rose-600'
                  : diffPct >= 65
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-600">
            <span className="font-semibold">
              Next:{' '}
              <strong className="text-slate-900">
                {floorActive
                  ? `FLOOR PAUSED (H < ₹${premiumFloor.toFixed(2)})`
                  : (metrics.next_adj_mode || (adjCount === 0 ? 'AGGRESSIVE' : 'CONSERVATIVE')) === 'AGGRESSIVE'
                    ? `#${adjCount + 1} AGGRESSIVE (Roll Lower)`
                    : `#${adjCount + 1} CONSERVATIVE (1-Strike + Skip Same)`}
              </strong>
            </span>
            <span className="font-bold text-emerald-700">
              {Number(metrics.hybrid_ceiling || 0) > 0
                ? `${metrics.hybrid_window_label || ''} Ceil ₹${Number(metrics.hybrid_ceiling).toFixed(2)} · `
                : '13:00+ Cons · '}
              Floor ₹{premiumFloor.toFixed(2)} · 0s CD
            </span>
          </div>
        </div>

        {/* Card 3: P&L Accounting, Expenses & Net After Charges */}
        <div className="glass-panel rounded-2xl p-4 border border-slate-200/80">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-600" />
              <span className="text-xs font-black uppercase tracking-wider text-slate-700">
                Day P&amp;L &amp; Expenses
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-500">
              <Clock className="w-3 h-3" /> 09:16 → 15:20 IST
            </span>
          </div>

          <div className="flex items-start justify-between gap-2 my-1">
            <div>
              <div className="text-[10px] font-bold uppercase text-slate-400">Net After Expenses</div>
              <div className={`text-2xl font-black font-mono leading-tight ${pnlColor(pnl.net_after_expenses)}`}>
                {formatInr(pnl.net_after_expenses)}
              </div>
              <div className="text-[11px] font-mono text-slate-600 mt-0.5">
                Gross:{' '}
                <span className={`font-extrabold ${pnlColor(pnl.day_net_pnl)}`}>
                  {formatInr(pnl.day_net_pnl)}
                </span>
                <span className="text-slate-300 mx-1.5">|</span>
                Exp:{' '}
                <span className="font-extrabold text-rose-600">
                  −₹{Number(expenses.total_expenses || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
              {(pnl.max_profit != null || pnl.max_loss != null) && (
                <div className="text-[10px] font-mono text-slate-600 mt-1 flex flex-wrap items-center gap-x-2">
                  <span>
                    Max P:{' '}
                    <span className={`font-extrabold ${pnlColor(pnl.max_profit)}`}>
                      {pnl.max_profit != null ? formatInr(pnl.max_profit) : '--'}
                    </span>
                    {pnl.max_profit_time ? <span className="text-slate-400 ml-0.5">({pnl.max_profit_time.slice(0, 5)})</span> : null}
                  </span>
                  <span className="text-slate-300">|</span>
                  <span>
                    Max L:{' '}
                    <span className={`font-extrabold ${pnlColor(pnl.max_loss)}`}>
                      {pnl.max_loss != null ? formatInr(pnl.max_loss) : '--'}
                    </span>
                    {pnl.max_loss_time ? <span className="text-slate-400 ml-0.5">({pnl.max_loss_time.slice(0, 5)})</span> : null}
                  </span>
                </div>
              )}
            </div>
            <div className="text-right space-y-1.5">
              {profitLockTarget > 0 && (
                <div
                  className="text-[11px] font-mono"
                  title={`${profitLockMarginPct}% of ₹${deployedMargin.toLocaleString('en-IN')} Margin (₹${Math.round(marginPerLot).toLocaleString('en-IN')}/Lot)`}
                >
                  <span className="font-bold text-emerald-700">
                    {profitLockMarginPct}% Lock: {formatInr(profitLockTarget)}
                  </span>
                  <span className="text-slate-400 ml-1">({profitLockProgress.toFixed(0)}%)</span>
                </div>
              )}
              <div className="flex items-center justify-end gap-1">
                <span
                  className="text-[10px] font-bold text-slate-500"
                  title={`₹${Math.round(marginPerLot).toLocaleString('en-IN')}/Lot`}
                >
                  Margin ₹
                </span>
                <input
                  type="number"
                  min={1000}
                  step="1000"
                  value={positionMarginInput}
                  onFocus={() => { marginInputFocusedRef.current = true; }}
                  onBlur={() => { marginInputFocusedRef.current = false; }}
                  onChange={(e) => setPositionMarginInput(e.target.value)}
                  className="w-24 px-1.5 py-0.5 text-[11px] font-mono font-bold bg-white border border-slate-300 rounded-md text-right"
                  title={`Enter total margin for position (currently ₹${Math.round(marginPerLot).toLocaleString('en-IN')}/Lot)`}
                />
                <button
                  type="button"
                  onClick={handleSavePositionMargin}
                  className="px-2 py-0.5 rounded-md bg-indigo-600 text-white text-[10px] font-bold hover:bg-indigo-700"
                  title="Update position margin & recalculate Profit-Lock target live"
                >
                  Set
                </button>
              </div>
              <div className="flex items-center justify-end gap-1">
                <span className="text-[10px] font-bold text-slate-500">Target %</span>
                <input
                  type="number"
                  min={0.01}
                  max={100}
                  step="0.05"
                  value={profitLockPctInput}
                  onChange={(e) => setProfitLockPctInput(e.target.value)}
                  className="w-16 px-1.5 py-0.5 text-[11px] font-mono font-bold bg-white border border-slate-300 rounded-md text-right"
                  title="Manual % Return for full day booking (editable even during running position)"
                />
                <button
                  type="button"
                  onClick={handleSaveProfitLockPct}
                  className="px-2 py-0.5 rounded-md bg-emerald-600 text-white text-[10px] font-bold hover:bg-emerald-700"
                  title="Update % Return Profit-Lock target live"
                >
                  Set
                </button>
              </div>
              <button
                type="button"
                onClick={() => setShowExpenseDetails((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-extrabold transition-colors"
              >
                <Receipt className="w-3 h-3" />
                {expenses.expense_rate_pct ?? 0.13935}% Turnover Exp
                {showExpenseDetails ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>
            </div>
          </div>

          {showExpenseDetails && (
            <div className="mt-2 mb-2 rounded-xl bg-slate-50 border border-slate-200 p-2.5 text-[11px] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-200">
                <span className="font-extrabold text-slate-700">
                  Formula: Total Turnover × {expenses.expense_rate_pct ?? 0.13935}%
                </span>
                <div className="flex items-center gap-1">
                  <span className="text-[10px] font-bold text-slate-500">Rate %</span>
                  <input
                    type="number"
                    min={0}
                    step="0.00001"
                    value={expenseRateInput}
                    onChange={(e) => setExpenseRateInput(e.target.value)}
                    className="w-20 px-1.5 py-0.5 text-[11px] font-mono font-bold bg-white border border-slate-300 rounded-md text-right"
                  />
                  <button
                    type="button"
                    onClick={handleSaveExpenseRate}
                    className="px-2 py-0.5 rounded-md bg-indigo-600 text-white text-[10px] font-bold hover:bg-indigo-700"
                  >
                    Set
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-1.5 font-mono">
                <div className="bg-white rounded-lg p-1.5 border border-slate-200">
                  <div className="text-[9px] font-sans font-bold text-slate-400 uppercase">Trades / Orders</div>
                  <div className="font-bold text-slate-800">
                    {expenses.trade_count || 0} ({expenses.order_count || 0} ord)
                  </div>
                </div>
                <div className="bg-white rounded-lg p-1.5 border border-slate-200">
                  <div className="text-[9px] font-sans font-bold text-slate-400 uppercase">Total Turnover</div>
                  <div className="font-bold text-slate-800">
                    ₹{Number(expenses.total_turnover || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                </div>
                <div className="bg-white rounded-lg p-1.5 border border-slate-200">
                  <div className="text-[9px] font-sans font-bold text-slate-400 uppercase">Expenses ({expenses.expense_rate_pct ?? 0.13935}%)</div>
                  <div className="font-bold text-rose-600">
                    ₹{Number(expenses.total_expenses || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-4 gap-2 pt-2 border-t border-slate-200/70 text-xs">
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Realized</div>
              <div className={`font-black font-mono ${pnlColor(pnl.realized_pnl)}`}>
                {formatInr(pnl.realized_pnl)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Unrealized</div>
              <div className={`font-black font-mono ${pnlColor(pnl.unrealized_pnl)}`}>
                {formatInr(pnl.unrealized_pnl)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Init Credit</div>
              <div className="font-black font-mono text-slate-800">
                {initialCredit > 0 ? `₹${initialCredit.toLocaleString('en-IN', { maximumFractionDigits: 0 })}` : '--'}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-bold text-slate-400 uppercase">Entry Spot</div>
              <div className="font-black font-mono text-slate-800">
                {dn.entry_spot ? Number(dn.entry_spot).toFixed(1) : '--'}
              </div>
            </div>
          </div>

          {/* Partial / Custom Lot Booking (Shorts first, then Hedges) */}
          {hasOpenLegs && (
            <div className="mt-3 pt-2.5 border-t border-slate-200/70 flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] font-black uppercase text-slate-500 mr-1">
                Book ({activeOpenLots}L open):
              </span>
              {[25, 50, 100].map((pct) => {
                const disabledPartial = pct < 100 && activeOpenLots <= 1;
                const estLots = pct === 100 ? activeOpenLots : Math.max(1, Math.min(activeOpenLots, Math.round(activeOpenLots * (pct / 100))));
                return (
                  <button
                    key={pct}
                    type="button"
                    disabled={bookingBusy || submitting || disabledPartial}
                    onClick={() => handleBookClick('PCT', pct)}
                    title={disabledPartial ? 'Need ≥ 2 lots open for partial booking' : `Book ${pct}% (${estLots}L)`}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-all disabled:opacity-40 backdrop-blur-md ${pct === 100
                      ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-sm'
                      : 'bg-white/80 hover:bg-amber-50 text-amber-800 border border-amber-300/90 shadow-xs'
                      }`}
                  >
                    {pct}%{activeOpenLots > 1 ? ` (${estLots}L)` : ''}
                  </button>
                );
              })}

              <div className="flex flex-wrap items-center gap-1 pl-2 ml-1 border-l border-slate-300">
                <div className="flex items-center bg-white/70 backdrop-blur-md border border-slate-200/90 rounded-lg p-0.5 shadow-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setBookCustomMode('PCT');
                      setBookCustomVal('25');
                    }}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition-all ${bookCustomMode === 'PCT'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    Custom %
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBookCustomMode('LOTS');
                      setBookCustomVal('1');
                    }}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold transition-all ${bookCustomMode === 'LOTS'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                      }`}
                  >
                    Lots
                  </button>
                </div>
                <input
                  type="number"
                  min={1}
                  max={bookCustomMode === 'LOTS' ? Math.max(1, activeOpenLots) : 100}
                  value={bookCustomVal}
                  onChange={(e) => setBookCustomVal(e.target.value)}
                  placeholder={bookCustomMode === 'LOTS' ? 'Lots' : '%'}
                  title={bookCustomMode === 'LOTS' ? `Enter lots to book (1-${Math.max(1, activeOpenLots)})` : 'Enter % to book (1-100)'}
                  className="w-14 px-1.5 py-1 text-[11px] font-mono font-bold bg-white/80 border border-slate-200/90 rounded-lg text-right shadow-xs focus:outline-none focus:ring-2 focus:ring-indigo-300/60"
                />
                <button
                  type="button"
                  disabled={bookingBusy || submitting}
                  onClick={() => handleBookClick(bookCustomMode, bookCustomVal)}
                  className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-black shadow-sm disabled:opacity-40"
                >
                  {bookingBusy ? '...' : `Book ${bookCustomMode === 'LOTS' ? 'Lots' : '%'}`}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 4 Active Legs Grid */}
      <div className="glass-panel rounded-2xl p-4 border border-slate-200/80">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-indigo-600" />
            <h3 className="text-sm font-black text-slate-900">
              Active 4-Leg Structure
            </h3>
            <span className="text-[11px] text-slate-500 font-medium">
              (Skip same lower strike · Floor 30% min_p · {profitLockMarginPct}% Profit-Lock · Fixed morning hedges)
            </span>
          </div>

        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {renderLegCard('CE Short Leg', legs.short_ce, false)}
          {renderLegCard('PE Short Leg', legs.short_pe, false)}
          {renderLegCard(`CE Fixed Hedge (+${schedule.hedge_offset || 600})`, legs.hedge_ce, true)}
          {renderLegCard(`PE Fixed Hedge (−${schedule.hedge_offset || 600})`, legs.hedge_pe, true)}
        </div>
      </div>

      {/* History, P&L Calendar & CSV Trade Logs */}
      <div className="glass-panel rounded-2xl p-4 border border-slate-200/80">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3 border-b border-slate-200/80 pb-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'adjustments', label: `Adjustment Log (${adjustmentHistory.length})` },
              { id: 'trades', label: `Trade Logs · CSV (${historicalTrades.length || todayTradeLogs.length})` },
              { id: 'calendar', label: `P&L Calendar (${(calendarData.entries || []).length})` },
              { id: 'closed', label: `Closed Legs (${closedLegs.length})` },
              { id: 'sessions', label: `Session History (${sessionHistory.length})` }
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setHistoryTab(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  historyTab === t.id
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 text-[11px] font-mono">
            <span className="text-slate-500 font-sans font-bold">Strategy Total Net:</span>
            <span className={`font-black ${pnlColor(calendarData.summary?.total_net_pnl)}`}>
              {formatInr(calendarData.summary?.total_net_pnl || 0)}
            </span>
          </div>
        </div>

        {historyTab === 'trades' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50/90 border border-slate-200 rounded-xl p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <label className="font-bold text-slate-600">Date Filter:</label>
                <select
                  value={tradeDateFilter}
                  onChange={(e) => {
                    const next = e.target.value;
                    setTradeDateFilter(next);
                    fetchTradeLogs(next);
                  }}
                  className="bg-white border border-slate-300 rounded-lg px-2.5 py-1 text-xs font-mono font-bold text-slate-800"
                >
                  <option value="ALL">All Historical Dates ({tradeDates.length} days)</option>
                  {tradeDates.map((d) => (
                    <option key={d} value={d}>
                      {d} {d === sessionDate ? '(Today)' : ''}
                    </option>
                  ))}
                </select>
                {tradeSummary && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono ml-1">
                    <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-bold">
                      {tradeSummary.trade_count || 0} Trades ({tradeSummary.order_count || 0} Ord)
                    </span>
                    <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-rose-700 font-bold">
                      Exp: −₹{Number(tradeSummary.total_expenses || 0).toFixed(2)}
                    </span>
                    <span className={`px-2 py-0.5 rounded bg-white border border-slate-200 font-black ${pnlColor(tradeSummary.gross_pnl)}`}>
                      Gross: {formatInr(tradeSummary.gross_pnl || 0)}
                    </span>
                    <span className={`px-2 py-0.5 rounded bg-white border border-slate-200 font-black ${pnlColor(tradeSummary.net_pnl_after_expenses)}`}>
                      Net: {formatInr(tradeSummary.net_pnl_after_expenses || 0)}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={savingCsv}
                  onClick={handleSaveTradeLogsCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs disabled:opacity-50"
                  title="Save & sync today's trades into backend/data/delta_neutral_trade_logs.csv"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingCsv ? 'Saving CSV...' : 'Save CSV to Disk'}
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadCsv('all', tradeDateFilter)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs"
                  title="Download formatted CSV for Excel / Google Sheets"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download {tradeDateFilter === 'ALL' ? 'All History CSV' : `${tradeDateFilter} CSV`}
                </button>
              </div>
            </div>

            {loadingTrades && historicalTrades.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">Loading historical trade logs...</div>
            ) : historicalTrades.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">
                No Delta Neutral trades logged yet.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-96 border border-slate-200 rounded-xl">
                <table className="w-full text-[11px] text-left">
                  <thead className="text-[10px] uppercase text-slate-500 bg-slate-50 border-b border-slate-200 sticky top-0">
                    <tr>
                      <th className="py-2 px-2.5">Date &amp; Time</th>
                      <th className="py-2 px-2.5">Symbol</th>
                      <th className="py-2 px-2.5">Side / Role</th>
                      <th className="py-2 px-2.5">Action</th>
                      <th className="py-2 px-2.5 text-right">Qty</th>
                      <th className="py-2 px-2.5 text-right">Price</th>
                      <th className="py-2 px-2.5 text-right">Turnover</th>
                      <th className="py-2 px-2.5 text-right">Rate</th>
                      <th className="py-2 px-2.5 text-right">Expenses</th>
                      <th className="py-2 px-2.5 text-right">Gross P&amp;L</th>
                      <th className="py-2 px-2.5 text-right">Spot</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {historicalTrades.map((tr, idx) => {
                      const isSell = String(tr.side || '').toUpperCase() === 'SELL';
                      return (
                        <tr key={tr.trade_id || idx} className="hover:bg-slate-50/70">
                          <td className="py-1.5 px-2.5 font-mono whitespace-nowrap">
                            <span className="font-bold text-slate-800">{tr.date}</span>{' '}
                            <span className="text-slate-500">{tr.time}</span>
                          </td>
                          <td className="py-1.5 px-2.5 font-mono font-bold text-slate-900 whitespace-nowrap">
                            {tr.symbol}
                          </td>
                          <td className="py-1.5 px-2.5 whitespace-nowrap">
                            <span
                              className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-black mr-1 ${
                                isSell ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
                              }`}
                            >
                              {tr.side}
                            </span>
                            <span className="text-[10px] font-bold text-slate-500">{tr.role}</span>
                          </td>
                          <td className="py-1.5 px-2.5 text-slate-600 font-semibold whitespace-nowrap">
                            {tr.action_type}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono">
                            {tr.qty} <span className="text-slate-400">({tr.lots}L)</span>
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono font-bold">
                            ₹{Number(tr.price || 0).toFixed(2)}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono text-slate-700">
                            ₹{Number(tr.turnover || 0).toFixed(2)}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono text-slate-500">
                            {Number(tr.expense_rate_pct ?? 0.13935)}%
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono font-bold text-rose-600">
                            ₹{Number(tr.total_expense || 0).toFixed(2)}
                          </td>
                          <td className={`py-1.5 px-2.5 text-right font-mono font-black ${pnlColor(tr.gross_pnl)}`}>
                            {Number(tr.gross_pnl || 0) !== 0 ? formatInr(tr.gross_pnl) : '--'}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono text-slate-500">
                            {tr.spot ? Number(tr.spot).toFixed(1) : '--'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {historyTab === 'calendar' && (
          <div className="space-y-4">
            {/* Lifetime & Month Strategy Totals */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <div className="text-[10px] font-bold uppercase text-slate-500">Lifetime Net Profit</div>
                <div className={`text-lg font-black font-mono ${pnlColor(calendarData.summary?.total_net_pnl)}`}>
                  {formatInr(calendarData.summary?.total_net_pnl || 0)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  After all expenses ({calendarData.summary?.total_days || 0} days)
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <div className="text-[10px] font-bold uppercase text-slate-500">Lifetime Gross P&amp;L</div>
                <div className={`text-lg font-black font-mono ${pnlColor(calendarData.summary?.total_gross_pnl)}`}>
                  {formatInr(calendarData.summary?.total_gross_pnl || 0)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  Before brokerage &amp; taxes
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <div className="text-[10px] font-bold uppercase text-slate-500">Total Expenses Paid</div>
                <div className="text-lg font-black font-mono text-rose-600">
                  −₹{Number(calendarData.summary?.total_expenses || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  {calendarData.summary?.total_trades || 0} logged trades
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
                <div className="text-[10px] font-bold uppercase text-slate-500">Win Rate (Net)</div>
                <div className="text-lg font-black font-mono text-slate-900">
                  {Number(calendarData.summary?.win_rate_pct || 0).toFixed(1)}%
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  {calendarData.summary?.win_days || 0}W / {calendarData.summary?.loss_days || 0}L
                </div>
              </div>
              <div className="rounded-xl bg-indigo-50/70 border border-indigo-200 p-3">
                <div className="text-[10px] font-bold uppercase text-indigo-700">{monthStats.label}</div>
                <div className={`text-lg font-black font-mono ${pnlColor(monthStats.net)}`}>
                  {formatInr(monthStats.net)}
                </div>
                <div className="text-[10px] text-indigo-700/80 mt-0.5">
                  G: {formatInr(monthStats.gross)} · E: ₹{monthStats.expenses.toFixed(0)}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Interactive Monthly Grid */}
              <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-3">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setCalendarMonth((prev) =>
                          prev.month === 0
                            ? { year: prev.year - 1, month: 11 }
                            : { year: prev.year, month: prev.month - 1 }
                        )
                      }
                      className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="text-sm font-black text-slate-900 min-w-[140px] text-center">
                      {monthStats.label}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setCalendarMonth((prev) =>
                          prev.month === 11
                            ? { year: prev.year + 1, month: 0 }
                            : { year: prev.year, month: prev.month + 1 }
                        )
                      }
                      className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const parts = sessionDate.split('-');
                        setCalendarMonth({
                          year: parseInt(parts[0], 10),
                          month: parseInt(parts[1], 10) - 1
                        });
                        setSelectedCalDate(sessionDate);
                      }}
                      className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50"
                    >
                      Today
                    </button>
                    <button
                      type="button"
                      disabled={savingCalendar}
                      onClick={() => handleSaveDayToCalendar()}
                      className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {calendarSummary.today_saved ? 'Update Today' : 'Save Today'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-7 gap-1.5 text-center text-[10px] font-black uppercase text-slate-400 mb-1.5">
                  {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
                    <div key={d} className="py-1">
                      {d}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-1.5">
                  {calendarCells.map((cell, idx) => {
                    if (!cell) {
                      return <div key={`empty-${idx}`} className="h-[5.75rem] rounded-xl bg-slate-50/40" />;
                    }
                    const e = cell.entry;
                    const isSelected = selectedCalDate === cell.dateStr;
                    const isToday = cell.dateStr === sessionDate;
                    const netVal = e ? Number(e.net_pnl_after_expenses ?? (Number(e.gross_pnl || 0) - Number(e.expenses || 0))) : 0;
                    const grossVal = e ? Number(e.gross_pnl || 0) : 0;
                    const hasExtrema = Boolean(e && (e.max_profit != null || e.max_loss != null));
                    const maxPVal = e && e.max_profit != null ? Number(e.max_profit) : null;
                    const maxLVal = e && e.max_loss != null ? Number(e.max_loss) : null;

                    let cardCls = 'bg-slate-50/70 border-slate-200/80 hover:border-slate-300';
                    if (e) {
                      if (netVal > 0) {
                        cardCls = 'bg-emerald-50/90 border-emerald-300 hover:border-emerald-400';
                      } else if (netVal < 0 && grossVal > 0) {
                        cardCls = 'bg-amber-50/90 border-amber-300 hover:border-amber-400';
                      } else if (netVal < 0) {
                        cardCls = 'bg-rose-50/90 border-rose-300 hover:border-rose-400';
                      } else {
                        cardCls = 'bg-slate-100 border-slate-300';
                      }
                    }

                    return (
                      <button
                        key={cell.dateStr}
                        type="button"
                        onClick={() => setSelectedCalDate(cell.dateStr)}
                        title={
                          hasExtrema
                            ? `${cell.dateStr} | Net: ${formatInr(netVal)} | Max Profit: ${maxPVal != null ? formatInr(maxPVal) : '--'} | Max Loss: ${maxLVal != null ? formatInr(maxLVal) : '--'}`
                            : undefined
                        }
                        className={`h-[5.75rem] rounded-xl border p-1.5 text-left flex flex-col justify-between transition-all ${cardCls} ${
                          isSelected ? 'ring-2 ring-indigo-600 ring-offset-1' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between w-full">
                          <span
                            className={`text-[11px] font-black ${
                              isToday
                                ? 'px-1.5 py-0.2 rounded bg-indigo-600 text-white'
                                : 'text-slate-700'
                            }`}
                          >
                            {cell.day}
                          </span>
                          {e && (
                            <span className="text-[9px] font-extrabold px-1 rounded bg-white/80 text-slate-600 border border-slate-200">
                              {e.instrument}
                            </span>
                          )}
                        </div>
                        {e ? (
                          <div className="space-y-0.5">
                            <div className={`text-[11px] font-black font-mono leading-tight truncate ${pnlColor(netVal)}`}>
                              {netVal >= 0 ? '+' : '-'}₹{Math.abs(netVal).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                            </div>
                            <div className="text-[9px] font-mono text-slate-500 truncate">
                              G:{grossVal >= 0 ? '+' : ''}{grossVal.toFixed(0)} E:{Number(e.expenses || 0).toFixed(0)}
                            </div>
                            {hasExtrema && (
                              <div className="text-[8.5px] font-mono font-bold truncate flex items-center gap-1">
                                <span className={maxPVal != null ? (maxPVal >= 0 ? 'text-emerald-700' : 'text-rose-600') : 'text-slate-400'}>
                                  ▲{maxPVal != null ? `${maxPVal >= 0 ? '+' : '-'}${Math.abs(maxPVal).toFixed(0)}` : '--'}
                                </span>
                                <span className={maxLVal != null ? (maxLVal < 0 ? 'text-rose-600' : 'text-emerald-700') : 'text-slate-400'}>
                                  ▼{maxLVal != null ? `${maxLVal >= 0 ? '+' : '-'}${Math.abs(maxLVal).toFixed(0)}` : '--'}
                                </span>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="text-[9px] text-slate-300 font-medium">--</div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Selected Day Inspector */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 flex flex-col justify-between space-y-3">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-400">Selected Date</div>
                      <div className="text-base font-black font-mono text-slate-900">
                        {selectedCalDate} {selectedCalDate === sessionDate ? '(Today)' : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => openManualCalendarModal(selectedCalDate)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-100"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      {selectedCalEntry ? 'Edit' : 'Add Entry'}
                    </button>
                  </div>

                  {selectedCalEntry ? (
                    <div className="space-y-2 text-xs">
                      <div className="flex items-baseline justify-between bg-white rounded-xl p-2.5 border border-slate-200">
                        <div>
                          <div className="text-[10px] font-bold text-slate-400 uppercase">Net After Expenses</div>
                          <div className={`text-xl font-black font-mono ${pnlColor(selectedCalEntry.net_pnl_after_expenses)}`}>
                            {formatInr(selectedCalEntry.net_pnl_after_expenses)}
                          </div>
                        </div>
                        <div className="text-right font-mono text-[11px]">
                          <div>
                            Gross:{' '}
                            <span className={`font-black ${pnlColor(selectedCalEntry.gross_pnl)}`}>
                              {formatInr(selectedCalEntry.gross_pnl)}
                            </span>
                          </div>
                          <div className="text-rose-600 font-bold">
                            Exp: −₹{Number(selectedCalEntry.expenses || 0).toFixed(2)}
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-[11px]">
                        <div className="bg-emerald-50/60 rounded-lg p-2 border border-emerald-200">
                          <div className="text-[9px] font-bold uppercase text-emerald-700">
                            Day Max Profit (Gross)
                          </div>
                          <div className={`font-black font-mono ${selectedCalEntry.max_profit != null ? pnlColor(selectedCalEntry.max_profit) : 'text-slate-400'}`}>
                            {selectedCalEntry.max_profit != null ? formatInr(selectedCalEntry.max_profit) : '--'}
                          </div>
                          {selectedCalEntry.max_profit_time && (
                            <div className="text-[9px] font-mono text-slate-500 mt-0.5">
                              @ {selectedCalEntry.max_profit_time}
                            </div>
                          )}
                        </div>
                        <div className="bg-rose-50/60 rounded-lg p-2 border border-rose-200">
                          <div className="text-[9px] font-bold uppercase text-rose-700">
                            Day Max Loss (Gross)
                          </div>
                          <div className={`font-black font-mono ${selectedCalEntry.max_loss != null ? pnlColor(selectedCalEntry.max_loss) : 'text-slate-400'}`}>
                            {selectedCalEntry.max_loss != null ? formatInr(selectedCalEntry.max_loss) : '--'}
                          </div>
                          {selectedCalEntry.max_loss_time && (
                            <div className="text-[9px] font-mono text-slate-500 mt-0.5">
                              @ {selectedCalEntry.max_loss_time}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-[11px]">
                        <div className="bg-white rounded-lg p-2 border border-slate-200">
                          <div className="text-[9px] font-bold uppercase text-slate-400">Instrument &amp; Size</div>
                          <div className="font-black text-slate-800">
                            {selectedCalEntry.instrument} · {selectedCalEntry.lots}L ({selectedCalEntry.qty}q)
                          </div>
                        </div>
                        <div className="bg-white rounded-lg p-2 border border-slate-200">
                          <div className="text-[9px] font-bold uppercase text-slate-400">Adjustments / Trades</div>
                          <div className="font-black text-slate-800">
                            {selectedCalEntry.adjustments || 0} Adj · {selectedCalEntry.trade_count || 0} Trades
                          </div>
                        </div>
                        <div className="bg-white rounded-lg p-2 border border-slate-200">
                          <div className="text-[9px] font-bold uppercase text-slate-400">Exit Reason</div>
                          <div className="font-bold text-slate-700 truncate">{selectedCalEntry.exit_reason || '--'}</div>
                        </div>
                        <div className="bg-white rounded-lg p-2 border border-slate-200">
                          <div className="text-[9px] font-bold uppercase text-slate-400">Exit Time</div>
                          <div className="font-mono font-bold text-slate-700">{selectedCalEntry.exit_time || '--'}</div>
                        </div>
                      </div>

                      {selectedCalEntry.notes && (
                        <div className="bg-white rounded-lg p-2 border border-slate-200 text-[11px] text-slate-600">
                          <span className="font-bold text-slate-700">Notes: </span>
                          {selectedCalEntry.notes}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="py-6 text-center space-y-2">
                      <div className="text-xs text-slate-500">
                        No P&amp;L saved in calendar for <strong>{selectedCalDate}</strong>.
                      </div>
                      {selectedCalDate === sessionDate && (
                        <button
                          type="button"
                          disabled={savingCalendar}
                          onClick={() => handleSaveDayToCalendar()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold"
                        >
                          <Save className="w-3.5 h-3.5" />
                          Save Today ({formatInr(pnl.net_after_expenses)} Net)
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {selectedCalEntry && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setTradeDateFilter(selectedCalDate);
                          fetchTradeLogs(selectedCalDate);
                          setHistoryTab('trades');
                        }}
                        className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50"
                      >
                        View Trades
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadCsv('date', selectedCalDate)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] font-bold text-emerald-700 hover:bg-emerald-50"
                      >
                        <Download className="w-3 h-3" /> CSV
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteCalendarEntry(selectedCalDate)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold text-rose-600 hover:bg-rose-50"
                      title="Delete calendar entry"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {historyTab === 'adjustments' && (
          adjustmentHistory.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              No entries or adjustments recorded today yet.
            </div>
          ) : (
            <div className="space-y-2.5 max-h-80 overflow-y-auto pr-1">
              {adjustmentHistory.map((item, idx) => (
                <div key={idx} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-2">
                      <span className="font-black px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px]">
                        {item.type}
                      </span>
                      <span className="font-mono font-bold text-slate-700">{item.time}</span>
                      {item.spot && (
                        <span className="text-slate-600 font-semibold">Spot: {item.spot}</span>
                      )}
                    </div>
                    <span className={`font-mono font-black ${pnlColor(item.realized_pnl_after)}`}>
                      Realized: {formatInr(item.realized_pnl_after)}
                    </span>
                  </div>
                  {Array.isArray(item.actions) && item.actions.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                      {item.actions.map((act, aIdx) => {
                        const isSell = String(act?.side || '').toUpperCase() === 'SELL';
                        return (
                          <span
                            key={aIdx}
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border font-mono text-[11px] font-extrabold ${
                              isSell
                                ? 'bg-rose-50 text-rose-700 border-rose-300'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-300'
                            }`}
                          >
                            <span
                              className={`px-1 py-0.2 rounded text-[9px] font-black text-white ${
                                isSell ? 'bg-rose-600' : 'bg-emerald-600'
                              }`}
                            >
                              {isSell ? 'SELL' : 'BUY'}
                            </span>
                            <span>{String(act?.text || '').replace(/^(BUY|SELL)\s+/i, '')}</span>
                          </span>
                        );
                      })}
                    </div>
                  )}
                  <p className="text-slate-700 leading-relaxed">{renderColoredLogDetails(item.details)}</p>
                </div>
              ))}
            </div>
          )
        )}

        {historyTab === 'closed' && (
          closedLegs.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              No closed adjustment legs yet today.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-xs text-left">
                <thead className="text-[10px] uppercase text-slate-400 border-b border-slate-200">
                  <tr>
                    <th className="py-2 pr-3">Role</th>
                    <th className="py-2 pr-3">Symbol</th>
                    <th className="py-2 pr-3">Qty</th>
                    <th className="py-2 pr-3">Entry</th>
                    <th className="py-2 pr-3">Exit</th>
                    <th className="py-2 pr-3">Time</th>
                    <th className="py-2 pr-3">Reason</th>
                    <th className="py-2 text-right">Realized P&L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {closedLegs.map((cl, idx) => (
                    <tr key={idx}>
                      <td className="py-2 pr-3 font-bold">
                        <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-black mr-1.5 ${
                          String(cl.side || '').toUpperCase() === 'SELL'
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-emerald-100 text-emerald-700'
                        }`}>
                          {cl.side}
                        </span>
                        <span className="text-slate-600">({cl.role})</span>
                      </td>
                      <td className="py-2 pr-3 font-mono font-semibold text-slate-800">{cl.symbol}</td>
                      <td className="py-2 pr-3">{cl.qty}</td>
                      <td className="py-2 pr-3 font-mono">₹{Number(cl.entry_price).toFixed(2)}</td>
                      <td className="py-2 pr-3 font-mono">₹{Number(cl.exit_price).toFixed(2)}</td>
                      <td className="py-2 pr-3 font-mono text-slate-500">{cl.entry_time} → {cl.exit_time}</td>
                      <td className="py-2 pr-3 text-slate-600">{cl.reason}</td>
                      <td className={`py-2 text-right font-mono font-black ${pnlColor(cl.pnl)}`}>
                        {formatInr(cl.pnl)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}

        {historyTab === 'sessions' && (
          sessionHistory.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-400">
              No completed daily sessions logged yet.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-xs text-left">
                <thead className="text-[10px] uppercase text-slate-400 border-b border-slate-200">
                  <tr>
                    <th className="py-2 pr-3">Date</th>
                    <th className="py-2 pr-3">Index</th>
                    <th className="py-2 pr-3">Qty</th>
                    <th className="py-2 pr-3">Adjustments</th>
                    <th className="py-2 pr-3">Exit Reason</th>
                    <th className="py-2 pr-3">Exit Time</th>
                    <th className="py-2 text-right">Net P&L</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sessionHistory.map((s, idx) => (
                    <tr key={idx}>
                      <td className="py-2 pr-3 font-mono font-bold">{s.date}</td>
                      <td className="py-2 pr-3 font-bold">{s.instrument}</td>
                      <td className="py-2 pr-3">{s.qty} ({s.lots}L)</td>
                      <td className="py-2 pr-3">{s.adjustments}</td>
                      <td className="py-2 pr-3">{s.exit_reason}</td>
                      <td className="py-2 pr-3 font-mono">{s.exit_time}</td>
                      <td className={`py-2 text-right font-mono font-black ${pnlColor(s.net_pnl)}`}>
                        {formatInr(s.net_pnl)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        )}
      </div>

      {/* Strategy Rules Modal */}
      {showRulesModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[85vh] overflow-y-auto p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-3">
              <h3 className="text-base font-black text-slate-900">
                Delta Neutral Strangle — Confirmed Rules
              </h3>
              <button
                type="button"
                onClick={() => setShowRulesModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3 text-xs text-slate-700 leading-relaxed">
              <div>
                <div className="font-black text-slate-900 mb-1">1. Independent NIFTY &amp; SENSEX Schedules (Holiday Shift Supported)</div>
                <ul className="list-disc pl-5 space-y-0.5">
                  <li><strong>NIFTY (±600 Hedge, 50 Step):</strong> Mon ₹15–₹18 · Tue (Expiry) ₹10–₹12 · Wed ₹30–₹36 · Thu ₹25–₹30 · Fri ₹20–₹24</li>
                  <li><strong>SENSEX (±1500 Hedge, 100 Step):</strong> Mon ₹50–₹60 · Tue ₹40–₹48 · Wed ₹30–₹36 · Thu (Expiry) ₹20–₹24 · Fri ₹60–₹72</li>
                  <li><strong>Next-Day Holiday Shift:</strong> Non-expiry days automatically step down to the next trading day&apos;s lower range when tomorrow is a holiday.</li>
                </ul>
              </div>
              <div>
                <div className="font-black text-slate-900 mb-1">2. Entry, Fixed Morning Hedges &amp; Initial Credit</div>
                <p>Enters at <strong>09:16:00 IST</strong> (or immediately anytime between 09:16–15:20 IST when started; re-entry allowed after square off). Buys outer hedges FIRST (snapped to nearest listed strike, further OTM on tie), then sells highest-LTP OTM CE &amp; PE strikes inside range (closest to Spot on tie) and records <code>initial_credit = (Short_CE + Short_PE) × Qty</code>. <strong>Morning hedges stay fixed all day.</strong></p>
              </div>
              <div>
                <div className="font-black text-slate-900 mb-1">3. ±90% Trigger, 30% Micro-Floor &amp; Skip Same Lower Strike (0s Cooldown)</div>
                <ul className="list-disc pl-5 space-y-0.5">
                  <li><strong>Micro-Premium Floor:</strong> <code>floor = 0.30 × min_p</code> (e.g. ₹3.00 Tue NIFTY, ₹4.50 Mon, ₹6.00 Fri/Thu, ₹9.00 Wed). If <code>H &lt; floor</code>, adjustments pause to avoid micro-churn and let remaining theta decay.</li>
                  <li><strong>Trigger:</strong> <code>H ≥ floor</code> and <code>((H − L) / L) × 100 ≥ 90.0%</code> evaluated continuously (0s cooldown, no strike exclusion).</li>
                  <li><strong>Adjustment #1 (AGGRESSIVE):</strong> Close lower-LTP short leg, sell fresh OTM strike on that side closest to <code>H</code> (skip if same strike).</li>
                  <li><strong>Adjustments #2+ (Time-Band Hybrid Switching):</strong>
                    <ul className="list-disc pl-5 mt-0.5 space-y-0.5">
                      <li><strong>09:16–11:00 IST (Morning):</strong> Ceiling = <code>1.40 × min_p</code> (e.g. ₹14 Tue NIFTY, ₹28 Thu SENSEX). If <code>H ≤ Ceiling</code> → <strong>AGGRESSIVE</strong> (hold <code>H</code>, roll <code>L</code> in); if <code>H &gt; Ceiling</code> → <strong>CONSERVATIVE</strong>.</li>
                      <li><strong>11:00–13:00 IST (Midday):</strong> Ceiling = <code>1.10 × min_p</code> (e.g. ₹11 Tue NIFTY, ₹22 Thu SENSEX). If <code>H ≤ Ceiling</code> → <strong>AGGRESSIVE</strong>; if <code>H &gt; Ceiling</code> → <strong>CONSERVATIVE</strong>.</li>
                      <li><strong>13:00–15:20 IST (Afternoon):</strong> Always <strong>CONSERVATIVE</strong> down to the 30% Micro-Floor.</li>
                    </ul>
                  </li>
                  <li><strong>CONSERVATIVE Mode:</strong> Step Higher side literally <strong>1 strike further OTM</strong> (<code>+50/+100</code> CE, <code>−50/−100</code> PE) → match Lower-side OTM strike to that new Higher leg&apos;s live LTP (tie-break: higher premium).</li>
                  <li><strong>Skip Same Lower Strike:</strong> If the matched Lower strike equals the existing Lower strike, keep it open (0 exit/re-entry orders on that side) and only roll the Higher leg.</li>
                  <li>If the stepped Higher short leg reaches its morning hedge strike, the engine buys a shifted hedge <strong>1 strike further OTM first</strong>, then closes the old hedge &amp; replaced shorts, and sells the new shorts.</li>
                </ul>
              </div>
              <div>
                <div className="font-black text-slate-900 mb-1">4. Editable % Margin Profit-Lock, Partial Booking &amp; 15:20:00 IST EOD Exit</div>
                <p><strong>Editable Profit-Lock % (Default 0.75%) &amp; Position Margin:</strong> Default margin is <strong>₹1,00,000 per lot</strong> and can be edited anytime via <strong>Margin ₹</strong> (to match daily/expiry broker margin) alongside <strong>Target %</strong>. If <code>day_net_pnl ≥ Target% × Deployed Margin</code> (including realized P&amp;L from morning adjustments &amp; partial bookings), all legs square off automatically (Shorts first, then Hedges). <strong>Partial Booking:</strong> Book 25%, 50%, 100%, Custom %, or Custom Lots anytime while running (Shorts closed first, then Hedges). <strong>15:20:00 EOD Exit:</strong> Unconditionally closes short legs first, then fixed morning hedges via XTS Interactive API.</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Holiday Calendar Modal */}
      {showHolidayModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full max-h-[85vh] overflow-y-auto p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-3">
              <h3 className="text-base font-black text-slate-900">
                NSE / BSE Holiday Calendar (2026)
              </h3>
              <button
                type="button"
                onClick={() => setShowHolidayModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="flex items-center gap-2">
                <input
                  type="date"
                  value={newHolidayDate}
                  onChange={(e) => setNewHolidayDate(e.target.value)}
                  className="flex-1 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={handleAddCustomHoliday}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-600 text-white font-bold hover:bg-indigo-700"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Holiday
                </button>
              </div>

              {customHolidays.length > 0 && (
                <div>
                  <div className="font-bold text-slate-700 mb-1">Custom Holidays</div>
                  <div className="flex flex-wrap gap-1.5">
                    {customHolidays.map((d) => (
                      <span key={d} className="inline-flex items-center gap-1 bg-amber-100 text-amber-900 px-2 py-1 rounded-lg font-mono font-bold">
                        {d}
                        <button type="button" onClick={() => handleRemoveCustomHoliday(d)} className="hover:text-rose-700">
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="font-bold text-slate-700 mb-1">Built-in 2026 NSE/BSE Weekday Holidays</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {builtinHolidays.map((d) => (
                    <div key={d} className="bg-slate-100 border border-slate-200 rounded-lg px-2 py-1 font-mono text-slate-700 text-center">
                      {d}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manual / Edit Calendar Entry Modal */}
      {showManualCalModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 mb-3">
              <h3 className="text-base font-black text-slate-900">
                Save / Edit Calendar P&amp;L ({manualCalForm.date})
              </h3>
              <button
                type="button"
                onClick={() => setShowManualCalModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-600 mb-1">Date</label>
                  <input
                    type="date"
                    value={manualCalForm.date}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, date: e.target.value }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">Instrument</label>
                  <select
                    value={manualCalForm.instrument}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, instrument: e.target.value }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-bold"
                  >
                    <option value="NIFTY">NIFTY</option>
                    <option value="SENSEX">SENSEX</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-600 mb-1">Lots</label>
                  <input
                    type="number"
                    min={1}
                    value={manualCalForm.lots}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, lots: parseInt(e.target.value, 10) || 1 }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">Qty</label>
                  <input
                    type="number"
                    min={0}
                    value={manualCalForm.qty}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, qty: parseInt(e.target.value, 10) || 0 }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">Adjustments</label>
                  <input
                    type="number"
                    min={0}
                    value={manualCalForm.adjustments}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, adjustments: parseInt(e.target.value, 10) || 0 }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-600 mb-1">Gross P&amp;L (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={manualCalForm.gross_pnl}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, gross_pnl: e.target.value }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-600 mb-1">Expenses (₹)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={manualCalForm.expenses}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, expenses: e.target.value }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold text-emerald-700 mb-1">Max Profit (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder="Intraday high"
                    value={manualCalForm.max_profit}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, max_profit: e.target.value }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-rose-700 mb-1">Max Loss (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder="Intraday low"
                    value={manualCalForm.max_loss}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, max_loss: e.target.value }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-500 mb-1">Max Profit Time</label>
                  <input
                    type="text"
                    placeholder="HH:MM:SS"
                    value={manualCalForm.max_profit_time}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, max_profit_time: e.target.value }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-500 mb-1">Max Loss Time</label>
                  <input
                    type="text"
                    placeholder="HH:MM:SS"
                    value={manualCalForm.max_loss_time}
                    onChange={(e) => setManualCalForm((p) => ({ ...p, max_loss_time: e.target.value }))}
                    className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5 font-mono"
                  />
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2 flex items-center justify-between">
                <span className="font-bold text-slate-600">Net After Expenses:</span>
                <span
                  className={`font-mono font-black ${pnlColor(
                    (Number(manualCalForm.gross_pnl) || 0) - (Number(manualCalForm.expenses) || 0)
                  )}`}
                >
                  {formatInr((Number(manualCalForm.gross_pnl) || 0) - (Number(manualCalForm.expenses) || 0))}
                </span>
              </div>
              <div>
                <label className="block font-bold text-slate-600 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={manualCalForm.notes}
                  onChange={(e) => setManualCalForm((p) => ({ ...p, notes: e.target.value }))}
                  placeholder="Optional trade notes for this session..."
                  className="w-full border border-slate-200 rounded-xl px-2.5 py-1.5"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowManualCalModal(false)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 font-bold text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingCalendar}
                  onClick={async () => {
                    await handleSaveDayToCalendar({
                      ...manualCalForm,
                      manual: true,
                      gross_pnl: Number(manualCalForm.gross_pnl) || 0,
                      expenses: Number(manualCalForm.expenses) || 0,
                      max_profit: manualCalForm.max_profit === '' ? '' : Number(manualCalForm.max_profit),
                      max_loss: manualCalForm.max_loss === '' ? '' : Number(manualCalForm.max_loss),
                      max_profit_time: manualCalForm.max_profit_time || '',
                      max_loss_time: manualCalForm.max_loss_time || ''
                    });
                    setSelectedCalDate(manualCalForm.date);
                    setShowManualCalModal(false);
                  }}
                  className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold"
                >
                  Save Entry
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
