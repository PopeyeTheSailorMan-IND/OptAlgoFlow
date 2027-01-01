import React, { useState } from 'react';
import {
  X,
  Shield,
  Globe,
  AlertCircle,
  ExternalLink,
  Type,
  RotateCcw,
  Monitor,
  Table2,
  Layers,
  Activity,
  Minus,
  Plus,
  CheckCircle2,
  Volume2,
  VolumeX,
  Sparkles,
  Sun,
  Moon,
  CircleDot,
  Clock,
  AlertTriangle
} from 'lucide-react';

const THEME_OPTIONS = [
  {
    id: 'light',
    label: 'Light',
    desc: 'Soft white glass',
    Icon: Sun,
    preview: 'bg-gradient-to-br from-white via-slate-50 to-slate-200',
    previewBorder: 'border-slate-300',
    dot: 'bg-slate-300'
  },
  {
    id: 'dark',
    label: 'Dark',
    desc: 'Soft slate night',
    Icon: Moon,
    preview: 'bg-gradient-to-br from-slate-700 via-slate-800 to-slate-950',
    previewBorder: 'border-slate-600',
    dot: 'bg-indigo-400'
  },
  {
    id: 'amoled',
    label: 'AMOLED',
    desc: 'True black',
    Icon: CircleDot,
    preview: 'bg-black',
    previewBorder: 'border-slate-800',
    dot: 'bg-emerald-400'
  }
];

const DASHBOARD_PRESETS = [
  { label: 'Compact', value: 90 },
  { label: 'Default', value: 100 },
  { label: 'Comfort', value: 110 },
  { label: 'Large', value: 120 },
  { label: 'XL', value: 130 }
];

function ScaleControlRow({
  icon: Icon,
  iconBgClass,
  title,
  description,
  badge,
  value,
  min = 85,
  max = 150,
  step = 5,
  dashboardScale = 100,
  isGlobal = false,
  onChange
}) {
  const effectivePct = isGlobal ? value : Math.round((dashboardScale * value) / 100);
  const showEffective = !isGlobal && dashboardScale !== 100;

  return (
    <div className="p-3 rounded-xl border border-slate-200/90 bg-slate-50/70 hover:bg-white transition-colors">
      <div className="flex items-start justify-between gap-2 mb-2">
        <div className="flex items-start gap-2.5 min-w-0">
          <div className={`p-1.5 rounded-lg border shrink-0 mt-0.5 ${iconBgClass}`}>
            <Icon className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-bold text-slate-900 text-xs">{title}</span>
              {badge && (
                <span className="text-[9px] font-extrabold uppercase tracking-wider px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 border border-indigo-200">
                  {badge}
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 leading-snug mt-0.5">{description}</p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {value !== 100 && (
            <button
              type="button"
              onClick={() => onChange(100)}
              className="text-[10px] font-bold text-slate-500 hover:text-indigo-700 px-1.5 py-0.5 rounded hover:bg-indigo-50 transition-colors cursor-pointer"
              title="Reset this section to 100%"
            >
              Reset
            </button>
          )}
          <span
            className={`tabular-nums font-extrabold text-xs px-2 py-0.5 rounded-md border ${
              value === 100
                ? 'bg-white text-slate-700 border-slate-200'
                : value > 100
                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
            }`}
          >
            {value}%
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onChange(Math.max(min, value - step))}
          disabled={value <= min}
          className="p-1 rounded-md bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          title={`Decrease by ${step}%`}
        >
          <Minus className="w-3 h-3" />
        </button>

        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="flex-1 h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-indigo-600"
        />

        <button
          type="button"
          onClick={() => onChange(Math.min(max, value + step))}
          disabled={value >= max}
          className="p-1 rounded-md bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
          title={`Increase by ${step}%`}
        >
          <Plus className="w-3 h-3" />
        </button>
      </div>

      {showEffective && (
        <div className="mt-1.5 flex items-center justify-end">
          <span className="text-[10px] font-semibold text-slate-500">
            Combined with Dashboard ({dashboardScale}%):{' '}
            <strong className="text-indigo-700 tabular-nums">{effectivePct}% effective</strong>
          </span>
        </div>
      )}
    </div>
  );
}

