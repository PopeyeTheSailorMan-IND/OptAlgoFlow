import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X,
  TrendingUp,
  TrendingDown,
  RefreshCw,
  Download,
  Trash2,
  Maximize2,
  Minimize2,
  Layers,
  Clock,
  Activity,
  ShieldAlert,
  Target,
  ArrowUpRight,
  ArrowDownRight
} from 'lucide-react';

const formatCurrency = (val) => {
  if (val === undefined || val === null || isNaN(val)) return '0.00';
  const num = Number(val);
  return Math.abs(num).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
};

export default function MtmChartModal({
  isOpen,
  onClose,
  isPaperMode = false,
  liveMtm,
  paperMtm,
  latestSnapshot,
  apiBase = ''
}) {
  const [selectedMode, setSelectedMode] = useState(isPaperMode ? 'paper' : 'live');
  const [historyData, setHistoryData] = useState([]);
  const [summary, setSummary] = useState(null);
  const [currentDate, setCurrentDate] = useState('');
  const [timeframe, setTimeframe] = useState('ALL'); // 'ALL' | '1H' | '30M' | '15M'
  const [isLoading, setIsLoading] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hoverIndex, setHoverIndex] = useState(null);
  const [showRealizedLine, setShowRealizedLine] = useState(false);

  const svgRef = useRef(null);

  // Sync selectedMode when parent isPaperMode prop changes
  useEffect(() => {
    setSelectedMode(isPaperMode ? 'paper' : 'live');
  }, [isPaperMode]);

  // Fetch full intraday MTM history from server
  const fetchHistory = async () => {
    setIsLoading(true);
    try {
      const isPaper = selectedMode === 'paper';
      const res = await fetch(`${apiBase}/api/mtm-history?is_paper=${isPaper}`);
      if (res.ok) {
        const json = await res.json();
        if (json.success) {
          setHistoryData(json.data || []);
          setSummary(json.summary || null);
          setCurrentDate(json.date || '');
        }
      }
    } catch (err) {
      console.error('Failed to fetch MTM history:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchHistory();
    }
  }, [isOpen, selectedMode]);

  // Handle incoming real-time tick snapshot
  useEffect(() => {
    if (!latestSnapshot) return;
    const isPaper = selectedMode === 'paper';
    const point = isPaper ? latestSnapshot.paper : latestSnapshot.live;
    if (!point) return;

    setHistoryData((prev) => {
      if (prev.length > 0 && prev[prev.length - 1].ts === point.ts) {
        // Update in-place if same timestamp
        const updated = [...prev];
        updated[updated.length - 1] = point;
        return updated;
      }
      return [...prev, point];
    });

    setSummary((prev) => {
      const cur = point.total;
      const prevMax = prev ? prev.max_profit : cur;
      const prevMin = prev ? prev.max_drawdown : cur;
      return {
        current: cur,
        max_profit: Math.max(prevMax, cur),
        max_drawdown: Math.min(prevMin, cur),
        realized: point.realized,
        unrealized: point.unrealized,
        open_legs: point.open_legs,
        start_time: prev?.start_time || point.t,
        last_time: point.t
      };
    });
  }, [latestSnapshot, selectedMode]);

  // Clear Intraday History
  const handleClearHistory = async () => {
    if (!window.confirm('Are you sure you want to reset today\'s MTM record? This will start fresh from the current second.')) {
      return;
    }
    try {
      const isPaper = selectedMode === 'paper';
      const res = await fetch(`${apiBase}/api/mtm-history/clear?is_paper=${isPaper}`, { method: 'POST' });
      if (res.ok) {
        setHistoryData([]);
        setSummary(null);
        fetchHistory();
      }
    } catch (err) {
      console.error('Failed to clear MTM history:', err);
    }
  };

  // Export to CSV
  const handleExportCSV = () => {
    if (!historyData || historyData.length === 0) return;
    const headers = ['Time', 'Timestamp', 'Total_MTM', 'Unrealized_PnL', 'Realized_PnL', 'Open_Legs'];
    const rows = historyData.map((d) => [d.t, d.ts, d.total, d.unrealized, d.realized, d.open_legs]);
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `mtm_history_${selectedMode}_${currentDate || 'today'}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Filter history based on selected timeframe
  const filteredData = useMemo(() => {
    if (!historyData || historyData.length === 0) return [];
    if (timeframe === 'ALL') return historyData;

    const latestTs = historyData[historyData.length - 1].ts;
    let windowSeconds = 3600; // 1H
    if (timeframe === '30M') windowSeconds = 1800;
    if (timeframe === '15M') windowSeconds = 900;

    const cutoff = latestTs - windowSeconds;
    return historyData.filter((d) => d.ts >= cutoff);
  }, [historyData, timeframe]);

  // Calculate Chart Coordinates & Scales
  const chartMetrics = useMemo(() => {
    if (filteredData.length === 0) {
      return null;
    }

    const totals = filteredData.map((d) => d.total);
    const realizedList = showRealizedLine ? filteredData.map((d) => d.realized) : [];
    const allVals = [...totals, ...realizedList, 0]; // Always include 0 for breakeven line

    let minVal = Math.min(...allVals);
    let maxVal = Math.max(...allVals);

    // Add padding to range
    const span = Math.max(100, maxVal - minVal);
    const padding = span * 0.12;
    minVal -= padding;
    maxVal += padding;

    // ViewBox dimensions
    const width = 1000;
    const height = 420;
    const padTop = 30;
    const padBottom = 40;
    const padLeft = 70;
    const padRight = 50;

    const plotWidth = width - padLeft - padRight;
    const plotHeight = height - padTop - padBottom;

    const getX = (idx) => {
      if (filteredData.length <= 1) return padLeft + plotWidth / 2;
      return padLeft + (idx / (filteredData.length - 1)) * plotWidth;
    };

    const getY = (val) => {
      const norm = (val - minVal) / (maxVal - minVal || 1);
      return padTop + plotHeight * (1 - norm);
    };

    const zeroY = getY(0);

    // Build line path
    const points = filteredData.map((d, i) => `${getX(i)},${getY(d.total)}`);
    const linePath = `M ${points.join(' L ')}`;

    // Build area fill path
    const firstX = getX(0);
    const lastX = getX(filteredData.length - 1);
    const areaPath = `M ${firstX},${zeroY} L ${points.join(' L ')} L ${lastX},${zeroY} Z`;

    // Realized path if enabled
    let realizedPath = null;
    if (showRealizedLine) {
      const rPoints = filteredData.map((d, i) => `${getX(i)},${getY(d.realized)}`);
      realizedPath = `M ${rPoints.join(' L ')}`;
    }

    // Peak and Low indices
    let peakIdx = 0;
    let lowIdx = 0;
    let maxT = -Infinity;
    let minT = Infinity;
    filteredData.forEach((d, i) => {
      if (d.total > maxT) {
        maxT = d.total;
        peakIdx = i;
      }
      if (d.total < minT) {
        minT = d.total;
        lowIdx = i;
      }
    });

    // Generate Y axis grid tick levels
    const ticksCount = 6;
    const yTicks = [];
    const step = (maxVal - minVal) / ticksCount;
    for (let i = 0; i <= ticksCount; i++) {
      const v = minVal + i * step;
      yTicks.push({
        val: v,
        y: getY(v)
      });
    }

    // Generate X axis time labels (sample ~6 to 8 time ticks)
    const xTicks = [];
    const xCount = Math.min(7, filteredData.length);
    if (filteredData.length > 0) {
      for (let i = 0; i < xCount; i++) {
        const idx = Math.floor((i / (xCount - 1 || 1)) * (filteredData.length - 1));
        xTicks.push({
          time: filteredData[idx].t,
          x: getX(idx)
        });
      }
    }

    return {
      width,
      height,
      padTop,
      padBottom,
      padLeft,
      padRight,
      plotWidth,
      plotHeight,
      minVal,
      maxVal,
      zeroY,
      linePath,
      areaPath,
      realizedPath,
      peakPoint: { x: getX(peakIdx), y: getY(filteredData[peakIdx].total), data: filteredData[peakIdx] },
      lowPoint: { x: getX(lowIdx), y: getY(filteredData[lowIdx].total), data: filteredData[lowIdx] },
      lastPoint: {
        x: getX(filteredData.length - 1),
        y: getY(filteredData[filteredData.length - 1].total),
        data: filteredData[filteredData.length - 1]
      },
      yTicks,
      xTicks,
      getX,
      getY
    };
  }, [filteredData, showRealizedLine]);

  // Handle Mouse Hover Scrubbing
  const handleMouseMove = (e) => {
    if (!svgRef.current || !chartMetrics || filteredData.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const scaleX = chartMetrics.width / rect.width;
    const svgX = mouseX * scaleX;

    const { padLeft, plotWidth } = chartMetrics;
    const clampedX = Math.max(padLeft, Math.min(padLeft + plotWidth, svgX));
    const ratio = (clampedX - padLeft) / (plotWidth || 1);
    const idx = Math.round(ratio * (filteredData.length - 1));
    setHoverIndex(Math.max(0, Math.min(filteredData.length - 1, idx)));
  };

  const handleMouseLeave = () => {
    setHoverIndex(null);
  };

  if (!isOpen) return null;

  const currentPnl = summary ? summary.current : (filteredData.length > 0 ? filteredData[filteredData.length - 1].total : 0);
  const maxProfit = summary ? summary.max_profit : 0;
  const maxDrawdown = summary ? summary.max_drawdown : 0;
  const isProfit = currentPnl >= 0;

  const hoveredPoint = hoverIndex !== null && filteredData[hoverIndex] ? filteredData[hoverIndex] : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-200">
      <div
        className={`bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden transition-all duration-200 ${
          isFullscreen ? 'w-full h-full rounded-none' : 'w-full max-w-5xl max-h-[92vh]'
        }`}
      >
        {/* Top Header Bar */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200/90 bg-slate-50/80">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-indigo-600 to-blue-600 flex items-center justify-center text-white shadow-md shadow-indigo-500/20">
              <Activity className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-bold text-sm text-slate-900 tracking-tight">
                  Intraday MTM Line Chart
                </h2>
                <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  Live Recording
                </span>
                <span className="text-[11px] font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
                  {currentDate || 'Today'}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Continuously recorded tick-by-tick • Retained across dashboard refreshes for intraday
              </p>
            </div>
          </div>

          {/* Mode Switch & Actions */}
          <div className="flex items-center gap-2">
            {/* Mode Selector */}
            <div className="flex bg-slate-200/80 p-0.5 rounded-lg border border-slate-300/80 text-xs font-bold">
              <button
                onClick={() => setSelectedMode('live')}
                className={`px-3 py-1 rounded-md transition-all ${
                  selectedMode === 'live'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                ⚡ Live Broker
              </button>
              <button
                onClick={() => setSelectedMode('paper')}
                className={`px-3 py-1 rounded-md transition-all ${
                  selectedMode === 'paper'
                    ? 'bg-amber-500 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                📝 Paper Sandbox
              </button>
            </div>

            <div className="h-5 w-px bg-slate-200 mx-1" />

            {/* Refresh Button */}
            <button
              onClick={fetchHistory}
              disabled={isLoading}
              className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors"
              title="Refresh MTM Data"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-blue-600' : ''}`} />
            </button>

            {/* Export CSV */}
            <button
              onClick={handleExportCSV}
              disabled={filteredData.length === 0}
              className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors"
              title="Download Intraday History CSV"
            >
              <Download className="w-4 h-4" />
            </button>

            {/* Clear History */}
            <button
              onClick={handleClearHistory}
              className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg border border-slate-200 transition-colors"
              title="Reset today's MTM record"
            >
              <Trash2 className="w-4 h-4" />
            </button>

            {/* Fullscreen Toggle */}
            <button
              onClick={() => setIsFullscreen((prev) => !prev)}
              className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors"
              title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>

            {/* Close Button */}
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-800 hover:bg-slate-100 rounded-lg border border-slate-200 transition-colors"
              title="Close (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* KPI Metric Summary Ribbon */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-4 bg-slate-50/50 border-b border-slate-200">
          {/* Current MTM */}
          <div className="bg-white p-3 rounded-xl border border-slate-200/90 shadow-2xs">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Current Net MTM</span>
            <div className={`text-lg font-black tracking-tight mt-0.5 tabular-nums ${isProfit ? 'text-emerald-700' : 'text-rose-700'}`}>
              {isProfit ? '+' : '-'}₹{formatCurrency(currentPnl)}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5 flex items-center gap-1 font-medium">
              <Clock className="w-3 h-3 text-slate-400" />
              <span>Last: {summary?.last_time || '--'}</span>
            </div>
          </div>

          {/* Peak / Max Profit */}
          <div className="bg-white p-3 rounded-xl border border-slate-200/90 shadow-2xs">
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 flex items-center gap-1">
              <ArrowUpRight className="w-3 h-3" /> Day High (Peak)
            </span>
            <div className="text-lg font-black tracking-tight mt-0.5 tabular-nums text-emerald-700">
              {maxProfit >= 0 ? '+' : '-'}₹{formatCurrency(maxProfit)}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5 font-medium">
              Peak Profit Hit Today
            </div>
          </div>

          {/* Low / Max Drawdown */}
          <div className="bg-white p-3 rounded-xl border border-slate-200/90 shadow-2xs">
            <span className="text-[10px] font-bold uppercase tracking-wider text-rose-600 flex items-center gap-1">
              <ArrowDownRight className="w-3 h-3" /> Day Low (Max DD)
            </span>
            <div className="text-lg font-black tracking-tight mt-0.5 tabular-nums text-rose-700">
              {maxDrawdown >= 0 ? '+' : '-'}₹{formatCurrency(maxDrawdown)}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5 font-medium">
              Deepest Drawdown
            </div>
          </div>

          {/* Unrealized PnL */}
          <div className="bg-white p-3 rounded-xl border border-slate-200/90 shadow-2xs">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Unrealized MTM</span>
            <div className={`text-lg font-bold tracking-tight mt-0.5 tabular-nums ${(summary?.unrealized || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
              {(summary?.unrealized || 0) >= 0 ? '+' : '-'}₹{formatCurrency(summary?.unrealized || 0)}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5 font-medium">
              Open Legs: <b>{summary?.open_legs || 0}</b>
            </div>
          </div>

          {/* Realized PnL */}
          <div className="bg-white p-3 rounded-xl border border-slate-200/90 shadow-2xs">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Realized PnL</span>
            <div className={`text-lg font-bold tracking-tight mt-0.5 tabular-nums ${(summary?.realized || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
              {(summary?.realized || 0) >= 0 ? '+' : '-'}₹{formatCurrency(summary?.realized || 0)}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5 font-medium">
              Booked Closed Legs
            </div>
          </div>
        </div>

        {/* Filter Controls Bar */}
        <div className="flex flex-wrap items-center justify-between px-5 py-2 border-b border-slate-200/70 bg-white gap-2">
          {/* Timeframe Switcher */}
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-slate-500">Zoom Window:</span>
            <div className="flex bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs font-bold">
              {['ALL', '1H', '30M', '15M'].map((tf) => (
                <button
                  key={tf}
                  onClick={() => setTimeframe(tf)}
                  className={`px-2.5 py-1 rounded-md transition-all ${
                    timeframe === tf
                      ? 'bg-white text-indigo-700 shadow-2xs font-extrabold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tf === 'ALL' ? 'All Day' : tf}
                </button>
              ))}
            </div>
          </div>

          {/* Optional Layer Toggles */}
          <div className="flex items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer text-slate-700 font-semibold select-none">
              <input
                type="checkbox"
                checked={showRealizedLine}
                onChange={(e) => setShowRealizedLine(e.target.checked)}
                className="w-3.5 h-3.5 text-indigo-600 rounded border-slate-300"
              />
              <span>Show Realized Line</span>
            </label>
            <div className="text-slate-400 text-xs">
              Recorded Samples: <b className="text-slate-700 tabular-nums">{filteredData.length}</b>
            </div>
          </div>
        </div>

        {/* SVG Interactive Line Chart Canvas */}
        <div className="flex-1 min-h-[320px] p-4 relative bg-white flex flex-col justify-center items-center select-none overflow-hidden">
          {filteredData.length === 0 ? (
            <div className="flex flex-col items-center justify-center text-center p-8 text-slate-400">
              <Activity className="w-10 h-10 text-slate-300 mb-2 animate-bounce" />
              <div className="font-bold text-sm text-slate-600">Recording Intraday MTM...</div>
              <div className="text-xs text-slate-400 mt-1 max-w-sm">
                The recorder is actively listening. First data points will appear in a few moments as ticks arrive.
              </div>
            </div>
          ) : chartMetrics ? (
            <div className="w-full h-full relative flex-1 flex flex-col justify-center">
              <svg
                ref={svgRef}
                viewBox={`0 0 ${chartMetrics.width} ${chartMetrics.height}`}
                className="w-full h-full max-h-[500px] overflow-visible cursor-crosshair"
                onMouseMove={handleMouseMove}
                onMouseLeave={handleMouseLeave}
              >
                <defs>
                  {/* Positive Profit Gradient */}
                  <linearGradient id="mtmProfitGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#10b981" stopOpacity="0.30" />
                    <stop offset="100%" stopColor="#10b981" stopOpacity="0.02" />
                  </linearGradient>

                  {/* Negative Drawdown Gradient */}
                  <linearGradient id="mtmLossGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f43f5e" stopOpacity="0.02" />
                    <stop offset="100%" stopColor="#f43f5e" stopOpacity="0.25" />
                  </linearGradient>

                  {/* Line Gradient */}
                  <linearGradient id="lineColorGradient" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#6366f1" />
                    <stop offset="100%" stopColor={isProfit ? '#10b981' : '#f43f5e'} />
                  </linearGradient>
                </defs>

                {/* Y Axis Grid Lines & Tick Labels */}
                {chartMetrics.yTicks.map((tick, i) => (
                  <g key={i}>
                    <line
                      x1={chartMetrics.padLeft}
                      y1={tick.y}
                      x2={chartMetrics.width - chartMetrics.padRight}
                      y2={tick.y}
                      stroke="#e2e8f0"
                      strokeWidth="1"
                      strokeDasharray="3 3"
                    />
                    <text
                      x={chartMetrics.padLeft - 10}
                      y={tick.y + 3}
                      textAnchor="end"
                      fontSize="10"
                      fontFamily="monospace"
                      fontWeight="bold"
                      fill={tick.val >= 0 ? '#059669' : '#e11d48'}
                    >
                      {tick.val >= 0 ? '+' : '-'}₹{formatCurrency(tick.val)}
                    </text>
                  </g>
                ))}

                {/* Prominent Zero Reference / Breakeven Line */}
                <line
                  x1={chartMetrics.padLeft}
                  y1={chartMetrics.zeroY}
                  x2={chartMetrics.width - chartMetrics.padRight}
                  y2={chartMetrics.zeroY}
                  stroke="#475569"
                  strokeWidth="1.5"
                  strokeDasharray="4 4"
                />
                <rect
                  x={chartMetrics.width - chartMetrics.padRight + 2}
                  y={chartMetrics.zeroY - 9}
                  width="46"
                  height="18"
                  rx="4"
                  fill="#f1f5f9"
                  stroke="#cbd5e1"
                />
                <text
                  x={chartMetrics.width - chartMetrics.padRight + 25}
                  y={chartMetrics.zeroY + 3}
                  textAnchor="middle"
                  fontSize="9"
                  fontWeight="bold"
                  fill="#475569"
                >
                  ₹0 Base
                </text>

                {/* Area Fill Under MTM Curve */}
                <path
                  d={chartMetrics.areaPath}
                  fill={isProfit ? 'url(#mtmProfitGradient)' : 'url(#mtmLossGradient)'}
                />

                {/* Realized PnL Path if enabled */}
                {chartMetrics.realizedPath && (
                  <path
                    d={chartMetrics.realizedPath}
                    fill="none"
                    stroke="#94a3b8"
                    strokeWidth="1.5"
                    strokeDasharray="2 2"
                  />
                )}

                {/* Main Total MTM Curve Line */}
                <path
                  d={chartMetrics.linePath}
                  fill="none"
                  stroke="url(#lineColorGradient)"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />

                {/* Peak Point Flag (High of Day) */}
                {chartMetrics.peakPoint && (
                  <g>
                    <circle
                      cx={chartMetrics.peakPoint.x}
                      cy={chartMetrics.peakPoint.y}
                      r="4"
                      fill="#10b981"
                      stroke="#ffffff"
                      strokeWidth="2"
                    />
                    <text
                      x={chartMetrics.peakPoint.x}
                      y={chartMetrics.peakPoint.y - 8}
                      textAnchor="middle"
                      fontSize="9"
                      fontWeight="bold"
                      fill="#059669"
                      className="pointer-events-none"
                    >
                      ▲ Peak: +₹{formatCurrency(chartMetrics.peakPoint.data.total)}
                    </text>
                  </g>
                )}

                {/* Low Point Flag (Low of Day) */}
                {chartMetrics.lowPoint && (
                  <g>
                    <circle
                      cx={chartMetrics.lowPoint.x}
                      cy={chartMetrics.lowPoint.y}
                      r="4"
                      fill="#f43f5e"
                      stroke="#ffffff"
                      strokeWidth="2"
                    />
                    <text
                      x={chartMetrics.lowPoint.x}
                      y={chartMetrics.lowPoint.y + 16}
                      textAnchor="middle"
                      fontSize="9"
                      fontWeight="bold"
                      fill="#e11d48"
                      className="pointer-events-none"
                    >
                      ▼ Low: -₹{formatCurrency(Math.abs(chartMetrics.lowPoint.data.total))}
                    </text>
                  </g>
                )}

                {/* Current Pulse Dot at Tip */}
                {chartMetrics.lastPoint && (
                  <g>
                    <circle
                      cx={chartMetrics.lastPoint.x}
                      cy={chartMetrics.lastPoint.y}
                      r="6"
                      fill={isProfit ? '#10b981' : '#f43f5e'}
                      className="animate-ping opacity-75"
                    />
                    <circle
                      cx={chartMetrics.lastPoint.x}
                      cy={chartMetrics.lastPoint.y}
                      r="4.5"
                      fill={isProfit ? '#059669' : '#e11d48'}
                      stroke="#ffffff"
                      strokeWidth="2"
                    />
                  </g>
                )}

                {/* X Axis Time Labels */}
                {chartMetrics.xTicks.map((tick, i) => (
                  <text
                    key={i}
                    x={tick.x}
                    y={chartMetrics.height - 12}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="semibold"
                    fill="#64748b"
                  >
                    {tick.time}
                  </text>
                ))}

                {/* Interactive Mouse Hover Scrubber Line & Marker */}
                {hoveredPoint && hoverIndex !== null && (
                  <g>
                    <line
                      x1={chartMetrics.getX(hoverIndex)}
                      y1={chartMetrics.padTop}
                      x2={chartMetrics.getX(hoverIndex)}
                      y2={chartMetrics.height - chartMetrics.padBottom}
                      stroke="#6366f1"
                      strokeWidth="1.5"
                      strokeDasharray="3 3"
                    />
                    <circle
                      cx={chartMetrics.getX(hoverIndex)}
                      cy={chartMetrics.getY(hoveredPoint.total)}
                      r="5.5"
                      fill="#6366f1"
                      stroke="#ffffff"
                      strokeWidth="2"
                    />
                  </g>
                )}
              </svg>

              {/* Floating Tooltip Follower */}
              {hoveredPoint && hoverIndex !== null && (
                <div
                  className="absolute pointer-events-none bg-slate-900/95 text-white p-2.5 rounded-xl shadow-xl border border-slate-700/80 text-xs backdrop-blur-md transform -translate-x-1/2 -translate-y-full mb-3 z-10 animate-in fade-in zoom-in-95 duration-100"
                  style={{
                    left: `${(chartMetrics.getX(hoverIndex) / chartMetrics.width) * 100}%`,
                    top: `${(chartMetrics.getY(hoveredPoint.total) / chartMetrics.height) * 100}%`
                  }}
                >
                  <div className="flex items-center justify-between gap-4 border-b border-slate-700 pb-1 mb-1.5">
                    <span className="font-mono text-slate-300 font-bold">{hoveredPoint.t}</span>
                    <span className="text-[10px] text-indigo-400 font-semibold">{hoveredPoint.open_legs} legs</span>
                  </div>
                  <div className="space-y-0.5">
                    <div className="flex items-center justify-between gap-4 font-bold">
                      <span className="text-slate-400">Total Net MTM:</span>
                      <span
                        className={`tabular-nums ${
                          hoveredPoint.total >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {hoveredPoint.total >= 0 ? '+' : '-'}₹{formatCurrency(hoveredPoint.total)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4 text-[11px]">
                      <span className="text-slate-400">Unrealized:</span>
                      <span
                        className={`tabular-nums ${
                          hoveredPoint.unrealized >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {hoveredPoint.unrealized >= 0 ? '+' : '-'}₹{formatCurrency(hoveredPoint.unrealized)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-4 text-[11px]">
                      <span className="text-slate-400">Realized:</span>
                      <span
                        className={`tabular-nums ${
                          hoveredPoint.realized >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {hoveredPoint.realized >= 0 ? '+' : '-'}₹{formatCurrency(hoveredPoint.realized)}
                      </span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>

        {/* Footer Info & Legend */}
        <div className="px-5 py-2.5 bg-slate-50/90 border-t border-slate-200 flex flex-wrap items-center justify-between text-xs text-slate-500 gap-2">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
              <span className="font-semibold text-slate-700">Total Net MTM</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-slate-400" />
              <span>Breakeven ₹0</span>
            </div>
            {showRealizedLine && (
              <div className="flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-slate-400 border-dashed" />
                <span>Realized PnL</span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 text-[11px]">
            <span>Intraday start: <b className="text-slate-700">{summary?.start_time || '--'}</b></span>
            <span>•</span>
            <span>Current: <b className="text-slate-700">{summary?.last_time || '--'}</b></span>
            <span>•</span>
            <span className="text-emerald-700 font-semibold">Auto-saved to disk</span>
          </div>
        </div>
      </div>
    </div>
  );
}
