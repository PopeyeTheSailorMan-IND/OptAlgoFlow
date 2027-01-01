import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import Header from './components/Header';
import TickerBar from './components/TickerBar';
import StraddleTable from './components/StraddleTable';
import StrangleTable from './components/StrangleTable';
import PositionDrawer from './components/PositionDrawer';
import SettingsModal from './components/SettingsModal';
import RangeFlowView from './components/RangeFlowView';
import VwapBreakdownView from './components/VwapBreakdownView';
import GreeksHedgeView from './components/GreeksHedgeView';
import NiftyMartingaleView from './components/NiftyMartingaleView';
import DeltaNeutralView from './components/DeltaNeutralView';
import RS555View from './components/RS555View';
import MarketBiasView from './components/MarketBiasView';
import MtmChartModal from './components/MtmChartModal';
import PayoffAnalyzer from './components/PayoffAnalyzer';
import DiagnosticsModal from './components/DiagnosticsModal';
import RetroMascot from './components/RetroMascot';
import FyersDisconnectBanner from './components/FyersDisconnectBanner';
import ThursdayNiftyBanner from './components/ThursdayNiftyBanner';
import { Shield, CheckCircle2, AlertTriangle, Layers, Bell, Target, Zap, TrendingDown, Activity, ArrowRight, Sparkles } from 'lucide-react';
import { calculatePortfolioGreeks, playAlertChime, playRetroTargetJingle } from './utils/greeksHelper';

