import React, { useState } from 'react';
import { X, Key, Shield, Globe, CheckCircle2, AlertCircle, ExternalLink } from 'lucide-react';

export default function SettingsModal({
  isOpen,
  onClose,
  fyersConnected,
  xtsConnected,
  onSaveXtsCredentials,
  onConnectXts,
  onConnectFyers
}) {
  const [activeTab, setActiveTab] = useState('fyers'); // 'fyers' or 'xts'
  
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
      <div className="glass-panel w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        
        {/* Modal Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 bg-slate-50/80">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Broker & Data Connections</h2>
            <p className="text-[11px] text-slate-500">FYERS (Market Data) + XTS (Execution & Margins)</p>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Navigation */}
        <div className="flex border-b border-slate-200 px-5 bg-slate-50/40">
          <button
            onClick={() => setActiveTab('fyers')}
            className={`py-2 px-3 text-xs font-bold border-b-2 transition-all flex items-center gap-1.5 ${
              activeTab === 'fyers'
                ? 'border-blue-600 text-blue-700 bg-white/70'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <span className="w-2 h-2 rounded-full bg-blue-500" />
            <span>FYERS (Live Data Feed)</span>
          </button>
          <button
            onClick={() => setActiveTab('xts')}
            className={`py-2 px-3 text-xs font-bold border-b-2 transition-all flex items-center gap-1.5 ${
              activeTab === 'xts'
                ? 'border-indigo-600 text-indigo-700 bg-white/70'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <span className="w-2 h-2 rounded-full bg-indigo-500" />
            <span>XTS (Orders & MTM)</span>
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-5 text-xs">
          
          {/* TAB 1: FYERS Configuration */}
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
