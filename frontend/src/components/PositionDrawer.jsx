import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronUp,
  ChevronDown,
  AlertCircle,
  XCircle,
  Eye,
  EyeOff,
  ArrowRight,
  Target,
  ShieldAlert,
  Check,
  X,
  Edit2,
  Trash2,
  TrendingUp,
  Layers,
  Activity,
  RefreshCw,
  Search,
  ListOrdered,
  FileText,
  Ban
} from 'lucide-react';

const STATUS_BADGE_CLASSES = {
  OPEN: 'bg-amber-100 text-amber-800 border-amber-300',
  PARTIALLY_FILLED: 'bg-indigo-100 text-indigo-800 border-indigo-300',
  FILLED: 'bg-emerald-100 text-emerald-800 border-emerald-300',
  CANCELLED: 'bg-slate-200 text-slate-700 border-slate-300',
  REJECTED: 'bg-rose-100 text-rose-800 border-rose-300',
  FAILED: 'bg-rose-100 text-rose-800 border-rose-300'
};

const parseBookTimestamp = (row) => {
  const timeStr = String(row?.time || '').trim();
  const dateStr = String(row?.date || '').trim();
  if (!timeStr && !dateStr) return 0;

  // Handle DD-MM-YYYY HH:MM:SS or DD/MM/YYYY HH:MM:SS (XTS format)
  const dmyMatch = timeStr.match(/^(\d{2})[-/](\d{2})[-/](\d{4})[T\s](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/);
  if (dmyMatch) {
    const [, dd, mm, yyyy, hh, mi, ss, ms = '0'] = dmyMatch;
    return Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss), Number(ms.padEnd(3, '0').slice(0, 3)));
  }

  // Handle ISO or YYYY-MM-DD HH:MM:SS
  const combined = dateStr && !timeStr.includes(dateStr) ? `${dateStr}T${timeStr}` : timeStr;
  const parsed = Date.parse(combined.includes(' ') && !combined.includes('T') ? combined.replace(' ', 'T') : combined);
  if (!Number.isNaN(parsed)) return parsed;

  // Handle bare HH:MM:SS(.mmm)
  const hmsMatch = timeStr.match(/(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d+))?/);
  if (hmsMatch) {
    const [, hh, mi, ss, ms = '0'] = hmsMatch;
    return Number(hh) * 3600000 + Number(mi) * 60000 + Number(ss) * 1000 + Number(ms.padEnd(3, '0').slice(0, 3));
  }
  return 0;
};

const sortBookRows = (rows, sortConfig) => {
  const { key, dir } = sortConfig;
  const mult = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === 'time') {
      const ta = parseBookTimestamp(a);
      const tb = parseBookTimestamp(b);
      if (ta !== tb) return (ta - tb) * mult;
      return String(a.time || '').localeCompare(String(b.time || '')) * mult;
    }
    if (['order_qty', 'filled_qty', 'order_price', 'avg_price', 'trade_price', 'trade_value'].includes(key)) {
      const na = Number(a[key]) || 0;
      const nb = Number(b[key]) || 0;
      return (na - nb) * mult;
    }
    if (key === 'order_id' || key === 'trade_id') {
      const sa = String(a[key] || '');
      const sb = String(b[key] || '');
      const na = Number(sa);
      const nb = Number(sb);
      if (!Number.isNaN(na) && !Number.isNaN(nb) && sa !== '' && sb !== '') {
        return (na - nb) * mult;
      }
      return sa.localeCompare(sb) * mult;
    }
    return String(a[key] || '').localeCompare(String(b[key] || '')) * mult;
  });
};