const API_BASE = typeof window !== 'undefined' && window.location.port !== '3000' ? '' : 'http://127.0.0.1:8000';
const WS_URL = typeof window !== 'undefined' && window.location.port !== '3000'
  ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/stream`
  : 'ws://127.0.0.1:8000/ws/stream';

// Temporarily hidden from Dashboard per user request (flip to true to restore)
const SHOW_VWAP_TAB = false;
const SHOW_MARTINGALE_TAB = false;

const FONT_SETTINGS_STORAGE_KEY = 'optalgoflow_font_settings';
const MASCOT_SOUND_STORAGE_KEY = 'optalgoflow_mascot_sound';
const MASCOT_DAY_LOW_STORAGE_KEY = 'optalgoflow_mascot_day_low_enabled';
const THURSDAY_BANNER_ENABLED_STORAGE_KEY = 'optalgoflow_thursday_nifty_banner_enabled';
const THURSDAY_BANNER_DISMISSED_STORAGE_KEY = 'optalgoflow_thursday_nifty_banner_dismissed';
const THURSDAY_NIFTY_SLOTS = [
  { key: '15:00', minutes: 15 * 60, label: '3:00 PM', step: '1/4' },
  { key: '15:15', minutes: 15 * 60 + 15, label: '3:15 PM', step: '2/4' },
  { key: '15:30', minutes: 15 * 60 + 30, label: '3:30 PM', step: '3/4' },
  { key: '15:40', minutes: 15 * 60 + 40, label: '3:40 PM', step: '4/4' }
];
const THURSDAY_BANNER_CUTOFF_MINUTES = 16 * 60; // 16:00 IST eligibility window end

const getIstClockParts = (dateObj = new Date()) => {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(dateObj);
    const map = {};
    parts.forEach((p) => { map[p.type] = p.value; });
    const hour = parseInt(map.hour, 10) || 0;
    const minute = parseInt(map.minute, 10) || 0;
    return {
      dateStr: `${map.year}-${map.month}-${map.day}`,
      weekday: map.weekday,
      minutes: hour * 60 + minute
    };
  } catch {
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return {
      dateStr: `${y}-${m}-${d}`,
      weekday: days[dateObj.getDay()],
      minutes: dateObj.getHours() * 60 + dateObj.getMinutes()
    };
  }
};
const DAY_LOW_COOLDOWN_MS = 60 * 1000; // 1-minute cooldown per index
const STRADDLE_RISE_MILESTONES = [10, 20, 30]; // % above Day Low
const THEME_STORAGE_KEY = 'optalgoflow_theme';
const VALID_THEMES = ['light', 'dark', 'amoled'];
const MASCOT_TARGET_KINDS = new Set([
  'TARGET',
  'STRADDLE_TARGET',
  'STRANGLE_TARGET',
  'GLOBAL_TARGET',
  'DELTA_NEUTRAL_TARGET',
  'RANGEFLOW_TARGET'
]);
const DEFAULT_FONT_SETTINGS = {
  dashboardScale: 100,
  straddleScale: 100,
  positionsScale: 100,
  headerTickerScale: 100,
  strategyScale: 100
};

const clampFontScale = (val, min = 85, max = 150) => {
  const num = Number(val);
  if (!Number.isFinite(num)) return 100;
  return Math.min(max, Math.max(min, Math.round(num)));
};

// Monday, Tuesday, Friday -> OPEN NIFTY by default
// Wednesday & Thursday -> OPEN SENSEX by default
const getDefaultInstrument = () => {
  try {
    const istDay = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      weekday: 'short'
    }).format(new Date());
    if (istDay === 'Wed' || istDay === 'Thu') {
      return 'SENSEX';
    }
    return 'NIFTY';
  } catch {
    const day = new Date().getDay();
    if (day === 3 || day === 4) return 'SENSEX';
    return 'NIFTY';
  }
};

export default function App() {
  const defaultInst = useMemo(() => getDefaultInstrument(), []);
  const [activeInstrument, setActiveInstrument] = useState(defaultInst);
  const [isPaperMode, setIsPaperMode] = useState(false); // Default: LIVE BROKER
  const [universalLots, setUniversalLots] = useState(1);
  const [useHedge, setUseHedge] = useState(true);
  const [hedgeDistance, setHedgeDistance] = useState(20);
  const [strikeRange, setStrikeRange] = useState(5);
  const [selectedExpiry, setSelectedExpiry] = useState('Current Weekly');

  const strikeRangeRef = useRef(5);
  const activeInstrumentRef = useRef(defaultInst);
  const strikesCacheRef = useRef({ NIFTY: [], SENSEX: [] });
  const overviewsRef = useRef({ NIFTY: null, SENSEX: null });
  const isPaperModeRef = useRef(false);
  strikeRangeRef.current = strikeRange;
  activeInstrumentRef.current = activeInstrument;
  isPaperModeRef.current = isPaperMode;

  const anchorAtmRef = useRef({ NIFTY: 0, SENSEX: 0 });
  const [anchorAtmMap, setAnchorAtmMap] = useState({ NIFTY: 0, SENSEX: 0 });

  const resolveAnchorAtm = useCallback((inst, liveAtm, range, forceReset = false) => {
    const key = inst === 'SENSEX' ? 'SENSEX' : 'NIFTY';
    const step = key === 'SENSEX' ? 100 : 50;
    const r = Number(range) || 5;
    const currentAnchor = anchorAtmRef.current[key] || 0;
    const validLive = Number(liveAtm) || 0;
    if (!validLive) return currentAnchor;

    // Keep the option chain window locked so ATM oscillations do not shift/blink rows while placing orders.
    // Only re-center on first load, explicit reset (instrument/range change), or when ATM reaches the edge.
    const shouldUpdate =
      forceReset ||
      currentAnchor === 0 ||
      Math.abs(validLive - currentAnchor) >= r * step;

    if (shouldUpdate) {
      anchorAtmRef.current[key] = validLive;
      setAnchorAtmMap((prev) => (prev[key] === validLive ? prev : { ...prev, [key]: validLive }));
      return validLive;
    }
    return currentAnchor;
  }, []);

  const filterStrikesByRange = (list, inst, range, overviewOverride = null) => {
    if (!Array.isArray(list) || list.length === 0) return [];
    const r = Number(range) || 5;
    const step = inst === 'SENSEX' ? 100 : 50;
    const ov = overviewOverride || overviewsRef.current[inst];
    const liveAtm =
      ov?.atm_strike ||
      list.find((row) => row.is_atm)?.strike ||
      list[Math.floor(list.length / 2)]?.strike ||
      0;
    const atm = resolveAnchorAtm(inst, liveAtm, r) || liveAtm;
    if (!atm) return list;
    const minS = atm - r * step;
    const maxS = atm + r * step;
    return list.filter((row) => row.strike >= minS && row.strike <= maxS);
  };

  const [strikes, setStrikes] = useState([]);
  const [niftyOverview, setNiftyOverview] = useState(null);
  const [sensexOverview, setSensexOverview] = useState(null);
  const [positions, setPositions] = useState([]);
  const [bookedPositions, setBookedPositions] = useState([]);
  const [liveSnapshot, setLiveSnapshot] = useState({
    available: false,
    positions: [],
    booked_positions: [],
    saved_at: 0,
    saved_at_text: '',
    fetch_status: 'UNKNOWN',
    xts_connected: false
  });
  // When live XTS is down and no live positions are available, show the saved snapshot read-only
  const snapshotViewActive = !isPaperMode && positions.length === 0 && Boolean(liveSnapshot?.available) && Array.isArray(liveSnapshot?.positions) && liveSnapshot.positions.length > 0;
  const drawerPositions = snapshotViewActive ? liveSnapshot.positions : positions;
  const drawerBookedPositions = snapshotViewActive ? (liveSnapshot.booked_positions || []) : bookedPositions;
  const [liveMtm, setLiveMtm] = useState({ total_pnl: 0, unrealized_pnl: 0, realized_pnl: 0, net_margin_available: 2740220.28 });
  const [paperMtm, setPaperMtm] = useState({ total_pnl: 0, unrealized_pnl: 0, realized_pnl: 0, net_margin_available: 1000000.0 });
  const mtm = isPaperMode ? paperMtm : liveMtm;
  const [fyersConnected, setFyersConnected] = useState(false);
  const [fyersStatusChecked, setFyersStatusChecked] = useState(false);
  const [isFyersConnecting, setIsFyersConnecting] = useState(false);
  const [xtsConnected, setXtsConnected] = useState(true);
  const [marginData, setMarginData] = useState({ net_margin_available: 2740220.28, margin_utilized: 7259779.72 });
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [fontSettings, setFontSettings] = useState(() => {
    try {
      const raw = localStorage.getItem(FONT_SETTINGS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          dashboardScale: clampFontScale(parsed?.dashboardScale, 85, 140),
          straddleScale: clampFontScale(parsed?.straddleScale, 85, 150),
          positionsScale: clampFontScale(parsed?.positionsScale, 85, 150),
          headerTickerScale: clampFontScale(parsed?.headerTickerScale, 85, 140),
          strategyScale: clampFontScale(parsed?.strategyScale, 85, 140)
        };
      }
    } catch {}
    return DEFAULT_FONT_SETTINGS;
  });

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--dashboard-scale', String((fontSettings.dashboardScale || 100) / 100));
    root.style.setProperty('--straddle-scale', String((fontSettings.straddleScale || 100) / 100));
    root.style.setProperty('--positions-scale', String((fontSettings.positionsScale || 100) / 100));
    root.style.setProperty('--header-ticker-scale', String((fontSettings.headerTickerScale || 100) / 100));
    root.style.setProperty('--strategy-scale', String((fontSettings.strategyScale || 100) / 100));
    try {
      localStorage.setItem(FONT_SETTINGS_STORAGE_KEY, JSON.stringify(fontSettings));
    } catch {}
  }, [fontSettings]);

  const handleUpdateFontSettings = (patch) => {
    setFontSettings((prev) => ({
      dashboardScale: clampFontScale(patch.dashboardScale ?? prev.dashboardScale, 85, 140),
      straddleScale: clampFontScale(patch.straddleScale ?? prev.straddleScale, 85, 150),
      positionsScale: clampFontScale(patch.positionsScale ?? prev.positionsScale, 85, 150),
      headerTickerScale: clampFontScale(patch.headerTickerScale ?? prev.headerTickerScale, 85, 140),
      strategyScale: clampFontScale(patch.strategyScale ?? prev.strategyScale, 85, 140)
    }));
  };

  const handleResetFontSettings = () => {
    setFontSettings({ ...DEFAULT_FONT_SETTINGS });
  };
  const [isMtmChartOpen, setIsMtmChartOpen] = useState(false);
  const [isPayoffOpen, setIsPayoffOpen] = useState(false);
  const [isDiagnosticsOpen, setIsDiagnosticsOpen] = useState(false);
  const [latestMtmSnapshot, setLatestMtmSnapshot] = useState(null);
  const [toast, setToast] = useState(null);
  const [mascotSoundEnabled, setMascotSoundEnabled] = useState(() => {
    try {
      const saved = localStorage.getItem(MASCOT_SOUND_STORAGE_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [mascotDayLowEnabled, setMascotDayLowEnabled] = useState(() => {
    try {
      const saved = localStorage.getItem(MASCOT_DAY_LOW_STORAGE_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const straddleDayLowRef = useRef({ NIFTY: null, SENSEX: null });
  const straddleDayLowAlertedRef = useRef({ NIFTY: null, SENSEX: null });
  const straddleDayLowLastAlertTsRef = useRef({ NIFTY: 0, SENSEX: 0 });
  const straddleRiseMilestoneRef = useRef({ NIFTY: null, SENSEX: null });
  const straddleRiseLastAlertTsRef = useRef({ NIFTY: 0, SENSEX: 0 });
  const testRiseIdxRef = useRef(0);
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      return VALID_THEMES.includes(saved) ? saved : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {}
  }, [theme]);

  const handleChangeTheme = (next) => {
    if (!VALID_THEMES.includes(next) || next === theme) return;
    document.body.classList.add('theme-anim');
    window.setTimeout(() => document.body.classList.remove('theme-anim'), 450);
    setTheme(next);
  };

  const [mascotQueue, setMascotQueue] = useState([]);
  const [mascotHitsToday, setMascotHitsToday] = useState(0);

  const handleToggleMascotSound = () => {
    setMascotSoundEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(MASCOT_SOUND_STORAGE_KEY, String(next));
      } catch {}
      return next;
    });
  };

  const handleToggleMascotDayLow = () => {
    setMascotDayLowEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(MASCOT_DAY_LOW_STORAGE_KEY, String(next));
      } catch {}
      return next;
    });
  };

  const enqueueMascotDayLowEvent = useCallback((ev) => {
    const inst = String(ev?.symbol || 'NIFTY').toUpperCase();
    const strike = Number(ev?.strike || 0);
    const price = Number(ev?.price || 0);
    const prevLow = Number(ev?.prevLow || 0);
    const timeStr = String(ev?.time || '');
    const dropPts = prevLow > price ? prevLow - price : 0;
    const speech = `${inst} Straddle hit a fresh DAY LOW: ₹${price.toFixed(2)}${strike > 0 ? ` (${strike} ATM)` : ''}!`;
    const subline = dropPts > 0
      ? `Prev ₹${prevLow.toFixed(2)} (−₹${dropPts.toFixed(2)})${timeStr ? ` · ${timeStr.slice(0, 5)}` : ''}`
      : `${strike > 0 ? `${strike} ATM` : 'Lowest ATM'}${timeStr ? ` · ${timeStr.slice(0, 5)}` : ''}`;
    const uid = `daylow_${inst}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setMascotQueue((prev) => [
      ...prev,
      {
        uid,
        id: uid,
        kind: 'STRADDLE_DAY_LOW',
        speech,
        subline,
        isTest: Boolean(ev?.isTest)
      }
    ]);
  }, []);

  const handleTestMascotDayLow = () => {
    const isSensex = activeInstrument === 'SENSEX';
    const ov = isSensex ? sensexOverview : niftyOverview;
    const samplePrice = Number(ov?.lowest_atm_straddle_day_low || ov?.lowest_atm_straddle_ltp || (isSensex ? 482.5 : 142.3));
    const sampleStrike = Number(ov?.lowest_atm_straddle_day_low_strike || ov?.lowest_atm_strike || ov?.atm_strike || (isSensex ? 84200 : 24500));
    const samplePrev = samplePrice + (isSensex ? 5.8 : 2.1);
    const nowTime = new Date().toLocaleTimeString('en-IN', { hour12: false });
    enqueueMascotDayLowEvent({
      symbol: activeInstrument,
      strike: sampleStrike,
      price: samplePrice,
      prevLow: samplePrev,
      time: nowTime,
      isTest: true
    });
  };

  const enqueueMascotRiseFromLowEvent = useCallback((ev) => {
    const inst = String(ev?.symbol || 'NIFTY').toUpperCase();
    const strike = Number(ev?.strike || 0);
    const price = Number(ev?.price || 0);
    const dayLow = Number(ev?.dayLow || 0);
    const risePct = Number(ev?.risePct || 0);
    const milestone = Number(ev?.milestone || 10);
    const risePts = dayLow > 0 && price > dayLow ? price - dayLow : 0;
    const speech = `${inst} Straddle jumped +${risePct.toFixed(1)}% from Day Low ₹${dayLow.toFixed(2)} → ₹${price.toFixed(2)}!`;
    const subline = `${strike > 0 ? `${strike} ATM · ` : ''}Rise +₹${risePts.toFixed(2)} (crossed +${milestone}%)`;
    const uid = `riselow_${inst}_${milestone}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setMascotQueue((prev) => [
      ...prev,
      {
        uid,
        id: uid,
        kind: 'STRADDLE_RISE_FROM_LOW',
        badge: `STRADDLE +${milestone}% FROM LOW`,
        headline: `AHOY! UP +${milestone}% FROM DAY LOW!`,
        milestone,
        speech,
        subline,
        isTest: Boolean(ev?.isTest)
      }
    ]);
  }, []);

  const handleTestMascotRiseFromLow = () => {
    const milestone = STRADDLE_RISE_MILESTONES[testRiseIdxRef.current % STRADDLE_RISE_MILESTONES.length];
    testRiseIdxRef.current += 1;
    const isSensex = activeInstrument === 'SENSEX';
    const ov = isSensex ? sensexOverview : niftyOverview;
    const sampleDayLow = Number(ov?.lowest_atm_straddle_day_low || ov?.lowest_atm_straddle_ltp || (isSensex ? 480.0 : 140.0));
    const sampleRisePct = milestone + 0.4;
    const samplePrice = sampleDayLow * (1 + sampleRisePct / 100);
    const sampleStrike = Number(ov?.lowest_atm_strike || ov?.atm_strike || (isSensex ? 84200 : 24500));
    enqueueMascotRiseFromLowEvent({
      symbol: activeInstrument,
      strike: sampleStrike,
      dayLow: sampleDayLow,
      price: samplePrice,
      risePct: sampleRisePct,
      milestone,
      isTest: true
    });
  };

  // Monitor BOTH NIFTY & SENSEX Floating Lowest-ATM Straddle Day Lows & +10%/20%/30% Rise (1-min cooldown per index)
  useEffect(() => {
    const now = Date.now();
    const pairs = [
      ['NIFTY', niftyOverview],
      ['SENSEX', sensexOverview]
    ];
    const getHighestMilestone = (pct) => {
      let hit = 0;
      for (const m of STRADDLE_RISE_MILESTONES) {
        if (pct >= m) hit = m;
      }
      return hit;
    };

    pairs.forEach(([inst, ov]) => {
      const curLow = Number(ov?.lowest_atm_straddle_day_low || 0);
      const curLtp = Number(ov?.lowest_atm_straddle_ltp || 0);
      if (curLow <= 0) return;

      const curRisePct = curLtp > curLow ? ((curLtp - curLow) / curLow) * 100 : 0;
      const curMilestone = getHighestMilestone(curRisePct);
      const strike = Number(ov?.lowest_atm_strike || ov?.atm_strike || 0);
      const lowStrike = Number(ov?.lowest_atm_straddle_day_low_strike || strike);

      const prevSeen = straddleDayLowRef.current[inst];
      const prevAlerted = straddleDayLowAlertedRef.current[inst];
      const prevMilestone = straddleRiseMilestoneRef.current[inst];

      // Seed baseline silently on first load (no popup on refresh)
      if (prevSeen === null || prevAlerted === null || prevMilestone === null) {
        straddleDayLowRef.current[inst] = curLow;
        straddleDayLowAlertedRef.current[inst] = curLow;
        straddleRiseMilestoneRef.current[inst] = curMilestone;
        return;
      }

      // If day low jumped UP (new trading day reset), re-seed silently
      if (curLow > prevSeen + 0.05) {
        straddleDayLowRef.current[inst] = curLow;
        straddleDayLowAlertedRef.current[inst] = curLow;
        straddleRiseMilestoneRef.current[inst] = curMilestone;
        return;
      }

      // New lower day low resets rise milestones so +10%/20%/30% re-arm cleanly
      if (curLow < prevSeen - 0.005) {
        straddleDayLowRef.current[inst] = curLow;
        straddleRiseMilestoneRef.current[inst] = 0;
      }

      // Hysteresis (1% pullback below milestone re-arms it for a genuine re-spike)
      let trackedMilestone = straddleRiseMilestoneRef.current[inst] || 0;
      if (trackedMilestone > 0 && curRisePct < trackedMilestone - 1) {
        const rearmed = getHighestMilestone(curRisePct + 1);
        trackedMilestone = Math.min(trackedMilestone, rearmed);
        straddleRiseMilestoneRef.current[inst] = trackedMilestone;
      }

      if (!mascotDayLowEnabled) return;

      // 1) Check fresh Day Low alert (1-min cooldown per index)
      if (curLow < prevAlerted - 0.005) {
        const lastAlertTs = straddleDayLowLastAlertTsRef.current[inst] || 0;
        if (now - lastAlertTs >= DAY_LOW_COOLDOWN_MS) {
          straddleDayLowLastAlertTsRef.current[inst] = now;
          straddleDayLowAlertedRef.current[inst] = curLow;
          enqueueMascotDayLowEvent({
            symbol: inst,
            strike: lowStrike,
            price: curLow,
            prevLow: prevAlerted,
            time: String(ov?.lowest_atm_straddle_day_low_time || ''),
            isTest: false
          });
        }
      }

      // 2) Check +10%, +20%, +30% rise from Day Low (1-min cooldown per index)
      if (curMilestone > trackedMilestone && curLtp > 0) {
        const lastRiseTs = straddleRiseLastAlertTsRef.current[inst] || 0;
        if (now - lastRiseTs >= DAY_LOW_COOLDOWN_MS) {
          straddleRiseLastAlertTsRef.current[inst] = now;
          straddleRiseMilestoneRef.current[inst] = curMilestone;
          enqueueMascotRiseFromLowEvent({
            symbol: inst,
            strike,
            dayLow: curLow,
            price: curLtp,
            risePct: curRisePct,
            milestone: curMilestone,
            isTest: false
          });
        }
      }
    });
  }, [niftyOverview, sensexOverview, mascotDayLowEnabled, enqueueMascotDayLowEvent, enqueueMascotRiseFromLowEvent]);

  const handleShiftMascotCelebration = useCallback(() => {
    setMascotQueue((prev) => prev.slice(1));
  }, []);

  const buildMascotSpeech = (ev) => {
    const kind = String(ev?.kind || 'TARGET').toUpperCase();
    const sym = ev?.symbol ? String(ev.symbol).replace(/^(NSE:|BSE:)/, '') : '';
    const priceNum = Number(ev?.price || 0);
    const pnlNum = Number(ev?.pnl || 0);

    if (kind === 'GLOBAL_TARGET') {
      return {
        speech: ev?.message || 'Daily Portfolio MTM Target achieved! Spinach power-up engaged!',
        subline: 'ALL POSITIONS • GLOBAL TARGET LOCKED'
      };
    }
    if (kind === 'DELTA_NEUTRAL_TARGET') {
      const pnlStr = pnlNum ? `Net P&L +₹${pnlNum.toLocaleString('en-IN')}` : 'Margin Profit-Lock Hit';
      return {
        speech: `${sym || 'DELTA NEUTRAL'} locked its profit target! Strong to the finish!`,
        subline: pnlStr
      };
    }
    if (kind === 'RANGEFLOW_TARGET') {
      return {
        speech: `${sym || 'SENSEX RANGEFLOW'} smashed its target @ ₹${priceNum.toFixed(2)}!`,
        subline: ev?.message || 'RANGEFLOW TARGET BOOKED'
      };
    }
    if (kind === 'STRADDLE_TARGET' || kind === 'STRANGLE_TARGET') {
      return {
        speech: `${sym || kind.replace('_TARGET', '')} hit combined target @ ₹${priceNum.toFixed(2)}!`,
        subline: `${ev?.lots ? `${ev.lots} Lot(s) Booked` : 'Target Confirmed'}`
      };
    }
    return {
      speech: `${sym || 'Position'} hit its target${priceNum > 0 ? ` @ ₹${priceNum.toFixed(2)}` : ''}!`,
      subline: ev?.qty ? `${ev.qty} Qty Booked` : 'LIVE TARGET CONFIRMED'
    };
  };

  const enqueueMascotTargetEvent = (ev) => {
    const { speech, subline } = buildMascotSpeech(ev);
    const uid = ev?.id || `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setMascotQueue((prev) => [
      ...prev,
      {
        uid,
        id: ev?.id,
        kind: String(ev?.kind || 'TARGET').toUpperCase(),
        speech,
        subline,
        isTest: Boolean(ev?.isTest)
      }
    ]);
    if (!ev?.isTest) {
      setMascotHitsToday((c) => c + 1);
    }
  };

  const handleTestMascotCelebration = () => {
    const sampleEvents = [
      {
        kind: 'DELTA_NEUTRAL_TARGET',
        symbol: 'NIFTY DELTA NEUTRAL',
        pnl: 15750,
        isTest: true
      },
      {
        kind: 'RANGEFLOW_TARGET',
        symbol: 'SENSEX 84200 PE',
        price: 42.5,
        message: 'SENSEX 84200 PE booked @ ₹42.50 (Target: ₹45.00)',
        isTest: true
      },
      {
        kind: 'STRADDLE_TARGET',
        symbol: 'NIFTY 24500 STRADDLE',
        lots: 4,
        price: 118.4,
        isTest: true
      },
      {
        kind: 'GLOBAL_TARGET',
        symbol: 'ALL POSITIONS',
        message: 'Daily Global MTM Target +₹25,000 reached! Full portfolio booked!',
        isTest: true
      },
      {
        kind: 'TARGET',
        symbol: 'NIFTY 24600 CE',
        qty: 300,
        price: 28.75,
        isTest: true
      }
    ];
    const pick = sampleEvents[Math.floor(Math.random() * sampleEvents.length)];
    enqueueMascotTargetEvent(pick);
  };
  const [lastTickTime, setLastTickTime] = useState(null);
  const [feedHealth, setFeedHealth] = useState(null);
  const [globalTargetMtm, setGlobalTargetMtm] = useState(null);
  const [globalSlMtm, setGlobalSlMtm] = useState(null);
  const [globalTargetPct, setGlobalTargetPct] = useState(100);
  const [globalSlPct, setGlobalSlPct] = useState(100);
  const [globalAtmRule, setGlobalAtmRule] = useState({
    enabled: false,
    instrument: 'NIFTY',
    direction: 'BELOW',
    trigger_price: null,
    pct: 100,
    scope: 'ALL'
  });
  const [straddleRulesLive, setStraddleRulesLive] = useState([]);
  const [strangleRulesLive, setStrangleRulesLive] = useState([]);
  const isAutoBookingRef = useRef(false);
  const [activeTab, setActiveTab] = useState('straddle'); // 'straddle' | 'rangeflow' | 'vwap' | 'martingale' | 'delta_neutral_nifty' | 'delta_neutral_sensex' | 'greeks'
  const [rangeflowData, setRangeflowData] = useState(null);
  const [vwapData, setVwapData] = useState(null);
  const [niftyMartingaleData, setNiftyMartingaleData] = useState(null);
  const [deltaNeutralNiftyData, setDeltaNeutralNiftyData] = useState(null);
  const [deltaNeutralSensexData, setDeltaNeutralSensexData] = useState(null);
  const [rs555Data, setRs555Data] = useState(null);
  const [marketBiasData, setMarketBiasData] = useState(null);

  const wsRef = useRef(null);
  const lastWsMsgAtRef = useRef(Date.now());
  const didMountPaperRef = useRef(false);
  const lastOrderEventIdRef = useRef(null);

  const showToast = (title, message, type = 'success', durationMs = 4500) => {
    const id = Date.now();
    setToast({ title, message, type, id });
    setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
    }, durationMs);
  };

  // Continuous real-time Portfolio Greeks across all open positions
  const portfolioGreeks = useMemo(() => {
    return calculatePortfolioGreeks(
      positions,
      niftyOverview?.spot_ltp,
      sensexOverview?.spot_ltp
    );
  }, [positions, niftyOverview?.spot_ltp, sensexOverview?.spot_ltp]);

  // Thursday Closing NIFTY Overnight Warning Banner (15:00, 15:15, 15:30, 15:40 IST)
  const [thursdayBannerEnabled, setThursdayBannerEnabled] = useState(() => {
    try {
      const saved = localStorage.getItem(THURSDAY_BANNER_ENABLED_STORAGE_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [thursdayDismissedMap, setThursdayDismissedMap] = useState(() => {
    try {
      const raw = localStorage.getItem(THURSDAY_BANNER_DISMISSED_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });
  const [thursdayActiveSlot, setThursdayActiveSlot] = useState(null);
  const [thursdayPreviewOpen, setThursdayPreviewOpen] = useState(false);
  const thursdayChimedSlotRef = useRef(null);
  const thursdayDismissedRef = useRef(thursdayDismissedMap);
  const mascotSoundEnabledRef = useRef(mascotSoundEnabled);

  useEffect(() => {
    thursdayDismissedRef.current = thursdayDismissedMap;
  }, [thursdayDismissedMap]);

  useEffect(() => {
    mascotSoundEnabledRef.current = mascotSoundEnabled;
  }, [mascotSoundEnabled]);

  const handleToggleThursdayBanner = () => {
    setThursdayBannerEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(THURSDAY_BANNER_ENABLED_STORAGE_KEY, String(next));
      } catch {}
      if (!next) {
        setThursdayActiveSlot(null);
      }
      return next;
    });
  };

  const handleDismissThursdayBanner = () => {
    if (thursdayPreviewOpen && !thursdayActiveSlot) {
      setThursdayPreviewOpen(false);
      return;
    }
    if (thursdayActiveSlot && !thursdayActiveSlot.isPreview) {
      const { slotId, dateStr } = thursdayActiveSlot;
      setThursdayDismissedMap((prev) => {
        const next = {};
        Object.keys(prev || {}).forEach((k) => {
          if (k.startsWith(`${dateStr}|`)) next[k] = prev[k];
        });
        next[slotId] = true;
        try {
          localStorage.setItem(THURSDAY_BANNER_DISMISSED_STORAGE_KEY, JSON.stringify(next));
        } catch {}
        return next;
      });
      setThursdayActiveSlot(null);
    }
    setThursdayPreviewOpen(false);
  };

  const handlePreviewThursdayBanner = () => {
    setThursdayPreviewOpen(true);
    setIsSettingsOpen(false);
    if (mascotSoundEnabledRef.current) {
      playRetroTargetJingle('DAY_LOW');
    }
  };

  useEffect(() => {
    if (!thursdayBannerEnabled) {
      setThursdayActiveSlot(null);
      return undefined;
    }

    const evaluateThursdaySchedule = () => {
      const { dateStr, weekday, minutes } = getIstClockParts();
      if (weekday !== 'Thu') {
        setThursdayActiveSlot((prev) => (prev && !prev.isPreview ? null : prev));
        return;
      }

      if (minutes >= THURSDAY_BANNER_CUTOFF_MINUTES) {
        // Keep an already-visible un-dismissed slot on screen past 16:00,
        // and clear only if it belongs to a previous date.
        setThursdayActiveSlot((prev) => {
          if (prev && prev.dateStr === dateStr) return prev;
          return null;
        });
        return;
      }

      let matched = null;
      for (const slot of THURSDAY_NIFTY_SLOTS) {
        if (minutes >= slot.minutes) {
          matched = slot;
        }
      }
      if (!matched) {
        setThursdayActiveSlot((prev) => (prev && !prev.isPreview ? null : prev));
        return;
      }

      const slotId = `${dateStr}|${matched.key}`;
      if (thursdayDismissedRef.current[slotId]) {
        setThursdayActiveSlot((prev) => (prev && prev.slotId === slotId ? null : prev));
        return;
      }

      setThursdayActiveSlot((prev) => {
        if (prev && prev.slotId === slotId) return prev;
        return { ...matched, slotId, dateStr, isPreview: false };
      });

      if (thursdayChimedSlotRef.current !== slotId) {
        thursdayChimedSlotRef.current = slotId;
        if (mascotSoundEnabledRef.current) {
          playRetroTargetJingle('DAY_LOW');
        }
      }
    };

    evaluateThursdaySchedule();
    const timer = setInterval(evaluateThursdaySchedule, 5000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') evaluateThursdaySchedule();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [thursdayBannerEnabled]);

  const openNiftySummary = useMemo(() => {
    if (!Array.isArray(positions) || positions.length === 0) {
      return { count: 0, pnl: 0 };
    }
    let count = 0;
    let pnl = 0;
    for (const p of positions) {
      if (!p || typeof p !== 'object') continue;
      const qty = Math.abs(Number(p.qty) || 0);
      if (qty <= 0) continue;
      const sym = String(p.symbol || '').toUpperCase();
      const inst = String(p.instrument || '').toUpperCase();
      const isNifty = inst === 'NIFTY' || (sym.includes('NIFTY') && !sym.includes('FINNIFTY') && !sym.includes('MIDCPNIFTY') && !sym.includes('BANKNIFTY'));
      if (isNifty) {
        count += 1;
        pnl += Number(p.pnl) || 0;
      }
    }
    return { count, pnl };
  }, [positions]);

  // Critical Delta Breach Banner: show for 2s, hide for 30s, then repeat for 2s if still in RED
  const [showCriticalBreachBanner, setShowCriticalBreachBanner] = useState(false);
  const criticalHideTimerRef = useRef(null);
  const criticalRepeatTimerRef = useRef(null);
  const criticalCooldownUntilRef = useRef(0);
  const isCriticalDelta = portfolioGreeks.tier === 'RED';

  useEffect(() => {
    const clearCriticalTimers = () => {
      if (criticalHideTimerRef.current) {
        clearTimeout(criticalHideTimerRef.current);
        criticalHideTimerRef.current = null;
      }
      if (criticalRepeatTimerRef.current) {
        clearTimeout(criticalRepeatTimerRef.current);
        criticalRepeatTimerRef.current = null;
      }
    };

    if (!isCriticalDelta) {
      clearCriticalTimers();
      setShowCriticalBreachBanner(false);
      return;
    }

    let cancelled = false;
    const triggerCriticalCycle = () => {
      if (cancelled) return;
      clearCriticalTimers();
      setShowCriticalBreachBanner(true);
      criticalCooldownUntilRef.current = Date.now() + 2000 + 30000;

      criticalHideTimerRef.current = setTimeout(() => {
        if (cancelled) return;
        setShowCriticalBreachBanner(false);
        criticalCooldownUntilRef.current = Date.now() + 30000;

        criticalRepeatTimerRef.current = setTimeout(() => {
          triggerCriticalCycle();
        }, 30000);
      }, 2000);
    };

    const remainingCooldown = criticalCooldownUntilRef.current - Date.now();
    if (remainingCooldown <= 0) {
      triggerCriticalCycle();
    } else {
      setShowCriticalBreachBanner(false);
      criticalRepeatTimerRef.current = setTimeout(() => {
        triggerCriticalCycle();
      }, remainingCooldown);
    }

    return () => {
      cancelled = true;
      clearCriticalTimers();
    };
  }, [isCriticalDelta]);

  // Delta Drift & Breach popup / sound / desktop notification / tab title alerts hidden for now

  // 1-Second Auto-Vanish Bottom-Center HUD Notification
  const [orderHud, setOrderHud] = useState(null);
  const orderHudTimeoutRef = useRef(null);

  const triggerOrderHud = (action, symbol = '', qty = 0, price = 0, theme = 'emerald', message = '') => {
    if (orderHudTimeoutRef.current) {
      clearTimeout(orderHudTimeoutRef.current);
    }
    // Instant click audio feedback
    const act = String(action || '').toUpperCase();
    playAlertChime(act.includes('BUY') ? 784 : act.includes('SELL') ? 523.25 : 659.25, 'sine', 0.12);

    setOrderHud({
      id: Date.now(),
      action: act,
      symbol: symbol ? String(symbol).replace(/^(NSE:|BSE:)/, '') : '',
      qty: Number(qty) || 0,
      price: Number(price) || 0,
      theme, // 'emerald' (BUY) | 'rose' (SELL) | 'indigo' (STRADDLE/ROLL) | 'amber' (EXIT)
      message
    });

    orderHudTimeoutRef.current = setTimeout(() => {
      setOrderHud(null);
    }, 1000); // exactly 1.0 second auto-vanish
  };

  // 1. Fetch initial status and strikes
  const fetchFeedHealth = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/diagnostics/feed-status`);
      if (res.ok) {
        const fh = await res.json();
        setFeedHealth(fh);
        if (typeof fh.last_tick_epoch === 'number' && fh.last_tick_epoch > 0) {
          setLastTickTime(new Date(fh.last_tick_epoch * 1000));
        } else if (typeof fh.seconds_since_last_update === 'number') {
          setLastTickTime(new Date(Date.now() - Math.max(0, fh.seconds_since_last_update) * 1000));
        }
      }
    } catch (e) {
      // ignore initial feed health failure
    }
  };

  const fetchStatus = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/status`);
      const data = await res.json();
      setFyersConnected(Boolean(data.fyers_connected));
      if (data.xts_connected !== undefined) {
        setXtsConnected(data.xts_connected);
      }
    } catch (e) {
      console.warn('Backend not yet reachable:', e);
    } finally {
      setFyersStatusChecked(true);
    }
  };

  const fetchStrikes = async (rangeOverride, instOverride) => {
    const range = rangeOverride !== undefined ? rangeOverride : strikeRangeRef.current;
    const inst = instOverride || activeInstrumentRef.current;
    try {
      const res = await fetch(`${API_BASE}/api/strikes/${inst}?range=${range}`);
      const data = await res.json();
      if (Array.isArray(data)) {
        // Keep wider cache intact for PositionDrawer & Strike Pickers
        if (data.length >= (strikesCacheRef.current[inst]?.length || 0)) {
          strikesCacheRef.current[inst] = data;
        }
        // Race condition guard: ignore stale responses from prior poll cycles
        if (range === strikeRangeRef.current && inst === activeInstrumentRef.current) {
          setStrikes(filterStrikesByRange(data, inst, range));
        }
      }
    } catch (e) {
      console.error('Error fetching strikes:', e);
    }
  };

  // Pre-fetch both NIFTY and SENSEX strikes simultaneously for instant tab switching
  const fetchAllStrikes = async (rangeOverride) => {
    const range = rangeOverride !== undefined ? rangeOverride : strikeRangeRef.current;
    const cacheRange = Math.max(20, range);
    const shouldExpand = range > 10 ? 'true' : 'false';
    try {
      const res = await fetch(`${API_BASE}/api/strikes-all?range=${cacheRange}&expand=${shouldExpand}`);
      if (res.ok) {
        const data = await res.json();
        if (data && data.NIFTY && data.SENSEX) {
          strikesCacheRef.current = { NIFTY: data.NIFTY, SENSEX: data.SENSEX };
          const inst = activeInstrumentRef.current;
          const fullList = data[inst] || [];
          const activeList = filterStrikesByRange(fullList, inst, range);
          if (Array.isArray(activeList) && activeList.length > 0 && range === strikeRangeRef.current) {
            setStrikes(activeList);
          }
          return;
        }
      }
    } catch (e) {
      // Fallback to individual calls
    }
    fetchStrikes(range, 'NIFTY');
    fetchStrikes(range, 'SENSEX');
  };

  const handleStrikeRangeChange = (newVal) => {
    const parsed = parseInt(newVal, 10) || 5;
    strikeRangeRef.current = parsed;
    setStrikeRange(parsed);
    const inst = activeInstrumentRef.current;
    const cached = strikesCacheRef.current[inst];
    const liveAtm = overviewsRef.current[inst]?.atm_strike || cached?.find((r) => r.is_atm)?.strike || 0;
    if (liveAtm > 0) {
      resolveAnchorAtm(inst, liveAtm, parsed, true);
    }
    if (Array.isArray(cached) && cached.length > 0) {
      const immediate = filterStrikesByRange(cached, inst, parsed);
      if (immediate.length > 0) {
        setStrikes(immediate);
      }
    }
    fetchAllStrikes(parsed);
  };

  const handleInstrumentChange = (newInst) => {
    if (newInst === activeInstrumentRef.current) return;
    activeInstrumentRef.current = newInst;
    setActiveInstrument(newInst);

    // 1. INSTANT ZERO-LATENCY SWITCH from in-memory cache (re-centered on current live ATM)
    const cached = strikesCacheRef.current[newInst];
    const liveAtm = overviewsRef.current[newInst]?.atm_strike || cached?.find((r) => r.is_atm)?.strike || 0;
    if (liveAtm > 0) {
      resolveAnchorAtm(newInst, liveAtm, strikeRangeRef.current, true);
    }
    if (cached && cached.length > 0) {
      setStrikes(filterStrikesByRange(cached, newInst, strikeRangeRef.current));
    }

    // 2. Refresh strikes in background
    fetchStrikes(strikeRangeRef.current, newInst);
  };

  const fetchOverview = async () => {
    try {
      const [nRes, sRes] = await Promise.all([
        fetch(`${API_BASE}/api/overview/NIFTY`),
        fetch(`${API_BASE}/api/overview/SENSEX`)
      ]);
      if (nRes.ok) {
        const nData = await nRes.json();
        overviewsRef.current.NIFTY = nData;
        setNiftyOverview(nData);
      }
      if (sRes.ok) {
        const sData = await sRes.json();
        overviewsRef.current.SENSEX = sData;
        setSensexOverview(sData);
      }
      return nRes.ok && sRes.ok;
    } catch (e) {
      console.error('Error fetching overview:', e);
      return false;
    }
  };

  const fetchPositions = async () => {
    try {
      const mode = isPaperModeRef.current;
      const [posRes, bookedRes] = await Promise.all([
        fetch(`${API_BASE}/api/positions?is_paper=${mode}`),
        fetch(`${API_BASE}/api/booked-positions?is_paper=${mode}`)
      ]);
      if (posRes.ok) {
        const data = await posRes.json();
        setPositions(Array.isArray(data) ? data : []);
      }
      if (bookedRes.ok) {
        const bookedData = await bookedRes.json();
        setBookedPositions(Array.isArray(bookedData) ? bookedData : []);
      }
      if (!mode) {
        try {
          const snapRes = await fetch(`${API_BASE}/api/live-positions-snapshot`);
          if (snapRes.ok) {
            const snap = await snapRes.json();
            if (snap && typeof snap === 'object') setLiveSnapshot(snap);
          }
        } catch {}
      }
    } catch (e) {
      console.error('Error fetching positions:', e);
    }
  };

  const fetchMargin = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/margin`);
      if (res.ok) {
        const data = await res.json();
        if (data && data.net_margin_available !== undefined) {
          setMarginData({
            net_margin_available: data.net_margin_available,
            margin_utilized: data.margin_utilized,
            cash_available: data.cash_available
          });
        }
      }
    } catch (e) {
      console.warn('Error fetching margin:', e);
    }
  };

  const fetchMtm = async () => {
    try {
      const [liveRes, paperRes] = await Promise.all([
        fetch(`${API_BASE}/api/mtm?is_paper=false`),
        fetch(`${API_BASE}/api/mtm?is_paper=true`)
      ]);
      if (liveRes.ok) {
        const liveData = await liveRes.json();
        setLiveMtm(liveData);
        if (liveData.net_margin_available !== undefined) {
          setMarginData({
            net_margin_available: liveData.net_margin_available,
            margin_utilized: liveData.margin_utilized,
            cash_available: liveData.cash_available
          });
        }
      }
      if (paperRes.ok) setPaperMtm(await paperRes.json());
    } catch (e) {
      console.error('Error fetching MTM:', e);
    }
  };

  const fetchGlobalTargetSL = async (paperOverride) => {
    const mode = paperOverride !== undefined ? paperOverride : isPaperModeRef.current;
    try {
      const res = await fetch(`${API_BASE}/api/get-global-mtm-target-sl?is_paper=${mode}`);
      if (res.ok) {
        const data = await res.json();
        setGlobalTargetMtm(data.target_mtm ?? null);
        setGlobalSlMtm(data.sl_mtm ?? null);
        if (data.target_pct !== undefined) setGlobalTargetPct(data.target_pct);
        if (data.sl_pct !== undefined) setGlobalSlPct(data.sl_pct);
      }
    } catch (e) {
      console.warn('Failed to fetch global target/SL:', e);
    }
  };

  const fetchGlobalAtmRule = async (paperOverride) => {
    const mode = paperOverride !== undefined ? paperOverride : isPaperModeRef.current;
    try {
      const res = await fetch(`${API_BASE}/api/get-global-atm-price-rule?is_paper=${mode}`);
      if (res.ok) {
        const data = await res.json();
        setGlobalAtmRule({
          enabled: Boolean(data.enabled),
          instrument: data.instrument || 'NIFTY',
          direction: data.direction || 'BELOW',
          trigger_price: data.trigger_price ?? null,
          pct: Number(data.pct || 100),
          scope: data.scope || 'ALL'
        });
      }
    } catch (e) {
      console.warn('Failed to fetch global ATM price rule:', e);
    }
  };

  const fetchRangeflowStatus = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/rangeflow/status`);
      if (res.ok) {
        const data = await res.json();
        setRangeflowData(data);
      }
    } catch (e) {
      console.warn('Failed to fetch rangeflow status:', e);
    }
  };

  const fetchVwapStatus = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/sensex-vwap/status`);
      if (res.ok) {
        const data = await res.json();
        setVwapData(data);
      }
    } catch (e) {
      console.warn('Failed to fetch sensex-vwap status:', e);
    }
  };

  const fetchNiftyMartingaleStatus = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/nifty-martingale/status`);
      if (res.ok) {
        const data = await res.json();
        setNiftyMartingaleData(data);
      }
    } catch (e) {
      console.warn('Failed to fetch nifty-martingale status:', e);
    }
  };

  const fetchDeltaNeutralStatus = async (instOverride = null) => {
    const targets = instOverride ? [String(instOverride).toUpperCase()] : ['NIFTY', 'SENSEX'];
    await Promise.all(
      targets.map(async (inst) => {
        try {
          const res = await fetch(`${API_BASE}/api/delta-neutral/status?instrument=${encodeURIComponent(inst)}`);
          if (res.ok) {
            const data = await res.json();
            if (inst === 'SENSEX') setDeltaNeutralSensexData(data);
            else setDeltaNeutralNiftyData(data);
          }
        } catch (e) {
          console.warn(`Failed to fetch delta-neutral (${inst}) status:`, e);
        }
      })
    );
  };

  const fetchStraddleRules = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/straddle-rules`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.rules)) setStraddleRulesLive(data.rules);
      }
    } catch (e) {
      console.warn('Failed to fetch straddle rules:', e);
    }
  };

  const fetchStrangleRules = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/strangle-rules`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.rules)) setStrangleRulesLive(data.rules);
      }
    } catch (e) {
      console.warn('Failed to fetch strangle rules:', e);
    }
  };

  // Initial mount load: keep concurrent requests <= 5 so Chrome never starves the /ws/stream handshake
  useEffect(() => {
    fetchStatus();
    fetchOverview();
    fetchAllStrikes();
    fetchPositions();
    fetchMtm();
    fetchFeedHealth();
    fetchStraddleRules();
    fetchStrangleRules();
  }, []);

  // Sync strategy Paper vs Live mode on mount and whenever user switches Paper vs Live mode
  useEffect(() => {
    handleUpdateRangeflowConfig({ is_paper: isPaperMode });
    handleUpdateVwapConfig({ is_paper: isPaperMode });
    handleUpdateMartingaleConfig({ is_paper: isPaperMode });
    if (!didMountPaperRef.current) {
      didMountPaperRef.current = true;
      return;
    }
    fetchPositions();
    fetchMtm();
    fetchGlobalTargetSL(isPaperMode);
    fetchGlobalAtmRule(isPaperMode);
  }, [isPaperMode]);

  // 2. WebSocket streaming connection with stale-socket watchdog & automatic REST fallback
  useEffect(() => {
    let ws = null;
    let reconnectTimer = null;
    let disposed = false;
    let fallbackInFlight = false;
    let pendingTickMsg = null;
    let rafId = null;

    const applyTickUpdate = (msg) => {
      const fh = msg.feed_health;
      if (fh) {
        setFeedHealth(fh);
        if (fh.fyers_connected !== undefined) {
          setFyersConnected(Boolean(fh.fyers_connected));
          setFyersStatusChecked(true);
        }
        if (fh.xts_connected !== undefined) setXtsConnected(fh.xts_connected);
      }

      const wsEpoch = typeof fh?.last_tick_epoch === 'number' ? fh.last_tick_epoch : 0;
      const restEpoch = typeof fh?.last_rest_sync_epoch === 'number' ? fh.last_rest_sync_epoch : 0;
      if (fh?.feed_mode === 'REST_SYNC' && restEpoch > wsEpoch) {
        setLastTickTime(new Date(restEpoch * 1000));
      } else if (wsEpoch > 0) {
        setLastTickTime(new Date(wsEpoch * 1000));
      } else {
        const isMarketClosed = (msg.nifty?.is_market_closed && msg.sensex?.is_market_closed) || fh?.feed_mode === 'MARKET_CLOSED';
        const updateAge = typeof fh?.seconds_since_last_update === 'number'
          ? fh.seconds_since_last_update
          : fh?.seconds_since_last_tick;
        if (!isMarketClosed && fh && typeof updateAge === 'number') {
          setLastTickTime(new Date(Date.now() - Math.max(0, updateAge) * 1000));
        }
      }

      if (msg.nifty) {
        overviewsRef.current.NIFTY = msg.nifty;
        setNiftyOverview(msg.nifty);
      }
      if (msg.sensex) {
        overviewsRef.current.SENSEX = msg.sensex;
        setSensexOverview(msg.sensex);
      }
      if (msg.margin) setMarginData(msg.margin);
      if (msg.mtm_live) setLiveMtm(msg.mtm_live);
      if (msg.mtm_paper) setPaperMtm(msg.mtm_paper);
      if (msg.mtm_snapshot) setLatestMtmSnapshot(msg.mtm_snapshot);
      if (msg.rangeflow) setRangeflowData(msg.rangeflow);
      if (msg.sensex_vwap) setVwapData(msg.sensex_vwap);
      if (msg.nifty_martingale) setNiftyMartingaleData(msg.nifty_martingale);
      if (msg.delta_neutral_nifty) setDeltaNeutralNiftyData(msg.delta_neutral_nifty);
      else if (msg.delta_neutral) setDeltaNeutralNiftyData(msg.delta_neutral);
      if (msg.delta_neutral_sensex) setDeltaNeutralSensexData(msg.delta_neutral_sensex);
      if (msg.rs555) setRs555Data(msg.rs555);
      if (msg.market_bias) {
        setMarketBiasData((prev) => {
          const incoming = msg.market_bias;
          const prevCoach = prev?.coach;
          const incCoach = incoming.coach;
          const mergedCoach = incCoach && !Array.isArray(incCoach.recent_alerts) && Array.isArray(prevCoach?.recent_alerts)
            ? { ...incCoach, recent_alerts: prevCoach.recent_alerts }
            : incCoach;
          return {
            ...incoming,
            signal_history: Array.isArray(incoming.signal_history) ? incoming.signal_history : (prev?.signal_history || []),
            coach: mergedCoach
          };
        });
      }

      const globalCfg = isPaperModeRef.current ? msg.global_mtm_paper : msg.global_mtm_live;
      if (globalCfg) {
        setGlobalTargetMtm(globalCfg.target_mtm ?? null);
        setGlobalSlMtm(globalCfg.sl_mtm ?? null);
        if (globalCfg.target_pct !== undefined) setGlobalTargetPct(globalCfg.target_pct);
        if (globalCfg.sl_pct !== undefined) setGlobalSlPct(globalCfg.sl_pct);
      } else {
        if (msg.global_target_mtm !== undefined) setGlobalTargetMtm(msg.global_target_mtm);
        if (msg.global_sl_mtm !== undefined) setGlobalSlMtm(msg.global_sl_mtm);
        if (msg.global_target_pct !== undefined) setGlobalTargetPct(msg.global_target_pct);
        if (msg.global_sl_pct !== undefined) setGlobalSlPct(msg.global_sl_pct);
      }

      const globalAtmCfg = isPaperModeRef.current ? msg.global_atm_price_paper : msg.global_atm_price_live;
      if (globalAtmCfg && typeof globalAtmCfg === 'object') {
        const nextEnabled = Boolean(globalAtmCfg.enabled);
        const nextInst = globalAtmCfg.instrument || 'NIFTY';
        const nextDir = globalAtmCfg.direction || 'BELOW';
        const nextPrice = globalAtmCfg.trigger_price ?? null;
        const nextPct = Number(globalAtmCfg.pct || 100);
        const nextScope = globalAtmCfg.scope || 'ALL';
        setGlobalAtmRule((prev) => (
          prev.enabled === nextEnabled &&
          prev.instrument === nextInst &&
          prev.direction === nextDir &&
          prev.trigger_price === nextPrice &&
          prev.pct === nextPct &&
          prev.scope === nextScope
            ? prev
            : { enabled: nextEnabled, instrument: nextInst, direction: nextDir, trigger_price: nextPrice, pct: nextPct, scope: nextScope }
        ));
      }

      if (isPaperModeRef.current) {
        if (msg.positions_paper) setPositions((prev) => (prev.length === 0 && msg.positions_paper.length === 0 ? prev : msg.positions_paper));
        if (msg.booked_positions_paper) setBookedPositions((prev) => (prev.length === 0 && msg.booked_positions_paper.length === 0 ? prev : msg.booked_positions_paper));
      } else {
        if (msg.positions_live) setPositions((prev) => (prev.length === 0 && msg.positions_live.length === 0 ? prev : msg.positions_live));
        if (msg.booked_positions_live) setBookedPositions((prev) => (prev.length === 0 && msg.booked_positions_live.length === 0 ? prev : msg.booked_positions_live));
      }
      if (msg.live_positions_snapshot && typeof msg.live_positions_snapshot === 'object') {
        setLiveSnapshot(msg.live_positions_snapshot);
      }
      if (Array.isArray(msg.straddle_rules_live)) {
        setStraddleRulesLive((prev) => (prev.length === 0 && msg.straddle_rules_live.length === 0 ? prev : msg.straddle_rules_live));
      }
      if (Array.isArray(msg.strangle_rules_live)) {
        setStrangleRulesLive((prev) => (prev.length === 0 && msg.strangle_rules_live.length === 0 ? prev : msg.strangle_rules_live));
      }

      if (Array.isArray(msg.order_events) && msg.order_events.length > 0) {
        if (lastOrderEventIdRef.current === null) {
          const nowSec = Date.now() / 1000;
          let initId = 0;
          for (const ev of msg.order_events) {
            if (typeof ev?.id === 'number' && typeof ev?.ts === 'number' && (nowSec - ev.ts) > 3.0) {
              initId = Math.max(initId, ev.id);
            }
          }
          lastOrderEventIdRef.current = initId;
        }
        let sawMatch = false;
        for (const ev of msg.order_events) {
          if (typeof ev?.id !== 'number' || ev.id <= lastOrderEventIdRef.current) continue;
          lastOrderEventIdRef.current = ev.id;
          if (Boolean(ev.is_paper) !== Boolean(isPaperModeRef.current)) continue;
          sawMatch = true;
          const evKind = String(ev.kind || '').toUpperCase();
          const isTarget = evKind.includes('TARGET');
          const isBook = evKind.includes('BOOK');
          if (!ev.is_paper && !isPaperModeRef.current && ev.success && MASCOT_TARGET_KINDS.has(evKind)) {
            enqueueMascotTargetEvent(ev);
          }
          const hudSub = isTarget
            ? 'Target Confirmed'
            : isBook
              ? (evKind.includes('STRANGLE') ? 'Strangle Booked' : 'Straddle Booked')
              : 'SL Confirmed';
          const hudTheme = ev.success ? (isTarget || isBook ? 'emerald' : 'amber') : 'rose';
          triggerOrderHud(
            ev.action || (isTarget ? 'TARGET EXIT' : isBook ? 'STRADDLE BOOK' : 'SL EXIT'),
            ev.symbol || '',
            ev.qty || 0,
            ev.price || 0,
            hudTheme,
            hudSub
          );
          showToast(
            ev.title || (ev.success ? 'Order Confirmed' : 'Order Failed'),
            ev.message || '',
            ev.success ? 'success' : 'error',
            ev.success ? 5500 : 6500
          );
        }
        if (sawMatch) {
          fetchPositions();
          fetchMtm();
        }
      }

      if (msg.nifty_strikes && msg.sensex_strikes) {
        // Merge incoming ATM +- 10+ live ticks into existing wide strike cache (ATM +- 20)
        const mergeWide = (prevWide, incoming) => {
          if (!Array.isArray(prevWide) || prevWide.length <= incoming.length) return incoming;
          const byStrike = new Map();
          prevWide.forEach((r) => byStrike.set(r.strike, r));
          incoming.forEach((r) => byStrike.set(r.strike, r));
          return Array.from(byStrike.values()).sort((a, b) => a.strike - b.strike);
        };
        strikesCacheRef.current = {
          NIFTY: mergeWide(strikesCacheRef.current?.NIFTY, msg.nifty_strikes),
          SENSEX: mergeWide(strikesCacheRef.current?.SENSEX, msg.sensex_strikes)
        };

        const currentRange = strikeRangeRef.current;
        const activeInst = activeInstrumentRef.current;
        const activePool = strikesCacheRef.current[activeInst] || (activeInst === 'NIFTY' ? msg.nifty_strikes : msg.sensex_strikes);
        const activeList = activeInst === 'NIFTY'
          ? filterStrikesByRange(activePool, 'NIFTY', currentRange, msg.nifty)
          : filterStrikesByRange(activePool, 'SENSEX', currentRange, msg.sensex);
        if (activeList && activeList.length > 0) {
          setStrikes(activeList);
        }
      }
    };

    const runRestFallback = async () => {
      if (fallbackInFlight || disposed) return;
      fallbackInFlight = true;
      try {
        await Promise.all([
          fetchOverview(),
          fetchAllStrikes(),
          fetchPositions(),
          fetchMtm(),
          fetchFeedHealth()
        ]);
      } finally {
        fallbackInFlight = false;
      }
    };

    const connectWs = () => {
      if (disposed) return;
      const existing = wsRef.current;
      if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
        return;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      ws = new WebSocket(WS_URL);
      wsRef.current = ws;

      ws.onopen = () => {
        lastWsMsgAtRef.current = Date.now();
      };

      ws.onmessage = (event) => {
        lastWsMsgAtRef.current = Date.now();
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'TICK_UPDATE') {
            pendingTickMsg = msg;
            if (rafId === null) {
              rafId = window.requestAnimationFrame(() => {
                rafId = null;
                if (!disposed && pendingTickMsg) {
                  const latest = pendingTickMsg;
                  pendingTickMsg = null;
                  applyTickUpdate(latest);
                }
              });
            }
          }
        } catch (err) {
          console.error('WS parse error:', err);
        }
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (disposed) return;
        reconnectTimer = setTimeout(connectWs, 500);
      };
    };

    connectWs();

    // Watchdog every 2s: detects silent/stalled WS without flooding REST during startup
    const watchdogInterval = setInterval(() => {
      const silenceMs = Date.now() - lastWsMsgAtRef.current;
      const curWs = wsRef.current;
      const isOpen = curWs && curWs.readyState === WebSocket.OPEN;

      if ((!isOpen && silenceMs > 4000) || (isOpen && silenceMs > 5000)) {
        runRestFallback();
      }
      if (isOpen && silenceMs > 8000) {
        try {
          curWs.close();
        } catch {
          // ignore
        }
      }
    }, 2000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastWsMsgAtRef.current > 3500) {
        runRestFallback();
        const curWs = wsRef.current;
        if (!curWs || curWs.readyState === WebSocket.CLOSED) {
          connectWs();
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposed = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      clearInterval(watchdogInterval);
      document.removeEventListener('visibilitychange', handleVisibility);
      if (ws) ws.close();
      if (reconnectTimer) clearTimeout(reconnectTimer);
    };
  }, []);

  const resolveOrderInstrument = (symbol, strike, fallbackInst) => {
    const upperSym = String(symbol || '').toUpperCase();
    if (upperSym.includes('SENSEX') || upperSym.includes('BSE:')) return 'SENSEX';
    if (upperSym.includes('NIFTY') || upperSym.includes('NSE:')) return 'NIFTY';
    const numStrike = Number(strike);
    if (numStrike > 50000) return 'SENSEX';
    if (numStrike > 0 && numStrike < 50000) return 'NIFTY';
    const fb = String(fallbackInst || activeInstrumentRef.current || 'NIFTY').toUpperCase();
    return fb === 'SENSEX' ? 'SENSEX' : 'NIFTY';
  };

  // 3. Single Leg Order Execution
  const handleSingleOrder = async (symbol, action, ltp, strike, optType, lotsOverride = null, instrumentOverride = null) => {
    try {
      const inst = instrumentOverride
        ? (String(instrumentOverride).toUpperCase().includes('SENSEX') ? 'SENSEX' : 'NIFTY')
        : resolveOrderInstrument(symbol, strike, activeInstrumentRef.current);
      const isSensex = inst === 'SENSEX';
      const lotSize = isSensex ? 20 : 65;
      const orderLots = (typeof lotsOverride === 'number' && lotsOverride > 0) ? lotsOverride : universalLots;
      const totalQty = orderLots * lotSize;

      // 0ms Instant Bottom-Center HUD Notification & Audio
      triggerOrderHud(
        action,
        symbol || `${inst} ${strike} ${optType || ''}`,
        totalQty,
        ltp,
        action.toUpperCase() === 'BUY' ? 'emerald' : 'rose',
        `${orderLots}L × ${lotSize}`
      );

      const payload = {
        symbol,
        action,
        qty: totalQty,
        lots: orderLots,
        current_ltp: ltp,
        instrument: inst,
        is_paper: isPaperMode,
        product_type: 'INTRADAY',
        use_hedge: useHedge,
        hedge_distance: hedgeDistance,
        strike: strike,
        opt_type: optType || (symbol && symbol.toUpperCase().includes('CE') ? 'CE' : 'PE')
      };

      const res = await fetch(`${API_BASE}/api/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (data.success) {
        const slicesCount = data.slices ? data.slices.length : 1;
        const mpoPrice = data.slices ? data.slices[0]?.mpo_price : ltp;
        const modeTag = isPaperMode ? '📝 [PAPER] ' : '⚡ [LIVE] ';
        const hedgeNotice = (data.hedge_order && data.hedge_order.success)
          ? ` + Bought Hedge (${data.hedge_order.symbol || 'OTM'})`
          : '';
        showToast(
          `${modeTag}${action} ${symbol}${hedgeNotice ? ' (Hedged)' : ''}`,
          `Executed ${orderLots} Lot(s) (${totalQty} Qty • ${lotSize}/L)${hedgeNotice} ${isPaperMode ? '(System Saved)' : 'via XTS'}. MPO Limit: ₹${mpoPrice?.toFixed(2)} | Slices: ${slicesCount}`,
          'success'
        );
        fetchPositions();
      } else {
        const errDetail = data.message || (Array.isArray(data.detail) ? data.detail.map(d => d.msg).join(', ') : data.detail) || 'Broker rejected order';
        showToast('Order Failed', errDetail, 'error');
        fetchPositions();
      }
    } catch (e) {
      showToast('Order Failed', e.message, 'error');
    }
  };

  // 4. 1-Click Straddle Order Execution
  const handleStraddleOrder = async (row, action) => {
    try {
      const inst = resolveOrderInstrument(row?.ce_symbol || row?.pe_symbol, row?.strike, activeInstrumentRef.current);
      const isSensex = inst === 'SENSEX';
      const lotSize = isSensex ? 20 : 65;
      const totalQty = universalLots * lotSize;
      const combinedLtp = (Number(row?.ce_ltp) || 0) + (Number(row?.pe_ltp) || 0);

      // 0ms Instant Bottom-Center HUD Notification & Audio
      triggerOrderHud(
        `STRADDLE ${action}`,
        `${inst} ${row.strike} CE+PE`,
        totalQty,
        combinedLtp,
        action.toUpperCase() === 'BUY' ? 'emerald' : 'rose',
        `${universalLots}L × ${lotSize}`
      );

      const payload = {
        instrument: inst,
        strike: row.strike,
        ce_symbol: row.ce_symbol,
        pe_symbol: row.pe_symbol,
        ce_ltp: row.ce_ltp,
        pe_ltp: row.pe_ltp,
        action,
        lots: universalLots,
        qty: totalQty,
        use_hedge: useHedge,
        hedge_distance: hedgeDistance,
        is_paper: isPaperMode
      };

      const res = await fetch(`${API_BASE}/api/straddle-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (data.success) {
        const hedgeMsg = data.hedge_orders?.length > 0 ? ` + ${data.hedge_orders.length} Hedge Leg(s)` : '';
        const modeTag = isPaperMode ? '📝 [PAPER] ' : '⚡ [LIVE] ';
        showToast(
          `${modeTag}1-Click Straddle ${action} @ ${row.strike}`,
          `Simultaneously executed CE & PE legs (${universalLots} Lots / ${totalQty} Qty)${hedgeMsg} ${isPaperMode ? '(System Saved)' : 'via XTS'}.`,
          'success'
        );
        fetchPositions();
      } else {
        const errDetail = data.message || (Array.isArray(data.detail) ? data.detail.map(d => d.msg).join(', ') : data.detail) || 'Straddle order failed at broker';
        showToast('Straddle Order Failed', errDetail, 'error', 6500);
        fetchPositions();
      }
    } catch (e) {
      showToast('Straddle Order Failed', e.message, 'error');
    }
  };

  // 4b. Combined Live Straddle Target / SL Rules & Instant Partial Book (with optional Hedge Unwind)
  const handleAddStraddleRule = async (payload) => {
    try {
      const res = await fetch(`${API_BASE}/api/straddle-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, is_paper: isPaperModeRef.current })
      });
      const data = await res.json();
      if (data.success) {
        if (Array.isArray(data.rules)) setStraddleRulesLive(data.rules);
        const r = data.rule;
        showToast(
          `${r.rule_type === 'TARGET' ? '🎯' : '🛑'} Straddle ${r.rule_type} Set`,
          `${r.instrument} ${r.strike}: Book ${r.lots}L when Straddle ${r.rule_type === 'TARGET' ? '≤' : '≥'} ₹${Number(r.trigger_price).toFixed(2)}${r.book_hedges ? ' (+ Hedges)' : ''}.`,
          'success'
        );
        return true;
      }
      showToast('Straddle Rule Rejected', data.message || 'Could not save rule', 'error');
      return false;
    } catch (e) {
      showToast('Straddle Rule Error', e.message, 'error');
      return false;
    }
  };

  const handleDeleteStraddleRule = async (ruleId) => {
    try {
      const res = await fetch(`${API_BASE}/api/straddle-rules/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rule_id: ruleId })
      });
      const data = await res.json();
      if (data.success && Array.isArray(data.rules)) {
        setStraddleRulesLive(data.rules);
        showToast('Straddle Rule Removed', 'Combined Straddle Target/SL rule deleted.', 'info', 2500);
      }
    } catch (e) {
      showToast('Delete Failed', e.message, 'error');
    }
  };

  const handleBookStraddleNow = async (payload) => {
    try {
      const inst = payload.instrument || activeInstrumentRef.current;
      const lotSize = inst === 'SENSEX' ? 20 : 65;
      const combinedLtp = (Number(payload.ce_ltp) || 0) + (Number(payload.pe_ltp) || 0);
      triggerOrderHud(
        'STRADDLE BOOK',
        `${inst} ${payload.strike} CE+PE`,
        (Number(payload.lots) || 1) * lotSize,
        combinedLtp,
        'emerald',
        `Booking ${payload.lots}L${payload.book_hedges ? ' + Hedges' : ''}`
      );
      const res = await fetch(`${API_BASE}/api/straddle-book-now`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, is_paper: isPaperModeRef.current })
      });
      const data = await res.json();
      if (data.success) {
        showToast('⚡ [LIVE] Straddle Booked', data.message, 'success');
        await Promise.all([fetchPositions(), fetchMtm()]);
        return true;
      }
      showToast('Straddle Book Failed', data.message || 'Booking failed at broker', 'error', 6000);
      fetchPositions();
      return false;
    } catch (e) {
      showToast('Straddle Book Error', e.message, 'error');
      return false;
    }
  };

  // 4c. 1-Click Strangle Order Execution & Combined Rules / Book
  const handleStrangleOrder = async (pair, action) => {
    try {
      const inst = resolveOrderInstrument(
        pair?.ceRow?.ce_symbol || pair?.peRow?.pe_symbol,
        pair?.ceStrike || pair?.peStrike,
        activeInstrumentRef.current
      );
      const isSensex = inst === 'SENSEX';
      const lotSize = isSensex ? 20 : 65;
      const totalQty = universalLots * lotSize;
      const combinedLtp = (Number(pair?.ceRow?.ce_ltp) || 0) + (Number(pair?.peRow?.pe_ltp) || 0);

      triggerOrderHud(
        `STRANGLE ${action}`,
        `${inst} ${pair.peStrike}P+${pair.ceStrike}C`,
        totalQty,
        combinedLtp,
        action.toUpperCase() === 'BUY' ? 'emerald' : 'rose',
        `${universalLots}L × ${lotSize}`
      );

      const payload = {
        instrument: inst,
        pe_strike: pair.peStrike,
        ce_strike: pair.ceStrike,
        pe_symbol: pair.peRow.pe_symbol,
        ce_symbol: pair.ceRow.ce_symbol,
        pe_ltp: pair.peRow.pe_ltp,
        ce_ltp: pair.ceRow.ce_ltp,
        action,
        lots: universalLots,
        qty: totalQty,
        use_hedge: useHedge,
        hedge_distance: hedgeDistance,
        is_paper: isPaperMode
      };

      const res = await fetch(`${API_BASE}/api/strangle-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();

      if (data.success) {
        const hedgeMsg = data.hedge_orders?.length > 0 ? ` + ${data.hedge_orders.length} Hedge Leg(s)` : '';
        const modeTag = isPaperMode ? '📝 [PAPER] ' : '⚡ [LIVE] ';
        showToast(
          `${modeTag}1-Click Strangle ${action} (${pair.peStrike}P + ${pair.ceStrike}C)`,
          `Simultaneously executed PE & CE legs (${universalLots} Lots / ${totalQty} Qty)${hedgeMsg} ${isPaperMode ? '(System Saved)' : 'via XTS'}.`,
          'success'
        );
        fetchPositions();
      } else {
        const errDetail = data.message || (Array.isArray(data.detail) ? data.detail.map(d => d.msg).join(', ') : data.detail) || 'Strangle order failed at broker';
        showToast('Strangle Order Failed', errDetail, 'error', 6500);
        fetchPositions();
      }
    } catch (e) {
      showToast('Strangle Order Failed', e.message, 'error');
    }
  };

  const handleAddStrangleRule = async (payload) => {
    try {
      const res = await fetch(`${API_BASE}/api/strangle-rules`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, is_paper: isPaperModeRef.current })
      });
      const data = await res.json();
      if (data.success) {
        if (Array.isArray(data.rules)) setStrangleRulesLive(data.rules);
        const r = data.rule;
        showToast(
          `${r.rule_type === 'TARGET' ? '🎯' : '🛑'} Strangle ${r.rule_type} Set`,
          `${r.instrument} ${r.pe_strike}P+${r.ce_strike}C: Book ${r.lots}L when Strangle ${r.rule_type === 'TARGET' ? '≤' : '≥'} ₹${Number(r.trigger_price).toFixed(2)}${r.book_hedges ? ' (+ Hedges)' : ''}.`,
          'success'
        );
        return true;
      }
      showToast('Strangle Rule Rejected', data.message || 'Could not save rule', 'error');
      return false;
    } catch (e) {
      showToast('Strangle Rule Error', e.message, 'error');
      return false;
    }
  };

  const handleDeleteStrangleRule = async (ruleId) => {
    try {
      const res = await fetch(`${API_BASE}/api/strangle-rules/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rule_id: ruleId })
      });
      const data = await res.json();
      if (data.success && Array.isArray(data.rules)) {
        setStrangleRulesLive(data.rules);
        showToast('Strangle Rule Removed', 'Combined Strangle Target/SL rule deleted.', 'info', 2500);
      }
    } catch (e) {
      showToast('Delete Failed', e.message, 'error');
    }
  };

  const handleBookStrangleNow = async (payload) => {
    try {
      const inst = payload.instrument || activeInstrumentRef.current;
      const lotSize = inst === 'SENSEX' ? 20 : 65;
      const combinedLtp = (Number(payload.ce_ltp) || 0) + (Number(payload.pe_ltp) || 0);
      triggerOrderHud(
        'STRANGLE BOOK',
        `${inst} ${payload.pe_strike}P+${payload.ce_strike}C`,
        (Number(payload.lots) || 1) * lotSize,
        combinedLtp,
        'emerald',
        `Booking ${payload.lots}L${payload.book_hedges ? ' + Hedges' : ''}`
      );
      const res = await fetch(`${API_BASE}/api/strangle-book-now`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, is_paper: isPaperModeRef.current })
      });
      const data = await res.json();
      if (data.success) {
        showToast('⚡ [LIVE] Strangle Booked', data.message, 'success');
        await Promise.all([fetchPositions(), fetchMtm()]);
        return true;
      }
      showToast('Strangle Book Failed', data.message || 'Booking failed at broker', 'error', 6000);
      fetchPositions();
      return false;
    } catch (e) {
      showToast('Strangle Book Error', e.message, 'error');
      return false;
    }
  };

  // 5. Exit Single Position (Supports partial lots: 25%, 50%, 100% or custom)
  const handleExitPosition = async (pos, exitLots) => {
    try {
      const inst = resolveOrderInstrument(pos.symbol, pos.strike, pos.instrument);
      const isSensex = inst === 'SENSEX';
      const lotSize = isSensex ? 20 : 65;
      const posLots = Math.abs(pos.lots) || Math.max(1, Math.round(Math.abs(pos.qty || 0) / lotSize));
      const lotsToExit = exitLots ? Math.min(posLots, Math.max(1, parseInt(exitLots, 10) || 1)) : posLots;
      const qtyToExit = lotsToExit * lotSize;
      const opposingAction = pos.action === 'BUY' ? 'SELL' : 'BUY';
      const safeLtp = Number(pos.ltp) || 0.5;

      // 0ms Instant Bottom-Center HUD Notification & Audio
      triggerOrderHud(
        `EXIT ${opposingAction}`,
        pos.symbol,
        qtyToExit,
        safeLtp,
        opposingAction === 'BUY' ? 'emerald' : 'rose',
        `Exiting ${lotsToExit} Lot(s)`
      );

      const payload = {
        symbol: pos.symbol,
        action: opposingAction,
        qty: qtyToExit,
        lots: lotsToExit,
        current_ltp: safeLtp,
        instrument: inst,
        strike: pos.strike || undefined,
        opt_type: pos.option_type === 'CE' || pos.option_type === 'PE' ? pos.option_type : undefined,
        product_type: pos.product_type || undefined,
        is_paper: isPaperModeRef.current,
        tag: 'EXIT_POSITION'
      };
      console.log('[handleExitPosition] Dispatching exit payload:', payload);
      const res = await fetch(`${API_BASE}/api/order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (res.ok && data.success) {
        const modeTag = isPaperModeRef.current ? '📝 [PAPER] ' : '⚡ [LIVE] ';
        showToast('Position Squared Off', `${modeTag}Exited ${lotsToExit} Lot(s) (${qtyToExit} Qty) of ${pos.symbol} @ ₹${safeLtp.toFixed(2)} ${isPaperModeRef.current ? '(System Saved)' : 'via XTS'}`);
        await Promise.all([fetchPositions(), fetchMtm()]);
      } else {
        const errDetail = data.message || (Array.isArray(data.detail) ? data.detail.map(d => d.msg).join(', ') : data.detail) || 'Error exiting position';
        showToast('Exit Failed', errDetail, 'error');
        fetchPositions();
      }
    } catch (e) {
      console.error('[handleExitPosition] Error:', e);
      showToast('Exit Failed', e.message, 'error');
    }
  };

  // 6. Panic Square Off All (Manual with confirmation)
  const handleSquareOffAll = async () => {
    const paperMode = isPaperModeRef.current;
    if (!window.confirm(`Are you sure you want to PANIC SQUARE-OFF ALL ${paperMode ? 'PAPER' : 'LIVE'} positions immediately?`)) {
      return;
    }
    triggerOrderHud('PANIC SQUARE OFF', 'ALL POSITIONS', 0, 0, 'rose', 'Panic Exit All Orders');
    try {
      const res = await fetch(`${API_BASE}/api/square-off-all?is_paper=${paperMode}`, { method: 'POST' });
      const data = await res.json();
      const modeTag = paperMode ? '📝 [PAPER] ' : '⚡ [LIVE] ';
      if (res.ok && data.success !== false) {
        showToast(`${modeTag}PANIC SQUARE OFF EXECUTED`, data.message, 'warning');
      } else {
        showToast(`${modeTag}SQUARE OFF FAILED`, data.message || 'Broker rejected square-off order', 'error', 6500);
      }
      await Promise.all([fetchPositions(), fetchMtm()]);
    } catch (e) {
      showToast('Square Off Failed', e.message, 'error');
    }
  };

  // 6-instant. Instant 1-Click Partial / Full Portfolio Book (25%, 50%, 100%) beside TOTAL NET MTM — zero confirmation
  const handleBookPct = async (pct = 100) => {
    const paperMode = isPaperModeRef.current;
    const bookPct = Math.max(1, Math.min(100, parseInt(pct, 10) || 100));
    triggerOrderHud(
      `BOOK ${bookPct}%`,
      'ALL POSITIONS',
      0,
      0,
      bookPct === 100 ? 'rose' : 'amber',
      `Instant ${bookPct}% Exit`
    );
    try {
      const res = await fetch(`${API_BASE}/api/square-off-all?is_paper=${paperMode}&pct=${bookPct}`, { method: 'POST' });
      const data = await res.json();
      const modeTag = paperMode ? '📝 [PAPER] ' : '⚡ [LIVE] ';
      if (res.ok && data.success) {
        showToast(`${modeTag}${bookPct}% POSITION BOOKED`, data.message, 'success');
      } else {
        showToast(`${modeTag}BOOK ${bookPct}% FAILED`, data.message || 'Could not book positions at broker', 'error', 6500);
      }
      await Promise.all([fetchPositions(), fetchMtm()]);
      return data;
    } catch (e) {
      showToast(`Book ${bookPct}% Error`, e.message, 'error');
      return { success: false, message: e.message };
    }
  };

  // 6-selected. Book only checked positions in Net Position Table (25%, 50%, custom %, or per-row lots)
  const handleBookSelectedPositions = async ({ items = [], pct = null } = {}) => {
    if (!Array.isArray(items) || items.length === 0) return { success: false, message: 'No positions selected.' };
    const paperMode = isPaperModeRef.current;
    const pctNum = pct !== null && pct !== undefined ? Math.max(1, Math.min(100, parseInt(pct, 10) || 100)) : null;
    const label = pctNum !== null ? `${pctNum}%` : 'ROW LOTS';
    triggerOrderHud(
      `BOOK ${label}`,
      `${items.length} SELECTED`,
      0,
      0,
      pctNum === 100 ? 'rose' : 'amber',
      `Booking ${items.length} Selected Position(s)`
    );
    try {
      const res = await fetch(`${API_BASE}/api/square-off-selected`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items,
          pct: pctNum,
          is_paper: paperMode
        })
      });
      const data = await res.json();
      const modeTag = paperMode ? '📝 [PAPER] ' : '⚡ [LIVE] ';
      if (res.ok && data.success) {
        showToast(`${modeTag}SELECTED BOOKED (${label})`, data.message, 'success');
      } else {
        showToast(`${modeTag}SELECTED BOOK FAILED`, data.message || 'Could not book selected positions', 'error', 6500);
      }
      await Promise.all([fetchPositions(), fetchMtm()]);
      return data;
    } catch (e) {
      showToast('Selected Book Error', e.message, 'error');
      return { success: false, message: e.message };
    }
  };

  // 6a. Strategy-Specific Square Off (Closes only that strategy's open legs)
  const handleSquareOffStrategy = async (stratName) => {
    if (!window.confirm(`Are you sure you want to square off all ${stratName} positions in ${isPaperMode ? 'PAPER' : 'LIVE'} mode?`)) {
      return;
    }
    triggerOrderHud('SQUARE OFF', `${stratName} POSITIONS`, 0, 0, 'amber', 'Strategy Exit Triggered');
    try {
      const res = await fetch(`${API_BASE}/api/square-off-strategy?strategy=${stratName}&is_paper=${isPaperMode}`, { method: 'POST' });
      const data = await res.json();
      const modeTag = isPaperMode ? '📝 [PAPER] ' : '⚡ [LIVE] ';
      if (data.success) {
        showToast(`${modeTag}${stratName} Squared Off`, data.message, 'success');
        fetchPositions();
        fetchMtm();
      } else {
        showToast('Square Off Failed', data.message || 'Error squaring off', 'error');
      }
    } catch (e) {
      showToast('Square Off Error', e.message, 'error');
    }
  };

  const [closingSyncBusy, setClosingSyncBusy] = useState(false);
  const [lastClosingSync, setLastClosingSync] = useState(null);

  useEffect(() => {
    fetch(`${API_BASE}/api/closing-sync-status`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.last_sync?.synced_at) {
          setLastClosingSync(data.last_sync);
        }
      })
      .catch(() => {});
  }, []);

  const handleSyncClosingPrices = async () => {
    if (closingSyncBusy) return;
    setClosingSyncBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/sync-closing-prices`, { method: 'POST' });
      const rawText = await res.text();
      let data = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        data = null;
      }
      if (res.ok && data?.success) {
        setLastClosingSync(data);
        const liveVal = Number(data.live_total_pnl ?? 0);
        showToast(
          'Closing Prices Synced',
          `FYERS: ${data.fyers_ok ? 'OK' : 'Skipped'} · XTS: ${data.xts_ok ? 'OK' : 'Skipped'} · Live MTM: ${liveVal >= 0 ? '+' : ''}₹${liveVal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          'success',
          5000
        );
        fetchPositions();
        fetchMtm();
      } else {
        showToast('Closing Sync Failed', data?.message || data?.detail || rawText?.slice(0, 140) || `HTTP ${res.status}`, 'error');
      }
    } catch (e) {
      showToast('Closing Sync Error', e.message || 'Network error', 'error');
    } finally {
      setClosingSyncBusy(false);
    }
  };

  // 6b. Auto Square Off All (Zero confirmation - triggered automatically on Target / SL hit)
  const executeAutoSquareOffAll = async (reason, pct = 100) => {
    if (isAutoBookingRef.current) return;
    isAutoBookingRef.current = true;
    try {
      setGlobalTargetMtm(null);
      setGlobalSlMtm(null);
      showToast('🎯 AUTO-BOOKING TRIGGERED', `${reason}. Squaring off ${pct}% of portfolio immediately!`, 'warning');
      const res = await fetch(`${API_BASE}/api/square-off-all?is_paper=${isPaperMode}&pct=${pct}`, { method: 'POST' });
      const data = await res.json();
      const modeTag = isPaperMode ? '📝 [PAPER] ' : '⚡ [LIVE] ';
      showToast(`${modeTag}PORTFOLIO BOOKED`, data.message || `Squared off ${pct}% of positions successfully`, 'success');
      fetchPositions();
      fetchMtm();
    } catch (e) {
      showToast('Auto Square-Off Error', e.message, 'error');
    } finally {
      setTimeout(() => {
        isAutoBookingRef.current = false;
      }, 5000);
    }
  };

  // Configure Global Total MTM Target & Stop-Loss
  const handleSetGlobalTargetSL = async (target, sl, targetPct = 100, slPct = 100) => {
    setGlobalTargetMtm(target);
    setGlobalSlMtm(sl);
    setGlobalTargetPct(targetPct);
    setGlobalSlPct(slPct);
    try {
      const res = await fetch(`${API_BASE}/api/set-global-mtm-target-sl`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target_mtm: target,
          sl_mtm: sl,
          target_pct: targetPct,
          sl_pct: slPct,
          is_paper: isPaperMode
        })
      });
      const data = await res.json();
      if (data.success) {
        const parts = [];
        if (target !== null && target !== undefined) parts.push(`Target: +₹${target.toLocaleString('en-IN')} (${targetPct}%)`);
        if (sl !== null && sl !== undefined) {
          const slSign = sl > 0 ? '+₹' : '-₹';
          parts.push(`SL: ${slSign}${Math.abs(sl).toLocaleString('en-IN')} (${slPct}%)`);
        }
        showToast(
          'Total MTM Levels Set',
          parts.length > 0 ? parts.join(' | ') : 'Target and Stop Loss cleared',
          'success'
        );
      }
    } catch (e) {
      showToast('Failed to Set Target/SL', e.message, 'error');
    }
  };

  // Configure Global Lowest-ATM Straddle Price Auto-Book Rule (one-shot, Live vs Paper isolated)
  const handleSetGlobalAtmRule = async (rule) => {
    const nextRule = {
      enabled: Boolean(rule?.enabled),
      instrument: rule?.instrument === 'SENSEX' ? 'SENSEX' : 'NIFTY',
      direction: rule?.direction === 'ABOVE' ? 'ABOVE' : 'BELOW',
      trigger_price: rule?.enabled && rule?.trigger_price != null ? Number(rule.trigger_price) : null,
      pct: Math.max(1, Math.min(100, parseInt(rule?.pct || 100, 10) || 100)),
      scope: rule?.scope === 'INDEX' ? 'INDEX' : 'ALL'
    };
    setGlobalAtmRule(nextRule);
    try {
      const res = await fetch(`${API_BASE}/api/set-global-atm-price-rule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...nextRule,
          is_paper: isPaperMode
        })
      });
      const data = await res.json();
      if (data.success) {
        if (data.enabled) {
          const op = data.direction === 'ABOVE' ? '≥' : '≤';
          const scopeTxt = data.scope === 'INDEX' ? `${data.instrument} only` : 'All Positions';
          showToast(
            'ATM Price Auto-Book Set',
            `${data.instrument} ATM ${op} ₹${Number(data.trigger_price).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} → Book ${data.pct}% (${scopeTxt})`,
            'success'
          );
        } else {
          showToast('ATM Price Rule Cleared', 'Auto-book trigger has been removed.', 'info');
        }
      }
    } catch (e) {
      showToast('Failed to Set ATM Rule', e.message, 'error');
    }
  };

  // 7. Save Credentials & Connect FYERS
  const handleSaveCredentials = async (creds) => {
    const res = await fetch(`${API_BASE}/api/save-credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(creds)
    });
    return await res.json();
  };

  // 8. Roll / Shift Position (Move Closer / Move Away)
  const handleRollPosition = async (rollData) => {
    try {
      const inst = resolveOrderInstrument(rollData.symbol, null, rollData.instrument);
      const lots = Math.max(1, parseInt(rollData.lots, 10) || 1);
      const lotSize = inst === 'SENSEX' ? 20 : 65;
      const qty = lots * lotSize;
      const safeCurrentLtp = Number(rollData.current_ltp) || 0.5;
      const safeTargetLtp = Number(rollData.target_ltp) || 0.5;

      // 0ms Instant Bottom-Center HUD Notification & Audio
      triggerOrderHud(
        'ROLL POSITION',
        `${rollData.symbol} ➜ ${rollData.target_symbol}`,
        qty,
        safeTargetLtp,
        'indigo',
        `Shift ${lots} Lot(s)`
      );

      const payload = {
        symbol: rollData.symbol,
        target_symbol: rollData.target_symbol,
        action: rollData.action,
        lots: lots,
        qty: qty,
        current_ltp: safeCurrentLtp,
        target_ltp: safeTargetLtp,
        instrument: inst,
        is_paper: isPaperMode
      };
      console.log('[handleRollPosition] Dispatching sequential verified roll payload:', payload);

      const res = await fetch(`${API_BASE}/api/roll-position`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      await fetchPositions();
      if (data.success) {
        showToast(
          'Position Rolled / Shifted',
          `Shifted ${lots} Lots from ${rollData.symbol} to ${rollData.target_symbol}`,
          'success'
        );
      } else {
        const errDetail = data.message || (Array.isArray(data.detail) ? data.detail.map(d => d.msg).join(', ') : data.detail) || 'Error rolling position';
        showToast('Roll Failed', errDetail, 'error');
      }
    } catch (e) {
      console.error('[handleRollPosition] Error:', e);
      showToast('Roll Error', e.message, 'error');
      fetchPositions();
    }
  };

  // 9. Set Target / Stop Loss for a Position (with custom lots support)
  const handleSetTargetSL = async (symbol, target, sl, targetLots, slLots) => {
    const parsedTarget = target !== undefined && target !== null && target !== '' ? parseFloat(target) : null;
    const parsedSl = sl !== undefined && sl !== null && sl !== '' ? parseFloat(sl) : null;
    const parsedTargetLots = targetLots ? parseInt(targetLots, 10) : null;
    const parsedSlLots = slLots ? parseInt(slLots, 10) : null;

    console.log('[handleSetTargetSL]', { symbol, target: parsedTarget, targetLots: parsedTargetLots, sl: parsedSl, slLots: parsedSlLots });

    // 1. Optimistic instant UI update
    setPositions((prev) =>
      prev.map((p) =>
        (p.symbol === symbol || p.id === symbol || p.symbol.includes(symbol) || symbol.includes(p.symbol))
          ? {
              ...p,
              target: parsedTarget,
              target_lots: parsedTarget ? parsedTargetLots : null,
              sl: parsedSl,
              sl_lots: parsedSl ? parsedSlLots : null
            }
          : p
      )
    );

    try {
      const res = await fetch(`${API_BASE}/api/set-target-sl`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol,
          target: parsedTarget,
          target_lots: parsedTargetLots,
          sl: parsedSl,
          sl_lots: parsedSlLots,
          clear_target: parsedTarget === null,
          clear_sl: parsedSl === null,
          is_paper: isPaperMode
        })
      });
      const data = await res.json();
      if (data.success) {
        const parts = [];
        if (parsedTarget) parts.push(`Target: ₹${parsedTarget} (${parsedTargetLots || 'All'}L)`);
        if (parsedSl) parts.push(`SL: ₹${parsedSl} (${parsedSlLots || 'All'}L)`);
        showToast('Target & SL Updated', parts.length > 0 ? parts.join(' | ') : `Cleared for ${symbol}`, 'success');
        fetchPositions();
      } else {
        showToast('Target/SL Error', data.message || 'Failed to update', 'error');
      }
    } catch (e) {
      console.error('[handleSetTargetSL] Error:', e);
      showToast('Error', e.message, 'error');
    }
  };

  // 10. Update Virtual Paper Margin
  const handleUpdatePaperMargin = async (newMargin) => {
    try {
      const res = await fetch(`${API_BASE}/api/paper-margin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ margin: Number(newMargin) })
      });
      const data = await res.json();
      if (data.success) {
        showToast('Paper Margin Updated', `Virtual Capital set to ₹${(Number(newMargin) / 100000).toFixed(2)}L`, 'success');
        fetchMtm();
      } else {
        showToast('Error', data.message || 'Failed to update margin', 'error');
      }
    } catch (e) {
      showToast('Error', e.message, 'error');
    }
  };

  // 11. RangeFlow Strategy Handlers
  const handleUpdateRangeflowConfig = async (config) => {
    try {
      const res = await fetch(`${API_BASE}/api/rangeflow/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
      });
      const data = await res.json();
      if (data.success && data.data) {
        setRangeflowData(data.data);
        fetchPositions();
      }
    } catch (e) {
      console.error('Error updating rangeflow config:', e);
      showToast('Error', e.message, 'error');
    }
  };

  const handleSimulationAction = async (action, spot) => {
    try {
      const res = await fetch(`${API_BASE}/api/rangeflow/simulation-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, spot })
      });
      const data = await res.json();
      if (data.success && data.data) {
        setRangeflowData(data.data);
        fetchPositions();
      }
    } catch (e) {
      console.error('Error triggering simulation action:', e);
      showToast('Simulation Error', e.message, 'error');
    }
  };

  const handleExitRangeflowTrade = async () => {
    triggerOrderHud('EXIT TRADE', 'RangeFlow Strategy', 0, 0, 'amber', 'Exiting Active Leg');
    try {
      const res = await fetch(`${API_BASE}/api/rangeflow/exit`, {
        method: 'POST'
      });
      const data = await res.json();
      if (data.success) {
        showToast('RangeFlow Trade Exited', data.message, 'success');
        fetchRangeflowStatus();
        fetchPositions();
      } else {
        showToast('Exit Error', data.message || 'Failed to exit', 'error');
      }
    } catch (e) {
      console.error('Error exiting rangeflow trade:', e);
      showToast('Error', e.message, 'error');
    }
  };

  const handleStopAndSquareOffRangeflow = async () => {
    triggerOrderHud('SQUARE OFF', 'RangeFlow Automation', 0, 0, 'rose', 'Stopped & Squared Off');
    try {
      const res = await fetch(`${API_BASE}/api/rangeflow/stop-and-square-off`, {
        method: 'POST'
      });
      const data = await res.json();
      if (data.success) {
        showToast('Automation Stopped & Positions Exited', data.message, 'success');
        fetchRangeflowStatus();
        fetchPositions();
      } else {
        showToast('Error', data.message || 'Failed to stop', 'error');
      }
    } catch (e) {
      console.error('Error stopping RangeFlow:', e);
      showToast('Error', e.message, 'error');
    }
  };

  // 12. SENSEX 10m VWAP Breakdown Strategy Handlers
  const handleUpdateVwapConfig = async (config) => {
    try {
      const res = await fetch(`${API_BASE}/api/sensex-vwap/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
      });
      const data = await res.json();
      if (data.success && data.data) {
        setVwapData(data.data);
        fetchPositions();
      }
    } catch (e) {
      console.error('Error updating sensex vwap config:', e);
      showToast('Error', e.message, 'error');
    }
  };

  const handleVwapSimulationAction = async (action, extra = {}) => {
    try {
      const res = await fetch(`${API_BASE}/api/sensex-vwap/simulation-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra })
      });
      const data = await res.json();
      if (data.success && data.data) {
        fetchVwapStatus();
        fetchPositions();
        showToast('Action Executed', `Simulated: ${action}`, 'info');
      }
    } catch (e) {
      console.error('Error triggering vwap simulation action:', e);
      showToast('Error', e.message, 'error');
    }
  };

  const handleExitVwapTrade = async (leg) => {
    triggerOrderHud('EXIT TRADE', `SENSEX VWAP ${leg || 'All'}`, 0, 0, 'amber', 'Exiting Position');
    try {
      const res = await fetch(`${API_BASE}/api/sensex-vwap/exit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leg })
      });
      const data = await res.json();
      if (data.success) {
        showToast('Position Exited', `SENSEX VWAP ${leg || 'all'} position exited.`, 'success');
        fetchVwapStatus();
        fetchPositions();
      }
    } catch (e) {
      console.error('Error exiting vwap trade:', e);
      showToast('Error', e.message, 'error');
    }
  };

  const handleStopAndSquareOffVwap = async () => {
    triggerOrderHud('SQUARE OFF', 'SENSEX VWAP Automation', 0, 0, 'rose', 'Stopped & Squared Off');
    try {
      const res = await fetch(`${API_BASE}/api/sensex-vwap/stop-and-square-off`, {
        method: 'POST'
      });
      const data = await res.json();
      if (data.success) {
        showToast('Automation Stopped', 'All SENSEX VWAP positions exited and automation paused.', 'success');
        fetchVwapStatus();
        fetchPositions();
      }
    } catch (e) {
      console.error('Error stopping vwap:', e);
      showToast('Error', e.message, 'error');
    }
  };

  const handleSyncVwap = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/sensex-vwap/sync`, { method: 'POST' });
      const data = await res.json();
      if (data.success && data.data) {
        setVwapData(data.data);
        showToast('SENSEX VWAP Synced', `ATM: ${data.data.atm_strike || '--'} synced from FYERS.`, 'success');
      } else {
        showToast('Sync Warning', data.message || 'Could not sync from FYERS.', 'warning');
      }
    } catch (e) {
      showToast('Sync Error', e.message, 'error');
    }
  };

  const handleResetVwapDay = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/sensex-vwap/reset`, { method: 'POST' });
      const data = await res.json();
      if (data.success && data.data) {
        setVwapData(data.data);
        fetchPositions();
        showToast('Session Reset', 'SENSEX VWAP daily counters and ATM reset.', 'info');
      }
    } catch (e) {
      showToast('Reset Error', e.message, 'error');
    }
  };

  // NIFTY MARTINGALE BUY HANDLERS
  const handleUpdateMartingaleConfig = async (config) => {
    try {
      const res = await fetch(`${API_BASE}/api/nifty-martingale/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
      });
      const data = await res.json();
      if (data.success && data.data) {
        setNiftyMartingaleData(data.data);
      }
    } catch (err) {
      console.error('Failed to update Martingale config:', err);
      showToast('Config Error', 'Could not save Martingale settings.', 'error');
    }
  };

  const handleSetMartingaleMode = async (mode) => {
    try {
      const res = await fetch(`${API_BASE}/api/nifty-martingale/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode })
      });
      const data = await res.json();
      if (data.success && data.data) {
        setNiftyMartingaleData(data.data);
        const labelMap = {
          CE_ONLY: 'CE Only Trading Armed',
          PE_ONLY: 'PE Only Trading Armed',
          BOTH: 'Both CE & PE Trading Armed',
          START_CE: 'CE Leg Started / Armed',
          PAUSE_CE: 'CE Leg Paused',
          START_PE: 'PE Leg Started / Armed',
          PAUSE_PE: 'PE Leg Paused'
        };
        showToast('NIFTY Martingale Buy', labelMap[mode] || `Mode set to ${mode}`, 'success');
        fetchPositions();
      }
    } catch (err) {
      console.error('Failed to switch Martingale mode:', err);
      showToast('Mode Error', 'Could not update side trading mode.', 'error');
    }
  };

  const handleMartingaleSimulationAction = async (action, params = {}) => {
    try {
      const res = await fetch(`${API_BASE}/api/nifty-martingale/simulation-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, params })
      });
      const data = await res.json();
      if (data.success && data.data) {
        setNiftyMartingaleData(data.data);
        showToast('Simulation Triggered', `Executed ${action}`, 'info');
        fetchPositions();
      }
    } catch (err) {
      console.error('Failed to trigger simulation:', err);
      showToast('Simulation Error', `Could not trigger ${action}`, 'error');
    }
  };

  const handleExitMartingaleLeg = async (side) => {
    try {
      const res = await fetch(`${API_BASE}/api/nifty-martingale/exit-leg`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side })
      });
      const data = await res.json();
      if (data.success && data.data) {
        setNiftyMartingaleData(data.data);
        showToast('Leg Exited', `Cancelled pending limits and exited ${side} leg.`, 'info');
        fetchPositions();
      }
    } catch (err) {
      console.error('Failed to exit leg:', err);
      showToast('Exit Error', `Could not exit ${side} leg`, 'error');
    }
  };

  const handleStopAndSquareOffMartingale = async () => {
    triggerOrderHud('SQUARE OFF', 'NIFTY Martingale Buy', 0, 0, 'rose', 'Stopped & Squared Off');
    try {
      const res = await fetch(`${API_BASE}/api/nifty-martingale/stop-and-square-off`, {
        method: 'POST'
      });
      const data = await res.json();
      if (data.success && data.data) {
        setNiftyMartingaleData(data.data);
        showToast('Strategy Stopped', 'Automation stopped, pending limits cancelled, and all open legs squared off.', 'warning');
        fetchPositions();
      }
    } catch (err) {
      console.error('Failed to stop Martingale:', err);
      showToast('Error', 'Failed to stop Martingale strategy.', 'error');
    }
  };

  // DELTA NEUTRAL STRANGLE HANDLERS (Pure XTS Live — Separate NIFTY & SENSEX Engines)
  const applyDeltaNeutralState = (inst, data) => {
    if (!data) return;
    const key = String(inst || data.fixed_instrument || data.active_instrument || 'NIFTY').toUpperCase();
    if (key === 'SENSEX') setDeltaNeutralSensexData(data);
    else setDeltaNeutralNiftyData(data);
  };

  const handleUpdateDeltaNeutralConfig = async (instrument, config) => {
    const inst = String(instrument || 'NIFTY').toUpperCase();
    try {
      const res = await fetch(`${API_BASE}/api/delta-neutral/config?instrument=${encodeURIComponent(inst)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...config, instrument: inst })
      });
      const data = await res.json();
      if (data.success && data.data) {
        applyDeltaNeutralState(inst, data.data);
      }
    } catch (err) {
      console.error(`Failed to update Delta Neutral (${inst}) config:`, err);
      showToast('Config Error', `Could not update ${inst} Delta Neutral settings.`, 'error');
    }
  };

  const handleStartDeltaNeutral = async (instrument, params = {}) => {
    const inst = String(instrument || 'NIFTY').toUpperCase();
    try {
      const res = await fetch(`${API_BASE}/api/delta-neutral/start?instrument=${encodeURIComponent(inst)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...params, instrument: inst })
      });
      const data = await res.json();
      if (data.data) applyDeltaNeutralState(inst, data.data);
      if (data.success) {
        showToast(`${inst} Delta Neutral Started`, data.message || 'Automation armed (Pure XTS Live).', 'success');
        fetchPositions();
      } else {
        showToast('Start Blocked', data.message || `Could not start ${inst} Delta Neutral automation.`, 'error');
      }
    } catch (err) {
      console.error(`Failed to start Delta Neutral (${inst}):`, err);
      showToast('Start Error', err.message, 'error');
    }
  };

  const handleStopDeltaNeutral = async (instrument) => {
    const inst = String(instrument || 'NIFTY').toUpperCase();
    try {
      const res = await fetch(`${API_BASE}/api/delta-neutral/stop?instrument=${encodeURIComponent(inst)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instrument: inst })
      });
      const data = await res.json();
      if (data.data) applyDeltaNeutralState(inst, data.data);
      showToast(`${inst} Automation Stopped`, data.message || 'Delta Neutral automation paused.', 'info');
    } catch (err) {
      console.error(`Failed to stop Delta Neutral (${inst}):`, err);
      showToast('Stop Error', err.message, 'error');
    }
  };

  const handleSquareOffDeltaNeutral = async (instrument) => {
    const inst = String(instrument || 'NIFTY').toUpperCase();
    triggerOrderHud('SQUARE OFF', `${inst} Delta Neutral`, 0, 0, 'rose', 'Closing Shorts & Hedges');
    try {
      const res = await fetch(`${API_BASE}/api/delta-neutral/square-off?instrument=${encodeURIComponent(inst)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instrument: inst })
      });
      const data = await res.json();
      if (data.data) applyDeltaNeutralState(inst, data.data);
      if (data.success) {
        showToast(`${inst} Squared Off`, data.message || `All ${inst} Delta Neutral legs squared off via XTS.`, 'success');
      } else {
        showToast('Square Off Alert', data.message || 'Square off encountered an error.', 'error');
      }
      fetchPositions();
    } catch (err) {
      console.error(`Failed to square off Delta Neutral (${inst}):`, err);
      showToast('Square Off Error', err.message, 'error');
    }
  };

  const handleBookDeltaNeutral = async (instrument, mode, value) => {
    const inst = String(instrument || 'NIFTY').toUpperCase();
    const label = mode === 'LOTS' ? `${value}L` : `${value}%`;
    triggerOrderHud('BOOK', `${inst} Delta Neutral (${label})`, 0, 0, 'amber', `Booking ${label} Shorts & Hedges`);
    try {
      const res = await fetch(`${API_BASE}/api/delta-neutral/book?instrument=${encodeURIComponent(inst)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instrument: inst, mode, value })
      });
      const data = await res.json();
      if (data.data) applyDeltaNeutralState(inst, data.data);
      if (data.success) {
        showToast(`${inst} Booked (${label})`, data.message || 'Position booked via XTS.', 'success');
      } else {
        showToast('Book Alert', data.message || 'Booking encountered an error.', 'error');
      }
      fetchPositions();
    } catch (err) {
      console.error(`Failed to book Delta Neutral (${inst}):`, err);
      showToast('Book Error', err.message, 'error');
    }
  };

  const handleConnectFyers = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/fyers/login-url`);
      const data = await res.json();
      if (data.url) {
        const popup = window.open(data.url, '_blank', 'width=550,height=700');
        if (!popup) {
          setIsFyersConnecting(false);
          showToast('Popup Blocked', 'Please allow popups for this site and click Connect FYERS again.', 'error');
          return;
        }
        setIsFyersConnecting(true);
        showToast('FYERS Login Opened', 'Please complete your login in the popup window.', 'info');

        if (window.__fyersPollTimer) {
          clearInterval(window.__fyersPollTimer);
        }
        if (window.__fyersMsgListener) {
          window.removeEventListener('message', window.__fyersMsgListener);
        }

        let checkCount = 0;
        const finishConnect = () => {
          if (window.__fyersPollTimer) {
            clearInterval(window.__fyersPollTimer);
            window.__fyersPollTimer = null;
          }
          if (window.__fyersMsgListener) {
            window.removeEventListener('message', window.__fyersMsgListener);
            window.__fyersMsgListener = null;
          }
          setIsFyersConnecting(false);
          setFyersConnected(true);
          setFyersStatusChecked(true);
          showToast('FYERS Connected', 'Live market data feed is active!', 'success');
        };

        const checkFyersStatus = async () => {
          try {
            const statusRes = await fetch(`${API_BASE}/api/status`);
            const statusData = await statusRes.json();
            if (statusData.fyers_connected) {
              finishConnect();
              return true;
            }
          } catch (e) { }
          return false;
        };

        const onMessage = async (event) => {
          if (event.data?.type === 'FYERS_CONNECTED') {
            const connected = await checkFyersStatus();
            if (!connected) {
              setTimeout(checkFyersStatus, 800);
            }
          }
        };
        window.__fyersMsgListener = onMessage;
        window.addEventListener('message', onMessage);

        // Poll status every 1.5s for up to 2 minutes to detect successful login callback
        window.__fyersPollTimer = setInterval(async () => {
          checkCount++;
          await checkFyersStatus();
          if (checkCount > 80 && window.__fyersPollTimer) {
            clearInterval(window.__fyersPollTimer);
            window.__fyersPollTimer = null;
            setIsFyersConnecting(false);
          }
        }, 1500);
      } else {
        setIsFyersConnecting(false);
        showToast('Login Error', 'Could not generate FYERS login URL.', 'error');
      }
    } catch (e) {
      setIsFyersConnecting(false);
      showToast('Connection Error', e.message, 'error');
    }
  };

  const currentOverview = activeInstrument === 'NIFTY' ? niftyOverview : sensexOverview;
  const atmStrike = currentOverview?.atm_strike || 0;

  return (
    <div className="min-h-screen flex flex-col justify-between pb-16">
      {/* Top Navigation & Sticky Spot Overview (Persists on Scroll) */}
      <div>
        <div className="sticky top-0 z-40 bg-slate-50/95 backdrop-blur-md shadow-xs pb-1">
          {fyersStatusChecked && !fyersConnected && (
            <FyersDisconnectBanner
              onConnectFyers={handleConnectFyers}
              onOpenSettings={() => setIsSettingsOpen(true)}
              isConnecting={isFyersConnecting}
            />
          )}
          {(thursdayActiveSlot || thursdayPreviewOpen) && (
            <ThursdayNiftyBanner
              slotLabel={thursdayActiveSlot?.label || '3:00 PM'}
              slotStep={thursdayActiveSlot?.step || '1/4'}
              isPreview={!thursdayActiveSlot && thursdayPreviewOpen}
              openNiftyCount={openNiftySummary.count}
              openNiftyPnl={openNiftySummary.pnl}
              onDismiss={handleDismissThursdayBanner}
            />
          )}
          <div className="font-scope font-scope-header-ticker">
          <Header
            activeInstrument={activeInstrument}
            setActiveInstrument={handleInstrumentChange}
            isPaperMode={isPaperMode}
            setIsPaperMode={setIsPaperMode}
            universalLots={universalLots}
            setUniversalLots={setUniversalLots}
            useHedge={useHedge}
            setUseHedge={setUseHedge}
            hedgeDistance={hedgeDistance}
            setHedgeDistance={setHedgeDistance}
            strikeRange={strikeRange}
            setStrikeRange={handleStrikeRangeChange}
            onOpenSettings={() => setIsSettingsOpen(true)}
            onOpenMtmChart={() => setIsMtmChartOpen(true)}
            onOpenDiagnostics={() => setIsDiagnosticsOpen(true)}
            fyersConnected={fyersConnected}
            xtsConnected={xtsConnected}
            marginData={marginData}
            onConnectFyers={handleConnectFyers}
            lastTickTime={lastTickTime}
            feedHealth={feedHealth}
            onSyncClosingPrices={handleSyncClosingPrices}
            closingSyncBusy={closingSyncBusy}
            lastClosingSync={lastClosingSync}
          />

          {/* Spot Ticker & Expiry Bar - Fixed and shown when scrolling down */}
          <TickerBar
            niftyData={niftyOverview}
            sensexData={sensexOverview}
            strikes={strikes}
            activeInstrument={activeInstrument}
            selectedExpiry={selectedExpiry}
            setSelectedExpiry={setSelectedExpiry}
            onOpenMtmChart={() => setIsMtmChartOpen(true)}
            feedHealth={feedHealth}
          />
          </div>

          {/* Strategy Navigation Tabs */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between mx-4 my-2 gap-2">
            <div className="flex flex-wrap items-center gap-1.5 bg-slate-200/90 p-1 rounded-xl shadow-inner text-xs font-bold">
              <button
                onClick={() => setActiveTab('straddle')}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg transition-all ${
                  activeTab === 'straddle'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                }`}
              >
                <Zap className="w-3.5 h-3.5 text-amber-500 fill-current" />
                Straddle
              </button>
              <button
                onClick={() => setActiveTab('strangle')}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg transition-all ${
                  activeTab === 'strangle'
                    ? 'bg-white text-indigo-950 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 text-indigo-500" />
                Strangle
              </button>
              <button
                onClick={() => {
                  setActiveTab('rangeflow');
                  if (activeInstrument !== 'SENSEX') {
                    handleInstrumentChange('SENSEX');
                  }
                }}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg transition-all ${
                  activeTab === 'rangeflow'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                }`}
              >
                <Target className="w-3.5 h-3.5" />
                RangeFlow
                {rangeflowData?.is_active && (
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse ml-0.5" />
                )}
                {rangeflowData?.active_trade && (
                  <span className="bg-amber-400 text-slate-900 text-[10px] px-1.5 py-0.2 rounded-full font-black">
                    1 POS
                  </span>
                )}
              </button>
              {SHOW_VWAP_TAB && (
                <button
                  onClick={() => {
                    setActiveTab('vwap');
                    if (activeInstrument !== 'SENSEX') {
                      handleInstrumentChange('SENSEX');
                    }
                  }}
                  className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg transition-all ${
                    activeTab === 'vwap'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                  }`}
                >
                  <TrendingDown className="w-3.5 h-3.5" />
                  10m VWAP Breakdown (SENSEX)
                  {vwapData?.is_active && (
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse ml-0.5" />
                  )}
                  {vwapData?.day_trades > 0 && (
                    <span className="bg-indigo-400 text-slate-900 text-[10px] px-1.5 py-0.2 rounded-full font-black">
                      {vwapData.day_trades} TRD
                    </span>
                  )}
                </button>
              )}
              {SHOW_MARTINGALE_TAB && (
                <button
                  onClick={() => {
                    setActiveTab('martingale');
                    if (activeInstrument !== 'NIFTY') {
                      handleInstrumentChange('NIFTY');
                    }
                  }}
                  className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg transition-all ${
                    activeTab === 'martingale'
                      ? 'bg-gradient-to-r from-amber-600 to-indigo-600 text-white shadow-xs font-black ring-1 ring-amber-300'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5 text-amber-300" />
                  <span>NIFTY Martingale Buy</span>
                  {niftyMartingaleData?.is_active && (
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse ml-0.5" />
                  )}
                  {((niftyMartingaleData?.ce_leg?.state === 'IN_TRADE' ? 1 : 0) + (niftyMartingaleData?.pe_leg?.state === 'IN_TRADE' ? 1 : 0)) > 0 && (
                    <span className="bg-amber-400 text-slate-950 text-[10px] px-1.5 py-0.2 rounded-full font-black">
                      {(niftyMartingaleData?.ce_leg?.state === 'IN_TRADE' ? 1 : 0) + (niftyMartingaleData?.pe_leg?.state === 'IN_TRADE' ? 1 : 0)} LEGS
                    </span>
                  )}
                </button>
              )}
              <button
                onClick={() => {
                  setActiveTab('delta_neutral_nifty');
                  fetchDeltaNeutralStatus('NIFTY');
                  if (activeInstrument !== 'NIFTY') {
                    handleInstrumentChange('NIFTY');
                  }
                }}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg transition-all ${
                  activeTab === 'delta_neutral_nifty'
                    ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-xs font-black ring-1 ring-blue-300'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                }`}
              >
                <Activity className="w-3.5 h-3.5 text-blue-300" />
                <span>NF DN</span>
                {deltaNeutralNiftyData?.is_active && (
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse ml-0.5" />
                )}
                {deltaNeutralNiftyData?.state === 'IN_TRADE' && (
                  <span className="bg-emerald-400 text-slate-950 text-[10px] px-1.5 py-0.2 rounded-full font-black">
                    {deltaNeutralNiftyData?.active_lots || 1}L
                  </span>
                )}
              </button>
              <button
                onClick={() => {
                  setActiveTab('delta_neutral_sensex');
                  fetchDeltaNeutralStatus('SENSEX');
                  if (activeInstrument !== 'SENSEX') {
                    handleInstrumentChange('SENSEX');
                  }
                }}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg transition-all ${
                  activeTab === 'delta_neutral_sensex'
                    ? 'bg-gradient-to-r from-purple-600 to-violet-600 text-white shadow-xs font-black ring-1 ring-purple-300'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                }`}
              >
                <Activity className="w-3.5 h-3.5 text-purple-300" />
                <span>SN DN</span>
                {deltaNeutralSensexData?.is_active && (
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse ml-0.5" />
                )}
                {deltaNeutralSensexData?.state === 'IN_TRADE' && (
                  <span className="bg-emerald-400 text-slate-950 text-[10px] px-1.5 py-0.2 rounded-full font-black">
                    {deltaNeutralSensexData?.active_lots || 1}L
                  </span>
                )}
              </button>
              <button
                onClick={async () => {
                  setActiveTab('rs555');
                  try {
                    const res = await fetch(`${API_BASE}/api/rs555/status`);
                    if (res.ok) setRs555Data(await res.json());
                  } catch { /* ignore */ }
                }}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded-lg transition-all ${
                  activeTab === 'rs555'
                    ? 'bg-gradient-to-r from-teal-600 to-cyan-600 text-white shadow-xs font-black ring-1 ring-teal-300'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                }`}
              >
                <Shield className="w-3.5 h-3.5 text-teal-300" />
                <span>RS555</span>
                {rs555Data?.pending_action && (
                  <span className="bg-amber-400 text-slate-950 text-[10px] px-1.5 py-0.2 rounded-full font-black animate-pulse">
                    APPROVE
                  </span>
                )}
                {!rs555Data?.pending_action && rs555Data?.is_active && (
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse ml-0.5" />
                )}
                {!rs555Data?.pending_action && (rs555Data?.open_lots || 0) > 0 && (
                  <span className="bg-emerald-400 text-slate-950 text-[10px] px-1.5 py-0.2 rounded-full font-black">
                    {rs555Data?.open_lots}L
                  </span>
                )}
              </button>
              <button
                onClick={() => setActiveTab('greeks')}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg transition-all ${
                  activeTab === 'greeks'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                }`}
              >
                <Activity className="w-3.5 h-3.5 text-slate-500" />
                <span>Greeks</span>
                {Array.isArray(positions) && positions.length > 0 && (
                  <span className="bg-slate-200 text-slate-700 text-[10px] px-1.5 py-0.2 rounded-full font-bold tabular-nums">
                    {positions.length}
                  </span>
                )}
              </button>
              {(() => {
                const nScore = Number(marketBiasData?.instruments?.NIFTY?.score || 0);
                const sScore = Number(marketBiasData?.instruments?.SENSEX?.score || 0);
                const nAlign = marketBiasData?.coach?.alignment?.NIFTY?.status;
                const sAlign = marketBiasData?.coach?.alignment?.SENSEX?.status;
                const isHighAtw = nAlign === 'AGAINST_WIND_HIGH' || sAlign === 'AGAINST_WIND_HIGH';
                const isMildAtw = nAlign === 'AGAINST_WIND_MILD' || sAlign === 'AGAINST_WIND_MILD';
                const nMc = marketBiasData?.instruments?.NIFTY?.master_command?.code;
                const sMc = marketBiasData?.instruments?.SENSEX?.master_command?.code;
                const _tag = (mc, sc) => {
                  if (mc === 'GO_BULLISH') return '▲BULL';
                  if (mc === 'GO_BEARISH') return '▼BEAR';
                  if (mc === 'WAIT_HEDGE') return '⛔WAIT';
                  if (mc === 'KEEP_BALANCE') return '⚖BAL';
                  return sc >= 55 ? '▲BULL' : sc >= 35 ? '↗UP' : sc <= -55 ? '▼BEAR' : sc <= -35 ? '↘DN' : '⚖BAL';
                };
                const nTag = _tag(nMc, nScore);
                const sTag = _tag(sMc, sScore);
                return (
                  <button
                    onClick={() => setActiveTab('bias')}
                    title={`Open Market Bias Coach\nNIFTY: ${nScore >= 0 ? '+' : ''}${nScore.toFixed(0)} | SENSEX: ${sScore >= 0 ? '+' : ''}${sScore.toFixed(0)}`}
                    className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg transition-all ${
                      isHighAtw
                        ? 'bg-rose-600 text-white border border-rose-700 shadow-md animate-pulse font-black'
                        : isMildAtw
                          ? 'bg-amber-100 text-amber-900 border border-amber-400 font-bold'
                          : activeTab === 'bias'
                            ? 'bg-indigo-700 text-white shadow-xs'
                            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/60'
                    }`}
                  >
                    <span>{isHighAtw ? '🌬️' : '🧭'}</span>
                    <span>Bias Coach</span>
                    <span className={`font-bold tabular-nums text-[10px] px-1.5 py-0.5 rounded-full ${
                      isHighAtw
                        ? 'bg-white text-rose-700'
                        : nScore >= 35
                          ? 'bg-emerald-100 text-emerald-800'
                          : nScore <= -35
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-slate-200 text-slate-700'
                    }`}>
                      N {nTag} · S {sTag}
                    </span>
                  </button>
                );
              })()}
            </div>

            <div className="flex items-center gap-3 text-xs">
              {/* Additional Strategy-Specific Metrics */}
              {activeTab === 'rangeflow' && (
                <div className="hidden md:flex items-center gap-1.5 text-xs">
                  <span className="text-slate-500 font-medium">15M Channel Gap:</span>
                  <span className={`font-mono font-bold px-2 py-0.5 rounded ${
                    (rangeflowData?.range_gap || 0) >= 50
                      ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                      : 'bg-amber-100 text-amber-800 border border-amber-300'
                  }`}>
                    {(rangeflowData?.range_gap || 0).toFixed(1)} pts {(rangeflowData?.range_gap || 0) >= 50 ? '✅' : '⚠️'}
                  </span>
                </div>
              )}

              {activeTab === 'vwap' && (
                <div className="hidden md:flex items-center gap-1.5 text-xs">
                  <span className="text-slate-500 font-medium">Synthetic ATM:</span>
                  <span className="font-mono font-bold px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-300">
                    {vwapData?.atm_strike || 84000}
                  </span>
                  <span className="text-slate-500 font-medium ml-1">Trades:</span>
                  <span className="font-mono font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-300">
                    {vwapData?.day_trades || 0} / {vwapData?.max_daily_trades || 4}
                  </span>
                </div>
              )}

              {/* Permanent Live Portfolio Delta Monitor (ALWAYS VISIBLE across ALL TABS) */}
              <div
                onClick={() => setActiveTab('greeks')}
                className="flex items-center gap-2 text-xs cursor-pointer hover:opacity-90 transition-opacity select-none shrink-0"
                title={
                  portfolioGreeks.hasImbalanceData
                    ? `Live Portfolio Delta (All Positions)\nNet Δ: ${portfolioGreeks.unitDelta >= 0 ? '+' : ''}${portfolioGreeks.unitDelta.toFixed(1)}\nCE Δ: ${portfolioGreeks.callUnitDelta >= 0 ? '+' : ''}${portfolioGreeks.callUnitDelta.toFixed(1)} (${portfolioGreeks.ceSharePct.toFixed(1)}%)\nPE Δ: ${portfolioGreeks.putUnitDelta >= 0 ? '+' : ''}${portfolioGreeks.putUnitDelta.toFixed(1)} (${portfolioGreeks.peSharePct.toFixed(1)}%)\nImbalance: ${portfolioGreeks.isOneSided ? `100% ${portfolioGreeks.heavySide} only` : portfolioGreeks.heavySide ? `${portfolioGreeks.imbalancePct.toFixed(1)}% ${portfolioGreeks.heavySide} heavy` : '0.0% (Balanced)'}\nClick to open Greeks terminal`
                    : 'Live Portfolio Delta (All Positions) • Click to open Greeks terminal'
                }
              >
                <span className="text-slate-500 font-medium hidden sm:inline shrink-0">Monitoring:</span>
                <span
                  className={`w-[14.25rem] shrink-0 font-bold tabular-nums px-2.5 py-0.5 rounded-lg border inline-flex items-center justify-between gap-1.5 whitespace-nowrap shadow-xs ${
                    portfolioGreeks.tier === 'RED'
                      ? 'bg-rose-950/95 text-rose-200 border-rose-500/90 shadow-[0_0_20px_rgba(244,63,94,0.65)] ring-2 ring-rose-500/60 animate-pulse'
                      : portfolioGreeks.tier === 'ORANGE'
                        ? 'bg-orange-950/90 text-orange-200 border-orange-500/80 shadow-[0_0_15px_rgba(249,115,22,0.45)] ring-1 ring-orange-400/50 animate-pulse'
                        : 'bg-slate-900/95 text-sky-400 border-sky-500/40 shadow-[0_0_10px_rgba(56,189,248,0.25)]'
                  }`}
                >
                  <span className="text-xs w-4 text-center shrink-0">
                    {portfolioGreeks.tier === 'RED' ? '🚨' : portfolioGreeks.tier === 'ORANGE' ? '⚠️' : '🎯'}
                  </span>
                  <span className="w-[4.2rem] text-right shrink-0 tabular-nums">
                    {portfolioGreeks.unitDelta >= 0 ? '+' : ''}{portfolioGreeks.unitDelta.toFixed(1)}Δ
                  </span>
                  <span className="opacity-40 shrink-0">|</span>
                  <span className="w-[6rem] text-left shrink-0 tabular-nums">
                    {portfolioGreeks.hasImbalanceData
                      ? portfolioGreeks.isOneSided
                        ? `100% ${portfolioGreeks.heavySide} only`
                        : portfolioGreeks.heavySide
                          ? `Imb: ${portfolioGreeks.imbalancePct.toFixed(1)}% ${portfolioGreeks.heavySide}`
                          : 'Imb: 0.0%'
                      : 'Imb: --'}
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Cross-Tab Delta Alert Banner hidden for now (was: ORANGE continuous; RED shows 2s every 30s) */}

        {/* Main Option Chain & Straddle Matrix OR RangeFlow View OR VWAP Breakdown View */}
        {activeTab === 'straddle' ? (
          <div className="font-scope font-scope-straddle">
            <StraddleTable
              strikes={strikes}
              atmStrike={atmStrike}
              anchorAtm={anchorAtmMap[activeInstrument] || atmStrike}
              spotLtp={currentOverview?.spot_ltp}
              expiry={currentOverview?.expiry}
              strikeRange={strikeRange}
              onSingleOrder={handleSingleOrder}
              onStraddleOrder={handleStraddleOrder}
              universalLots={universalLots}
              activeInstrument={activeInstrument}
              useHedge={useHedge}
              hedgeDistance={hedgeDistance}
              positions={positions}
              isPaperMode={isPaperMode}
              straddleRules={straddleRulesLive}
              onAddStraddleRule={handleAddStraddleRule}
              onDeleteStraddleRule={handleDeleteStraddleRule}
              onBookStraddleNow={handleBookStraddleNow}
              apiBase={API_BASE}
            />
          </div>
        ) : activeTab === 'strangle' ? (
          <div className="font-scope font-scope-straddle">
            <StrangleTable
              strikes={strikes}
              allStrikes={strikesCacheRef.current?.[activeInstrument] || strikes}
              atmStrike={atmStrike}
              anchorAtm={anchorAtmMap[activeInstrument] || atmStrike}
              spotLtp={currentOverview?.spot_ltp}
              expiry={currentOverview?.expiry}
              strikeRange={strikeRange}
              onSingleOrder={handleSingleOrder}
              onStrangleOrder={handleStrangleOrder}
              universalLots={universalLots}
              activeInstrument={activeInstrument}
              useHedge={useHedge}
              hedgeDistance={hedgeDistance}
              positions={positions}
              isPaperMode={isPaperMode}
              strangleRules={strangleRulesLive}
              onAddStrangleRule={handleAddStrangleRule}
              onDeleteStrangleRule={handleDeleteStrangleRule}
              onBookStrangleNow={handleBookStrangleNow}
            />
          </div>
        ) : activeTab === 'rangeflow' ? (
          <div className="font-scope font-scope-strategy">
            <RangeFlowView
              rangeflowData={rangeflowData}
              isPaperMode={isPaperMode}
              onUpdateConfig={handleUpdateRangeflowConfig}
              onSimulationAction={handleSimulationAction}
              onExitTrade={handleExitRangeflowTrade}
              onStopAndSquareOff={handleStopAndSquareOffRangeflow}
              showToast={showToast}
            />
          </div>
        ) : activeTab === 'vwap' ? (
          <div className="font-scope font-scope-strategy">
            <VwapBreakdownView
              vwapData={vwapData}
              isPaperMode={isPaperMode}
              apiBase={API_BASE}
              onUpdateConfig={handleUpdateVwapConfig}
              onSimulationAction={handleVwapSimulationAction}
              onExitTrade={handleExitVwapTrade}
              onStopAndSquareOff={handleStopAndSquareOffVwap}
              onSyncVwap={handleSyncVwap}
              onResetVwap={handleResetVwapDay}
              showToast={showToast}
            />
          </div>
        ) : activeTab === 'martingale' ? (
          <div className="font-scope font-scope-strategy">
            <NiftyMartingaleView
              martingaleData={niftyMartingaleData}
              niftyStrikes={strikesCacheRef.current?.NIFTY || []}
              niftyOverview={niftyOverview}
              isPaperMode={isPaperMode}
              onUpdateConfig={handleUpdateMartingaleConfig}
              onSetMode={handleSetMartingaleMode}
              onSimulationAction={handleMartingaleSimulationAction}
              onExitLeg={handleExitMartingaleLeg}
              onStopAndSquareOff={handleStopAndSquareOffMartingale}
              showToast={showToast}
            />
          </div>
        ) : activeTab === 'delta_neutral_nifty' ? (
          <div className="font-scope font-scope-strategy">
            <DeltaNeutralView
              key="NIFTY"
              instrument="NIFTY"
              deltaNeutralData={deltaNeutralNiftyData}
              apiBase={API_BASE}
              onStartAutomation={(params) => handleStartDeltaNeutral('NIFTY', params)}
              onStopAutomation={() => handleStopDeltaNeutral('NIFTY')}
              onSquareOffAll={() => handleSquareOffDeltaNeutral('NIFTY')}
              onBookPosition={(mode, value) => handleBookDeltaNeutral('NIFTY', mode, value)}
              onUpdateConfig={(cfg) => handleUpdateDeltaNeutralConfig('NIFTY', cfg)}
              showToast={showToast}
            />
          </div>
        ) : activeTab === 'delta_neutral_sensex' ? (
          <div className="font-scope font-scope-strategy">
            <DeltaNeutralView
              key="SENSEX"
              instrument="SENSEX"
              deltaNeutralData={deltaNeutralSensexData}
              apiBase={API_BASE}
              onStartAutomation={(params) => handleStartDeltaNeutral('SENSEX', params)}
              onStopAutomation={() => handleStopDeltaNeutral('SENSEX')}
              onSquareOffAll={() => handleSquareOffDeltaNeutral('SENSEX')}
              onBookPosition={(mode, value) => handleBookDeltaNeutral('SENSEX', mode, value)}
              onUpdateConfig={(cfg) => handleUpdateDeltaNeutralConfig('SENSEX', cfg)}
              showToast={showToast}
            />
          </div>
        ) : activeTab === 'rs555' ? (
          <div className="font-scope font-scope-strategy">
            <RS555View
              rs555Data={rs555Data}
              apiBase={API_BASE}
              onRefresh={async (statusOverride = null) => {
                if (statusOverride) {
                  setRs555Data(statusOverride);
                  return;
                }
                try {
                  const res = await fetch(`${API_BASE}/api/rs555/status`);
                  if (res.ok) setRs555Data(await res.json());
                } catch { /* ignore */ }
              }}
              showToast={showToast}
            />
          </div>
        ) : activeTab === 'bias' ? (
          <div className="font-scope font-scope-strategy">
            <MarketBiasView
              marketBiasData={marketBiasData}
              apiBase={API_BASE}
              showToast={showToast}
            />
          </div>
        ) : (
          <div className="font-scope font-scope-strategy">
            <GreeksHedgeView
              positions={positions}
              niftyOverview={niftyOverview}
              sensexOverview={sensexOverview}
              strikesCache={strikesCacheRef.current}
              isPaperMode={isPaperMode}
              mtm={mtm}
              onRefreshPositions={fetchPositions}
              onExecuteHedge={(rec) => {
                const chain = strikesCacheRef.current?.[rec.instrument] || [];
                const match = chain.find((r) => r.strike === rec.strike);
                const sym = rec.symbol || (match ? (rec.optType === 'CE' ? match.ce_symbol : match.pe_symbol) : `${rec.instrument} ${rec.strike} ${rec.optType}`);
                const ltp = rec.ltp || (match ? (rec.optType === 'CE' ? match.ce_ltp : match.pe_ltp) : 0);
                handleSingleOrder(sym, rec.action, ltp, rec.strike, rec.optType, rec.lots, rec.instrument);
              }}
            />
          </div>
        )}
      </div>

      {/* Docked Collapsible Net Positions Drawer */}
      <div className="font-scope font-scope-positions">
        <PositionDrawer
          positions={drawerPositions}
          bookedPositions={drawerBookedPositions}
          snapshotMode={snapshotViewActive}
          snapshotSavedAt={liveSnapshot?.saved_at_text || ''}
          mtm={mtm}
          onExitPosition={handleExitPosition}
          onSquareOffAll={handleSquareOffAll}
          onQuickBook={handleBookPct}
          onBookSelected={handleBookSelectedPositions}
          onSquareOffStrategy={handleSquareOffStrategy}
          isPaperMode={isPaperMode}
          strikesCache={strikesCacheRef.current}
          niftyOverview={niftyOverview}
          sensexOverview={sensexOverview}
          onRollPosition={handleRollPosition}
          onSetTargetSL={handleSetTargetSL}
          onUpdatePaperMargin={handleUpdatePaperMargin}
          globalTarget={globalTargetMtm}
          globalSL={globalSlMtm}
          globalTargetPct={globalTargetPct}
          globalSlPct={globalSlPct}
          onSetGlobalTargetSL={handleSetGlobalTargetSL}
          globalAtmRule={globalAtmRule}
          onSetGlobalAtmRule={handleSetGlobalAtmRule}
          activeInstrument={activeInstrument}
          onOpenMtmChart={() => setIsMtmChartOpen(true)}
          onOpenPayoff={() => setIsPayoffOpen(true)}
          apiBase={API_BASE}
          showToast={showToast}
        />
      </div>

      {/* Full-Screen Payoff Graph & Breakeven Analytics Overlay */}
      {isPayoffOpen && (
        <div className="fixed inset-0 z-50 bg-slate-100 flex flex-col overflow-hidden font-scope font-scope-strategy">
          <PayoffAnalyzer
            positions={drawerPositions}
            realizedPnl={
              snapshotViewActive
                ? drawerBookedPositions.reduce((acc, b) => acc + (Number(b.realized_pnl) || 0), 0)
                : (mtm?.realized_pnl || 0)
            }
            totalMtm={
              snapshotViewActive
                ? drawerPositions.reduce((acc, p) => acc + (Number(p.pnl) || 0), 0) +
                  drawerBookedPositions.reduce((acc, b) => acc + (Number(b.realized_pnl) || 0), 0)
                : mtm?.total_pnl
            }
            snapshotMode={snapshotViewActive}
            snapshotSavedAt={liveSnapshot?.saved_at_text || ''}
            niftyOverview={niftyOverview}
            sensexOverview={sensexOverview}
            activeInstrument={activeInstrument}
            isPaperMode={isPaperMode}
            onClose={() => setIsPayoffOpen(false)}
          />
        </div>
      )}

      {/* Real-Time Intraday MTM Line Chart Modal */}
      <MtmChartModal
        isOpen={isMtmChartOpen}
        onClose={() => setIsMtmChartOpen(false)}
        isPaperMode={isPaperMode}
        liveMtm={liveMtm}
        paperMtm={paperMtm}
        latestSnapshot={latestMtmSnapshot}
        apiBase={API_BASE}
      />

      {/* Settings & Credentials Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        onSaveCredentials={handleSaveCredentials}
        onConnectFyers={handleConnectFyers}
        fyersConnected={fyersConnected}
        xtsConnected={xtsConnected}
        fontSettings={fontSettings}
        onUpdateFontSettings={handleUpdateFontSettings}
        onResetFontSettings={handleResetFontSettings}
        mascotSoundEnabled={mascotSoundEnabled}
        onToggleMascotSound={handleToggleMascotSound}
        onTestMascotCelebration={handleTestMascotCelebration}
        thursdayBannerEnabled={thursdayBannerEnabled}
        onToggleThursdayBanner={handleToggleThursdayBanner}
        onPreviewThursdayBanner={handlePreviewThursdayBanner}
        theme={theme}
        onChangeTheme={handleChangeTheme}
      />

      {/* Popeye the Sailor Man Target & Day Low Mascot */}
      <RetroMascot
        celebrationQueue={mascotQueue}
        onShiftCelebration={handleShiftMascotCelebration}
        soundEnabled={mascotSoundEnabled}
        onToggleSound={handleToggleMascotSound}
        onTestCelebration={handleTestMascotCelebration}
        targetHitsToday={mascotHitsToday}
        dayLowAlertsEnabled={mascotDayLowEnabled}
        onToggleDayLowAlerts={handleToggleMascotDayLow}
        onTestDayLowAlert={handleTestMascotDayLow}
        onTestRiseFromLowAlert={handleTestMascotRiseFromLow}
        niftyOverview={niftyOverview}
        sensexOverview={sensexOverview}
      />

      {/* Live Feed & Pre-Market Diagnostics Dashboard Modal */}
      <DiagnosticsModal
        isOpen={isDiagnosticsOpen}
        onClose={() => setIsDiagnosticsOpen(false)}
        apiBase={API_BASE}
        onConnectFyers={handleConnectFyers}
        showToast={showToast}
      />

      {/* Floating Notification Toast */}
      {toast && (
        <div className={`fixed top-16 right-5 z-50 flex items-start gap-2.5 p-3.5 rounded-xl shadow-xl border glass-panel transition-all animate-in fade-in slide-in-from-top-3 ${toast.type === 'error'
          ? 'bg-rose-50/95 border-rose-300 text-rose-900'
          : toast.type === 'warning'
            ? 'bg-amber-50/95 border-amber-300 text-amber-900'
            : 'bg-emerald-50/95 border-emerald-300 text-emerald-900'
          }`}>
          {toast.type === 'error' ? (
            <AlertTriangle className="w-4 h-4 text-rose-600 flex-shrink-0 mt-0.5" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
          )}
          <div>
            <div className="font-bold text-xs">{toast.title}</div>
            <div className="text-[11px] opacity-90">{toast.message}</div>
          </div>
        </div>
      )}

      {/* Zero-Latency Bottom-Center HUD Notification Capsule (Auto-vanishes after 1.0s) */}
      {orderHud && (
        <div
          key={orderHud.id}
          className="fixed bottom-7 left-1/2 -translate-x-1/2 z-50 pointer-events-none hud-capsule-animate select-none"
        >
          <div
            className={`flex items-center gap-2.5 px-4 py-2 rounded-full font-mono text-xs font-black shadow-2xl backdrop-blur-2xl border tracking-tight ${
              orderHud.theme === 'emerald'
                ? 'bg-emerald-950/95 text-emerald-200 border-emerald-500/80 shadow-[0_0_25px_rgba(16,185,129,0.5)] ring-1 ring-emerald-400/50'
                : orderHud.theme === 'rose'
                  ? 'bg-rose-950/95 text-rose-200 border-rose-500/80 shadow-[0_0_25px_rgba(244,63,94,0.5)] ring-1 ring-rose-400/50'
                  : orderHud.theme === 'amber'
                    ? 'bg-amber-950/95 text-amber-200 border-amber-500/80 shadow-[0_0_25px_rgba(245,158,11,0.5)] ring-1 ring-amber-400/50'
                    : 'bg-indigo-950/95 text-indigo-200 border-indigo-500/80 shadow-[0_0_25px_rgba(99,102,241,0.5)] ring-1 ring-indigo-400/50'
            }`}
          >
            <span className="text-sm">
              {orderHud.theme === 'emerald' ? '🟢' : orderHud.theme === 'rose' ? '🔴' : orderHud.theme === 'amber' ? '🟠' : '🟣'}
            </span>
            <span className="tracking-wider uppercase font-black text-white">
              {orderHud.action} ORDER SENT:
            </span>
            {orderHud.symbol && (
              <span className="text-slate-300 font-bold truncate max-w-[200px]">
                {orderHud.symbol}
              </span>
            )}
            {orderHud.qty > 0 && (
              <>
                <span className="text-slate-500">|</span>
                <span className="text-white font-extrabold">{orderHud.qty} Qty</span>
              </>
            )}
            {orderHud.price > 0 && (
              <>
                <span className="text-slate-500">@</span>
                <span className="text-emerald-300 font-extrabold">₹{orderHud.price.toFixed(2)}</span>
              </>
            )}
            {orderHud.message && (
              <span className="text-slate-300 font-normal">
                ({orderHud.message})
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
