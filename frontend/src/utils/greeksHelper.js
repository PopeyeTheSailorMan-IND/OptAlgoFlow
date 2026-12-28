// ==========================================
// 1. CANONICAL BLACK-SCHOLES & GREEKS HELPER
// ==========================================

export function cnd(x) {
  if (isNaN(x)) return 0.5;
  const a1 = 0.31938153;
  const a2 = -0.356563782;
  const a3 = 1.781477937;
  const a4 = -1.821255978;
  const a5 = 1.330274429;
  const p = 0.2316419;

  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x);
  const t = 1.0 / (1.0 + p * absX);
  const pdf = Math.exp(-0.5 * absX * absX) / Math.sqrt(2 * Math.PI);

  const c = 1.0 - pdf * (a1 * t + a2 * Math.pow(t, 2) + a3 * Math.pow(t, 3) + a4 * Math.pow(t, 4) + a5 * Math.pow(t, 5));
  return sign === -1 ? 1.0 - c : c;
}

export function normalPdf(x) {
  if (isNaN(x)) return 0;
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

export function bsOption(s, k, t, r, sigma, optType) {
  s = Math.max(1, Number(s) || 25000);
  k = Math.max(1, Number(k) || 25000);
  t = Math.max(0.00005, Number(t) || 0.01);
  r = Number(r) || 0.07;
  sigma = Math.max(0.01, Number(sigma) || 0.15);

  if (t <= 0.00005) {
    const intrinsic = optType === 'CE' ? Math.max(0, s - k) : Math.max(0, k - s);
    return {
      price: intrinsic,
      delta: optType === 'CE' ? (s > k ? 1 : 0) : (s < k ? -1 : 0),
      gamma: 0,
      theta: 0,
      vega: 0
    };
  }

  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(s / k) + (r + 0.5 * sigma * sigma) * t) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const pdfD1 = normalPdf(d1);

  let price = 0;
  let delta = 0;

  if (optType === 'CE') {
    price = s * cnd(d1) - k * Math.exp(-r * t) * cnd(d2);
    delta = cnd(d1);
  } else {
    price = k * Math.exp(-r * t) * cnd(-d2) - s * cnd(-d1);
    delta = cnd(d1) - 1.0;
  }

  const gamma = pdfD1 / (s * sigma * sqrtT);
  const thetaAnnual = -(s * pdfD1 * sigma) / (2 * sqrtT) - (optType === 'CE'
    ? r * k * Math.exp(-r * t) * cnd(d2)
    : -r * k * Math.exp(-r * t) * cnd(-d2));
  const theta = thetaAnnual / 365.0;
  const vega = s * sqrtT * pdfD1 * 0.01;

  return {
    price: Math.max(0, isNaN(price) ? 0 : price),
    delta: isNaN(delta) ? 0 : delta,
    gamma: isNaN(gamma) ? 0 : gamma,
    theta: isNaN(theta) ? 0 : theta,
    vega: isNaN(vega) ? 0 : vega
  };
}