const SortableTh = ({ label, sortKey, sortConfig, onSort, align = 'center', className = '' }) => {
  const isActive = sortConfig.key === sortKey;
  return (
    <th className={`py-2 px-2.5 ${align === 'left' ? 'text-left' : align === 'right' ? 'text-right' : 'text-center'} ${className}`}>
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 font-bold uppercase tracking-wider cursor-pointer hover:text-slate-900 transition-colors ${
          isActive ? 'text-indigo-700' : 'text-slate-600'
        }`}
        title={`Sort by ${label}`}
      >
        <span>{label}</span>
        <span className="text-[9px] leading-none">
          {isActive ? (sortConfig.dir === 'asc' ? '▲' : '▼') : '⇅'}
        </span>
      </button>
    </th>
  );
};

const BookSymbolCell = ({ row }) => {
  const optType = (row.option_type || (String(row.symbol || '').toUpperCase().includes('CE') ? 'CE' : 'PE')).toUpperCase();
  const strike = parsePositionStrike(row);
  return (
    <td className="py-2 px-2.5 text-left font-bold text-slate-800 tabular-nums whitespace-nowrap">
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center gap-1.5 flex-nowrap">
          <span
            className={`px-1.5 py-0.5 rounded text-[10px] font-black tracking-wider ${
              optType === 'CE' ? 'bg-blue-600 text-white shadow-2xs' : optType === 'PE' ? 'bg-rose-600 text-white shadow-2xs' : 'bg-slate-600 text-white'
            }`}
          >
            {optType}
          </span>
          <span className="font-extrabold text-slate-900 text-xs">
            {strike ? strike.toLocaleString('en-IN') : ''} {optType !== 'FUT' ? optType : ''}
          </span>
          {row.strategy_tag && row.strategy_tag !== 'MANUAL' && (
            <span className="px-1.5 py-0.2 rounded text-[9px] font-extrabold bg-indigo-100 text-indigo-800 border border-indigo-200">
              {row.strategy_tag}
            </span>
          )}
        </div>
        <span className="text-[10px] text-slate-400 font-medium pl-0.5 font-mono">
          {row.symbol}
        </span>
      </div>
    </td>
  );
};

const parsePositionStrike = (pos) => {
  if (pos?.strike && !isNaN(Number(pos.strike))) return Number(pos.strike);
  const sym = String(pos?.symbol || '').trim().toUpperCase();
  const xtsMatch = sym.match(/(?:CE|PE)\s+(\d{4,6})/i);
  if (xtsMatch) return parseInt(xtsMatch[1], 10);
  const stripped = sym.replace(/^(?:NSE:|BSE:)?(?:NIFTY|SENSEX)\d{2}(?:[A-Z]{3}|[1-9OND]\d{2})/, '');
  const fyersMatch = stripped.match(/(\d{4,6})\s*(?:CE|PE)/i) || sym.match(/(\d{4,6})\s*(?:CE|PE)/i);
  if (fyersMatch) return parseInt(fyersMatch[1], 10);
  const nums = (stripped || sym).match(/\d{4,5}/g) || [];
  const nonYear = nums.filter((n) => !['2024', '2025', '2026', '2027', '2028'].includes(n));
  return nonYear.length ? parseInt(nonYear[nonYear.length - 1], 10) : 0;
};

const StrikeLtpDropdown = ({
  candidates = [],
  selectedCandidate,
  onChange,
  variant = 'closer',
  embedded = false,
  formatCurrency,
  title
}) => {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, left: 0, openUp: false });
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  const isCloser = variant === 'closer';
  const triggerClasses = embedded
    ? isCloser
      ? 'text-emerald-950 bg-emerald-50/70 hover:bg-emerald-100 border-0 rounded-none font-bold'
      : 'text-amber-950 bg-amber-50/70 hover:bg-amber-100 border-0 rounded-none font-bold'
    : isCloser
    ? 'text-emerald-700 bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/50 rounded-md border'
    : 'text-orange-600 bg-orange-500/15 hover:bg-orange-500/25 border-orange-300/80 rounded-md border';

  const activeItemClasses = isCloser
    ? 'bg-emerald-50 text-emerald-800 font-bold'
    : 'bg-orange-50 text-orange-700 font-bold';

  const priceClasses = isCloser ? 'text-emerald-700' : 'text-orange-600';

  const updatePosition = () => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const menuHeight = Math.min(240, Math.max(48, candidates.length * 32 + 10));
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < menuHeight + 12 && rect.top > spaceBelow;
    const menuWidth = 196;
    const left = Math.min(rect.left, window.innerWidth - menuWidth - 12);

    setMenuPos({
      top: openUp ? rect.top - 4 : rect.bottom + 4,
      left: Math.max(8, left),
      openUp
    });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();

    const handleOutside = (e) => {
      if (
        triggerRef.current?.contains(e.target) ||
        menuRef.current?.contains(e.target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleEscape = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const handleScrollOrResize = (e) => {
      if (menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [open, candidates.length]);

  const ltpLabel = selectedCandidate ? formatCurrency(selectedCandidate.ltp) : '--';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={candidates.length === 0}
        onClick={() => setOpen((prev) => !prev)}
        title={title}
        className={`inline-flex items-center justify-between gap-1.5 px-2 h-7 min-w-[64px] text-xs font-semibold tabular-nums transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${triggerClasses}`}
      >
        <span>{ltpLabel}</span>
        <ChevronDown className={`w-3 h-3 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open &&
        candidates.length > 0 &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              left: `${menuPos.left}px`,
              top: `${menuPos.top}px`,
              transform: menuPos.openUp ? 'translateY(-100%)' : 'none',
              zIndex: 9999
            }}
            className="w-[196px] max-h-60 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-xl"
          >
            {candidates.map((c) => {
              const isSelected = c.symbol === selectedCandidate?.symbol;
              return (
                <button
                  key={c.symbol}
                  type="button"
                  onClick={() => {
                    onChange(c.symbol);
                    setOpen(false);
                  }}
                  className={`w-full px-2.5 py-1.5 text-left text-[11px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    isSelected ? activeItemClasses : 'text-slate-700 hover:bg-slate-50 font-medium'
                  }`}
                >
                  <span className="truncate">
                    {c.strike.toLocaleString('en-IN')} {c.optType}
                    {c.inPos ? ' ★' : ''}
                  </span>
                  <span className={`tabular-nums font-semibold shrink-0 ${priceClasses}`}>
                    {c.isEst ? '~' : ''}₹{formatCurrency(c.ltp)}
                  </span>
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
};

export default function PositionDrawer({
  positions = [],
  bookedPositions = [],
  snapshotMode = false,
  snapshotSavedAt = '',
  mtm,
  onExitPosition,
  onSquareOffAll,
  onQuickBook,
  onBookSelected,
  onSquareOffStrategy,
  isPaperMode,
  strikesCache = { NIFTY: [], SENSEX: [] },
  niftyOverview,
  sensexOverview,
  onRollPosition,
  onSetTargetSL,
  onUpdatePaperMargin,
  globalTarget = null,
  globalSL = null,
  globalTargetPct = 100,
  globalSlPct = 100,
  onSetGlobalTargetSL,
  globalAtmRule = null,
  onSetGlobalAtmRule,
  activeInstrument = 'NIFTY',
  onOpenMtmChart,
  onOpenPayoff,
  apiBase = '',
  showToast
}) {
  const [isOpen, setIsOpen] = useState(false); // Default hidden on open; user clicks to open
  const [activeDrawerTab, setActiveDrawerTab] = useState('positions'); // 'positions' | 'orders' | 'trades'
  const [selectedIndex, setSelectedIndex] = useState('ALL'); // 'ALL' | 'NIFTY' | 'SENSEX'
  const [selectedStrategy, setSelectedStrategy] = useState('ALL'); // 'ALL' | 'RANGEFLOW' | 'STRADDLE' | 'MANUAL'
  const [bookingPct, setBookingPct] = useState(null);
  const [selectedPosKeys, setSelectedPosKeys] = useState([]);
  const [customBookPct, setCustomBookPct] = useState('25');
  const [bookingSelectedBusy, setBookingSelectedBusy] = useState(false);

  // Order Book & Trade Book state
  const [orderBook, setOrderBook] = useState([]);
  const [tradeBook, setTradeBook] = useState([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [tradesLoading, setTradesLoading] = useState(false);
  const [ordersLastUpdated, setOrdersLastUpdated] = useState('');
  const [tradesLastUpdated, setTradesLastUpdated] = useState('');
  const [bookScope, setBookScope] = useState('today'); // Paper mode: 'today' | 'all'
  const [orderStatusFilter, setOrderStatusFilter] = useState('ALL');
  const [orderSideFilter, setOrderSideFilter] = useState('ALL');
  const [orderSearch, setOrderSearch] = useState('');
  const [orderSort, setOrderSort] = useState({ key: 'time', dir: 'desc' });
  const [tradeSideFilter, setTradeSideFilter] = useState('ALL');
  const [tradeInstFilter, setTradeInstFilter] = useState('ALL');
  const [tradeSearch, setTradeSearch] = useState('');
  const [tradeSort, setTradeSort] = useState({ key: 'time', dir: 'desc' });
  const [cancellingOrderId, setCancellingOrderId] = useState(null);
  const [cancellingAll, setCancellingAll] = useState(false);
  const [showPaperMarginModal, setShowPaperMarginModal] = useState(false);
  const [customPaperMargin, setCustomPaperMargin] = useState('1000000');
  const [showTargetModal, setShowTargetModal] = useState(false);
  const [targetInput, setTargetInput] = useState('');
  const [targetPct, setTargetPct] = useState(100);
  const [showSlModal, setShowSlModal] = useState(false);
  const [slInput, setSlInput] = useState('');
  const [slPct, setSlPct] = useState(100);
  const [showAtmModal, setShowAtmModal] = useState(false);
  const [atmInstrument, setAtmInstrument] = useState('NIFTY');
  const [atmDirection, setAtmDirection] = useState('BELOW');
  const [atmTriggerInput, setAtmTriggerInput] = useState('');
  const [atmPctMode, setAtmPctMode] = useState('100'); // '25' | '50' | '100' | 'custom'
  const [atmCustomPctInput, setAtmCustomPctInput] = useState('75');
  const [atmScope, setAtmScope] = useState('ALL'); // 'ALL' | 'INDEX'
  const [isMtmHidden, setIsMtmHidden] = useState(() => {
    try {
      return localStorage.getItem('optalgoflow_hide_mtm') === 'true';
    } catch {
      return false;
    }
  });

  // Number comma formatter with Indian numbering system (e.g. 24,074.20)
  const formatCurrency = (val) => {
    if (val === undefined || val === null || isNaN(val)) return '0.00';
    const num = Number(val);
    return Math.abs(num).toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  };

  // Universal Action state per position: { [symbol]: { actionLots, actionPct, closerStrikeSymbol, awayStrikeSymbol, targetVal, editingTarget, slVal, editingSL } }
  const [posActionState, setPosActionState] = useState({});

  const fetchOrderBook = async (force = false) => {
    setOrdersLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/order-book?is_paper=${isPaperMode}&force=${force}&scope=${bookScope}`);
      if (res.ok) {
        const data = await res.json();
        setOrderBook(Array.isArray(data) ? data : []);
        setOrdersLastUpdated(new Date().toLocaleTimeString('en-IN', { hour12: false }));
      }
    } catch (e) {
      console.error('Error fetching order book:', e);
    } finally {
      setOrdersLoading(false);
    }
  };

  const fetchTradeBook = async (force = false) => {
    setTradesLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/trade-book?is_paper=${isPaperMode}&force=${force}&scope=${bookScope}`);
      if (res.ok) {
        const data = await res.json();
        setTradeBook(Array.isArray(data) ? data : []);
        setTradesLastUpdated(new Date().toLocaleTimeString('en-IN', { hour12: false }));
      }
    } catch (e) {
      console.error('Error fetching trade book:', e);
    } finally {
      setTradesLoading(false);
    }
  };

  // Auto-refresh Order Book / Trade Book every 3 seconds when drawer is open on that tab
  useEffect(() => {
    if (!isOpen || (activeDrawerTab !== 'orders' && activeDrawerTab !== 'trades')) return;
    let disposed = false;
    const loadCurrent = async (force = false) => {
      if (disposed) return;
      if (activeDrawerTab === 'orders') {
        await fetchOrderBook(force);
      } else if (activeDrawerTab === 'trades') {
        await fetchTradeBook(force);
      }
    };
    loadCurrent(false);
    const intervalId = setInterval(() => {
      loadCurrent(false);
    }, 3000);
    return () => {
      disposed = true;
      clearInterval(intervalId);
    };
  }, [isOpen, activeDrawerTab, isPaperMode, bookScope]);

  const handleCancelOrder = async (orderId) => {
    if (!orderId || isPaperMode || cancellingOrderId) return;
    setCancellingOrderId(orderId);
    try {
      const res = await fetch(`${apiBase}/api/orders/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_id: orderId })
      });
      const data = await res.json();
      if (data.success) {
        if (showToast) showToast('ORDER CANCELLED', `Order #${orderId} cancelled successfully.`, 'success');
      } else {
        if (showToast) showToast('CANCEL FAILED', data.message || `Could not cancel #${orderId}`, 'error');
      }
      await fetchOrderBook(true);
    } catch (e) {
      if (showToast) showToast('CANCEL ERROR', e.message || 'Network error cancelling order', 'error');
    } finally {
      setCancellingOrderId(null);
    }
  };

  const handleCancelAllOrders = async () => {
    if (isPaperMode || cancellingAll) return;
    const openCount = orderBook.filter((o) => o.can_cancel).length;
    if (openCount === 0) return;
    if (!window.confirm(`Cancel all ${openCount} open live order(s) on XTS?`)) return;
    setCancellingAll(true);
    try {
      const res = await fetch(`${apiBase}/api/orders/cancel-all`, { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        if (showToast) showToast('ALL OPEN ORDERS CANCELLED', data.message || 'Cancelled open orders.', 'success');
      } else {
        if (showToast) showToast('CANCEL ALL PARTIAL/FAILED', data.message || 'Some orders could not be cancelled.', 'error');
      }
      await fetchOrderBook(true);
    } catch (e) {
      if (showToast) showToast('CANCEL ALL ERROR', e.message || 'Network error', 'error');
    } finally {
      setCancellingAll(false);
    }
  };

  const toggleSort = (setter) => (key) => {
    setter((prev) => ({
      key,
      dir: prev.key === key && prev.dir === 'desc' ? 'asc' : 'desc'
    }));
  };

  const openOrderCount = React.useMemo(
    () => orderBook.filter((o) => o.can_cancel).length,
    [orderBook]
  );

  const orderStatusCounts = React.useMemo(() => {
    const counts = { ALL: orderBook.length, OPEN: 0, FILLED: 0, PARTIALLY_FILLED: 0, CANCELLED: 0, REJECTED: 0 };
    orderBook.forEach((o) => {
      if (counts[o.status] !== undefined) counts[o.status] += 1;
    });
    return counts;
  }, [orderBook]);

  const filteredSortedOrders = React.useMemo(() => {
    const q = orderSearch.trim().toUpperCase();
    const filtered = orderBook.filter((o) => {
      if (orderStatusFilter !== 'ALL' && o.status !== orderStatusFilter) return false;
      if (orderSideFilter !== 'ALL' && o.side !== orderSideFilter) return false;
      if (q) {
        const hay = `${o.symbol} ${o.order_id} ${o.strategy_tag} ${o.status} ${o.reason}`.toUpperCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return sortBookRows(filtered, orderSort);
  }, [orderBook, orderStatusFilter, orderSideFilter, orderSearch, orderSort]);

  const filteredSortedTrades = React.useMemo(() => {
    const q = tradeSearch.trim().toUpperCase();
    const filtered = tradeBook.filter((t) => {
      if (tradeSideFilter !== 'ALL' && t.side !== tradeSideFilter) return false;
      if (tradeInstFilter !== 'ALL' && t.instrument !== tradeInstFilter) return false;
      if (q) {
        const hay = `${t.symbol} ${t.trade_id} ${t.order_id} ${t.strategy_tag}`.toUpperCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return sortBookRows(filtered, tradeSort);
  }, [tradeBook, tradeSideFilter, tradeInstFilter, tradeSearch, tradeSort]);

  const tradeTotals = React.useMemo(() => {
    return filteredSortedTrades.reduce(
      (acc, t) => {
        const val = Number(t.trade_value) || 0;
        if (t.side === 'BUY') acc.buyValue += val;
        else if (t.side === 'SELL') acc.sellValue += val;
        acc.totalValue += val;
        acc.totalQty += Number(t.filled_qty) || 0;
        return acc;
      },
      { buyValue: 0, sellValue: 0, totalValue: 0, totalQty: 0 }
    );
  }, [filteredSortedTrades]);

  const toggleHideMtm = () => {
    setIsMtmHidden((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('optalgoflow_hide_mtm', String(next));
      } catch {}
      return next;
    });
  };

  const readOnly = Boolean(snapshotMode);
  const viewOnlyTitle = readOnly ? 'View only — XTS offline snapshot. Orders are disabled.' : undefined;

  const handleQuickBook = async (pct) => {
    if (readOnly) {
      if (showToast) showToast('View Only', 'XTS is offline. Saved snapshot is read-only.', 'warning');
      return;
    }
    if (!onQuickBook || positions.length === 0 || bookingPct !== null) return;
    setBookingPct(pct);
    try {
      await onQuickBook(pct);
    } finally {
      setBookingPct(null);
    }
  };

  const snapshotUnrealized = positions.reduce((acc, p) => acc + (Number(p.pnl) || 0), 0);
  const snapshotBookedRealized = bookedPositions.reduce((acc, b) => acc + (Number(b.realized_pnl) || 0), 0);
  const displayUnrealized = readOnly ? snapshotUnrealized : (mtm?.unrealized_pnl || 0);
  const displayRealized = readOnly ? snapshotBookedRealized : (mtm?.realized_pnl || 0);
  const displayTotalPnl = readOnly ? (snapshotUnrealized + snapshotBookedRealized) : (mtm?.total_pnl || 0);
  const totalPnl = displayTotalPnl;
  const isPnlPositive = totalPnl >= 0;

  // Index Isolation helper & counts (NIFTY vs SENSEX)
  const getPosInstrument = (pos) => {
    const explicit = String(pos?.instrument || '').trim().toUpperCase();
    if (explicit === 'NIFTY' || explicit === 'SENSEX') return explicit;
    const sym = String(pos?.symbol || '').toUpperCase();
    if (sym.includes('SENSEX')) return 'SENSEX';
    if (sym.includes('NIFTY')) return 'NIFTY';
    return 'OTHER';
  };

  const niftyPosCount = positions.filter((p) => getPosInstrument(p) === 'NIFTY').length;
  const sensexPosCount = positions.filter((p) => getPosInstrument(p) === 'SENSEX').length;

  const indexFilteredPositions = React.useMemo(() => {
    if (selectedIndex === 'ALL') return positions;
    return positions.filter((p) => getPosInstrument(p) === selectedIndex);
  }, [positions, selectedIndex]);

  // Strategy Isolation counts & filtered positions (scoped to selected index)
  const rangeflowCount = indexFilteredPositions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'RANGEFLOW').length;
  const straddleCount = indexFilteredPositions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'STRADDLE').length;
  const strangleCount = indexFilteredPositions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'STRANGLE').length;
  const vwapCount = indexFilteredPositions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'VWAP').length;
  const deltaNeutralCount = indexFilteredPositions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'DELTA_NEUTRAL').length;
  const martingaleCount = indexFilteredPositions.filter((p) => (p.strategy_tag || '').toUpperCase() === 'MARTINGALE').length;
  const manualCount = indexFilteredPositions.filter((p) => !(p.strategy_tag) || (p.strategy_tag || '').toUpperCase() === 'MANUAL').length;

  useEffect(() => {
    if (selectedStrategy !== 'ALL') {
      const hasMatch = indexFilteredPositions.some((p) => (p.strategy_tag || 'MANUAL').toUpperCase() === selectedStrategy);
      if (!hasMatch) {
        setSelectedStrategy('ALL');
      }
    }
  }, [indexFilteredPositions, selectedStrategy]);

  const filteredPositions = indexFilteredPositions.filter((p) => {
    if (selectedStrategy === 'ALL') return true;
    const tag = (p.strategy_tag || 'MANUAL').toUpperCase();
    return tag === selectedStrategy;
  });

  const filteredBookedPositions = React.useMemo(() => {
    const list = bookedPositions.filter((b) => {
      if (selectedIndex !== 'ALL' && getPosInstrument(b) !== selectedIndex) return false;
      if (selectedStrategy === 'ALL') return true;
      const tag = (b.strategy_tag || 'MANUAL').toUpperCase();
      return tag === selectedStrategy;
    });
    return [...list].sort((a, b) => {
      // Closed positions sorted by most realized P&L magnitude / strike descending
      if ((a.status === 'PARTIAL') !== (b.status === 'PARTIAL')) {
        return a.status === 'PARTIAL' ? -1 : 1;
      }
      return parsePositionStrike(b) - parsePositionStrike(a);
    });
  }, [bookedPositions, selectedIndex, selectedStrategy]);

  const totalBookedRealized = filteredBookedPositions.reduce((acc, b) => acc + (Number(b.realized_pnl) || 0), 0);

  const strategyPnl = filteredPositions.reduce((acc, p) => acc + (p.pnl || 0), 0);
  const getPosKey = (pos) => pos?.id || pos?.symbol;

  useEffect(() => {
    const validKeys = new Set(positions.map((p) => getPosKey(p)));
    setSelectedPosKeys((prev) => {
      const next = prev.filter((k) => validKeys.has(k));
      return next.length === prev.length ? prev : next;
    });
  }, [positions]);

  // Ranked positions sorting:
  // 1. SHORT First, then LONG
  // 2. In SHORT: CEs (Biggest Strike first -> descending), then PEs (Biggest Strike first -> descending)
  // 3. In LONG: CEs (Biggest Strike first -> descending), then PEs (Biggest Strike first -> descending)
  const sortedPositions = React.useMemo(() => {
    const getOptType = (p) => {
      return (p.option_type || (p.symbol?.toUpperCase().includes('CE') ? 'CE' : 'PE')).toUpperCase();
    };

    return [...filteredPositions].sort((a, b) => {
      const isShortA = a.action === 'SELL' || a.qty < 0;
      const isShortB = b.action === 'SELL' || b.qty < 0;

      // 1. SHORT first, then LONG
      if (isShortA !== isShortB) {
        return isShortA ? -1 : 1;
      }

      // 2. CEs first, then PEs
      const optA = getOptType(a);
      const optB = getOptType(b);
      if (optA !== optB) {
        return optA === 'CE' ? -1 : 1;
      }

      // 3. Biggest strike first -> descending order (e.g. 25750, 25700, 25550)
      const strikeA = parsePositionStrike(a);
      const strikeB = parsePositionStrike(b);
      return strikeB - strikeA;
    });
  }, [filteredPositions]);

  const selectedPosSet = React.useMemo(() => new Set(selectedPosKeys), [selectedPosKeys]);
  const selectedVisiblePositions = sortedPositions.filter((p) => selectedPosSet.has(getPosKey(p)));
  const allVisibleSelected = sortedPositions.length > 0 && selectedVisiblePositions.length === sortedPositions.length;
  const someVisibleSelected = selectedVisiblePositions.length > 0 && !allVisibleSelected;
  const selectedPnl = selectedVisiblePositions.reduce((acc, p) => acc + (p.pnl || 0), 0);

  const toggleSelectPos = (posKey) => {
    setSelectedPosKeys((prev) =>
      prev.includes(posKey) ? prev.filter((k) => k !== posKey) : [...prev, posKey]
    );
  };

  const toggleSelectAllVisible = () => {
    const visibleKeys = sortedPositions.map((p) => getPosKey(p));
    if (allVisibleSelected) {
      const visSet = new Set(visibleKeys);
      setSelectedPosKeys((prev) => prev.filter((k) => !visSet.has(k)));
    } else {
      setSelectedPosKeys((prev) => Array.from(new Set([...prev, ...visibleKeys])));
    }
  };

  const handleBookSelectedAction = async ({ pct = null, useRowLots = false } = {}) => {
    if (readOnly) {
      if (showToast) showToast('View Only', 'XTS is offline. Saved snapshot is read-only.', 'warning');
      return;
    }
    if (!onBookSelected || selectedVisiblePositions.length === 0 || bookingSelectedBusy) return;
    let pctVal = null;
    if (!useRowLots) {
      const parsed = parseInt(pct, 10);
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 100) {
        if (showToast) showToast('Invalid %', 'Enter a booking percentage between 1 and 100.', 'error');
        return;
      }
      pctVal = parsed;
    }
    const items = selectedVisiblePositions.map((pos) => {
      const pAction = getPosActionState(pos);
      return {
        id: pos.id || pos.symbol,
        symbol: pos.symbol,
        lots: useRowLots ? pAction.actionLots : undefined
      };
    });
    setBookingSelectedBusy(true);
    try {
      await onBookSelected({ items, pct: pctVal });
    } finally {
      setBookingSelectedBusy(false);
    }
  };

  // Helper: extract strike and build Closer / Away strike candidates with LTP
  const getStrikeCandidates = (pos) => {
    const inst = pos.instrument || (pos.symbol.includes('SENSEX') ? 'SENSEX' : 'NIFTY');
    const overview = inst === 'SENSEX' ? sensexOverview : niftyOverview;
    const atm = overview?.atm_strike || (inst === 'SENSEX' ? 83900 : 25800);
    const step = inst === 'SENSEX' ? 100 : 50;

    let strike = parsePositionStrike(pos);
    if (!strike) strike = atm;

    const optType = pos.option_type || (pos.symbol.toUpperCase().includes('CE') ? 'CE' : 'PE');
    const cacheList = strikesCache && strikesCache[inst] ? strikesCache[inst] : [];

    // Derive exact FYERS prefix (including expiry code) from cached strikes when available
    let fyersPrefix = inst === 'SENSEX' ? 'BSE:SENSEX' : 'NSE:NIFTY';
    if (cacheList.length > 0) {
      const sample = cacheList.find((r) => r.ce_symbol && r.strike);
      if (sample) {
        const idx = sample.ce_symbol.indexOf(`${sample.strike}CE`);
        if (idx > 0) fyersPrefix = sample.ce_symbol.slice(0, idx);
      }
    }

    // Build comprehensive strike map including:
    // 1. All cached option chain strikes (ATM +- 20+)
    // 2. All strikes currently present in positions table for this instrument & option type
    // 3. Contiguous +-20 steps around current strike & ATM so no strike is ever skipped
    const byStrike = new Map();
    const posStrikeSet = new Set();

    positions.forEach((p) => {
      const pInst = p.instrument || (String(p.symbol || '').toUpperCase().includes('SENSEX') ? 'SENSEX' : 'NIFTY');
      const pOpt = (p.option_type || (String(p.symbol || '').toUpperCase().includes('CE') ? 'CE' : 'PE')).toUpperCase();
      if (pInst !== inst || pOpt !== optType) return;
      const pStrike = parsePositionStrike(p);
      if (!pStrike) return;
      posStrikeSet.add(pStrike);
      if (pStrike === strike) return;
      byStrike.set(pStrike, {
        strike: pStrike,
        ltp: Number(p.ltp) || 0.5,
        symbol: p.symbol,
        optType,
        inPos: true
      });
    });

    cacheList.forEach((r) => {
      if (!r.strike || r.strike === strike) return;
      const ltp = optType === 'CE' ? r.ce_ltp : r.pe_ltp;
      const targetSymbol = optType === 'CE' ? r.ce_symbol : r.pe_symbol;
      byStrike.set(r.strike, {
        strike: r.strike,
        ltp,
        symbol: targetSymbol,
        optType,
        inPos: posStrikeSet.has(r.strike)
      });
    });

    const minBound = Math.min(atm, strike) - 15 * step;
    const maxBound = Math.max(atm, strike) + 15 * step;
    for (let s = minBound; s <= maxBound; s += step) {
      if (s <= 0 || s === strike || byStrike.has(s)) continue;
      const stepsDiff = (s - strike) / step;
      const isCloserDir = optType === 'PE' ? s > strike : s < strike;
      const estLtp = isCloserDir
        ? Math.max(1.0, Math.round((Number(pos.ltp || 20) * (1 + Math.abs(stepsDiff) * 0.15)) * 100) / 100)
        : Math.max(0.5, Math.round((Number(pos.ltp || 20) * Math.max(0.1, 1 - Math.abs(stepsDiff) * 0.10)) * 100) / 100);
      byStrike.set(s, {
        strike: s,
        ltp: estLtp,
        symbol: `${fyersPrefix}${s}${optType}`,
        optType,
        inPos: posStrikeSet.has(s),
        isEst: true
      });
    }

    const closerStrikes = [];
    const awayStrikes = [];
    byStrike.forEach((item) => {
      if (optType === 'PE') {
        if (item.strike > strike) closerStrikes.push(item);
        else awayStrikes.push(item);
      } else {
        if (item.strike < strike) closerStrikes.push(item);
        else awayStrikes.push(item);
      }
    });

    // Sort: closest to current strike first
    closerStrikes.sort((a, b) => Math.abs(a.strike - strike) - Math.abs(b.strike - strike));
    awayStrikes.sort((a, b) => Math.abs(a.strike - strike) - Math.abs(b.strike - strike));

    return { strike, optType, closerStrikes, awayStrikes, inst };
  };

  // Universal Position Action State helpers (Universal Lots for Move, Target, SL, Exit)
  const getPosActionState = (pos) => {
    const absLots = Math.max(1, Math.abs(pos.lots) || 1);
    const existing = posActionState[pos.symbol] || {};
    return {
      actionLots: existing.actionLots !== undefined ? Math.min(absLots, existing.actionLots) : absLots,
      actionPct: existing.actionPct !== undefined ? existing.actionPct : 100,
      closerStrikeSymbol: existing.closerStrikeSymbol || '',
      awayStrikeSymbol: existing.awayStrikeSymbol || '',
      editingTarget: !!existing.editingTarget,
      editingSL: !!existing.editingSL,
      targetVal: existing.targetVal !== undefined ? existing.targetVal : (pos.target !== undefined && pos.target !== null ? String(pos.target) : ''),
      slVal: existing.slVal !== undefined ? existing.slVal : (pos.sl !== undefined && pos.sl !== null ? String(pos.sl) : '')
    };
  };

  const updatePosActionState = (symbol, updates) => {
    if (readOnly) return;
    setPosActionState((prev) => ({
      ...prev,
      [symbol]: { ...(prev[symbol] || {}), ...updates }
    }));
  };

  const executeRoll = (pos, type, targetCandidate, lots) => {
    if (readOnly) {
      if (showToast) showToast('View Only', 'XTS is offline. Saved snapshot is read-only.', 'warning');
      return;
    }
    if (!targetCandidate || !targetCandidate.symbol) {
      alert(`Please select a ${type === 'closer' ? 'closer' : 'farther'} strike from the dropdown.`);
      return;
    }

    const lotCount = Math.max(1, parseInt(lots, 10) || 1);
    const inst = pos.instrument || ((pos.symbol || '').toUpperCase().includes('SENSEX') ? 'SENSEX' : 'NIFTY');
    const lotSize = inst === 'SENSEX' ? 20 : 65;
    const qty = lotCount * lotSize;

    console.log(`[PositionDrawer] executeRoll: ${type}`, { pos, targetCandidate, lots: lotCount, qty, inst });

    if (onRollPosition) {
      onRollPosition({
        symbol: pos.symbol,
        target_symbol: targetCandidate.symbol,
        action: pos.action || (pos.qty > 0 ? 'BUY' : 'SELL'),
        lots: lotCount,
        qty: qty,
        current_ltp: Number(pos.ltp) || 0.5,
        target_ltp: Number(targetCandidate.ltp) || 0.5,
        instrument: inst
      });
    }
  };

  const clearTarget = (pos) => {
    if (readOnly) return;
    updatePosActionState(pos.symbol, { editingTarget: false, targetVal: '' });
    if (onSetTargetSL) {
      onSetTargetSL(pos.symbol, null, pos.sl ?? null, null, pos.sl_lots ?? null);
    }
  };

  const clearSL = (pos) => {
    if (readOnly) return;
    updatePosActionState(pos.symbol, { editingSL: false, slVal: '' });
    if (onSetTargetSL) {
      onSetTargetSL(pos.symbol, pos.target ?? null, null, pos.target_lots ?? null, null);
    }
  };

  const saveTarget = (pos, pAction) => {
    if (readOnly) return;
    const curState = posActionState[pos.symbol] || {};
    const rawVal = String(curState.targetVal !== undefined ? curState.targetVal : (pAction?.targetVal ?? '')).trim();
    if (rawVal === '' && pos.target) {
      clearTarget(pos);
      return;
    }
    const val = parseFloat(rawVal);
    if (isNaN(val) || val <= 0) {
      alert(`Please enter a valid positive Target price for ${pos.symbol}`);
      return;
    }
    const lotsToUse = curState.actionLots !== undefined ? curState.actionLots : pAction?.actionLots;
    if (onSetTargetSL) {
      onSetTargetSL(pos.symbol, val, pos.sl ?? null, lotsToUse, pos.sl_lots ?? null);
    }
    updatePosActionState(pos.symbol, { editingTarget: false, targetVal: String(val) });
  };

  const saveSL = (pos, pAction) => {
    if (readOnly) return;
    const curState = posActionState[pos.symbol] || {};
    const rawVal = String(curState.slVal !== undefined ? curState.slVal : (pAction?.slVal ?? '')).trim();
    if (rawVal === '' && pos.sl) {
      clearSL(pos);
      return;
    }
    const val = parseFloat(rawVal);
    if (isNaN(val) || val <= 0) {
      alert(`Please enter a valid positive Stop Loss price for ${pos.symbol}`);
      return;
    }
    const lotsToUse = curState.actionLots !== undefined ? curState.actionLots : pAction?.actionLots;
    if (onSetTargetSL) {
      onSetTargetSL(pos.symbol, pos.target ?? null, val, pos.target_lots ?? null, lotsToUse);
    }
    updatePosActionState(pos.symbol, { editingSL: false, slVal: String(val) });
  };

  return (
    <div className="fixed bottom-0 left-0 right-0 z-30 transition-all duration-300">
      {/* Docked Summary Bar */}
      <div className="glass-panel border-t border-slate-300/80 px-4 py-2.5 flex items-center justify-between gap-2 flex-nowrap overflow-x-auto whitespace-nowrap shadow-2xl bg-white/95 backdrop-blur-md">
        {/* Left: Open Drawer Toggle & Position Count */}
        <div className="flex items-center gap-3">
          <button
            onClick={() => setIsOpen(!isOpen)}
            className="flex items-center gap-1.5 px-3 py-1 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg border border-slate-300 transition-all cursor-pointer shadow-xs active:scale-95"
          >
            {isOpen ? <ChevronDown className="w-4 h-4 text-blue-600" /> : <ChevronUp className="w-4 h-4 text-blue-600" />}
            <span>Net Positions ({positions.length}) {isPaperMode ? '(Paper)' : readOnly ? '(Saved)' : '(Live)'}</span>
          </button>

          {readOnly && (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wide bg-amber-50 text-amber-800 border border-amber-300 shadow-xs whitespace-nowrap"
              title="XTS broker server is offline. Showing last saved positions. Orders are disabled."
            >
              📦 Last saved {snapshotSavedAt || '—'} • XTS offline • View only
            </span>
          )}

          <button
            onClick={() => {
              if (onOpenPayoff) onOpenPayoff();
            }}
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold rounded-lg border transition-all cursor-pointer shadow-xs active:scale-95 text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border-indigo-200"
            title="Open Full-Screen Payoff Graph, Breakevens, Matrix Table & Greeks"
          >
            <TrendingUp className="w-3.5 h-3.5 text-indigo-500" />
            <span>Payoff & Breakeven</span>
          </button>
        </div>

        {/* Center: Total MTM with Eye Toggle Button, Target, SL & MTM Chart Buttons */}
        <div className="flex items-center gap-1.5 flex-nowrap shrink-0">
          <span className="text-[11px] font-bold text-slate-500 uppercase tracking-tight whitespace-nowrap">
            {readOnly ? 'Total MTM (Last Known):' : 'Total Net MTM:'}
          </span>
          <span
            className={`tabular-nums text-sm font-extrabold px-2.5 py-0.5 rounded-lg border shadow-xs min-w-[85px] text-center whitespace-nowrap ${
              isPnlPositive
                ? 'text-emerald-800 bg-emerald-50 border-emerald-300'
                : 'text-rose-800 bg-rose-50 border-rose-300'
            }`}
          >
            {isMtmHidden ? '••••••' : `${isPnlPositive ? '+' : '-'}₹${formatCurrency(totalPnl)}`}
          </span>

          {/* Eye Button to Hide/Show MTM */}
          <button
            onClick={toggleHideMtm}
            className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-md border border-slate-200 transition-colors cursor-pointer"
            title={isMtmHidden ? 'Click to Show MTM' : 'Click to Hide MTM'}
          >
            {isMtmHidden ? <EyeOff className="w-3.5 h-3.5 text-slate-600" /> : <Eye className="w-3.5 h-3.5 text-slate-500" />}
          </button>

          {/* Instant 1-Click Partial / Full Booking Buttons (25%, 50%, 100%) beside Total Net MTM */}
          <div className="flex items-center gap-1 bg-slate-100/90 border border-slate-200 rounded-lg px-1.5 py-0.5 whitespace-nowrap shadow-2xs">
            <span className="text-[10px] font-extrabold text-slate-500 uppercase tracking-tight">Book:</span>
            {[25, 50, 100].map((pct) => (
              <button
                key={pct}
                type="button"
                disabled={readOnly || positions.length === 0 || bookingPct !== null}
                onClick={() => handleQuickBook(pct)}
                className={`px-1.5 py-0.5 text-[10px] font-extrabold rounded transition-all cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed ${
                  pct === 100
                    ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-2xs'
                    : pct === 50
                    ? 'bg-amber-500 hover:bg-amber-600 text-white shadow-2xs'
                    : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-2xs'
                }`}
                title={
                  readOnly
                    ? viewOnlyTitle
                    : positions.length === 0
                    ? 'No open positions to book'
                    : `Instantly book ${pct}% of all open positions (no confirmation)`
                }
              >
                {bookingPct === pct ? '...' : `${pct}%`}
              </button>
            ))}
          </div>

          {/* Target Button Beside Total MTM */}
          <div className="flex items-center whitespace-nowrap">
            {globalTarget !== null && globalTarget !== undefined ? (
              <div className="flex items-center bg-emerald-50 text-emerald-800 border border-emerald-300 rounded-lg px-2 py-0.5 text-xs font-bold shadow-xs">
                <button
                  onClick={() => {
                    setTargetInput(String(globalTarget));
                    setTargetPct(globalTargetPct || 100);
                    setShowTargetModal(true);
                  }}
                  className="flex items-center gap-1 hover:underline cursor-pointer"
                  title="Click to adjust Target MTM"
                >
                  <Target className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Target: +₹{formatCurrency(globalTarget)}{globalTargetPct && globalTargetPct < 100 ? ` (${globalTargetPct}%)` : ''}</span>
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onSetGlobalTargetSL) onSetGlobalTargetSL(null, globalSL, globalTargetPct || 100, globalSlPct || 100);
                  }}
                  className="ml-1.5 p-0.5 hover:bg-emerald-200/60 rounded text-emerald-700 cursor-pointer"
                  title="Cancel Target MTM"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => {
                  if (readOnly) return;
                  setTargetInput(totalPnl > 0 ? String(Math.round(totalPnl + 10000)) : '25000');
                  setTargetPct(globalTargetPct || 100);
                  setShowTargetModal(true);
                }}
                disabled={readOnly}
                title={readOnly ? viewOnlyTitle : 'Set Target MTM - Auto square off position when hit'}
                className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 rounded-lg transition-all cursor-pointer shadow-xs active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Target className="w-3.5 h-3.5 text-emerald-600" />
                <span>🎯 Target</span>
              </button>
            )}
          </div>

          {/* Stop Loss (SL) Button Beside Total MTM */}
          <div className="flex items-center whitespace-nowrap">
            {globalSL !== null && globalSL !== undefined ? (
              <div className={`flex items-center rounded-lg px-2 py-0.5 text-xs font-bold shadow-xs border ${
                globalSL > 0
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                  : 'bg-rose-50 text-rose-800 border-rose-300'
              }`}>
                <button
                  onClick={() => {
                    setSlInput(String(globalSL));
                    setSlPct(globalSlPct || 100);
                    setShowSlModal(true);
                  }}
                  className="flex items-center gap-1 hover:underline cursor-pointer"
                  title="Click to adjust Stop Loss / Profit Lock MTM"
                >
                  <ShieldAlert className={`w-3.5 h-3.5 ${globalSL > 0 ? 'text-emerald-600' : 'text-rose-600'}`} />
                  <span>
                    {globalSL > 0
                      ? `SL (Lock): +₹${formatCurrency(globalSL)}`
                      : `SL: -₹${formatCurrency(Math.abs(globalSL))}`}
                    {globalSlPct && globalSlPct < 100 ? ` (${globalSlPct}%)` : ''}
                  </span>
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onSetGlobalTargetSL) onSetGlobalTargetSL(globalTarget, null, globalTargetPct || 100, globalSlPct || 100);
                  }}
                  className="ml-1.5 p-0.5 hover:bg-black/10 rounded cursor-pointer"
                  title="Cancel Stop Loss MTM"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <button
                                  onClick={() => {
                    if (readOnly) return;
                    setSlInput(totalPnl > 20000 ? String(Math.round(totalPnl * 0.8)) : (totalPnl < 0 ? String(Math.round(totalPnl - 10000)) : '-25000'));
                    setSlPct(globalSlPct || 100);
                    setShowSlModal(true);
                  }}
                  disabled={readOnly}
                  title={readOnly ? viewOnlyTitle : 'Set Stop Loss MTM - Auto square off position when hit'}
                  className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-300 rounded-lg transition-all cursor-pointer shadow-xs active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
                <span>🛑 SL</span>
              </button>
            )}
          </div>

          {/* ATM Price Auto-Book Button Beside SL */}
          <div className="flex items-center whitespace-nowrap">
            {globalAtmRule?.enabled && globalAtmRule?.trigger_price !== null && globalAtmRule?.trigger_price !== undefined ? (
              <div className={`flex items-center rounded-lg px-2 py-0.5 text-xs font-bold shadow-xs border ${
                globalAtmRule.direction === 'ABOVE'
                  ? 'bg-orange-50 text-orange-800 border-orange-300'
                  : 'bg-indigo-50 text-indigo-800 border-indigo-300'
              }`}>
                <button
                  type="button"
                  onClick={() => {
                    if (readOnly) return;
                    const pctNum = Number(globalAtmRule.pct || 100);
                    setAtmInstrument(globalAtmRule.instrument || activeInstrument || 'NIFTY');
                    setAtmDirection(globalAtmRule.direction || 'BELOW');
                    setAtmTriggerInput(String(globalAtmRule.trigger_price));
                    setAtmScope(globalAtmRule.scope || 'ALL');
                    if ([25, 50, 100].includes(pctNum)) {
                      setAtmPctMode(String(pctNum));
                    } else {
                      setAtmPctMode('custom');
                      setAtmCustomPctInput(String(pctNum));
                    }
                    setShowAtmModal(true);
                  }}
                  disabled={readOnly}
                  className="flex items-center gap-1 hover:underline cursor-pointer disabled:cursor-not-allowed"
                  title="Click to adjust ATM Price auto-book rule"
                >
                  <Activity className={`w-3.5 h-3.5 ${globalAtmRule.direction === 'ABOVE' ? 'text-orange-600' : 'text-indigo-600'}`} />
                  <span>
                    {globalAtmRule.instrument} ATM {globalAtmRule.direction === 'ABOVE' ? '≥' : '≤'} ₹{Number(globalAtmRule.trigger_price).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ({globalAtmRule.pct}%{globalAtmRule.scope === 'INDEX' ? ` ${globalAtmRule.instrument}` : ''})
                  </span>
                </button>
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onSetGlobalAtmRule) onSetGlobalAtmRule({ ...globalAtmRule, enabled: false, trigger_price: null });
                  }}
                  className="ml-1.5 p-0.5 hover:bg-black/10 rounded cursor-pointer disabled:opacity-40"
                  title="Cancel ATM Price auto-book rule"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (readOnly) return;
                  const initInst = globalAtmRule?.instrument || activeInstrument || 'NIFTY';
                  const initOv = initInst === 'SENSEX' ? sensexOverview : niftyOverview;
                  const livePrice = Number(initOv?.lowest_atm_straddle_ltp ?? initOv?.atm_straddle_ltp ?? 0);
                  const initDir = globalAtmRule?.direction || 'BELOW';
                  const pctNum = Number(globalAtmRule?.pct || 100);
                  setAtmInstrument(initInst);
                  setAtmDirection(initDir);
                  setAtmScope(globalAtmRule?.scope || 'ALL');
                  setAtmTriggerInput(
                    livePrice > 0
                      ? String(Math.max(1, Math.round((initDir === 'ABOVE' ? livePrice + 20 : livePrice - 20) * 100) / 100))
                      : ''
                  );
                  if ([25, 50, 100].includes(pctNum)) {
                    setAtmPctMode(String(pctNum));
                  } else {
                    setAtmPctMode('custom');
                    setAtmCustomPctInput(String(pctNum));
                  }
                  setShowAtmModal(true);
                }}
                disabled={readOnly}
                title={readOnly ? viewOnlyTitle : 'Auto book 25%, 50%, Custom % or 100% when Lowest ATM Straddle Price reaches a level'}
                className="flex items-center gap-1 px-2 py-0.5 text-xs font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-300 rounded-lg transition-all cursor-pointer shadow-xs active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Activity className="w-3.5 h-3.5 text-indigo-600" />
                <span>ATM Book</span>
              </button>
            )}
          </div>

          <span
            className={`text-[9px] font-bold uppercase px-1.5 py-0.5 rounded leading-none border whitespace-nowrap tracking-wide ${
              isPaperMode
                ? 'bg-amber-50 text-amber-800 border-amber-300 shadow-xs'
                : 'bg-emerald-50 text-emerald-800 border-emerald-300 shadow-xs'
            }`}
          >
            {isPaperMode ? '📝 Paper' : '⚡ Live Broker'}
          </span>
        </div>

        {/* Right: Quick Square Off All */}
        <div className="flex items-center gap-2">
                      {positions.length > 0 && (
            <button
              disabled={readOnly}
              title={readOnly ? viewOnlyTitle : undefined}
              onClick={() => {
                if (readOnly) {
                  if (showToast) showToast('View Only', 'XTS is offline. Saved snapshot is read-only.', 'warning');
                  return;
                }
                if (onSquareOffAll) onSquareOffAll();
              }}
              className="px-2.5 py-1 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg transition-all flex items-center gap-1 cursor-pointer active:scale-95 shadow-xs disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <XCircle className="w-3.5 h-3.5 text-rose-600" />
              <span>Square Off All</span>
            </button>
          )}
        </div>
      </div>

      {/* Expandable Table Drawer */}
      {isOpen && (
        <div className="glass-dropdown border-t border-slate-200 overflow-y-auto overflow-x-auto bg-white/98 p-3 shadow-2xl transition-all max-h-[60vh]">
          {/* Top Switcher Tabs between Net Positions, Order Book, Trade Book and Full-Screen Charts */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-200/80">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveDrawerTab('positions')}
                className={`px-3 py-1 text-xs font-bold rounded-lg flex items-center gap-1.5 shadow-xs transition-all cursor-pointer ${
                  activeDrawerTab === 'positions'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-300'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>
                  Net Positions ({positions.length})
                  {bookedPositions.length > 0 ? ` · ${bookedPositions.length} Booked` : ''}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveDrawerTab('orders')}
                className={`px-3 py-1 text-xs font-bold rounded-lg flex items-center gap-1.5 shadow-xs transition-all cursor-pointer ${
                  activeDrawerTab === 'orders'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-300'
                }`}
              >
                <ListOrdered className="w-3.5 h-3.5" />
                <span>Order Book{ordersLastUpdated ? ` (${orderBook.length})` : ''}</span>
                {openOrderCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-black bg-amber-400 text-slate-900">
                    {openOrderCount} Open
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveDrawerTab('trades')}
                className={`px-3 py-1 text-xs font-bold rounded-lg flex items-center gap-1.5 shadow-xs transition-all cursor-pointer ${
                  activeDrawerTab === 'trades'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-300'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Trade Book{tradesLastUpdated ? ` (${tradeBook.length})` : ''}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (onOpenPayoff) onOpenPayoff();
                }}
                className="px-3 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer shadow-xs bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200"
              >
                <TrendingUp className="w-3.5 h-3.5" />
                <span>📈 Payoff Graph & Breakeven Analytics</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (onOpenMtmChart) onOpenMtmChart();
                }}
                className="px-3 py-1 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer shadow-xs bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200"
                title="View Intraday MTM Line Chart"
              >
                <Activity className="w-3.5 h-3.5 text-indigo-600" />
                <span>📈 MTM Line Chart</span>
              </button>
            </div>

            {/* MTM Breakdown Badge inside Drawer */}
            <div className="hidden sm:flex items-center gap-3 text-xs bg-slate-50 px-3 py-1 rounded-lg border border-slate-200/90 shadow-2xs">
              <span className="text-slate-500 font-semibold">
                Unrealized:{' '}
                <b className={`tabular-nums ${displayUnrealized >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {isMtmHidden ? '••••••' : `${displayUnrealized >= 0 ? '+' : '-'}₹${formatCurrency(displayUnrealized)}`}
                </b>
              </span>
              <span className="text-slate-300">|</span>
              <span className="text-slate-500 font-semibold">
                Realized:{' '}
                <b className={`tabular-nums ${displayRealized >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {isMtmHidden ? '••••••' : `${displayRealized >= 0 ? '+' : '-'}₹${formatCurrency(displayRealized)}`}
                </b>
              </span>
              <span className="text-slate-300">|</span>
              <span className="text-slate-700 font-bold">
                {readOnly ? 'Last Known MTM:' : 'Total Net MTM:'}{' '}
                <b className={`tabular-nums ${displayTotalPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {isMtmHidden ? '••••••' : `${displayTotalPnl >= 0 ? '+' : '-'}₹${formatCurrency(displayTotalPnl)}`}
                </b>
              </span>
            </div>
          </div>

          {activeDrawerTab === 'positions' && readOnly && (
            <div className="mb-2 px-3 py-2 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-[11px] font-bold flex flex-wrap items-center justify-between gap-2">
              <span>
                ⚠️ XTS broker server is offline. Showing the last saved live positions and last known prices/P&amp;L.
              </span>
              <span className="font-mono text-[10px] bg-white/70 border border-amber-300 rounded px-2 py-0.5">
                Saved: {snapshotSavedAt || '—'} • View only
              </span>
            </div>
          )}

          {activeDrawerTab === 'positions' && (positions.length === 0 && bookedPositions.length === 0 ? (
            <div className="text-center py-8 text-slate-400 text-xs flex flex-col items-center gap-1.5">
              <AlertCircle className="w-6 h-6 text-slate-300" />
              <span className="font-semibold text-slate-600">No active positions currently open.</span>
              <span className="text-[11px] text-slate-400">Execute single legs or 1-Click Straddles above to open positions.</span>
            </div>
          ) : (
            <div>
              {/* Index & Strategy Isolation Filter Ribbon */}
              {(positions.length > 0 || bookedPositions.length > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-slate-100/90 rounded-lg border border-slate-200 mb-2 text-xs">
                <div className="flex flex-wrap items-center gap-1 font-semibold">
                  {/* Index Selector: ALL / NIFTY / SENSEX */}
                  <div className="flex items-center gap-1 pr-2 mr-1 border-r border-slate-300">
                    <span className="text-slate-500 mr-0.5">Index:</span>
                    {[
                      { id: 'ALL', label: `All (${positions.length})` },
                      { id: 'NIFTY', label: `NIFTY (${niftyPosCount})` },
                      { id: 'SENSEX', label: `SENSEX (${sensexPosCount})` }
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setSelectedIndex(opt.id)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-extrabold transition cursor-pointer ${
                          selectedIndex === opt.id
                            ? opt.id === 'NIFTY'
                              ? 'bg-blue-600 text-white shadow-2xs'
                              : opt.id === 'SENSEX'
                              ? 'bg-orange-600 text-white shadow-2xs'
                              : 'bg-slate-900 text-white shadow-2xs'
                            : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-300'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {indexFilteredPositions.length > 0 && (
                    <>
                      <span className="text-slate-500 mr-1">Filter Strategy:</span>
                      <button
                        type="button"
                        onClick={() => setSelectedStrategy('ALL')}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                          selectedStrategy === 'ALL'
                            ? 'bg-slate-900 text-white shadow-2xs'
                            : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-300'
                        }`}
                      >
                        All ({indexFilteredPositions.length})
                      </button>
                      {straddleCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedStrategy('STRADDLE')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                            selectedStrategy === 'STRADDLE'
                              ? 'bg-amber-600 text-white shadow-2xs'
                              : 'bg-white text-amber-800 hover:bg-amber-50 border border-amber-300'
                          }`}
                        >
                          Straddle ({straddleCount})
                        </button>
                      )}
                      {strangleCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedStrategy('STRANGLE')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                            selectedStrategy === 'STRANGLE'
                              ? 'bg-indigo-600 text-white shadow-2xs'
                              : 'bg-white text-indigo-800 hover:bg-indigo-50 border border-indigo-300'
                          }`}
                        >
                          Strangle ({strangleCount})
                        </button>
                      )}
                      {rangeflowCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedStrategy('RANGEFLOW')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                            selectedStrategy === 'RANGEFLOW'
                              ? 'bg-indigo-600 text-white shadow-2xs'
                              : 'bg-white text-indigo-800 hover:bg-indigo-50 border border-indigo-300'
                          }`}
                        >
                          RangeFlow ({rangeflowCount})
                        </button>
                      )}
                      {vwapCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedStrategy('VWAP')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                            selectedStrategy === 'VWAP'
                              ? 'bg-indigo-600 text-white shadow-2xs'
                              : 'bg-white text-indigo-800 hover:bg-indigo-50 border border-indigo-300'
                          }`}
                        >
                          VWAP ({vwapCount})
                        </button>
                      )}
                      {deltaNeutralCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedStrategy('DELTA_NEUTRAL')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                            selectedStrategy === 'DELTA_NEUTRAL'
                              ? 'bg-violet-600 text-white shadow-2xs'
                              : 'bg-white text-violet-800 hover:bg-violet-50 border border-violet-300'
                          }`}
                        >
                          Delta Neutral ({deltaNeutralCount})
                        </button>
                      )}
                      {martingaleCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedStrategy('MARTINGALE')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                            selectedStrategy === 'MARTINGALE'
                              ? 'bg-amber-600 text-white shadow-2xs'
                              : 'bg-white text-amber-800 hover:bg-amber-50 border border-amber-300'
                          }`}
                        >
                          Martingale ({martingaleCount})
                        </button>
                      )}
                      {manualCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedStrategy('MANUAL')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                            selectedStrategy === 'MANUAL'
                              ? 'bg-slate-700 text-white shadow-2xs'
                              : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-300'
                          }`}
                        >
                          Manual ({manualCount})
                        </button>
                      )}
                    </>
                  )}
                </div>

                {(selectedStrategy !== 'ALL' || selectedIndex !== 'ALL') && filteredPositions.length > 0 && (
                  <div className="flex items-center gap-3">
                    <span className="text-slate-600 font-semibold">
                      {[selectedIndex !== 'ALL' ? selectedIndex : null, selectedStrategy !== 'ALL' ? selectedStrategy : null].filter(Boolean).join(' ')} PnL:{' '}
                      <b className={`font-mono font-bold ${strategyPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {isMtmHidden ? '••••••' : `${strategyPnl >= 0 ? '+' : '-'}₹${formatCurrency(strategyPnl)}`}
                      </b>
                    </span>
                    <button
                      type="button"
                      disabled={readOnly}
                      title={readOnly ? viewOnlyTitle : undefined}
                      onClick={async () => {
                        if (readOnly) {
                          if (showToast) showToast('View Only', 'XTS is offline. Saved snapshot is read-only.', 'warning');
                          return;
                        }
                        if (selectedIndex === 'ALL' && selectedStrategy !== 'ALL') {
                          if (onSquareOffStrategy) onSquareOffStrategy(selectedStrategy);
                          return;
                        }
                        if (!onBookSelected || filteredPositions.length === 0) return;
                        const label = [selectedIndex !== 'ALL' ? selectedIndex : null, selectedStrategy !== 'ALL' ? selectedStrategy : null].filter(Boolean).join(' ');
                        if (!window.confirm(`Are you sure you want to square off all ${filteredPositions.length} ${label} position(s) in ${isPaperMode ? 'PAPER' : 'LIVE'} mode?`)) {
                          return;
                        }
                        const items = filteredPositions.map((p) => ({
                          id: p.id || p.symbol,
                          symbol: p.symbol
                        }));
                        await onBookSelected({ items, pct: 100 });
                      }}
                      className="px-2.5 py-1 text-[11px] font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-300 rounded-md transition flex items-center gap-1 shadow-2xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <XCircle className="w-3 h-3 text-rose-600" />
                      Square Off {[selectedIndex !== 'ALL' ? selectedIndex : null, selectedStrategy !== 'ALL' ? selectedStrategy : null].filter(Boolean).join(' ')}
                    </button>
                  </div>
                )}
              </div>
              )}

              {/* Selective Booking Toolbar (Select All + 25% / 50% / 75% / 100% / Custom % / Row Lots) */}
              {sortedPositions.length > 0 && (
                <div className={`flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg border mb-2 text-xs transition-colors ${
                  selectedVisiblePositions.length > 0
                    ? 'bg-indigo-50/90 border-indigo-300 shadow-2xs'
                    : 'bg-slate-50/90 border-slate-200'
                }`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={toggleSelectAllVisible}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-extrabold border transition-all cursor-pointer active:scale-95 ${
                        allVisibleSelected
                          ? 'bg-indigo-600 text-white border-indigo-700 shadow-2xs'
                          : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
                      }`}
                      title={allVisibleSelected ? 'Deselect all visible positions' : 'Select all visible positions'}
                    >
                      <span className={`w-3.5 h-3.5 rounded flex items-center justify-center border text-[10px] ${
                        allVisibleSelected
                          ? 'bg-white text-indigo-700 border-white'
                          : someVisibleSelected
                            ? 'bg-indigo-100 text-indigo-700 border-indigo-400'
                            : 'bg-white border-slate-400 text-transparent'
                      }`}>
                        {allVisibleSelected ? <Check className="w-2.5 h-2.5 stroke-[3]" /> : someVisibleSelected ? '–' : ''}
                      </span>
                      <span>{allVisibleSelected ? `All Selected (${sortedPositions.length})` : `Select All (${sortedPositions.length})`}</span>
                    </button>

                    {selectedVisiblePositions.length > 0 ? (
                      <>
                        <span className="text-[11px] font-bold text-indigo-900">
                          {selectedVisiblePositions.length} Selected · P&amp;L:{' '}
                          <b className={`tabular-nums ${selectedPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {isMtmHidden ? '••••••' : `${selectedPnl >= 0 ? '+' : '-'}₹${formatCurrency(selectedPnl)}`}
                          </b>
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedPosKeys([])}
                          className="text-[10px] font-bold text-slate-500 hover:text-rose-600 underline cursor-pointer"
                        >
                          Clear
                        </button>
                      </>
                    ) : (
                      <span className="text-[11px] text-slate-500 font-medium">
                        Tick positions below to book 25%, 50% or custom % while keeping the rest open
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600">
                      Book Selected:
                    </span>
                    {[25, 50, 75, 100].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        disabled={readOnly || selectedVisiblePositions.length === 0 || bookingSelectedBusy}
                        onClick={() => handleBookSelectedAction({ pct })}
                        className={`px-2 py-1 text-[11px] font-extrabold rounded-md transition-all cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed ${
                          pct === 100
                            ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-2xs'
                            : pct === 50
                              ? 'bg-amber-500 hover:bg-amber-600 text-white shadow-2xs'
                              : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-2xs'
                        }`}
                        title={
                          readOnly
                            ? viewOnlyTitle
                            : selectedVisiblePositions.length === 0
                            ? 'Select at least 1 position first'
                            : `Book ${pct}% of ${selectedVisiblePositions.length} selected position(s)`
                        }
                      >
                        {bookingSelectedBusy ? '...' : `${pct}%`}
                      </button>
                    ))}
                    <div className="flex items-center gap-1 pl-1.5 ml-0.5 border-l border-slate-300">
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={customBookPct}
                        onChange={(e) => setCustomBookPct(e.target.value)}
                        className="w-12 px-1.5 py-0.5 text-[11px] font-mono font-bold text-right bg-white border border-slate-300 rounded-md"
                        title="Custom booking % (1–100)"
                      />
                      <button
                        type="button"
                        disabled={readOnly || selectedVisiblePositions.length === 0 || bookingSelectedBusy}
                        title={readOnly ? viewOnlyTitle : 'Book custom % of selected positions'}
                        onClick={() => handleBookSelectedAction({ pct: customBookPct })}
                        className="px-2 py-1 text-[10px] font-extrabold rounded-md bg-slate-800 hover:bg-slate-900 text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Book %
                      </button>
                      <button
                        type="button"
                        disabled={readOnly || selectedVisiblePositions.length === 0 || bookingSelectedBusy}
                        title={readOnly ? viewOnlyTitle : 'Book each selected row using its own Lots box'}
                        onClick={() => handleBookSelectedAction({ useRowLots: true })}
                        className="px-2 py-1 text-[10px] font-extrabold rounded-md bg-white border border-indigo-300 text-indigo-800 hover:bg-indigo-100 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Book Row Lots
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <table className="w-full text-center border-collapse text-xs">
              {sortedPositions.length > 0 && (
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 font-semibold bg-slate-50/90 text-[11px] uppercase tracking-wider whitespace-nowrap">
                  {/* 0. Selector Checkbox (Select All) */}
                  <th className="py-2 px-2.5 text-center w-9">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someVisibleSelected;
                      }}
                      onChange={toggleSelectAllVisible}
                      className="w-3.5 h-3.5 accent-blue-600 rounded cursor-pointer align-middle"
                      title={allVisibleSelected ? 'Deselect All' : 'Select All'}
                    />
                  </th>
                  {/* 1. Position */}
                  <th className="py-2 px-3 text-left">Position</th>
                  {/* 2. Qty */}
                  <th className="py-2 px-2 text-right">Qty</th>
                  {/* 3. Avg */}
                  <th className="py-2 px-2 text-right">Avg</th>
                  {/* 4. LTP */}
                  <th className="py-2 px-2 text-right">LTP</th>
                  {/* 5. P&L */}
                  <th className="py-2 px-3 text-right">P&amp;L</th>
                  {/* 6. Action Lots */}
                  <th className="py-2 px-2.5 text-center">Action Lots</th>
                  {/* 7 & 8. Roll Strike (Closer / Away) */}
                  <th colSpan="2" className="py-2 px-2 text-center">Roll Strike</th>
                  {/* 9. Target */}
                  <th className="py-2 px-2 text-center">Target</th>
                  {/* 10. SL */}
                  <th className="py-2 px-2 text-center">SL</th>
                  {/* 11. Exit */}
                  <th className="py-2 px-2.5 text-center border-l border-slate-200">Exit</th>
                </tr>
              </thead>
              )}
              <tbody className="divide-y divide-slate-100">
                {sortedPositions.length === 0 && positions.length > 0 && (
                  <tr>
                    <td colSpan="12" className="py-6 text-center text-slate-500 text-xs font-semibold">
                      No open {selectedIndex !== 'ALL' ? selectedIndex : ''} positions{selectedStrategy !== 'ALL' ? ` for ${selectedStrategy}` : ''}.
                    </td>
                  </tr>
                )}
                {sortedPositions.map((pos, idx) => {
                  const isShort = pos.action === 'SELL' || pos.qty < 0;
                  const absQty = Math.abs(pos.qty);
                  const absLots = Math.max(1, Math.abs(pos.lots) || 1);
                  const posPositive = pos.pnl >= 0;

                  // Get strike candidates for closer/away dropdowns
                  const { strike, optType, closerStrikes, awayStrikes, inst } = getStrikeCandidates(pos);
                  const pAction = getPosActionState(pos);

                  const selectedCloserCandidate =
                    closerStrikes.find((c) => c.symbol === pAction.closerStrikeSymbol) || closerStrikes[0];
                  const selectedAwayCandidate =
                    awayStrikes.find((c) => c.symbol === pAction.awayStrikeSymbol) || awayStrikes[0];

                  // Section Group Header detection:
                  // SHORT CE -> SHORT PE -> LONG CE -> LONG PE
                  const currentGroupKey = `${isShort ? 'SHORT' : 'LONG'}_${optType}`;
                  const prevPos = idx > 0 ? sortedPositions[idx - 1] : null;
                  const prevGroupKey = prevPos
                    ? `${(prevPos.action === 'SELL' || prevPos.qty < 0) ? 'SHORT' : 'LONG'}_${(prevPos.option_type || (prevPos.symbol?.toUpperCase().includes('CE') ? 'CE' : 'PE')).toUpperCase()}`
                    : null;
                  const showGroupHeader = idx === 0 || currentGroupKey !== prevGroupKey;

                  const posKey = getPosKey(pos);
                  const isPosSelected = selectedPosSet.has(posKey);

                  return (
                    <React.Fragment key={posKey}>
                      {showGroupHeader && (
                        <tr className="bg-slate-100/95 border-y border-slate-200 text-slate-700 font-extrabold select-none">
                          <td colSpan="12" className="py-1 px-3 text-left">
                            <div className="flex items-center gap-2">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-black tracking-wider uppercase ${
                                  isShort
                                    ? optType === 'CE'
                                      ? 'bg-blue-600 text-white shadow-2xs'
                                      : 'bg-rose-600 text-white shadow-2xs'
                                    : optType === 'CE'
                                    ? 'bg-emerald-600 text-white shadow-2xs'
                                    : 'bg-amber-600 text-white shadow-2xs'
                                }`}
                              >
                                <span>{isShort ? 'SHORT' : 'LONG'}</span>
                                <span>{optType}s</span>
                              </span>
                              <span className="text-[10px] text-slate-500 font-semibold">
                                {isShort
                                  ? `(Ranked: Highest Strike ➔ Lowest Strike)`
                                  : `(Hedges / Protection Buys)`}
                              </span>
                            </div>
                          </td>
                        </tr>
                      )}
                      <tr className={`h-11 transition-colors ${isPosSelected ? 'bg-blue-50/50 hover:bg-blue-50/80' : 'hover:bg-slate-50/90'}`}>
                        {/* 0. Selector Checkbox */}
                        <td className="py-2 px-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={isPosSelected}
                            onChange={() => toggleSelectPos(posKey)}
                            className="w-3.5 h-3.5 accent-blue-600 rounded cursor-pointer align-middle"
                            title={`Select ${pos.symbol}`}
                          />
                        </td>
                        {/* 1. Position */}
                        <td className="py-2 px-3 text-left whitespace-nowrap" title={pos.symbol}>
                          <div className="inline-flex items-center gap-1.5 flex-nowrap">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-black leading-none ${
                                isShort ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
                              }`}
                              title={isShort ? 'Short' : 'Long'}
                            >
                              {isShort ? 'S' : 'L'}
                            </span>
                            <span className="font-extrabold text-slate-900 text-xs tabular-nums">
                              {strike ? strike.toLocaleString('en-IN') : ''}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-black leading-none ${
                                optType === 'CE' ? 'bg-blue-100 text-blue-700' : 'bg-rose-100 text-rose-700'
                              }`}
                            >
                              {optType}
                            </span>
                            {pos.strategy_tag && pos.strategy_tag !== 'MANUAL' && (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold leading-none tracking-wide ${
                                  pos.strategy_tag === 'RANGEFLOW'
                                    ? 'bg-indigo-100 text-indigo-800'
                                    : pos.strategy_tag === 'STRADDLE'
                                    ? 'bg-amber-100 text-amber-800'
                                    : pos.strategy_tag === 'STRANGLE'
                                    ? 'bg-purple-100 text-purple-800'
                                    : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {pos.strategy_tag}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* 2. Qty (Negative if Short in Red, Positive if Long in Green) */}
                        <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap">
                          {isShort ? (
                            <span>
                              <span className="text-rose-600 font-bold text-xs">-{absQty.toLocaleString('en-IN')}</span>
                              <span className="text-[11px] ml-1 text-slate-400 font-medium">(-{absLots}L)</span>
                            </span>
                          ) : (
                            <span>
                              <span className="text-emerald-600 font-bold text-xs">+{absQty.toLocaleString('en-IN')}</span>
                              <span className="text-[11px] ml-1 text-slate-400 font-medium">(+{absLots}L)</span>
                            </span>
                          )}
                        </td>

                        {/* 3. Avg (Red if net Short, Green if net Long) */}
                        <td
                          className={`py-2 px-2 text-right tabular-nums font-semibold whitespace-nowrap ${
                            isShort ? 'text-rose-600' : 'text-emerald-600'
                          }`}
                        >
                          ₹{formatCurrency(pos.avg_price)}
                        </td>

                        {/* 4. LTP (Red if net Short, Green if net Long) */}
                        <td
                          className={`py-2 px-2 text-right tabular-nums font-bold whitespace-nowrap ${
                            isShort ? 'text-rose-700' : 'text-emerald-700'
                          }`}
                        >
                          ₹{formatCurrency(pos.ltp)}
                        </td>

                        {/* 5. P&L */}
                        <td
                          className={`py-2 px-3 text-right tabular-nums font-extrabold text-xs whitespace-nowrap ${
                            posPositive ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {isMtmHidden ? '••••••' : `${posPositive ? '+' : '-'}₹${formatCurrency(pos.pnl)}`}
                        </td>

                        {/* 6. Action Lots (joined input + 25% | 50% | 100%, Blue active) */}
                        <td className="py-2 px-2.5 text-center whitespace-nowrap">
                          <div className="inline-flex items-center h-7 rounded-md border border-slate-300 bg-white overflow-hidden">
                            <input
                              type="number"
                              min="1"
                              max={absLots}
                              disabled={readOnly}
                              value={pAction.actionLots}
                              onChange={(e) => {
                                const val = Math.min(absLots, Math.max(1, parseInt(e.target.value, 10) || 1));
                                updatePosActionState(pos.symbol, { actionLots: val, actionPct: null });
                              }}
                              className="w-10 h-full text-center font-bold text-xs text-slate-900 bg-transparent focus:outline-none focus:bg-blue-50/50 tabular-nums"
                              title="Universal lots for Move Closer, Move Away, Target, SL, and Exit"
                            />
                            {[25, 50, 100].map((pct) => {
                              const calculatedLots = Math.max(1, Math.round((absLots * pct) / 100));
                              const isSelected = pAction.actionPct === pct || pAction.actionLots === calculatedLots;
                              return (
                                <button
                                  key={pct}
                                  type="button"
                                  disabled={readOnly}
                                  onClick={() => {
                                    updatePosActionState(pos.symbol, { actionLots: calculatedLots, actionPct: pct });
                                  }}
                                  className={`h-full px-1.5 border-l border-slate-200 text-[11px] font-semibold cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                                    isSelected
                                      ? 'bg-blue-600 text-white'
                                      : 'bg-white text-slate-600 hover:bg-blue-50 hover:text-blue-700'
                                  }`}
                                  title={`Set action lots to ${pct}% (${calculatedLots} Lots) for all actions`}
                                >
                                  {pct}%
                                </button>
                              );
                            })}
                          </div>
                        </td>

                        {/* 7 & 8. Roll Strike (2 joined split-pills: ↙ Close & Away ↗) */}
                        <td colSpan="2" className="py-2 px-2 text-center whitespace-nowrap">
                          <div className="inline-flex items-center justify-center gap-1.5">
                            <div className="inline-flex items-center h-7 rounded-md border border-emerald-500 bg-white overflow-hidden">
                              <StrikeLtpDropdown
                                candidates={closerStrikes}
                                selectedCandidate={selectedCloserCandidate}
                                onChange={(sym) => updatePosActionState(pos.symbol, { closerStrikeSymbol: sym })}
                                variant="closer"
                                embedded
                                formatCurrency={formatCurrency}
                                title={
                                  selectedCloserCandidate
                                    ? `Closer strike: ${selectedCloserCandidate.strike.toLocaleString('en-IN')} ${selectedCloserCandidate.optType} (${selectedCloserCandidate.isEst ? '~' : ''}₹${formatCurrency(selectedCloserCandidate.ltp)})`
                                    : 'Select closer strike to roll into'
                                }
                              />
                              <button
                                type="button"
                                disabled={readOnly || !selectedCloserCandidate}
                                onClick={() => executeRoll(pos, 'closer', selectedCloserCandidate, pAction.actionLots)}
                                className="inline-flex items-center justify-center gap-1 px-2.5 h-full border-l border-emerald-500 text-[11px] font-bold text-white bg-emerald-600 hover:bg-emerald-700 cursor-pointer active:bg-emerald-800 transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                                title={
                                  selectedCloserCandidate
                                    ? `Roll ${pAction.actionLots}L closer to ${selectedCloserCandidate.strike.toLocaleString('en-IN')} ${selectedCloserCandidate.optType} (₹${formatCurrency(selectedCloserCandidate.ltp)})`
                                    : 'No closer strike available'
                                }
                              >
                                <span>↙</span>
                                <span>Close</span>
                              </button>
                            </div>

                            <div className="inline-flex items-center h-7 rounded-md border border-amber-500 bg-white overflow-hidden">
                              <StrikeLtpDropdown
                                candidates={awayStrikes}
                                selectedCandidate={selectedAwayCandidate}
                                onChange={(sym) => updatePosActionState(pos.symbol, { awayStrikeSymbol: sym })}
                                variant="away"
                                embedded
                                formatCurrency={formatCurrency}
                                title={
                                  selectedAwayCandidate
                                    ? `Away strike: ${selectedAwayCandidate.strike.toLocaleString('en-IN')} ${selectedAwayCandidate.optType} (${selectedAwayCandidate.isEst ? '~' : ''}₹${formatCurrency(selectedAwayCandidate.ltp)})`
                                    : 'Select farther OTM strike to roll into'
                                }
                              />
                              <button
                                type="button"
                                disabled={readOnly || !selectedAwayCandidate}
                                onClick={() => executeRoll(pos, 'away', selectedAwayCandidate, pAction.actionLots)}
                                className="inline-flex items-center justify-center gap-1 px-2.5 h-full border-l border-amber-500 text-[11px] font-bold text-white bg-amber-600 hover:bg-amber-700 cursor-pointer active:bg-amber-800 transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                                title={
                                  selectedAwayCandidate
                                    ? `Roll ${pAction.actionLots}L away to ${selectedAwayCandidate.strike.toLocaleString('en-IN')} ${selectedAwayCandidate.optType} (₹${formatCurrency(selectedAwayCandidate.ltp)})`
                                    : 'No away strike available'
                                }
                              >
                                <span>Away</span>
                                <span>↗</span>
                              </button>
                            </div>
                          </div>
                        </td>

                        {/* 9. Target (joined [Tgt | Set] input group) */}
                        <td className="py-2 px-2 text-center whitespace-nowrap">
                          {pos.target && !pAction.editingTarget ? (
                            <span className="inline-flex items-center h-7 gap-1.5 px-2 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-300 rounded-md tabular-nums">
                              <span
                                onClick={() => updatePosActionState(pos.symbol, { editingTarget: true, targetVal: String(pos.target) })}
                                className="cursor-pointer hover:underline inline-flex items-center gap-1"
                                title={`Click to edit Target (${pos.target_lots || pAction.actionLots}L)`}
                              >
                                <span>₹{formatCurrency(pos.target)}</span>
                                {pos.target_lots && pos.target_lots < absLots && (
                                  <span className="text-[10px] font-medium opacity-80">({pos.target_lots}L)</span>
                                )}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  clearTarget(pos);
                                }}
                                className="text-emerald-600/70 hover:text-rose-600 cursor-pointer"
                                title="Delete Target"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ) : (
                            <div className="inline-flex items-center h-7 rounded-md border border-slate-300 bg-white overflow-hidden focus-within:border-emerald-500">
                              <input
                                type="number"
                                step="0.05"
                                placeholder="Tgt"
                                disabled={readOnly}
                                value={pAction.targetVal}
                                onChange={(e) => updatePosActionState(pos.symbol, { targetVal: e.target.value })}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    saveTarget(pos, pAction);
                                  } else if (e.key === 'Escape') {
                                    updatePosActionState(pos.symbol, { editingTarget: false, targetVal: pos.target ? String(pos.target) : '' });
                                  }
                                }}
                                className="w-12 h-full px-1.5 text-[11px] font-semibold text-center text-slate-900 bg-transparent placeholder:text-slate-400 focus:outline-none tabular-nums"
                              />
                              <button
                                type="button"
                                disabled={readOnly}
                                title={readOnly ? viewOnlyTitle : `Set Target Price for ${pAction.actionLots} Lots`}
                                onClick={() => saveTarget(pos, pAction)}
                                className="h-full px-2 border-l border-slate-200 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-50 cursor-pointer transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                Set
                              </button>
                              {pos.target && (
                                <button
                                  type="button"
                                  onClick={() => updatePosActionState(pos.symbol, { editingTarget: false, targetVal: String(pos.target) })}
                                  className="h-full px-1.5 border-l border-slate-200 text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                                  title="Cancel"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          )}
                        </td>

                        {/* 10. SL (joined [SL | Set] input group) */}
                        <td className="py-2 px-2 text-center whitespace-nowrap">
                          {pos.sl && !pAction.editingSL ? (
                            <span className="inline-flex items-center h-7 gap-1.5 px-2 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-300 rounded-md tabular-nums">
                              <span
                                onClick={() => updatePosActionState(pos.symbol, { editingSL: true, slVal: String(pos.sl) })}
                                className="cursor-pointer hover:underline inline-flex items-center gap-1"
                                title={`Click to edit Stop Loss (${pos.sl_lots || pAction.actionLots}L)`}
                              >
                                <span>₹{formatCurrency(pos.sl)}</span>
                                {pos.sl_lots && pos.sl_lots < absLots && (
                                  <span className="text-[10px] font-medium opacity-80">({pos.sl_lots}L)</span>
                                )}
                              </span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  clearSL(pos);
                                }}
                                className="text-rose-600/70 hover:text-rose-800 cursor-pointer"
                                title="Delete Stop Loss"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ) : (
                            <div className="inline-flex items-center h-7 rounded-md border border-slate-300 bg-white overflow-hidden focus-within:border-rose-500">
                              <input
                                type="number"
                                step="0.05"
                                placeholder="SL"
                                disabled={readOnly}
                                value={pAction.slVal}
                                onChange={(e) => updatePosActionState(pos.symbol, { slVal: e.target.value })}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    saveSL(pos, pAction);
                                  } else if (e.key === 'Escape') {
                                    updatePosActionState(pos.symbol, { editingSL: false, slVal: pos.sl ? String(pos.sl) : '' });
                                  }
                                }}
                                className="w-12 h-full px-1.5 text-[11px] font-semibold text-center text-slate-900 bg-transparent placeholder:text-slate-400 focus:outline-none tabular-nums"
                              />
                              <button
                                type="button"
                                disabled={readOnly}
                                title={readOnly ? viewOnlyTitle : `Set Stop Loss Price for ${pAction.actionLots} Lots`}
                                onClick={() => saveSL(pos, pAction)}
                                className="h-full px-2 border-l border-slate-200 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                Set
                              </button>
                              {pos.sl && (
                                <button
                                  type="button"
                                  onClick={() => updatePosActionState(pos.symbol, { editingSL: false, slVal: String(pos.sl) })}
                                  className="h-full px-1.5 border-l border-slate-200 text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                                  title="Cancel"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          )}
                        </td>

                        {/* 11. Exit (separated by divider, distinct outlined button) */}
                        <td className="py-2 px-2.5 text-center border-l border-slate-200 whitespace-nowrap">
                          <button
                            type="button"
                            disabled={readOnly}
                            onClick={() => {
                              if (readOnly) {
                                if (showToast) showToast('View Only', 'XTS is offline. Saved snapshot is read-only.', 'warning');
                                return;
                              }
                              if (onExitPosition) {
                                onExitPosition(pos, pAction.actionLots);
                              }
                            }}
                            className="h-7 px-2.5 text-xs font-semibold text-rose-600 bg-white hover:bg-rose-600 hover:text-white border border-rose-300 rounded-md cursor-pointer active:scale-95 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                            title={readOnly ? viewOnlyTitle : `Square off ${pAction.actionLots} lot(s) with MPO`}
                          >
                            Exit
                          </button>
                        </td>
                      </tr>
                  </React.Fragment>
                  );
                })}

                {/* Booked / Realized Positions Section at Bottom of Net Position Table */}
                {filteredBookedPositions.length > 0 && (
                  <>
                    <tr className="bg-slate-200/80 border-y border-slate-300 text-slate-800 font-extrabold select-none">
                      <td colSpan="12" className="py-1.5 px-3 text-left">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-black tracking-wider uppercase bg-slate-800 text-white shadow-2xs">
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span>BOOKED POSITIONS ({filteredBookedPositions.length})</span>
                            </span>
                            <span className="text-[10px] text-slate-600 font-semibold">
                              Closed / Partially Booked Today
                            </span>
                          </div>
                          <span className="text-[11px] font-bold text-slate-700">
                            Booked Realized P&amp;L:{' '}
                            <b className={`tabular-nums ${totalBookedRealized >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                              {isMtmHidden ? '••••••' : `${totalBookedRealized >= 0 ? '+' : '-'}₹${formatCurrency(totalBookedRealized)}`}
                            </b>
                          </span>
                        </div>
                      </td>
                    </tr>
                    <tr className="bg-slate-100/90 border-b border-slate-200 text-slate-500 font-bold text-[10px] uppercase tracking-wider whitespace-nowrap">
                      <th colSpan="2" className="py-1.5 px-3 text-left">Booked Symbol</th>
                      <th className="py-1.5 px-2">Booked Qty</th>
                      <th className="py-1.5 px-2">Buy Avg</th>
                      <th className="py-1.5 px-2">Sell Avg</th>
                      <th className="py-1.5 px-3">Realized P&amp;L</th>
                      <th colSpan="6" className="py-1.5 px-3 text-left">Status &amp; Details</th>
                    </tr>
                    {filteredBookedPositions.map((bp) => {
                      const bOpt = (bp.option_type || (bp.symbol?.toUpperCase().includes('CE') ? 'CE' : 'PE')).toUpperCase();
                      const bStrike = parsePositionStrike(bp);
                      const bPos = (bp.realized_pnl || 0) >= 0;
                      const isPartial = bp.status === 'PARTIAL';
                      return (
                        <tr key={bp.id || `booked_${bp.symbol}`} className="bg-slate-50/70 hover:bg-slate-100/80 transition-colors text-slate-700">
                          <td colSpan="2" className="py-2 px-3 text-left font-bold tabular-nums whitespace-nowrap" title={bp.symbol}>
                            <div className="flex items-center gap-1.5 flex-nowrap">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-black tracking-wider ${
                                  bOpt === 'CE' ? 'bg-blue-500/85 text-white' : 'bg-rose-500/85 text-white'
                                }`}
                              >
                                {bOpt}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase ${
                                  isPartial
                                    ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                    : 'bg-slate-200 text-slate-700 border border-slate-300'
                                }`}
                              >
                                {isPartial ? 'PARTIAL' : 'BOOKED'}
                              </span>
                              <span className="font-extrabold text-slate-800 text-xs">
                                {bStrike ? bStrike.toLocaleString('en-IN') : ''} {bOpt}
                              </span>
                              {bp.strategy_tag && bp.strategy_tag !== 'MANUAL' && (
                                <span className="px-1.5 py-0.2 rounded text-[9px] font-extrabold bg-slate-200 text-slate-700">
                                  {bp.strategy_tag}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-2 tabular-nums font-bold text-slate-700">
                            {Number(bp.booked_qty || 0).toLocaleString('en-IN')}
                            <span className="text-[10px] ml-1 font-semibold text-slate-500">
                              ({bp.booked_lots || 1}L)
                            </span>
                          </td>
                          <td className="py-2 px-2 tabular-nums font-semibold text-emerald-700">
                            ₹{formatCurrency(bp.buy_avg)}
                          </td>
                          <td className="py-2 px-2 tabular-nums font-semibold text-rose-700">
                            ₹{formatCurrency(bp.sell_avg)}
                          </td>
                          <td
                            className={`py-2 px-3 tabular-nums font-extrabold text-sm whitespace-nowrap ${
                              bPos ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {isMtmHidden ? '••••••' : `${bPos ? '+' : '-'}₹${formatCurrency(bp.realized_pnl)}`}
                          </td>
                          <td colSpan="6" className="py-2 px-3 text-left whitespace-nowrap">
                            <div className="inline-flex items-center gap-2 text-[11px]">
                              <span
                                className={`px-2 py-0.5 rounded-full font-bold border ${
                                  isPartial
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                }`}
                              >
                                {isPartial ? 'Partially Booked' : '100% Closed'}
                              </span>
                              {bp.side && bp.side !== 'BOOKED' && (
                                <span className="text-slate-500 font-semibold">
                                  ({bp.side === 'SELL' ? 'Short Covered' : 'Long Exited'})
                                </span>
                              )}
                              {bp.ltp > 0 && (
                                <span className="text-slate-500 font-mono">
                                  LTP: ₹{formatCurrency(bp.ltp)}
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </>
                )}
              </tbody>
              <tfoot className="bg-slate-50/95 font-bold border-t-2 border-slate-300 text-xs shadow-inner">
                <tr>
                  <td colSpan="2" className="py-2.5 px-3 text-left font-extrabold text-slate-800">
                    Total ({positions.length} Open {positions.length === 1 ? 'Leg' : 'Legs'})
                  </td>
                  <td className="py-2.5 px-2 tabular-nums font-extrabold">
                    {positions.reduce((acc, p) => acc + (p.qty || 0), 0) >= 0 ? '+' : ''}
                    {positions.reduce((acc, p) => acc + (p.qty || 0), 0).toLocaleString('en-IN')}
                    <span className="text-[10px] ml-1 font-semibold opacity-80">
                      ({positions.reduce((acc, p) => acc + (p.lots || 0), 0) >= 0 ? '+' : ''}{positions.reduce((acc, p) => acc + (p.lots || 0), 0)}L)
                    </span>
                  </td>
                  <td colSpan="2" className="py-2.5 px-2 text-right text-slate-500 font-semibold text-[11px]">
                    Open Unrealized:
                  </td>
                  <td className={`py-2.5 px-3 tabular-nums font-extrabold text-sm whitespace-nowrap ${displayUnrealized >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {isMtmHidden ? '••••••' : `${displayUnrealized >= 0 ? '+' : '-'}₹${formatCurrency(displayUnrealized)}`}
                  </td>
                  <td colSpan="6" className="py-2 px-3 text-right">
                    <div className="inline-flex items-center gap-3">
                      <span className="text-slate-500 text-[11px]">
                        Booked / Realized:{' '}
                        <b className={`tabular-nums ${displayRealized >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {isMtmHidden ? '••••••' : `${displayRealized >= 0 ? '+' : '-'}₹${formatCurrency(displayRealized)}`}
                        </b>
                      </span>
                      <span className="text-slate-300">|</span>
                      <span className="text-slate-800 text-xs font-black">
                        Total Net MTM:{' '}
                        <b className={`tabular-nums ${displayTotalPnl >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {isMtmHidden ? '••••••' : `${displayTotalPnl >= 0 ? '+' : '-'}₹${formatCurrency(displayTotalPnl)}`}
                        </b>
                      </span>
                    </div>
                  </td>
                </tr>
              </tfoot>
            </table>
            </div>
          ))}

          {activeDrawerTab === 'orders' && (
            <div className="space-y-2">
              {/* Order Book Filter & Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-100/90 rounded-lg border border-slate-200 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-500 font-semibold mr-0.5">Status:</span>
                  {[
                    { key: 'ALL', label: `All (${orderStatusCounts.ALL})` },
                    { key: 'OPEN', label: `Open (${orderStatusCounts.OPEN})` },
                    { key: 'FILLED', label: `Filled (${orderStatusCounts.FILLED})` },
                    ...(orderStatusCounts.PARTIALLY_FILLED > 0
                      ? [{ key: 'PARTIALLY_FILLED', label: `Partial (${orderStatusCounts.PARTIALLY_FILLED})` }]
                      : []),
                    { key: 'CANCELLED', label: `Cancelled (${orderStatusCounts.CANCELLED})` },
                    { key: 'REJECTED', label: `Rejected (${orderStatusCounts.REJECTED})` }
                  ].map((pill) => (
                    <button
                      key={pill.key}
                      type="button"
                      onClick={() => setOrderStatusFilter(pill.key)}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                        orderStatusFilter === pill.key
                          ? 'bg-slate-900 text-white shadow-2xs'
                          : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-300'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}

                  <span className="text-slate-300 mx-1">|</span>
                  <span className="text-slate-500 font-semibold">Side:</span>
                  {['ALL', 'BUY', 'SELL'].map((side) => (
                    <button
                      key={side}
                      type="button"
                      onClick={() => setOrderSideFilter(side)}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                        orderSideFilter === side
                          ? side === 'BUY'
                            ? 'bg-emerald-600 text-white'
                            : side === 'SELL'
                            ? 'bg-rose-600 text-white'
                            : 'bg-slate-900 text-white'
                          : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-300'
                      }`}
                    >
                      {side === 'ALL' ? 'All' : side}
                    </button>
                  ))}

                  {isPaperMode && (
                    <>
                      <span className="text-slate-300 mx-1">|</span>
                      {['today', 'all'].map((sc) => (
                        <button
                          key={sc}
                          type="button"
                          onClick={() => setBookScope(sc)}
                          className={`px-2 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                            bookScope === sc
                              ? 'bg-amber-600 text-white shadow-2xs'
                              : 'bg-white text-amber-800 hover:bg-amber-50 border border-amber-300'
                          }`}
                        >
                          {sc === 'today' ? 'Today' : 'All Saved'}
                        </button>
                      ))}
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={orderSearch}
                      onChange={(e) => setOrderSearch(e.target.value)}
                      placeholder="Search symbol / Order ID..."
                      className="pl-7 pr-6 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-1 focus:ring-indigo-500 w-44"
                    />
                    {orderSearch && (
                      <button
                        type="button"
                        onClick={() => setOrderSearch('')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {!isPaperMode && openOrderCount > 0 && (
                    <button
                      type="button"
                      disabled={cancellingAll}
                      onClick={handleCancelAllOrders}
                      className="px-2.5 py-1 text-[11px] font-extrabold text-white bg-rose-600 hover:bg-rose-700 rounded-md shadow-xs transition cursor-pointer flex items-center gap-1 disabled:opacity-50"
                      title="Cancel all OPEN / PARTIALLY_FILLED orders on XTS"
                    >
                      <Ban className="w-3 h-3" />
                      <span>{cancellingAll ? 'Cancelling...' : `Cancel All Open (${openOrderCount})`}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={ordersLoading}
                    onClick={() => fetchOrderBook(true)}
                    className="px-2.5 py-1 text-[11px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md transition cursor-pointer flex items-center gap-1 disabled:opacity-60"
                    title="Force refresh Order Book (auto-refreshes every 3s while open)"
                  >
                    <RefreshCw className={`w-3 h-3 ${ordersLoading ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                  {ordersLastUpdated && (
                    <span className="text-[10px] text-slate-500 font-mono">
                      3s auto · {ordersLastUpdated}
                    </span>
                  )}
                </div>
              </div>

              {filteredSortedOrders.length === 0 ? (
                <div className="text-center py-8 text-slate-400 text-xs flex flex-col items-center gap-1.5">
                  <ListOrdered className="w-6 h-6 text-slate-300" />
                  <span className="font-semibold text-slate-600">
                    {orderBook.length === 0
                      ? `No orders found in ${isPaperMode ? 'Paper' : 'Live XTS'} Order Book.`
                      : 'No orders match the selected filters.'}
                  </span>
                </div>
              ) : (
                <table className="w-full text-center border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-100/80 text-[11px] uppercase tracking-wider whitespace-nowrap">
                      <SortableTh label="Time" sortKey="time" sortConfig={orderSort} onSort={toggleSort(setOrderSort)} align="left" />
                      <SortableTh label="Symbol" sortKey="symbol" sortConfig={orderSort} onSort={toggleSort(setOrderSort)} align="left" />
                      <SortableTh label="Side" sortKey="side" sortConfig={orderSort} onSort={toggleSort(setOrderSort)} />
                      <SortableTh label="Qty (Filled/Total)" sortKey="order_qty" sortConfig={orderSort} onSort={toggleSort(setOrderSort)} />
                      <SortableTh label="Order Price" sortKey="order_price" sortConfig={orderSort} onSort={toggleSort(setOrderSort)} />
                      <SortableTh label="Avg Price" sortKey="avg_price" sortConfig={orderSort} onSort={toggleSort(setOrderSort)} />
                      <SortableTh label="Type / Product" sortKey="order_type" sortConfig={orderSort} onSort={toggleSort(setOrderSort)} />
                      <SortableTh label="Status" sortKey="status" sortConfig={orderSort} onSort={toggleSort(setOrderSort)} />
                      <th className="py-2 px-2.5 text-left text-slate-600 font-bold">Reason / Info</th>
                      <th className="py-2 px-2.5 text-center text-slate-600 font-bold">Action</th>
                      <SortableTh label="Order ID" sortKey="order_id" sortConfig={orderSort} onSort={toggleSort(setOrderSort)} align="right" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredSortedOrders.map((ord, idx) => {
                      const isBuy = ord.side === 'BUY';
                      const badgeCls = STATUS_BADGE_CLASSES[ord.status] || 'bg-slate-100 text-slate-700 border-slate-200';
                      const isCancellingThis = cancellingOrderId === ord.order_id;
                      return (
                        <tr key={`${ord.order_id || 'ord'}_${idx}`} className="hover:bg-slate-50/90 transition-colors">
                          <td className="py-2 px-2.5 text-left font-mono text-[11px] text-slate-600 whitespace-nowrap">
                            <div>{ord.time || '--'}</div>
                            {ord.date && <div className="text-[9px] text-slate-400">{ord.date}</div>}
                          </td>
                          <BookSymbolCell row={ord} />
                          <td className="py-2 px-2.5 whitespace-nowrap">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-black uppercase border ${
                                isBuy
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-rose-50 text-rose-700 border-rose-200'
                              }`}
                            >
                              {ord.side || '--'}
                            </span>
                          </td>
                          <td className="py-2 px-2.5 tabular-nums font-bold text-slate-800 whitespace-nowrap">
                            <span>{Number(ord.filled_qty || 0).toLocaleString('en-IN')}</span>
                            <span className="text-slate-400 font-semibold"> / {Number(ord.order_qty || 0).toLocaleString('en-IN')}</span>
                            {ord.lots > 0 && (
                              <span className="text-[10px] text-slate-500 ml-1">({ord.lots}L)</span>
                            )}
                          </td>
                          <td className="py-2 px-2.5 tabular-nums font-semibold text-slate-700 whitespace-nowrap">
                            ₹{formatCurrency(ord.order_price)}
                          </td>
                          <td className="py-2 px-2.5 tabular-nums font-bold text-slate-900 whitespace-nowrap">
                            {ord.avg_price > 0 ? `₹${formatCurrency(ord.avg_price)}` : '--'}
                          </td>
                          <td className="py-2 px-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                            <span>{ord.order_type || 'LIMIT'}</span>
                            <span className="text-slate-300 mx-1">·</span>
                            <span className="text-slate-700 font-bold">{ord.product_type || 'NRML'}</span>
                          </td>
                          <td className="py-2 px-2.5 whitespace-nowrap">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${badgeCls}`}>
                              {ord.status}
                            </span>
                          </td>
                          <td className="py-2 px-2.5 text-left text-[11px] text-slate-500 max-w-[240px] truncate" title={ord.reason || ''}>
                            {ord.reason || '--'}
                          </td>
                          <td className="py-2 px-2.5 whitespace-nowrap">
                            {ord.can_cancel && !isPaperMode ? (
                              <button
                                type="button"
                                disabled={isCancellingThis || cancellingAll}
                                onClick={() => handleCancelOrder(ord.order_id)}
                                className="px-2.5 py-1 text-[11px] font-extrabold text-white bg-rose-600 hover:bg-rose-700 rounded shadow-xs cursor-pointer active:scale-95 transition-all disabled:opacity-50"
                                title={`Cancel order #${ord.order_id}`}
                              >
                                {isCancellingThis ? '...' : 'Cancel'}
                              </button>
                            ) : (
                              <span className="text-slate-300 text-[11px]">--</span>
                            )}
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono text-[11px] font-bold text-slate-700 whitespace-nowrap">
                            {ord.order_id || '--'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {activeDrawerTab === 'trades' && (
            <div className="space-y-2">
              {/* Trade Book Filter & Turnover Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-100/90 rounded-lg border border-slate-200 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-500 font-semibold">Side:</span>
                  {['ALL', 'BUY', 'SELL'].map((side) => (
                    <button
                      key={side}
                      type="button"
                      onClick={() => setTradeSideFilter(side)}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                        tradeSideFilter === side
                          ? side === 'BUY'
                            ? 'bg-emerald-600 text-white'
                            : side === 'SELL'
                            ? 'bg-rose-600 text-white'
                            : 'bg-slate-900 text-white'
                          : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-300'
                      }`}
                    >
                      {side === 'ALL' ? `All (${tradeBook.length})` : side}
                    </button>
                  ))}

                  <span className="text-slate-300 mx-1">|</span>
                  <span className="text-slate-500 font-semibold">Index:</span>
                  {['ALL', 'NIFTY', 'SENSEX'].map((inst) => (
                    <button
                      key={inst}
                      type="button"
                      onClick={() => setTradeInstFilter(inst)}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                        tradeInstFilter === inst
                          ? 'bg-indigo-600 text-white'
                          : 'bg-white text-slate-700 hover:bg-slate-200 border border-slate-300'
                      }`}
                    >
                      {inst === 'ALL' ? 'All' : inst}
                    </button>
                  ))}

                  {isPaperMode && (
                    <>
                      <span className="text-slate-300 mx-1">|</span>
                      {['today', 'all'].map((sc) => (
                        <button
                          key={sc}
                          type="button"
                          onClick={() => setBookScope(sc)}
                          className={`px-2 py-1 rounded-md text-[11px] font-bold transition cursor-pointer ${
                            bookScope === sc
                              ? 'bg-amber-600 text-white shadow-2xs'
                              : 'bg-white text-amber-800 hover:bg-amber-50 border border-amber-300'
                          }`}
                        >
                          {sc === 'today' ? 'Today' : 'All Saved'}
                        </button>
                      ))}
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="hidden lg:flex items-center gap-2.5 bg-white px-2.5 py-1 rounded-md border border-slate-200 text-[11px]">
                    <span className="text-slate-500">
                      Buy: <b className="text-emerald-700 tabular-nums">₹{formatCurrency(tradeTotals.buyValue)}</b>
                    </span>
                    <span className="text-slate-300">|</span>
                    <span className="text-slate-500">
                      Sell: <b className="text-rose-700 tabular-nums">₹{formatCurrency(tradeTotals.sellValue)}</b>
                    </span>
                    <span className="text-slate-300">|</span>
                    <span className="text-slate-700 font-bold">
                      Turnover: <b className="tabular-nums">₹{formatCurrency(tradeTotals.totalValue)}</b>
                    </span>
                  </div>

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={tradeSearch}
                      onChange={(e) => setTradeSearch(e.target.value)}
                      placeholder="Search symbol / Trade / Order ID..."
                      className="pl-7 pr-6 py-1 text-[11px] font-semibold bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-1 focus:ring-indigo-500 w-48"
                    />
                    {tradeSearch && (
                      <button
                        type="button"
                        onClick={() => setTradeSearch('')}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={tradesLoading}
                    onClick={() => fetchTradeBook(true)}
                    className="px-2.5 py-1 text-[11px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md transition cursor-pointer flex items-center gap-1 disabled:opacity-60"
                    title="Force refresh Trade Book (auto-refreshes every 3s while open)"
                  >
                    <RefreshCw className={`w-3 h-3 ${tradesLoading ? 'animate-spin' : ''}`} />
                    <span>Refresh</span>
                  </button>
                  {tradesLastUpdated && (
                    <span className="text-[10px] text-slate-500 font-mono">
                      3s auto · {tradesLastUpdated}
                    </span>
                  )}
                </div>
              </div>

              {filteredSortedTrades.length === 0 ? (
                <div className="text-center py-8 text-slate-400 text-xs flex flex-col items-center gap-1.5">
                  <FileText className="w-6 h-6 text-slate-300" />
                  <span className="font-semibold text-slate-600">
                    {tradeBook.length === 0
                      ? `No executed trades found in ${isPaperMode ? 'Paper' : 'Live XTS'} Trade Book.`
                      : 'No trades match the selected filters.'}
                  </span>
                </div>
              ) : (
                <table className="w-full text-center border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-100/80 text-[11px] uppercase tracking-wider whitespace-nowrap">
                      <SortableTh label="Trade Time" sortKey="time" sortConfig={tradeSort} onSort={toggleSort(setTradeSort)} align="left" />
                      <SortableTh label="Symbol" sortKey="symbol" sortConfig={tradeSort} onSort={toggleSort(setTradeSort)} align="left" />
                      <SortableTh label="Side" sortKey="side" sortConfig={tradeSort} onSort={toggleSort(setTradeSort)} />
                      <SortableTh label="Filled Qty" sortKey="filled_qty" sortConfig={tradeSort} onSort={toggleSort(setTradeSort)} />
                      <SortableTh label="Trade Price" sortKey="trade_price" sortConfig={tradeSort} onSort={toggleSort(setTradeSort)} />
                      <SortableTh label="Trade Value" sortKey="trade_value" sortConfig={tradeSort} onSort={toggleSort(setTradeSort)} />
                      <SortableTh label="Product / Segment" sortKey="product_type" sortConfig={tradeSort} onSort={toggleSort(setTradeSort)} />
                      <SortableTh label="Trade ID" sortKey="trade_id" sortConfig={tradeSort} onSort={toggleSort(setTradeSort)} />
                      <SortableTh label="Order ID" sortKey="order_id" sortConfig={tradeSort} onSort={toggleSort(setTradeSort)} align="right" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredSortedTrades.map((trd, idx) => {
                      const isBuy = trd.side === 'BUY';
                      return (
                        <tr key={`${trd.trade_id || trd.order_id || 'trd'}_${idx}`} className="hover:bg-slate-50/90 transition-colors">
                          <td className="py-2 px-2.5 text-left font-mono text-[11px] text-slate-600 whitespace-nowrap">
                            <div>{trd.time || '--'}</div>
                            {trd.date && <div className="text-[9px] text-slate-400">{trd.date}</div>}
                          </td>
                          <BookSymbolCell row={trd} />
                          <td className="py-2 px-2.5 whitespace-nowrap">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-black uppercase border ${
                                isBuy
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : 'bg-rose-50 text-rose-700 border-rose-200'
                              }`}
                            >
                              {trd.side || '--'}
                            </span>
                          </td>
                          <td className="py-2 px-2.5 tabular-nums font-extrabold text-slate-800 whitespace-nowrap">
                            <span>{Number(trd.filled_qty || 0).toLocaleString('en-IN')}</span>
                            {trd.lots > 0 && (
                              <span className="text-[10px] text-slate-500 ml-1 font-semibold">({trd.lots}L)</span>
                            )}
                          </td>
                          <td className="py-2 px-2.5 tabular-nums font-bold text-slate-900 whitespace-nowrap">
                            ₹{formatCurrency(trd.trade_price)}
                          </td>
                          <td className="py-2 px-2.5 tabular-nums font-semibold text-slate-700 whitespace-nowrap">
                            ₹{formatCurrency(trd.trade_value)}
                          </td>
                          <td className="py-2 px-2.5 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                            <span className="font-bold text-slate-700">{trd.product_type || 'NRML'}</span>
                            <span className="text-slate-300 mx-1">·</span>
                            <span>{trd.exchange_segment || 'NSEFO'}</span>
                          </td>
                          <td className="py-2 px-2.5 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                            {trd.trade_id || '--'}
                          </td>
                          <td className="py-2 px-2.5 text-right font-mono text-[11px] font-bold text-slate-700 whitespace-nowrap">
                            {trd.order_id || '--'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}
        </div>
      )}

      {/* Paper Margin Update Modal */}
      {showPaperMarginModal && createPortal(
        <div className="fixed inset-0 z-[9990] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-sm w-full max-h-[90vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <span className="p-2 rounded-xl bg-amber-100 text-amber-800">
                  <Edit2 className="w-4 h-4" />
                </span>
                <div>
                  <h3 className="font-extrabold text-sm text-slate-900">Set Paper Trading Margin</h3>
                  <p className="text-[11px] text-slate-500">Custom starting capital for sandbox trades</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPaperMarginModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer p-1 rounded-md hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 mb-1.5 block">
                Virtual Capital Amount (₹)
              </label>
              <div className="relative">
                <span className="absolute left-3 top-2.5 text-slate-400 font-bold text-sm">₹</span>
                <input
                  type="number"
                  step="50000"
                  min="10000"
                  value={customPaperMargin}
                  onChange={(e) => setCustomPaperMargin(e.target.value)}
                  className="w-full pl-7 pr-3 py-2 text-sm font-bold border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-amber-500 tabular-nums"
                  placeholder="e.g. 1000000"
                  autoFocus
                />
              </div>
              <span className="text-[11px] text-amber-700 font-semibold mt-1.5 block">
                = ₹{(Number(customPaperMargin || 0) / 100000).toFixed(2)} Lakhs
              </span>
            </div>

            {/* Quick Preset Buttons */}
            <div className="space-y-1.5">
              <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Quick Presets:</span>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { label: '₹5L', val: 500000 },
                  { label: '₹10L', val: 1000000 },
                  { label: '₹25L', val: 2500000 },
                  { label: '₹50L', val: 5000000 }
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => setCustomPaperMargin(String(item.val))}
                    className={`py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      Number(customPaperMargin) === item.val
                        ? 'bg-amber-600 text-white border-amber-700 shadow-xs'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-amber-50 hover:border-amber-300'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowPaperMarginModal(false)}
                className="flex-1 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const val = parseFloat(customPaperMargin);
                  if (val && val > 0 && onUpdatePaperMargin) {
                    onUpdatePaperMargin(val);
                    setShowPaperMarginModal(false);
                  }
                }}
                className="flex-1 py-2 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-xl shadow-sm cursor-pointer transition-all active:scale-95"
              >
                Save Capital
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Target MTM Configuration Modal */}
      {showTargetModal && createPortal(
        <div className="fixed inset-0 z-[9990] flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-emerald-200 w-full max-w-sm max-h-[90vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-emerald-100">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-emerald-100 text-emerald-700 rounded-xl">
                  <Target className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Set Total MTM Target</h3>
                  <p className="text-[11px] text-slate-500">Auto square-off whole position on profit</p>
                </div>
              </div>
              <button
                onClick={() => setShowTargetModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl p-3 text-xs text-emerald-900">
              <span className="font-semibold">Current Net MTM: </span>
              <span className={`tabular-nums font-bold ${isPnlPositive ? 'text-emerald-700' : 'text-rose-700'}`}>
                {isPnlPositive ? '+' : '-'}₹{formatCurrency(totalPnl)}
              </span>
              <p className="text-[10px] text-emerald-700 mt-1">
                When Total MTM reaches this target, <b>{targetPct === 100 ? 'all open legs (100%)' : `${targetPct}% lots of each open position`} will be squared off immediately</b> with zero delay.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider block">
                Target Profit Amount (₹)
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-emerald-600 font-bold text-sm">+₹</span>
                <input
                  type="number"
                  step="1000"
                  min="0"
                  placeholder="e.g. 25000"
                  value={targetInput}
                  onChange={(e) => setTargetInput(e.target.value)}
                  className="w-full pl-10 pr-3 py-2 bg-slate-50 border border-slate-300 focus:border-emerald-500 focus:bg-white rounded-xl text-sm font-bold tabular-nums text-slate-900 outline-none transition-all"
                />
              </div>
              {targetInput && Number(targetInput) > 0 && (
                <span className="text-[11px] text-emerald-700 font-semibold mt-1 block">
                  = +₹{formatCurrency(Number(targetInput))}
                </span>
              )}
            </div>

            {/* Quick Presets */}
            <div className="space-y-1.5">
              <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Quick Presets:</span>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { label: '+10K', val: 10000 },
                  { label: '+25K', val: 25000 },
                  { label: '+50K', val: 50000 },
                  { label: '+1L', val: 100000 }
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => setTargetInput(String(item.val))}
                    className={`py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      Number(targetInput) === item.val
                        ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-emerald-50 hover:border-emerald-300'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Position Percentage Booking Selector */}
            <div className="space-y-1.5 pt-1 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  Position To Book:
                </span>
                <span className="text-xs font-black text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                  {targetPct}% of Position
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[25, 50, 75, 100].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setTargetPct(pct)}
                    className={`py-2 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      targetPct === pct
                        ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs scale-100'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-emerald-50 hover:border-emerald-300'
                    }`}
                  >
                    {pct === 100 ? '100% (All)' : `${pct}%`}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-slate-500 italic">
                {targetPct === 100
                  ? '⚡ 100% of open positions will be squared off when target is reached.'
                  : `⚡ Partial booking: ${targetPct}% lots of each position will be squared off.`}
              </p>
            </div>

            <div className="flex gap-2 pt-2 border-t border-slate-100">
              {globalTarget !== null && (
                <button
                  type="button"
                  onClick={() => {
                    if (onSetGlobalTargetSL) onSetGlobalTargetSL(null, globalSL, targetPct, globalSlPct);
                    setShowTargetModal(false);
                  }}
                  className="py-2 px-3 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl cursor-pointer transition-colors"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowTargetModal(false)}
                className="flex-1 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const val = parseFloat(targetInput);
                  if (isNaN(val) || val <= 0) {
                    alert('Please enter a valid positive Target MTM amount (e.g. 25000).');
                    return;
                  }
                  if (onSetGlobalTargetSL) {
                    onSetGlobalTargetSL(val, globalSL, targetPct, globalSlPct);
                    setShowTargetModal(false);
                  }
                }}
                className="flex-1 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-sm cursor-pointer transition-all active:scale-95"
              >
                Save Target ({targetPct}%)
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Stop Loss (SL) MTM Configuration Modal */}
      {showSlModal && createPortal(
        <div className="fixed inset-0 z-[9990] flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl shadow-2xl border border-rose-200 w-full max-w-sm max-h-[90vh] overflow-y-auto p-5 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-rose-100">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-rose-100 text-rose-700 rounded-xl">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Set Total MTM Stop Loss</h3>
                  <p className="text-[11px] text-slate-500">Auto square-off whole position on loss</p>
                </div>
              </div>
              <button
                onClick={() => setShowSlModal(false)}
                className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-rose-50/70 border border-rose-200/80 rounded-xl p-3 text-xs text-rose-900">
              <span className="font-semibold">Current Net MTM: </span>
              <span className={`tabular-nums font-bold ${isPnlPositive ? 'text-emerald-700' : 'text-rose-700'}`}>
                {isPnlPositive ? '+' : '-'}₹{formatCurrency(totalPnl)}
              </span>
              <p className="text-[10px] text-rose-700 mt-1">
                When Total MTM drops to or below this level, <b>{slPct === 100 ? 'all open legs (100%)' : `${slPct}% lots of each open position`} will be squared off immediately</b> with zero delay.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider block">
                Stop Loss / Profit Lock Amount (₹)
              </label>
              <div className="relative">
                <span className={`absolute left-3 top-1/2 -translate-y-1/2 font-bold text-sm ${parseFloat(slInput) >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {parseFloat(slInput) >= 0 ? '+₹' : '-₹'}
                </span>
                <input
                  type="number"
                  step="1000"
                  placeholder="e.g. 125000 (Lock Profit) or -25000"
                  value={slInput}
                  onChange={(e) => setSlInput(e.target.value)}
                  className="w-full pl-10 pr-3 py-2 bg-slate-50 border border-slate-300 focus:border-rose-500 focus:bg-white rounded-xl text-sm font-bold tabular-nums text-slate-900 outline-none transition-all"
                />
              </div>
              {slInput && !isNaN(parseFloat(slInput)) && (
                <div className="text-[11px] font-semibold mt-1">
                  {parseFloat(slInput) > 0 ? (
                    <span className="text-emerald-700 flex items-center gap-1">
                      🔒 Profit Lock: Will auto square-off if MTM drops down to +₹{formatCurrency(Math.abs(parseFloat(slInput)))}
                    </span>
                  ) : (
                    <span className="text-rose-700 flex items-center gap-1">
                      🛑 Capital Protection: Will auto square-off if MTM drops down to -₹{formatCurrency(Math.abs(parseFloat(slInput)))}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Quick Presets */}
            <div className="space-y-1.5">
              <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Quick Presets:</span>
              <div className="grid grid-cols-4 gap-1.5">
                {totalPnl > 20000 ? (
                  [
                    { label: `Lock 80% (+₹${Math.round(totalPnl * 0.8 / 1000)}K)`, val: Math.round(totalPnl * 0.8) },
                    { label: `Lock 70% (+₹${Math.round(totalPnl * 0.7 / 1000)}K)`, val: Math.round(totalPnl * 0.7) },
                    { label: `Lock 50% (+₹${Math.round(totalPnl * 0.5 / 1000)}K)`, val: Math.round(totalPnl * 0.5) },
                    { label: '-25K', val: -25000 }
                  ].map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => setSlInput(String(item.val))}
                      className={`py-1.5 px-1 text-[10px] font-bold rounded-lg border transition-all cursor-pointer text-center truncate ${
                        parseFloat(slInput) === item.val
                          ? (item.val > 0 ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs' : 'bg-rose-600 text-white border-rose-700 shadow-xs')
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                      title={String(item.val)}
                    >
                      {item.label}
                    </button>
                  ))
                ) : (
                  [
                    { label: '-10K', val: -10000 },
                    { label: '-25K', val: -25000 },
                    { label: '-50K', val: -50000 },
                    { label: '-1L', val: -100000 }
                  ].map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => setSlInput(String(item.val))}
                      className={`py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                        parseFloat(slInput) === item.val
                          ? 'bg-rose-600 text-white border-rose-700 shadow-xs'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-rose-50 hover:border-rose-300'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))
                )}
              </div>
            </div>

            {/* Position Percentage Booking / Cut Selector */}
            <div className="space-y-1.5 pt-1 border-t border-slate-100">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  Position To Cut:
                </span>
                <span className="text-xs font-black text-rose-700 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                  {slPct}% of Position
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {[25, 50, 75, 100].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setSlPct(pct)}
                    className={`py-2 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      slPct === pct
                        ? 'bg-rose-600 text-white border-rose-700 shadow-xs scale-100'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-rose-50 hover:border-rose-300'
                    }`}
                  >
                    {pct === 100 ? '100% (All)' : `${pct}%`}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-slate-500 italic">
                {slPct === 100
                  ? '🛑 100% of open positions will be squared off immediately to cut risk.'
                  : `🛑 Partial de-risk: ${slPct}% lots of each position will be squared off.`}
              </p>
            </div>

            <div className="flex gap-2 pt-2 border-t border-slate-100">
              {globalSL !== null && (
                <button
                  type="button"
                  onClick={() => {
                    if (onSetGlobalTargetSL) onSetGlobalTargetSL(globalTarget, null, globalTargetPct, slPct);
                    setShowSlModal(false);
                  }}
                  className="py-2 px-3 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl cursor-pointer transition-colors"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowSlModal(false)}
                className="flex-1 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const val = parseFloat(slInput);
                  if (isNaN(val)) {
                    alert('Please enter a valid Stop Loss / Profit Lock MTM amount (e.g. -25000 or 10000).');
                    return;
                  }
                  if (onSetGlobalTargetSL) {
                    onSetGlobalTargetSL(globalTarget, val, globalTargetPct, slPct);
                    setShowSlModal(false);
                  }
                }}
                className={`flex-1 py-2 text-xs font-bold text-white rounded-xl shadow-sm cursor-pointer transition-all active:scale-95 ${
                  parseFloat(slInput) > 0 ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {parseFloat(slInput) > 0 ? `Save Profit Lock (${slPct}%)` : `Save Stop Loss (${slPct}%)`}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* ATM Price Auto-Book Configuration Modal */}
      {showAtmModal && createPortal((() => {
        const selectedOv = atmInstrument === 'SENSEX' ? sensexOverview : niftyOverview;
        const liveAtmStrike = selectedOv?.lowest_atm_strike || selectedOv?.atm_strike || null;
        const liveAtmPriceRaw = Number(selectedOv?.lowest_atm_straddle_ltp ?? selectedOv?.atm_straddle_ltp ?? 0);
        const hasLiveAtmPrice = Number.isFinite(liveAtmPriceRaw) && liveAtmPriceRaw > 0;
        const liveAtmCe = Number(selectedOv?.lowest_atm_ce_ltp ?? selectedOv?.atm_ce_ltp ?? 0);
        const liveAtmPe = Number(selectedOv?.lowest_atm_pe_ltp ?? selectedOv?.atm_pe_ltp ?? 0);

        const parsedTrigger = parseFloat(atmTriggerInput);
        const isTriggerValid = Number.isFinite(parsedTrigger) && parsedTrigger > 0;
        const wouldTriggerNow =
          hasLiveAtmPrice &&
          isTriggerValid &&
          (atmDirection === 'BELOW' ? liveAtmPriceRaw <= parsedTrigger : liveAtmPriceRaw >= parsedTrigger);

        const parsedCustomPct = parseInt(atmCustomPctInput, 10);
        const effectivePct =
          atmPctMode === 'custom'
            ? (Number.isFinite(parsedCustomPct) ? Math.max(1, Math.min(100, parsedCustomPct)) : 0)
            : Number(atmPctMode);

        const scopedPos = atmScope === 'INDEX'
          ? positions.filter((p) => String(p.instrument || '').toUpperCase() === atmInstrument)
          : positions;
        const previewLots = scopedPos.reduce((acc, p) => {
          const totalLots = Math.abs(Number(p.lots || 0));
          if (totalLots <= 0 || effectivePct <= 0) return acc;
          const lotsToClose = effectivePct >= 100
            ? totalLots
            : Math.min(totalLots, Math.max(1, Math.floor((totalLots * effectivePct) / 100 + 0.5)));
          return acc + lotsToClose;
        }, 0);
        const totalScopedLots = scopedPos.reduce((acc, p) => acc + Math.abs(Number(p.lots || 0)), 0);
        const opSymbol = atmDirection === 'ABOVE' ? '≥' : '≤';
        const nudgeSteps = atmDirection === 'ABOVE' ? [5, 10, 20, 50] : [-5, -10, -20, -50];

        return (
          <div className="fixed inset-0 z-[9990] flex items-center justify-center bg-black/40 backdrop-blur-xs p-4 animate-in fade-in duration-150">
            <div className="bg-white rounded-2xl shadow-2xl border border-indigo-200 w-full max-w-sm max-h-[90vh] overflow-y-auto p-5 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-indigo-100">
                <div className="flex items-center gap-2">
                  <div className="p-2 bg-indigo-100 text-indigo-700 rounded-xl">
                    <Activity className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">ATM Price Auto-Book</h3>
                    <p className="text-[11px] text-slate-500">One-shot book by Lowest Straddle ATM Price</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAtmModal(false)}
                  className="text-slate-400 hover:text-slate-600 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Instrument Selector + Live Lowest ATM Price Readout */}
              <div className="space-y-2">
                <div className="grid grid-cols-2 gap-1.5">
                  {['NIFTY', 'SENSEX'].map((inst) => (
                    <button
                      key={inst}
                      type="button"
                      onClick={() => {
                        setAtmInstrument(inst);
                        const ov = inst === 'SENSEX' ? sensexOverview : niftyOverview;
                        const lp = Number(ov?.lowest_atm_straddle_ltp ?? ov?.atm_straddle_ltp ?? 0);
                        if (lp > 0) {
                          setAtmTriggerInput(String(Math.max(1, Math.round((atmDirection === 'ABOVE' ? lp + 20 : lp - 20) * 100) / 100)));
                        }
                      }}
                      className={`py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                        atmInstrument === inst
                          ? 'bg-indigo-600 text-white border-indigo-700 shadow-xs'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-indigo-50 hover:border-indigo-300'
                      }`}
                    >
                      {inst}
                    </button>
                  ))}
                </div>
                <div className="bg-indigo-50/70 border border-indigo-200/80 rounded-xl px-3 py-2 text-xs text-indigo-900 flex items-center justify-between">
                  <div>
                    <span className="font-semibold">Lowest ATM: </span>
                    <span className="font-bold tabular-nums">{liveAtmStrike ? liveAtmStrike.toLocaleString('en-IN') : '--'}</span>
                    {hasLiveAtmPrice && liveAtmCe > 0 && liveAtmPe > 0 && (
                      <div className="text-[10px] text-indigo-600 tabular-nums mt-0.5">
                        CE ₹{liveAtmCe.toFixed(2)} + PE ₹{liveAtmPe.toFixed(2)}
                      </div>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="text-[10px] text-indigo-500 font-semibold uppercase tracking-wide">ATM Price</div>
                    <div className="text-sm font-black tabular-nums text-indigo-800">
                      {hasLiveAtmPrice ? `₹${liveAtmPriceRaw.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '--'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Direction Toggle (<= Decay/Target or >= Spike/SL) */}
              <div className="space-y-1.5">
                <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider block">Trigger Condition</span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAtmDirection('BELOW')}
                    className={`py-2 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      atmDirection === 'BELOW'
                        ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-emerald-50 hover:border-emerald-300'
                    }`}
                  >
                    ≤ Falls To (Target)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAtmDirection('ABOVE')}
                    className={`py-2 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      atmDirection === 'ABOVE'
                        ? 'bg-rose-600 text-white border-rose-700 shadow-xs'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-rose-50 hover:border-rose-300'
                    }`}
                  >
                    ≥ Rises To (SL)
                  </button>
                </div>
              </div>

              {/* Trigger Level Input + Quick Relative Presets */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-semibold text-slate-600 uppercase tracking-wider block">
                  Trigger ATM Price (₹)
                </label>
                <div className="relative">
                  <span className={`absolute left-3 top-1/2 -translate-y-1/2 font-bold text-sm ${atmDirection === 'ABOVE' ? 'text-rose-600' : 'text-emerald-600'}`}>
                    {opSymbol} ₹
                  </span>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    placeholder="e.g. 180"
                    value={atmTriggerInput}
                    onChange={(e) => setAtmTriggerInput(e.target.value)}
                    className="w-full pl-14 pr-3 py-2 bg-slate-50 border border-slate-300 focus:border-indigo-500 focus:bg-white rounded-xl text-sm font-bold tabular-nums text-slate-900 outline-none transition-all"
                  />
                </div>
                {hasLiveAtmPrice && (
                  <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                    {nudgeSteps.map((delta) => {
                      const val = Math.max(1, Math.round((liveAtmPriceRaw + delta) * 100) / 100);
                      return (
                        <button
                          key={delta}
                          type="button"
                          onClick={() => setAtmTriggerInput(String(val))}
                          className="py-1 text-[11px] font-bold rounded-lg border bg-slate-50 border-slate-200 text-slate-700 hover:bg-indigo-50 hover:border-indigo-300 cursor-pointer transition-colors"
                          title={`Set trigger to ₹${val.toFixed(2)}`}
                        >
                          {delta > 0 ? `+${delta}` : delta} pts
                        </button>
                      );
                    })}
                  </div>
                )}
                {wouldTriggerNow && (
                  <div className="flex items-start gap-1.5 rounded-lg bg-amber-50 border border-amber-300 px-2.5 py-1.5 text-[11px] text-amber-800 font-medium">
                    <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      Current ATM Price (₹{liveAtmPriceRaw.toFixed(2)}) already meets <b>{opSymbol} ₹{parsedTrigger.toFixed(2)}</b> — saving will trigger immediately!
                    </span>
                  </div>
                )}
              </div>

              {/* Scope Toggle (All Positions vs Selected Index Only) */}
              <div className="space-y-1.5 pt-1 border-t border-slate-100">
                <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider block">Positions Scope</span>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAtmScope('ALL')}
                    className={`py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      atmScope === 'ALL'
                        ? 'bg-slate-800 text-white border-slate-900 shadow-xs'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    All Positions
                  </button>
                  <button
                    type="button"
                    onClick={() => setAtmScope('INDEX')}
                    className={`py-1.5 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                      atmScope === 'INDEX'
                        ? 'bg-slate-800 text-white border-slate-900 shadow-xs'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {atmInstrument} Only
                  </button>
                </div>
              </div>

              {/* Book Percentage Selector (25% / 50% / 100% / Custom %) */}
              <div className="space-y-1.5 pt-1 border-t border-slate-100">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-slate-700 uppercase tracking-wider">Position To Book:</span>
                  <span className="text-xs font-black text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
                    {effectivePct > 0 ? `${effectivePct}%` : '--'} of {atmScope === 'INDEX' ? atmInstrument : 'All'}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {[
                    { key: '25', label: '25%' },
                    { key: '50', label: '50%' },
                    { key: '100', label: '100%' },
                    { key: 'custom', label: 'Custom' }
                  ].map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setAtmPctMode(opt.key)}
                      className={`py-2 text-xs font-bold rounded-lg border transition-all cursor-pointer ${
                        atmPctMode === opt.key
                          ? 'bg-indigo-600 text-white border-indigo-700 shadow-xs'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-indigo-50 hover:border-indigo-300'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {atmPctMode === 'custom' && (
                  <div className="flex items-center gap-2 pt-1">
                    <span className="text-[11px] font-semibold text-slate-600">Custom % (1–100):</span>
                    <div className="relative flex-1">
                      <input
                        type="number"
                        min="1"
                        max="100"
                        step="1"
                        placeholder="e.g. 35"
                        value={atmCustomPctInput}
                        onChange={(e) => setAtmCustomPctInput(e.target.value)}
                        className="w-full px-3 py-1.5 pr-7 bg-slate-50 border border-indigo-300 focus:border-indigo-500 focus:bg-white rounded-lg text-xs font-bold tabular-nums text-slate-900 outline-none"
                      />
                      <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500">%</span>
                    </div>
                  </div>
                )}
                <p className="text-[10px] text-slate-500 italic">
                  {scopedPos.length === 0
                    ? `No open ${atmScope === 'INDEX' ? atmInstrument + ' ' : ''}positions right now. Rule will stay armed until positions are open.`
                    : `Will book ~${previewLots} of ${totalScopedLots} open lot(s) across ${scopedPos.length} leg(s) (shorts exited first, min 1 lot/leg).`}
                </p>
              </div>

              <div className="flex gap-2 pt-2 border-t border-slate-100">
                {globalAtmRule?.enabled && (
                  <button
                    type="button"
                    onClick={() => {
                      if (onSetGlobalAtmRule) onSetGlobalAtmRule({ ...globalAtmRule, enabled: false, trigger_price: null });
                      setShowAtmModal(false);
                    }}
                    className="py-2 px-3 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl cursor-pointer transition-colors"
                  >
                    Clear
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowAtmModal(false)}
                  className="flex-1 py-2 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!isTriggerValid) {
                      alert('Please enter a valid positive ATM Price trigger level (e.g. 180).');
                      return;
                    }
                    if (effectivePct < 1 || effectivePct > 100) {
                      alert('Please enter a valid Custom % between 1 and 100.');
                      return;
                    }
                    if (onSetGlobalAtmRule) {
                      onSetGlobalAtmRule({
                        enabled: true,
                        instrument: atmInstrument,
                        direction: atmDirection,
                        trigger_price: Math.round(parsedTrigger * 100) / 100,
                        pct: effectivePct,
                        scope: atmScope
                      });
                      setShowAtmModal(false);
                    }
                  }}
                  className={`flex-1 py-2 text-xs font-bold text-white rounded-xl shadow-sm cursor-pointer transition-all active:scale-95 ${
                    wouldTriggerNow
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : atmDirection === 'ABOVE'
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'bg-indigo-600 hover:bg-indigo-700'
                  }`}
                >
                  Save ({effectivePct > 0 ? `${effectivePct}%` : '--'})
                </button>
              </div>
            </div>
          </div>
        );
      })(), document.body)}
    </div>
  );
}