export default function SettingsModal({
  isOpen,
  onClose,
  fyersConnected,
  xtsConnected,
  onSaveXtsCredentials,
  onConnectXts,
  onConnectFyers,
  fontSettings = {
    dashboardScale: 100,
    straddleScale: 100,
    positionsScale: 100,
    headerTickerScale: 100,
    strategyScale: 100
  },
  onUpdateFontSettings,
  onResetFontSettings,
  mascotSoundEnabled = true,
  onToggleMascotSound,
  onTestMascotCelebration,
  thursdayBannerEnabled = true,
  onToggleThursdayBanner,
  onPreviewThursdayBanner,
  theme = 'light',
  onChangeTheme
}) {
  const [activeTab, setActiveTab] = useState('display'); // 'display' | 'fyers' | 'xts'
  
  // FYERS Settings (Pre-filled from your app setup)
  const appId = 'PYDZW1ZA0M-100';
  const secretId = 'T80R52J8OM';
  const redirectUri = 'http://127.0.0.1:8000/api/fyers/callback';
  
  // XTS Settings (Permanently loaded from config)
  const [xtsBaseUrl, setXtsBaseUrl] = useState('http://136.233.190.210:3000/interactive');
  const [xtsAppKey, setXtsAppKey] = useState('3212da4f26a95621614312');
  const [xtsSecretKey, setXtsSecretKey] = useState('Kqsq434#Qe');
  const [xtsUserId, setXtsUserId] = useState('PRO61');
  const [xtsStatusMsg, setXtsStatusMsg] = useState('✓ XTS Credentials Permanently Stored & Ready');
  const [isSavingXts, setIsSavingXts] = useState(false);

  if (!isOpen) return null;

  const isDefaultFonts =
    fontSettings.dashboardScale === 100 &&
    fontSettings.straddleScale === 100 &&
    fontSettings.positionsScale === 100 &&
    fontSettings.headerTickerScale === 100 &&
    fontSettings.strategyScale === 100;

  const handleAuthorizeFyers = async () => {
    if (onConnectFyers) {
      await onConnectFyers();
      return;
    }
    try {
      const res = await fetch('/api/fyers/login-url');
      const data = await res.json();
      if (data.url) {
        window.open(data.url, '_blank', 'width=550,height=700');
      }
    } catch (e) {
      alert('Error initiating FYERS login: ' + e.message);
    }
  };

  const handleSaveXts = async (e) => {
    e.preventDefault();
    setIsSavingXts(true);
    setXtsStatusMsg('Saving XTS credentials...');
    try {
      const res = await fetch('/api/save-xts-credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base_url: xtsBaseUrl,
          app_key: xtsAppKey,
          secret_key: xtsSecretKey,
          user_id: xtsUserId
        })
      });
      const data = await res.json();
      setXtsStatusMsg(data.message || 'Saved successfully!');
    } catch (err) {
      setXtsStatusMsg('Failed to save XTS credentials.');
    } finally {
      setIsSavingXts(false);
    }
  };

  const handleConnectXts = async () => {
    setXtsStatusMsg('Connecting to XTS Interactive API...');
    try {
      const res = await fetch('/api/connect-xts', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        setXtsStatusMsg('✓ XTS Connected Successfully!');
      } else {
        setXtsStatusMsg('XTS Auth Failed: ' + data.message);
      }
    } catch (e) {
      setXtsStatusMsg('Error: ' + e.message);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4">
      <div className="glass-panel w-full max-w-2xl max-h-[90vh] flex flex-col rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        
        {/* Modal Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 bg-slate-50/80 shrink-0">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Dashboard Configure &amp; Settings</h2>
            <p className="text-[11px] text-slate-500">Display &amp; Font Sizing • FYERS (Market Data) • XTS (Execution &amp; Margins)</p>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="flex border-b border-slate-200 px-5 bg-slate-50/40 shrink-0 overflow-x-auto">
          <button
            onClick={() => setActiveTab('display')}
            className={`py-2.5 px-3 text-xs font-bold border-b-2 transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'display'
                ? 'border-indigo-600 text-indigo-700 bg-white/80'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Type className="w-3.5 h-3.5 text-indigo-600" />
            <span>Display &amp; Font Size</span>
          </button>
          <button
            onClick={() => setActiveTab('fyers')}
            className={`py-2.5 px-3 text-xs font-bold border-b-2 transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'fyers'
                ? 'border-blue-600 text-blue-700 bg-white/80'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${fyersConnected ? 'bg-emerald-500' : 'bg-blue-500'}`} />
            <span>FYERS (Live Data Feed)</span>
          </button>
          <button
            onClick={() => setActiveTab('xts')}
            className={`py-2.5 px-3 text-xs font-bold border-b-2 transition-all flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeTab === 'xts'
                ? 'border-indigo-600 text-indigo-700 bg-white/80'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${xtsConnected ? 'bg-emerald-500' : 'bg-amber-500'}`} />
            <span>XTS (Orders &amp; MTM)</span>
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-5 text-xs overflow-y-auto flex-1">
          
          {/* TAB 1: Display & Font Size Configuration */}
          {activeTab === 'display' && (
            <div className="space-y-4">
              {/* Theme Selector */}
              <div className="p-3 rounded-xl border border-slate-200/90 bg-slate-50/70">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div>
                    <div className="font-bold text-slate-900 text-xs flex items-center gap-1.5">
                      <Sun className="w-3.5 h-3.5 text-amber-500" />
                      <span>Dashboard Theme</span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Switch between light glass, soft dark, and true-black AMOLED. Your choice is saved on this device.
                    </div>
                  </div>
                  <span className="text-[10px] font-extrabold uppercase tracking-wider px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 border border-indigo-200 shrink-0">
                    {THEME_OPTIONS.find((t) => t.id === theme)?.label || 'Light'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {THEME_OPTIONS.map(({ id, label, desc, Icon, preview, previewBorder, dot }) => {
                    const active = theme === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onChangeTheme && onChangeTheme(id)}
                        className={`group flex items-center gap-2 p-2 rounded-xl border text-left transition-all cursor-pointer ${
                          active
                            ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-300/60 shadow-sm'
                            : 'border-slate-200 bg-white hover:border-indigo-300 hover:bg-indigo-50/50'
                        }`}
                      >
                        <span className={`w-9 h-9 rounded-lg border ${preview} ${previewBorder} shrink-0 relative overflow-hidden shadow-inner`}>
                          <span className={`absolute bottom-1 left-1 w-3 h-1.5 rounded-sm ${dot}`} />
                          <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-indigo-500/80" />
                        </span>
                        <span className="min-w-0">
                          <span className={`flex items-center gap-1 text-xs font-bold ${active ? 'text-indigo-800' : 'text-slate-800'}`}>
                            <Icon className="w-3 h-3" />
                            {label}
                          </span>
                          <span className="block text-[10px] text-slate-500 truncate">{desc}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Quick Presets for Full Dashboard */}
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-indigo-50/60 border border-indigo-200/80">
                <div>
                  <div className="font-bold text-indigo-950 text-xs flex items-center gap-1.5">
                    <Monitor className="w-3.5 h-3.5 text-indigo-600" />
                    <span>Quick Full-Dashboard Presets</span>
                  </div>
                  <div className="text-[11px] text-indigo-700/90 mt-0.5">
                    Instantly scale the entire dashboard, or customize individual tables below.
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {DASHBOARD_PRESETS.map((preset) => {
                    const active = fontSettings.dashboardScale === preset.value;
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() => onUpdateFontSettings && onUpdateFontSettings({ dashboardScale: preset.value })}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer ${
                          active
                            ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                            : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300 hover:bg-indigo-50'
                        }`}
                      >
                        {preset.label} ({preset.value}%)
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Global Full Dashboard Font Scale */}
              <ScaleControlRow
                icon={Monitor}
                iconBgClass="bg-slate-100 text-slate-700 border-slate-200"
                title="Full Dashboard Base Scale"
                description="Scales all text, badges, tabs, buttons, and modals across the entire OptAlgoFlow dashboard."
                value={fontSettings.dashboardScale}
                min={85}
                max={140}
                step={5}
                dashboardScale={fontSettings.dashboardScale}
                isGlobal
                onChange={(val) => onUpdateFontSettings && onUpdateFontSettings({ dashboardScale: val })}
              />

              {/* Section-Specific Font Controls */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                    Section-Specific Font Boosters
                  </span>
                  <span className="text-[10px] text-slate-400">
                    Stacks smoothly on top of Full Dashboard Scale
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5">
                  <ScaleControlRow
                    icon={Table2}
                    iconBgClass="bg-amber-50 text-amber-700 border-amber-200"
                    title="Straddle Matrix Tab"
                    description="Strike prices, CE/PE LTPs, High/Low, Delta, Straddle LTP, Decay % & 1-Click Straddle buttons."
                    value={fontSettings.straddleScale}
                    min={85}
                    max={150}
                    step={5}
                    dashboardScale={fontSettings.dashboardScale}
                    onChange={(val) => onUpdateFontSettings && onUpdateFontSettings({ straddleScale: val })}
                  />

                  <ScaleControlRow
                    icon={Layers}
                    iconBgClass="bg-emerald-50 text-emerald-700 border-emerald-200"
                    title="Net Positions Table & MTM Bar"
                    description="Open & Booked positions rows, Symbol, Qty, Avg, LTP, PnL, Roll/Target/SL/Exit & Total Net MTM bar."
                    value={fontSettings.positionsScale}
                    min={85}
                    max={150}
                    step={5}
                    dashboardScale={fontSettings.dashboardScale}
                    onChange={(val) => onUpdateFontSettings && onUpdateFontSettings({ positionsScale: val })}
                  />

                  <ScaleControlRow
                    icon={Activity}
                    iconBgClass="bg-blue-50 text-blue-700 border-blue-200"
                    title="Header & Spot Ticker Bar"
                    badge="Suggested"
                    description="NIFTY / SENSEX Spot LTP, Day Change, H/L, ATM Strike, ATM Straddle Price, Lot input & Margin."
                    value={fontSettings.headerTickerScale}
                    min={85}
                    max={140}
                    step={5}
                    dashboardScale={fontSettings.dashboardScale}
                    onChange={(val) => onUpdateFontSettings && onUpdateFontSettings({ headerTickerScale: val })}
                  />

                  <ScaleControlRow
                    icon={Shield}
                    iconBgClass="bg-purple-50 text-purple-700 border-purple-200"
                    title="Strategy Engines, Greeks & Payoff"
                    badge="Suggested"
                    description="RangeFlow, 10m VWAP, NIFTY Martingale, Delta Neutral, Greeks & Hedge, and Payoff Analyzer."
                    value={fontSettings.strategyScale}
                    min={85}
                    max={140}
                    step={5}
                    dashboardScale={fontSettings.dashboardScale}
                    onChange={(val) => onUpdateFontSettings && onUpdateFontSettings({ strategyScale: val })}
                  />
                </div>
              </div>

              {/* Live Sample Preview */}
              <div className="p-3 rounded-xl border border-slate-200 bg-slate-100/70">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-2">
                  Live Size Preview (Updates Dashboard Instantly)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="font-scope font-scope-straddle bg-white rounded-lg border border-slate-200 px-3 py-2 flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-900 tabular-nums">24,500 ATM</span>
                    <span className="text-xs font-bold text-emerald-600 tabular-nums">CE ₹142.50</span>
                    <span className="text-xs font-extrabold text-indigo-800 tabular-nums">₹279.80</span>
                  </div>
                  <div className="font-scope font-scope-positions bg-white rounded-lg border border-slate-200 px-3 py-2 flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700">Net MTM</span>
                    <span className="text-sm font-extrabold text-emerald-700 tabular-nums">+₹18,450.00</span>
                  </div>
                </div>
              </div>

              {/* Popeye Mascot Controls */}
              <div className="p-3 rounded-xl border border-emerald-200/90 bg-slate-950 text-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div>
                    <div className="font-bold text-xs text-emerald-300 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                      <span>Popeye The Sailor Man (Target Mascot)</span>
                    </div>
                    <p className="text-[11px] text-slate-300 mt-0.5">
                      Drag Popeye anywhere on screen. Celebrates Live Position, Straddle/Strangle, Global MTM, Delta Neutral &amp; RangeFlow target hits.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleMascotSound && onToggleMascotSound()}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border flex items-center gap-1.5 transition-colors cursor-pointer ${
                        mascotSoundEnabled
                          ? 'bg-slate-900 border-cyan-500/60 text-cyan-200 hover:bg-slate-800'
                          : 'bg-slate-900 border-slate-700 text-slate-400 hover:bg-slate-800'
                      }`}
                    >
                      {mascotSoundEnabled ? (
                        <Volume2 className="w-3.5 h-3.5 text-cyan-400" />
                      ) : (
                        <VolumeX className="w-3.5 h-3.5 text-slate-500" />
                      )}
                      <span>{mascotSoundEnabled ? 'Sound ON' : 'Muted'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onTestMascotCelebration && onTestMascotCelebration()}
                      className="px-3 py-1.5 rounded-lg text-[11px] font-extrabold bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Test Target Celebration</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Thursday Closing NIFTY Overnight Warning Banner */}
              <div className="p-3 rounded-xl border border-amber-300/90 bg-gradient-to-r from-amber-50 to-orange-50">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div>
                    <div className="font-bold text-xs text-amber-950 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-orange-600" />
                      <span>Thursday Closing NIFTY Banner</span>
                    </div>
                    <p className="text-[11px] text-amber-900/90 mt-0.5">
                      Shows at <strong>3:00, 3:15, 3:30 &amp; 3:40 PM IST</strong> every Thursday. Stays visible until dismissed and re-appears at the next slot.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleThursdayBanner && onToggleThursdayBanner()}
                      className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border flex items-center gap-1.5 transition-colors cursor-pointer ${
                        thursdayBannerEnabled
                          ? 'bg-amber-600 border-amber-700 text-white hover:bg-amber-700'
                          : 'bg-white border-slate-300 text-slate-500 hover:bg-slate-100'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>{thursdayBannerEnabled ? 'Enabled' : 'Disabled'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onPreviewThursdayBanner && onPreviewThursdayBanner()}
                      className="px-3 py-1.5 rounded-lg text-[11px] font-extrabold bg-orange-600 hover:bg-orange-700 text-white flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer"
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Preview Banner</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Footer Actions */}
              <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={onResetFontSettings}
                  disabled={isDefaultFonts}
                  className="px-3 py-1.5 rounded-lg font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 border border-slate-200 flex items-center gap-1.5 transition-colors disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset All to 100%</span>
                </button>

                <div className="flex items-center gap-3">
                  <span className="text-[11px] text-emerald-700 font-semibold hidden sm:inline-flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Auto-saved
                  </span>
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-1.5 rounded-lg font-bold text-white bg-indigo-600 hover:bg-indigo-700 transition-colors shadow-xs cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: FYERS Configuration */}
          {activeTab === 'fyers' && (
            <div className="space-y-3.5">
              <div className="p-3 bg-blue-50/60 border border-blue-200 rounded-xl text-blue-900 text-xs">
                <div className="font-bold flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-blue-600" />
                  <span>FYERS Market Data Feed (Configured)</span>
                </div>
                <div className="text-[11px] text-blue-700 mt-1">
                  Your FYERS App ID and Secret Key from developer portal are loaded. Click below to authorize your daily data session.
                </div>
              </div>

              <div className="space-y-2 text-[11px]">
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">App ID:</span>
                  <span className="font-semibold text-slate-800">{appId}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">Secret ID:</span>
                  <span className="font-semibold text-slate-800">{secretId}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-100">
                  <span className="text-slate-500">Redirect URI:</span>
                  <span className="font-semibold text-slate-700 text-[10px]">{redirectUri}</span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-slate-500">Status:</span>
                  <span className={`font-bold ${fyersConnected ? 'text-emerald-600' : 'text-amber-600'}`}>
                    {fyersConnected ? '● Connected (Streaming)' : '○ Session Not Authorized Today'}
                  </span>
                </div>
              </div>

              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleAuthorizeFyers}
                  className="w-full py-2.5 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-700 flex items-center justify-center gap-2 shadow-md shadow-blue-500/20 active:scale-98 transition-all cursor-pointer"
                >
                  <ExternalLink className="w-4 h-4" />
                  <span>Authorize FYERS Session (1-Click Login)</span>
                </button>
                <p className="text-[10px] text-center text-slate-400 mt-1.5">
                  Opens FYERS login popup. On completion, token is automatically cached for the day.
                </p>
              </div>
            </div>
          )}

          {/* TAB 2: XTS Configuration */}
          {activeTab === 'xts' && (
            <form onSubmit={handleSaveXts} className="space-y-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  XTS API Base URL <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. https://trade.mastertrust.co.in or https://xts.jainam.in"
                  value={xtsBaseUrl}
                  onChange={(e) => setXtsBaseUrl(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-[11px]"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Interactive App Key <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="XTS Interactive API App Key"
                  value={xtsAppKey}
                  onChange={(e) => setXtsAppKey(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-[11px]"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Interactive Secret Key <span className="text-rose-500">*</span>
                </label>
                <input
                  type="password"
                  required
                  placeholder="XTS Interactive Secret Key"
                  value={xtsSecretKey}
                  onChange={(e) => setXtsSecretKey(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-[11px]"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  User ID / Client Code
                </label>
                <input
                  type="text"
                  placeholder="e.g. YOUR_CLIENT_ID"
                  value={xtsUserId}
                  onChange={(e) => setXtsUserId(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 text-[11px]"
                />
              </div>

              {xtsStatusMsg && (
                <div className="p-2 rounded-lg bg-indigo-50 text-indigo-900 border border-indigo-200 text-[11px] flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 text-indigo-600 flex-shrink-0" />
                  <span>{xtsStatusMsg}</span>
                </div>
              )}

              <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={handleConnectXts}
                  className="px-3 py-1.5 rounded-lg font-bold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 flex items-center gap-1 transition-colors"
                >
                  <Shield className="w-3.5 h-3.5 text-indigo-600" />
                  <span>Connect XTS</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3 py-1.5 rounded-lg font-semibold text-slate-600 hover:bg-slate-100 border border-slate-200"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={isSavingXts}
                    className="px-4 py-1.5 rounded-lg font-bold text-white bg-indigo-600 hover:bg-indigo-700 transition-colors shadow-xs"
                  >
                    {isSavingXts ? 'Saving...' : 'Save XTS'}
                  </button>
                </div>
              </div>
            </form>
          )}

        </div>

      </div>
    </div>
  );
}