export function getImpliedVol(ltp, s, k, t, r, optType) {
  ltp = Math.max(0.05, Number(ltp) || 10);
  s = Math.max(1, Number(s) || 25000);
  k = Math.max(1, Number(k) || 25000);
  t = Math.max(0.00005, Number(t) || 0.01);
  r = Number(r) || 0.07;

  const intrinsic = optType === 'CE' ? Math.max(0, s - k) : Math.max(0, k - s);
  if (ltp <= intrinsic + 0.1 || t <= 0.0001) return 0.14;

  let low = 0.01;
  let high = 3.0;
  for (let iter = 0; iter < 24; iter++) {
    const mid = (low + high) / 2;
    const p = bsOption(s, k, t, r, mid, optType).price;
    if (Math.abs(p - ltp) < 0.05) return mid;
    if (p < ltp) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

export function getUpcomingExpiry(instrument) {
  const d = new Date();
  // Weekly expiry: Tuesday (2) for NIFTY, Thursday (4) for SENSEX
  const targetDay = instrument === 'SENSEX' ? 4 : 2;
  const currentDay = d.getDay();
  let daysToAdd = (targetDay - currentDay + 7) % 7;
  if (daysToAdd === 0) {
    if (d.getHours() > 15 || (d.getHours() === 15 && d.getMinutes() >= 45)) {
      daysToAdd = 7;
    }
  }
  const exp = new Date(d);
  exp.setDate(d.getDate() + daysToAdd);
  exp.setHours(15, 45, 0, 0);
  return exp;
}

export function resolveExpiryDate(expiryStr, symbol, instrument) {
  if (typeof expiryStr === 'string') {
    const m = expiryStr.trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (m) {
      const day = parseInt(m[1], 10);
      const month = parseInt(m[2], 10) - 1;
      const year = parseInt(m[3], 10);
      const exp = new Date(year, month, day, 15, 45, 0, 0);
      if (!Number.isNaN(exp.getTime()) && exp.getTime() >= Date.now() - 24 * 3600 * 1000) {
        return exp;
      }
    }
  }
  return extractExpiryFromPositions(symbol ? [{ symbol }] : [], instrument);
}

export function calculateOptionDelta(ltp, spot, strike, timeToExpiryYears, optType, r = 0.07) {
  const price = Number(ltp);
  const s = Number(spot);
  const k = Number(strike);
  if (!(price > 0) || !(s > 0) || !(k > 0)) {
    return { delta: null, iv: null };
  }
  const t = Math.max(0.00005, Number(timeToExpiryYears) || 0.00005);
  const iv = getImpliedVol(price, s, k, t, r, optType);
  const { delta } = bsOption(s, k, t, r, iv, optType);
  if (Number.isNaN(delta)) {
    return { delta: null, iv: null };
  }
  return { delta: Math.abs(delta) < 0.005 ? 0 : delta, iv };
}

export function extractExpiryFromPositions(positions, instrument) {
  const monthMap = {
    JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
    JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11
  };
  const fyersMonthMap = {
    '1': 0, '2': 1, '3': 2, '4': 3, '5': 4, '6': 5,
    '7': 6, '8': 7, '9': 8, 'O': 9, 'N': 10, 'D': 11
  };
  if (Array.isArray(positions)) {
    for (const p of positions) {
      if (!p) continue;
      const sym = String(p.symbol || '').toUpperCase();
      const m1 = sym.match(/(\d{2})([A-Z]{3})(\d{2,4})/);
      if (m1) {
        const day = parseInt(m1[1], 10);
        const monStr = m1[2];
        let yr = parseInt(m1[3], 10);
        if (yr < 100) yr += 2000;
        if (monthMap[monStr] !== undefined) {
          const exp = new Date(yr, monthMap[monStr], day, 15, 45, 0, 0);
          if (exp.getTime() >= Date.now() - 24 * 3600 * 1000) return exp;
        }
      }
      const m2 = sym.match(/(?:NIFTY|SENSEX)(\d{2})([1-9OND])(\d{2})/);
      if (m2) {
        const yr = 2000 + parseInt(m2[1], 10);
        const monCode = m2[2];
        const day = parseInt(m2[3], 10);
        if (fyersMonthMap[monCode] !== undefined) {
          const exp = new Date(yr, fyersMonthMap[monCode], day, 15, 45, 0, 0);
          if (exp.getTime() >= Date.now() - 24 * 3600 * 1000) return exp;
        }
      }
    }
  }
  return getUpcomingExpiry(instrument);
}

// Rapid real-time calculation of Portfolio Greeks
export function calculatePortfolioGreeks(positions, niftySpot = 25800, sensexSpot = 84000) {
  if (!Array.isArray(positions) || positions.length === 0) {
    return {
      unitDelta: 0,
      callUnitDelta: 0,
      putUnitDelta: 0,
      ceSharePct: 0,
      peSharePct: 0,
      imbalancePct: 0,
      heavySide: null,
      isOneSided: false,
      hasImbalanceData: false,
      cashDelta: 0,
      theta: 0,
      vega: 0,
      gamma: 0,
      tier: 'BLUE' // 'BLUE' | 'ORANGE' | 'RED'
    };
  }

  let totalUnitDelta = 0;
  let callUnitDelta = 0;
  let putUnitDelta = 0;
  let totalCashDelta = 0;
  let totalTheta = 0;
  let totalVega = 0;
  let totalGamma = 0;

  const r = 0.07;

  for (const p of positions) {
    if (!p || typeof p !== 'object') continue;
    const sym = String(p.symbol || '').toUpperCase();
    const inst = String(p.instrument || '').toUpperCase();
    const isSensex = inst === 'SENSEX' || sym.includes('SENSEX');
    const isNifty = inst === 'NIFTY' || sym.includes('NIFTY');
    if (!isSensex && !isNifty) continue;

    const instrument = isSensex ? 'SENSEX' : 'NIFTY';
    const spot = Math.max(1, isSensex ? (sensexSpot || 84000) : (niftySpot || 25800));
    const step = isSensex ? 100 : 50;

    let strike = Number(p.strike) || 0;
    if (!strike) {
      const m =
        sym.match(/(?:CE|PE)\s+(\d+)/i) ||
        sym.match(/(\d+)\s*(?:CE|PE)/i) ||
        sym.match(/(\d{4,5})/);
      if (m) strike = parseInt(m[1], 10);
    }
    if (!strike) strike = Math.round(spot / step) * step;

    const optType = (p.option_type || (sym.includes('CE') ? 'CE' : 'PE')).toUpperCase();
    const isShort = p.action === 'SELL' || (Number(p.qty) || 0) < 0;
    const absQty = Math.abs(Number(p.qty) || 0);
    const signedQty = isShort ? -absQty : absQty;
    const avgPrice = Number(p.avg_price) || Number(p.ltp) || 0;
    const ltp = Number(p.ltp) || avgPrice;

    const expDate = extractExpiryFromPositions([p], instrument);
    const now = new Date();
    const msRemaining = expDate.getTime() - now.getTime();
    const timeToExpiryYears = Math.max(0.00005, msRemaining / (1000 * 60 * 60 * 24 * 365));

    const baseIv = getImpliedVol(ltp, spot, strike, timeToExpiryYears, r, optType);
    const greeks = bsOption(spot, strike, timeToExpiryYears, r, baseIv, optType);

    const legUnitDelta = greeks.delta * signedQty;
    totalUnitDelta += legUnitDelta;
    if (optType === 'CE') {
      callUnitDelta += legUnitDelta;
    } else if (optType === 'PE') {
      putUnitDelta += legUnitDelta;
    }
    totalCashDelta += (legUnitDelta * spot);
    totalTheta += (greeks.theta * signedQty);
    totalVega += (greeks.vega * signedQty);
    totalGamma += (greeks.gamma * signedQty);
  }

  const ceAbsDelta = Math.abs(callUnitDelta);
  const peAbsDelta = Math.abs(putUnitDelta);
  const totalAbsSideDelta = ceAbsDelta + peAbsDelta;
  const hasImbalanceData = totalAbsSideDelta > 1e-6;
  const ceSharePct = hasImbalanceData ? (ceAbsDelta / totalAbsSideDelta) * 100 : 0;
  const peSharePct = hasImbalanceData ? (peAbsDelta / totalAbsSideDelta) * 100 : 0;
  const imbalancePct = hasImbalanceData ? (Math.abs(ceAbsDelta - peAbsDelta) / totalAbsSideDelta) * 100 : 0;
  const isOneSided = hasImbalanceData && (ceAbsDelta <= 1e-6 || peAbsDelta <= 1e-6);
  let heavySide = null;
  if (hasImbalanceData && imbalancePct >= 0.05) {
    heavySide = ceAbsDelta > peAbsDelta ? 'CE' : 'PE';
  }

  const absD = Math.abs(totalUnitDelta);
  let tier = 'BLUE';
  if (absD > 300) {
    tier = 'RED';
  } else if (absD > 150) {
    tier = 'ORANGE';
  }

  return {
    unitDelta: totalUnitDelta,
    callUnitDelta,
    putUnitDelta,
    ceSharePct,
    peSharePct,
    imbalancePct,
    heavySide,
    isOneSided,
    hasImbalanceData,
    cashDelta: totalCashDelta,
    theta: totalTheta,
    vega: totalVega,
    gamma: totalGamma,
    tier
  };
}

// Audio Alert Chimes using Web Audio API synthesis
export function playAlertChime(frequency = 587.33, type = 'sine', duration = 0.25) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, ctx.currentTime);
    gain.gain.setValueAtTime(0.18, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch (e) {
    // Ignore autoplay restrictions
  }
}

// Retro 8-bit Arcade / Sailor Chiptune Fanfare for Cyber-Popeye Target Celebrations
let sharedRetroAudioCtx = null;

export function playRetroTargetJingle(variant = 'TARGET') {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedRetroAudioCtx || sharedRetroAudioCtx.state === 'closed') {
      sharedRetroAudioCtx = new AudioCtx();
    }
    const ctx = sharedRetroAudioCtx;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime + 0.02;
    const isDayLow = variant === 'DAY_LOW' || variant === 'STRADDLE_DAY_LOW';
    const isRiseFromLow = variant === 'RISE_FROM_LOW' || variant === 'STRADDLE_RISE_FROM_LOW';
    const isGrand =
      variant === 'GLOBAL_TARGET' ||
      variant === 'DELTA_NEUTRAL_TARGET' ||
      variant === 'GRAND';

    if (isRiseFromLow) {
      // Crisp ascending lookout alert chime (~0.45s, fits 2s auto-dismiss)
      const pings = [
        { f: 440.0, t: 0.0, d: 0.11, type: 'triangle', vol: 0.14 },   // A4
        { f: 587.33, t: 0.09, d: 0.11, type: 'square', vol: 0.08 },   // D5
        { f: 880.0, t: 0.19, d: 0.24, type: 'square', vol: 0.10 }     // A5 sharp alert ping
      ];
      pings.forEach(({ f, t, d, type, vol }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(f, now + t);
        gain.gain.setValueAtTime(0.001, now + t);
        gain.gain.linearRampToValueAtTime(vol, now + t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + t + d);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + t);
        osc.stop(now + t + d + 0.02);
      });
      return;
    }

    if (isDayLow) {
      // Crisp nautical sonar / lookout double-ping (~0.45s, fits 2s auto-dismiss)
      const pings = [
        { f: 392.0, t: 0.0, d: 0.14, type: 'triangle', vol: 0.16 },   // G4 low horn
        { f: 523.25, t: 0.11, d: 0.14, type: 'square', vol: 0.09 },   // C5 step
        { f: 783.99, t: 0.22, d: 0.24, type: 'sine', vol: 0.14 }      // G5 sonar ping
      ];
      pings.forEach(({ f, t, d, type, vol }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(f, now + t);
        gain.gain.setValueAtTime(0.001, now + t);
        gain.gain.linearRampToValueAtTime(vol, now + t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + t + d);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + t);
        osc.stop(now + t + d + 0.02);
      });
      return;
    }

    // Classic upbeat 8-bit hornpipe/power-up arpeggio notes (Hz)
    const melody = isGrand
      ? [
          { f: 523.25, t: 0.0, d: 0.09 },  // C5
          { f: 659.25, t: 0.09, d: 0.09 }, // E5
          { f: 783.99, t: 0.18, d: 0.09 }, // G5
          { f: 1046.5, t: 0.27, d: 0.14 }, // C6
          { f: 783.99, t: 0.43, d: 0.09 }, // G5
          { f: 1046.5, t: 0.53, d: 0.28 }, // C6 (hold)
          { f: 1318.5, t: 0.82, d: 0.34 }  // E6 sparkle finish
        ]
      : [
          { f: 587.33, t: 0.0, d: 0.08 },  // D5
          { f: 739.99, t: 0.08, d: 0.08 }, // F#5
          { f: 880.0, t: 0.16, d: 0.08 },  // A5
          { f: 1174.66, t: 0.25, d: 0.24 }, // D6
          { f: 1479.98, t: 0.50, d: 0.28 }  // F#6
        ];

    melody.forEach(({ f, t, d }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(f, now + t);

      gain.gain.setValueAtTime(0.001, now + t);
      gain.gain.linearRampToValueAtTime(0.11, now + t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + t + d);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + t);
      osc.stop(now + t + d + 0.01);
    });

    // Subtle 8-bit triangle bass punch on beat 1 & final beat
    const bassNotes = isGrand
      ? [
          { f: 130.81, t: 0.0, d: 0.22 },
          { f: 196.0, t: 0.27, d: 0.22 },
          { f: 261.63, t: 0.53, d: 0.55 }
        ]
      : [
          { f: 146.83, t: 0.0, d: 0.2 },
          { f: 293.66, t: 0.25, d: 0.45 }
        ];

    bassNotes.forEach(({ f, t, d }) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f, now + t);

      gain.gain.setValueAtTime(0.16, now + t);
      gain.gain.exponentialRampToValueAtTime(0.001, now + t + d);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + t);
      osc.stop(now + t + d + 0.01);
    });
  } catch (e) {
    // Ignore autoplay restrictions
  }
}

// OS / Browser Native Desktop Notifications
export function sendDesktopNotification(title, body) {
  try {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'granted') {
        new Notification(title, { body, icon: '/favicon.ico' });
      } else if (Notification.permission !== 'denied') {
        Notification.requestPermission().then((perm) => {
          if (perm === 'granted') {
            new Notification(title, { body, icon: '/favicon.ico' });
          }
        });
      }
    }
  } catch (e) {}
}
