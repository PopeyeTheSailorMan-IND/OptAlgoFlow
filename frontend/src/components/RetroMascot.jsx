import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Volume2, VolumeX, Sparkles, X, Trophy, Move, RotateCcw, Anchor, Bell, BellOff } from 'lucide-react';
import { playRetroTargetJingle } from '../utils/greeksHelper';

const MASCOT_POS_STORAGE_KEY = 'optalgoflow_mascot_pos';

const KIND_META = {
  TARGET: {
    badge: 'POSITION TARGET',
    headline: 'TOOT-TOOT! TARGET HIT!',
    isGrand: false
  },
  STRADDLE_TARGET: {
    badge: 'STRADDLE TARGET',
    headline: 'STRADDLE TARGET BOOKED!',
    isGrand: false
  },
  STRANGLE_TARGET: {
    badge: 'STRANGLE TARGET',
    headline: 'STRANGLE TARGET BOOKED!',
    isGrand: false
  },
  RANGEFLOW_TARGET: {
    badge: 'RANGEFLOW TARGET',
    headline: 'RANGEFLOW TARGET SMASHED!',
    isGrand: true
  },
  DELTA_NEUTRAL_TARGET: {
    badge: 'DELTA NEUTRAL LOCK',
    headline: 'PROFIT-LOCK TARGET HIT!',
    isGrand: true
  },
  GLOBAL_TARGET: {
    badge: 'GLOBAL MTM TARGET',
    headline: 'MEGA WIN! DAILY MTM HIT!',
    isGrand: true
  },
  STRADDLE_DAY_LOW: {
    badge: 'STRADDLE DAY LOW',
    headline: 'AHOY! FRESH DAY LOW!',
    isGrand: false,
    isAlert: true,
    autoDismissMs: 2000
  },
  STRADDLE_RISE_FROM_LOW: {
    badge: 'RISE FROM DAY LOW',
    headline: 'AHOY! STRADDLE SPIKING!',
    isGrand: false,
    isAlert: true,
    isRiseAlert: true,
    autoDismissMs: 2000
  }
};

function getDefaultPosition(size = 86) {
  if (typeof window === 'undefined') return { x: 24, y: 24 };
  return {
    x: Math.max(12, window.innerWidth - size - 20),
    y: Math.max(12, window.innerHeight - size - 68)
  };
}

function clampPosition(x, y, size = 86) {
  if (typeof window === 'undefined') return { x, y };
  const maxX = Math.max(8, window.innerWidth - size - 8);
  const maxY = Math.max(8, window.innerHeight - size - 8);
  return {
    x: Math.min(maxX, Math.max(8, Math.round(x))),
    y: Math.min(maxY, Math.max(8, Math.round(y)))
  };
}

/**
 * Smooth Classic Cartoon Illustration of Popeye the Sailor Man.
 * - White sailor cap, squinted eye, bulbous nose, jutting chin & corn-cob pipe
 * - Black sailor shirt with red collar flap & gold buttons, blue trousers
 * - Iconic giant muscular forearms with blue anchor tattoo
 * - In Celebration mode: flexes huge bicep & squeezes a green SPINACH can!
 */
function PopeyeCartoonCharacter({ celebrating = false, alertMode = false, frame = 0, blink = false, size = 84 }) {
  const flexBounce = celebrating && frame % 2 === 1 ? -4 : 0;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 240 240"
      className="select-none drop-shadow-[0_6px_14px_rgba(15,23,42,0.4)] overflow-visible"
      aria-label="Popeye the Sailor Man Mascot"
    >
      <defs>
        <linearGradient id="popeyeSkin" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffd4b8" />
          <stop offset="55%" stopColor="#f6b68c" />
          <stop offset="100%" stopColor="#df9264" />
        </linearGradient>
        <linearGradient id="popeyeShirt" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#334155" />
          <stop offset="100%" stopColor="#0f172a" />
        </linearGradient>
        <linearGradient id="popeyePants" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#3b82f6" />
          <stop offset="100%" stopColor="#1d4ed8" />
        </linearGradient>
        <linearGradient id="spinachCan" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#15803d" />
          <stop offset="50%" stopColor="#22c55e" />
          <stop offset="100%" stopColor="#166534" />
        </linearGradient>
      </defs>

      {/* Subtle Ground Shadow */}
      <ellipse cx="118" cy="228" rx="46" ry="7" fill="rgba(15,23,42,0.22)" />

      {/* Blue Sailor Trousers & Black Cartoon Shoes */}
      <g stroke="#111827" strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round">
        {/* Left Leg */}
        <path d="M94 170 L88 210 L110 210 L113 174 Z" fill="url(#popeyePants)" />
        {/* Right Leg */}
        <path d="M124 174 L128 210 L150 210 L144 170 Z" fill="url(#popeyePants)" />
        {/* Left Shoe */}
        <path d="M74 218 C74 206, 108 205, 112 214 L112 223 L74 223 Z" fill="#111827" />
        {/* Right Shoe */}
        <path d="M126 214 C130 205, 164 206, 164 218 L164 223 L126 223 Z" fill="#111827" />
        {/* Shoe Shine */}
        <path d="M81 215 Q89 211 97 213" fill="none" stroke="#64748b" strokeWidth="2" />
        <path d="M141 213 Q149 211 157 215" fill="none" stroke="#64748b" strokeWidth="2" />
      </g>

      {/* Classic Black Sailor Torso + Red Collar Flap + Gold Buttons */}
      <g stroke="#111827" strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round">
        {/* Torso */}
        <path
          d="M84 114 C82 135, 86 164, 92 174 L146 174 C152 164, 156 135, 154 114 Z"
          fill="url(#popeyeShirt)"
        />
        {/* Iconic Red Sailor Collar */}
        <path d="M84 114 L119 138 L154 114 L146 106 L119 120 L92 106 Z" fill="#dc2626" />
        {/* Collar White Trim Line */}
        <path d="M90 113 L119 132 L148 113" fill="none" stroke="#fecaca" strokeWidth="1.8" />
        {/* 3 Yellow/Gold Buttons */}
        <circle cx="119" cy="145" r="3.4" fill="#facc15" strokeWidth="2.2" />
        <circle cx="119" cy="156" r="3.4" fill="#facc15" strokeWidth="2.2" />
        <circle cx="119" cy="167" r="3.4" fill="#facc15" strokeWidth="2.2" />
      </g>

      {/* Left Arm (Viewer's Left): Giant Muscular Popeye Forearm + Blue Anchor Tattoo */}
      {celebrating ? (
        <g
          transform={`translate(0, ${flexBounce})`}
          stroke="#111827"
          strokeWidth="3.4"
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          {/* Black Sleeve Upper Arm */}
          <path d="M86 118 C68 116, 56 112, 48 102 L58 88 C68 96, 78 98, 90 104 Z" fill="url(#popeyeShirt)" />
          {/* Bulging Bicep */}
          <path d="M40 98 C30 82, 46 66, 62 78 C66 86, 60 98, 48 102 Z" fill="url(#popeyeSkin)" />
          {/* Huge Popeye Forearm Flexing Up */}
          <path
            d="M44 96 C24 94, 16 74, 24 54 C30 44, 48 44, 52 58 C56 72, 54 88, 44 96 Z"
            fill="url(#popeyeSkin)"
          />
          {/* Blue Anchor Tattoo on Forearm */}
          <g stroke="#1d4ed8" strokeWidth="2.2" fill="none">
            <circle cx="36" cy="61" r="2.2" />
            <line x1="36" y1="63.5" x2="36" y2="79" />
            <line x1="30" y1="68" x2="42" y2="68" />
            <path d="M29 74 Q36 83 43 74" />
          </g>
          {/* Big Clenched Fist */}
          <path
            d="M23 50 C18 40, 26 28, 42 30 C52 32, 56 44, 48 53 C40 57, 28 56, 23 50 Z"
            fill="url(#popeyeSkin)"
          />
          <path d="M28 38 L38 40 M27 44 L37 46" stroke="#111827" strokeWidth="2.2" />
        </g>
      ) : (
        <g stroke="#111827" strokeWidth="3.3" strokeLinejoin="round" strokeLinecap="round">
          {/* Thin Upper Arm */}
          <path d="M85 117 C73 123, 66 132, 63 142 L76 146 C79 138, 84 132, 91 128 Z" fill="url(#popeyeShirt)" />
          {/* Huge Classic Popeye Forearm */}
          <path
            d="M62 138 C46 142, 42 162, 50 176 C57 186, 74 184, 78 170 C81 157, 77 142, 62 138 Z"
            fill="url(#popeyeSkin)"
          />
          {/* Blue Anchor Tattoo */}
          <g stroke="#1d4ed8" strokeWidth="2" fill="none">
            <circle cx="62" cy="153" r="2" />
            <line x1="62" y1="155" x2="62" y2="169" />
            <line x1="57" y1="159" x2="67" y2="159" />
            <path d="M56 165 Q62 172 68 165" />
          </g>
          {/* Clenched Fist */}
          <ellipse cx="64" cy="186" rx="13" ry="10" fill="url(#popeyeSkin)" />
          <path d="M56 184 L65 186 M56 189 L64 190" stroke="#111827" strokeWidth="2" />
        </g>
      )}

      {/* Right Arm (Viewer's Right): Idle Fist OR Holding Popped-Open SPINACH Can */}
      {celebrating ? (
        <g
          transform={`translate(0, ${-flexBounce * 0.7})`}
          stroke="#111827"
          strokeWidth="3.3"
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          {/* Sleeve */}
          <path d="M152 118 C166 120, 178 116, 187 108 L178 94 C170 100, 160 103, 149 106 Z" fill="url(#popeyeShirt)" />
          {/* Giant Forearm Holding Spinach Can */}
          <path
            d="M178 94 C194 86, 206 102, 200 120 C194 134, 174 132, 170 116 C168 106, 172 97, 178 94 Z"
            fill="url(#popeyeSkin)"
          />
          {/* Spinach Can OR Lookout Spyglass in Day Low Alert Mode */}
          {alertMode ? (
            <g transform="translate(172, 34) rotate(-18 22 30)">
              {/* Sonar Alert Arcs */}
              <path d="M12 -2 Q22 -10 32 -2" fill="none" stroke="#22d3ee" strokeWidth="3" strokeLinecap="round" />
              <path d="M16 4 Q22 -1 28 4" fill="none" stroke="#facc15" strokeWidth="2.4" strokeLinecap="round" />
              {/* Spyglass Objective Lens */}
              <ellipse cx="22" cy="11" rx="11" ry="4" fill="#67e8f9" stroke="#111827" strokeWidth="2.4" />
              {/* Spyglass Outer Brass Tube */}
              <path d="M11 11 L14 33 L30 33 L33 11 Z" fill="#f59e0b" stroke="#111827" strokeWidth="2.6" />
              {/* Spyglass Inner Navy Tube */}
              <path d="M15 33 L17 52 L27 52 L29 33 Z" fill="#1e293b" stroke="#111827" strokeWidth="2.6" />
              {/* Brass Eyepiece Ring */}
              <rect x="15" y="49" width="14" height="5" rx="2" fill="#facc15" stroke="#111827" strokeWidth="2.2" />
            </g>
          ) : (
            <g transform="translate(174, 38) rotate(8 20 26)">
              {/* Flying Spinach Leaves Bursting Out */}
              <path d="M10 12 C2 0, 14 -6, 18 8 Z" fill="#22c55e" strokeWidth="2.4" />
              <path d="M22 10 C22 -5, 36 -2, 30 12 Z" fill="#16a34a" strokeWidth="2.4" />
              <path d="M16 10 C12 -8, 28 -8, 24 10 Z" fill="#4ade80" strokeWidth="2.4" />
              {/* Open Metal Lid */}
              <ellipse cx="20" cy="11" rx="16" ry="4.5" fill="#cbd5e1" strokeWidth="2.6" />
              <path d="M5 10 Q16 -2 32 4" fill="#94a3b8" strokeWidth="2.4" />
              {/* Can Body */}
              <path d="M4 11 L4 52 C4 57, 36 57, 36 52 L36 11 Z" fill="url(#spinachCan)" strokeWidth="3" />
              {/* White Label Band */}
              <path d="M4 22 L4 41 C14 44, 26 44, 36 41 L36 22 C26 25, 14 25, 4 22 Z" fill="#f8fafc" strokeWidth="2.2" />
              {/* Spinach Leaf Emblem on Label */}
              <path d="M20 26 C14 29, 14 37, 20 39 C26 37, 26 29, 20 26 Z" fill="#16a34a" strokeWidth="1.8" />
            </g>
          )}
          {/* Giant Fist Gripping Can */}
          <path
            d="M178 82 C188 76, 206 80, 206 94 C206 104, 192 108, 180 102 C173 98, 173 86, 178 82 Z"
            fill="url(#popeyeSkin)"
          />
          <path d="M188 86 L199 88 M188 93 L200 94" stroke="#111827" strokeWidth="2.2" />
        </g>
      ) : (
        <g stroke="#111827" strokeWidth="3.3" strokeLinejoin="round" strokeLinecap="round">
          {/* Thin Upper Arm */}
          <path d="M153 117 C165 123, 172 132, 175 142 L162 146 C159 138, 154 132, 147 128 Z" fill="url(#popeyeShirt)" />
          {/* Huge Classic Popeye Forearm */}
          <path
            d="M176 138 C192 142, 196 162, 188 176 C181 186, 164 184, 160 170 C157 157, 161 142, 176 138 Z"
            fill="url(#popeyeSkin)"
          />
          {/* Clenched Fist */}
          <ellipse cx="174" cy="186" rx="13" ry="10" fill="url(#popeyeSkin)" />
          <path d="M173 184 L182 186 M174 189 L182 190" stroke="#111827" strokeWidth="2" />
        </g>
      )}

      {/* Popeye's Head, Face, Big Nose, Jutting Chin, Squint & Corn-Cob Pipe */}
      <g stroke="#111827" strokeWidth="3.4" strokeLinejoin="round" strokeLinecap="round">
        {/* Ear */}
        <circle cx="80" cy="79" r="9" fill="url(#popeyeSkin)" />
        <path d="M77 77 Q80 80 78 83" fill="none" strokeWidth="2" />

        {/* Classic Popeye Head + Massive Jutting Chin */}
        <path
          d="M84 56
             C84 36, 150 36, 154 58
             L156 76
             C166 84, 168 106, 152 114
             C136 122, 102 120, 90 107
             C82 98, 82 76, 84 56 Z"
          fill="url(#popeyeSkin)"
        />
        {/* Chin Cleft Curve */}
        <path d="M148 104 Q143 108 139 105" fill="none" strokeWidth="2.2" />

        {/* Ginger/Brown Hair Tuft peeking under Sailor Cap */}
        <path d="M84 58 C88 50, 98 48, 103 54 C96 56, 90 60, 84 64 Z" fill="#9a3412" strokeWidth="2.5" />

        {/* Expressive Open Eye (Left) */}
        <ellipse cx="115" cy="71" rx="8.5" ry={blink ? 1.5 : 9.5} fill="#ffffff" strokeWidth="2.6" />
        {!blink && (
          <>
            <circle cx="117" cy="72" r="3.6" fill="#111827" stroke="none" />
            <circle cx="118.5" cy="70.5" r="1.3" fill="#ffffff" stroke="none" />
          </>
        )}
        {/* Left Eyebrow */}
        <path d="M104 59 Q114 55 123 60" fill="none" strokeWidth="3.2" />

        {/* Classic Popeye Permanent Squint / Wink Eye (Right) */}
        <path d="M135 66 L149 71 L136 75" fill="none" strokeWidth="3" />
        <path d="M134 59 Q143 56 151 62" fill="none" strokeWidth="3.2" />

        {/* Cheerful Sailor Smile */}
        {celebrating ? (
          <path d="M108 93 Q126 105 144 93 Q126 98 108 93 Z" fill="#ffffff" strokeWidth="2.4" />
        ) : (
          <path d="M110 95 Q126 103 142 95" fill="none" strokeWidth="2.8" />
        )}

        {/* Big Bulbous Cartoon Popeye Nose */}
        <ellipse cx="133" cy="83" rx="13" ry="9.5" fill="url(#popeyeSkin)" strokeWidth="3" />
        <ellipse cx="136" cy="80" rx="4" ry="2.2" fill="#ffe6d5" stroke="none" />

        {/* Classic Corn-Cob Pipe */}
        <path d="M142 96 L181 86 L182 91 L143 101 Z" fill="#78350f" strokeWidth="2.5" />
        {/* Pipe Bowl */}
        <path
          d="M174 74 C174 70, 192 70, 192 74 L190 92 C190 95, 176 95, 176 92 Z"
          fill="#f59e0b"
          strokeWidth="2.8"
        />
        <ellipse cx="183" cy="74" rx="8.5" ry="2.8" fill="#451a03" strokeWidth="2.2" />
        <line x1="178" y1="80" x2="188" y2="80" stroke="#b45309" strokeWidth="1.6" />
        <line x1="178" y1="85" x2="188" y2="85" stroke="#b45309" strokeWidth="1.6" />
      </g>

      {/* Iconic White Sailor Cap (Tilted Slightly) */}
      <g transform="rotate(-7 118 44)" stroke="#111827" strokeWidth="3.2" strokeLinejoin="round" strokeLinecap="round">
        {/* Cap Crown */}
        <path
          d="M78 46 C74 22, 102 12, 124 14 C146 15, 162 28, 156 47 Z"
          fill="#ffffff"
        />
        {/* Subtle Cap Shading */}
        <path d="M84 44 C82 32, 96 22, 118 22" fill="none" stroke="#cbd5e1" strokeWidth="2.5" />
        {/* Navy & Gold Trim Band */}
        <path d="M77 45 Q118 52 157 46 L156 53 Q118 59 78 52 Z" fill="#1e293b" />
        {/* White Rolled Brim */}
        <path d="M74 51 Q118 58 160 51 C162 56, 156 59, 148 58 Q118 62 86 58 C76 58, 72 55, 74 51 Z" fill="#f8fafc" />
      </g>
    </svg>
  );
}

export default function RetroMascot({
  celebrationQueue = [],
  onShiftCelebration,
  soundEnabled = true,
  onToggleSound,
  onTestCelebration,
  targetHitsToday = 0,
  dayLowAlertsEnabled = true,
  onToggleDayLowAlerts,
  onTestDayLowAlert,
  onTestRiseFromLowAlert,
  niftyOverview = null,
  sensexOverview = null
}) {
  const activeEvent = celebrationQueue[0] || null;
  const isCelebrating = Boolean(activeEvent);
  const spriteSize = isCelebrating ? 184 : 86;

  const [pos, setPos] = useState(() => {
    try {
      const raw = localStorage.getItem(MASCOT_POS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y)) {
          return clampPosition(parsed.x, parsed.y, 86);
        }
      }
    } catch {}
    return getDefaultPosition(86);
  });

  const [isDragging, setIsDragging] = useState(false);
  const [animFrame, setAnimFrame] = useState(0);
  const [blink, setBlink] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [typedChars, setTypedChars] = useState(0);

  const dismissTimerRef = useRef(null);
  const lastPlayedEventIdRef = useRef(null);
  const dragStartRef = useRef(null);
  const didDragRef = useRef(false);
  const latestPosRef = useRef(pos);
  latestPosRef.current = pos;
  const onShiftRef = useRef(onShiftCelebration);
  onShiftRef.current = onShiftCelebration;
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const activeEventRef = useRef(activeEvent);
  activeEventRef.current = activeEvent;
  const activeEventUid = activeEvent ? (activeEvent.uid || activeEvent.id || `${activeEvent.kind}_${activeEvent.headline}`) : null;

  const meta = activeEvent
    ? KIND_META[activeEvent.kind] || KIND_META.TARGET
    : null;

  // Keep Popeye inside viewport on window resize or celebration size change
  useEffect(() => {
    const handleResize = () => {
      setPos((prev) => clampPosition(prev.x, prev.y, spriteSize));
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [spriteSize]);

  // Sprite animation frame tick & natural cartoon eye blink
  useEffect(() => {
    const frameInterval = setInterval(() => {
      setAnimFrame((f) => (f + 1) % 4);
    }, isCelebrating ? 260 : 520);

    const blinkInterval = setInterval(() => {
      setBlink(true);
      setTimeout(() => setBlink(false), 160);
    }, 3400);

    return () => {
      clearInterval(frameInterval);
      clearInterval(blinkInterval);
    };
  }, [isCelebrating]);

  // Play 8-bit chiptune jingle, typewriter animation, & auto-dismiss timer ONCE per event UID
  // (Uses refs so live tick re-renders in App.jsx NEVER cancel/reset the 2s or 3s auto-dismiss timer!)
  useEffect(() => {
    if (!activeEventUid) {
      setTypedChars(0);
      return;
    }

    const ev = activeEventRef.current;
    if (!ev) return;
    const evMeta = KIND_META[ev.kind] || KIND_META.TARGET;

    setIsMenuOpen(false);
    if (soundEnabledRef.current && lastPlayedEventIdRef.current !== activeEventUid) {
      lastPlayedEventIdRef.current = activeEventUid;
      playRetroTargetJingle(
        evMeta.isRiseAlert
          ? 'RISE_FROM_LOW'
          : evMeta.isAlert
            ? 'DAY_LOW'
            : evMeta.isGrand
              ? 'GRAND'
              : 'TARGET'
      );
    }

    const fullText = ev.speech || ev.headline || evMeta.headline || 'TARGET HIT!';
    setTypedChars(0);
    const typeInterval = setInterval(() => {
      setTypedChars((prev) => {
        if (prev >= fullText.length) {
          clearInterval(typeInterval);
          return prev;
        }
        return prev + (evMeta.isAlert ? 3 : 2);
      });
    }, evMeta.isAlert ? 16 : 24);

    if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
    const dismissMs = evMeta.autoDismissMs || 3000;
    dismissTimerRef.current = setTimeout(() => {
      if (onShiftRef.current) onShiftRef.current();
    }, dismissMs);

    return () => {
      clearInterval(typeInterval);
      if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
    };
  }, [activeEventUid]);

  // Escape key closes active celebration or mini menu
  useEffect(() => {
    const handleKey = (e) => {
      if (e.key === 'Escape') {
        if (activeEvent && onShiftCelebration) {
          onShiftCelebration();
        } else if (isMenuOpen) {
          setIsMenuOpen(false);
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [activeEvent, isMenuOpen, onShiftCelebration]);

  // Drag anywhere on screen (mouse + touch via Pointer Events)
  const handlePointerDown = useCallback((e) => {
    if (e.button !== undefined && e.button !== 0) return;
    // Do not start drag if user clicked a button inside menu or dialogue box
    if (e.target.closest('button[data-no-drag="true"]')) return;

    dragStartRef.current = {
      pointerX: e.clientX,
      pointerY: e.clientY,
      origX: latestPosRef.current.x,
      origY: latestPosRef.current.y
    };
    didDragRef.current = false;
    setIsDragging(true);
  }, []);

  useEffect(() => {
    if (!isDragging) return;

    const handlePointerMove = (e) => {
      const start = dragStartRef.current;
      if (!start) return;
      const dx = e.clientX - start.pointerX;
      const dy = e.clientY - start.pointerY;
      if (!didDragRef.current && Math.hypot(dx, dy) >= 5) {
        didDragRef.current = true;
        setIsMenuOpen(false);
      }
      if (didDragRef.current) {
        setPos(clampPosition(start.origX + dx, start.origY + dy, spriteSize));
      }
    };

    const handlePointerUp = () => {
      setIsDragging(false);
      if (didDragRef.current) {
        try {
          localStorage.setItem(MASCOT_POS_STORAGE_KEY, JSON.stringify(latestPosRef.current));
        } catch {}
      }
      dragStartRef.current = null;
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [isDragging, spriteSize]);

  const handleResetPosition = () => {
    const def = getDefaultPosition(86);
    setPos(def);
    try {
      localStorage.setItem(MASCOT_POS_STORAGE_KEY, JSON.stringify(def));
    } catch {}
    setIsMenuOpen(false);
  };

  // Smart bubble/menu placement based on where user placed Popeye on screen
  const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 720;
  const displayPos = clampPosition(pos.x, pos.y, spriteSize);
  const openBelow = displayPos.y < winH * 0.42;
  const alignLeft = displayPos.x < winW * 0.5;

  // BIG CELEBRATION MODE (Draggable anywhere too!)
  if (activeEvent) {
    const fullSpeech = activeEvent.speech || activeEvent.headline || meta.headline;
    const shownSpeech = fullSpeech.slice(0, typedChars);
    const isRise = Boolean(meta.isRiseAlert);
    const displayBadge = activeEvent.badge || meta.badge;
    const displayHeadline = activeEvent.headline || meta.headline;

    return (
      <div
        style={{ left: `${displayPos.x}px`, top: `${displayPos.y}px`, touchAction: 'none' }}
        className={`fixed z-[60] select-none ${isDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        onPointerDown={handlePointerDown}
      >
        {/* Retro RPG Dialogue Box positioned smartly above or below Popeye */}
        <div
          className={`absolute ${alignLeft ? 'left-0' : 'right-0'} ${
            openBelow ? 'top-full mt-2' : 'bottom-full mb-2'
          } w-[360px] sm:w-[440px] rounded-md bg-slate-950 text-slate-100 p-4 sm:p-5 retro-pixel-font mascot-celebrate-enter ${
            isRise
              ? 'retro-pixel-box-orange'
              : meta.isAlert
                ? 'retro-pixel-box-cyan'
                : meta.isGrand
                  ? 'retro-pixel-box-gold'
                  : 'retro-pixel-box'
          }`}
        >
          <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-slate-800">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`px-2 py-0.5 text-xs font-black uppercase tracking-wider rounded-xs ${
                  isRise
                    ? 'bg-orange-400 text-slate-950'
                    : meta.isAlert
                      ? 'bg-cyan-400 text-slate-950'
                      : meta.isGrand
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-emerald-400 text-slate-950'
                }`}
              >
                {displayBadge}
              </span>
              {activeEvent.isTest && (
                <span className="px-2 py-0.5 text-xs font-bold uppercase bg-indigo-500/30 text-indigo-200 border border-indigo-400/50">
                  PREVIEW
                </span>
              )}
              {celebrationQueue.length > 1 && (
                <span className="px-2 py-0.5 text-xs font-bold bg-slate-800 text-amber-300 border border-amber-500/40">
                  +{celebrationQueue.length - 1} MORE
                </span>
              )}
            </div>
            <button
              type="button"
              data-no-drag="true"
              onClick={() => onShiftCelebration && onShiftCelebration()}
              className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded cursor-pointer"
              title="Dismiss (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div
            className={`text-base sm:text-lg font-black tracking-wide mb-1.5 ${
              isRise ? 'text-orange-300' : meta.isAlert ? 'text-cyan-300' : 'text-emerald-300'
            }`}
          >
            {displayHeadline}
          </div>

          <div className="text-sm sm:text-base leading-relaxed text-slate-100 font-bold min-h-[2.4em]">
            {shownSpeech}
            {typedChars < fullSpeech.length && (
              <span
                className={`inline-block w-2 h-4 ml-1 animate-pulse align-middle ${
                  isRise ? 'bg-orange-400' : meta.isAlert ? 'bg-cyan-400' : 'bg-emerald-400'
                }`}
              />
            )}
          </div>

          {activeEvent.subline && (
            <div
              className={`mt-3 px-2.5 py-1.5 bg-slate-900 border border-slate-700/80 text-xs sm:text-sm font-bold flex items-center justify-between gap-2 ${
                isRise ? 'text-orange-200' : meta.isAlert ? 'text-cyan-200' : 'text-amber-300'
              }`}
            >
              <span className="truncate">{activeEvent.subline}</span>
              {meta.isAlert ? (
                <Anchor className={`w-4 h-4 shrink-0 ${isRise ? 'text-orange-400' : 'text-cyan-400'}`} />
              ) : (
                <Trophy className="w-4 h-4 text-amber-400 shrink-0" />
              )}
            </div>
          )}

          <div className="mt-3 flex items-center justify-between text-xs text-slate-400">
            <span className="font-bold text-amber-300/90">Popeye The Sailor Man</span>
            <button
              type="button"
              data-no-drag="true"
              onClick={() => onShiftCelebration && onShiftCelebration()}
              className={`px-3.5 py-1 text-slate-950 text-xs font-black uppercase cursor-pointer rounded-xs ${
                isRise
                  ? 'bg-orange-400 hover:bg-orange-300'
                  : meta.isAlert
                    ? 'bg-cyan-400 hover:bg-cyan-300'
                    : 'bg-emerald-500 hover:bg-emerald-400'
              }`}
            >
              OK
            </button>
          </div>
        </div>

        {/* Big Celebrating / Lookout Cartoon Popeye + Floating Icons */}
        <div className="relative mascot-celebrate-enter">
          <span className={`absolute -top-2 -left-3 text-base font-black mascot-sparkle-1 pointer-events-none ${isRise ? 'text-orange-300' : meta.isAlert ? 'text-cyan-300' : 'text-amber-400'}`}>
            {isRise ? '▲' : meta.isAlert ? '▼' : '★'}
          </span>
          <span className={`absolute -top-3 right-2 text-lg font-black mascot-sparkle-2 pointer-events-none ${isRise ? 'text-rose-400' : meta.isAlert ? 'text-amber-400' : 'text-emerald-400'}`}>
            {isRise ? '⚠' : meta.isAlert ? '⚓' : '✦'}
          </span>
          <span className={`absolute top-8 -left-4 text-sm font-black mascot-sparkle-3 pointer-events-none ${isRise ? 'text-orange-400' : meta.isAlert ? 'text-cyan-400' : 'text-emerald-500'}`}>
            {isRise ? (activeEvent.milestone ? `+${activeEvent.milestone}%` : 'UP') : meta.isAlert ? 'LOW' : '+₹'}
          </span>
          <span className={`absolute top-6 -right-3 text-sm font-black mascot-sparkle-1 pointer-events-none ${isRise ? 'text-orange-300' : meta.isAlert ? 'text-cyan-300' : 'text-amber-400'}`}>
            {isRise ? '▲' : meta.isAlert ? '▼' : '★'}
          </span>

          <div className="mascot-flex-bounce">
            <PopeyeCartoonCharacter celebrating={true} alertMode={Boolean(meta.isAlert)} frame={animFrame} blink={false} size={184} />
          </div>
        </div>
      </div>
    );
  }

  // TINY IDLE BUDDY MODE (Draggable anywhere on screen!)
  return (
    <div
      style={{ left: `${displayPos.x}px`, top: `${displayPos.y}px`, touchAction: 'none' }}
      className="fixed z-40 select-none"
    >
      {/* Mini Control Menu positioned smartly relative to Popeye */}
      {isMenuOpen && (
        <div
          className={`absolute ${alignLeft ? 'left-0' : 'right-0'} ${
            openBelow ? 'top-full mt-2' : 'bottom-full mb-2'
          } w-80 rounded-xl bg-slate-950 text-slate-100 border-2 border-amber-400/70 shadow-2xl p-4 retro-pixel-font animate-in fade-in`}
        >
          <div className="flex items-center justify-between border-b border-slate-800 pb-2.5 mb-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <span className="font-black text-sm text-amber-300 truncate">Popeye The Sailor Man</span>
            </div>
            <button
              type="button"
              data-no-drag="true"
              onClick={() => setIsMenuOpen(false)}
              className="p-1 text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="text-xs text-slate-200 mb-3 leading-relaxed">
            Drag Popeye anywhere on screen! Pops spinach &amp; celebrates Live Targets and Profit-Locks.
          </div>

          {targetHitsToday > 0 && (
            <div className="mb-2.5 px-3 py-1.5 rounded-lg bg-emerald-950/80 border border-emerald-500/50 text-emerald-300 text-xs font-bold flex items-center justify-between">
              <span>Live Targets Hit Today:</span>
              <span className="font-black text-sm text-emerald-200">{targetHitsToday}</span>
            </div>
          )}

          {/* Today's Floating Lowest-ATM Straddle Day Lows */}
          <div className="mb-3 p-2.5 rounded-lg bg-slate-900/90 border border-cyan-500/40 text-xs space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-cyan-300">
              <Anchor className="w-3 h-3" />
              <span>Straddle Day Lows (ATM)</span>
            </div>
            {[
              { label: 'NIFTY', ov: niftyOverview },
              { label: 'SENSEX', ov: sensexOverview }
            ].map(({ label, ov }) => {
              const dl = Number(ov?.lowest_atm_straddle_day_low || 0);
              const ltp = Number(ov?.lowest_atm_straddle_ltp || 0);
              const stk = Number(ov?.lowest_atm_straddle_day_low_strike || 0);
              const t = ov?.lowest_atm_straddle_day_low_time || '';
              const risePct = dl > 0 && ltp > dl ? ((ltp - dl) / dl) * 100 : 0;
              return (
                <div key={label} className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-bold text-slate-300">
                    {label}{stk > 0 ? ` ${stk}` : ''}
                  </span>
                  {dl > 0 ? (
                    <span className="tabular-nums font-black flex items-center gap-1.5">
                      <span className="text-cyan-200">
                        ₹{dl.toFixed(2)}{t ? ` · ${t.slice(0, 5)}` : ''}
                      </span>
                      {risePct >= 1 && (
                        <span className={risePct >= 10 ? 'text-orange-300' : 'text-slate-400 font-bold'}>
                          +{risePct.toFixed(1)}%
                        </span>
                      )}
                    </span>
                  ) : (
                    <span className="text-slate-500 font-medium">Waiting live</span>
                  )}
                </div>
              );
            })}
            <div className="pt-1 border-t border-slate-800 text-[9.5px] font-semibold text-slate-400">
              Alerts: Fresh Day Low · +10% / +20% / +30% off DL
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <button
              type="button"
              data-no-drag="true"
              onClick={() => {
                if (onToggleDayLowAlerts) onToggleDayLowAlerts();
              }}
              className={`w-full py-2 px-3 rounded-lg border text-xs font-bold flex items-center justify-between transition-colors cursor-pointer ${
                dayLowAlertsEnabled
                  ? 'bg-slate-900 border-cyan-500/50 text-cyan-200 hover:bg-slate-800'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:bg-slate-800'
              }`}
            >
              <span className="flex items-center gap-2">
                {dayLowAlertsEnabled ? <Bell className="w-4 h-4 text-cyan-400" /> : <BellOff className="w-4 h-4 text-slate-500" />}
                <span>Day Low Alerts (1m)</span>
              </span>
              <span className={dayLowAlertsEnabled ? 'text-cyan-400 font-black' : 'text-rose-400 font-black'}>
                {dayLowAlertsEnabled ? 'ON' : 'OFF'}
              </span>
            </button>

            <button
              type="button"
              data-no-drag="true"
              onClick={() => {
                if (onToggleSound) onToggleSound();
              }}
              className={`w-full py-2 px-3 rounded-lg border text-xs font-bold flex items-center justify-between transition-colors cursor-pointer ${
                soundEnabled
                  ? 'bg-slate-900 border-emerald-500/50 text-emerald-200 hover:bg-slate-800'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:bg-slate-800'
              }`}
            >
              <span className="flex items-center gap-2">
                {soundEnabled ? <Volume2 className="w-4 h-4 text-emerald-400" /> : <VolumeX className="w-4 h-4 text-slate-500" />}
                <span>8-Bit Retro Sound</span>
              </span>
              <span className={soundEnabled ? 'text-emerald-400 font-black' : 'text-rose-400 font-black'}>
                {soundEnabled ? 'ON' : 'MUTED'}
              </span>
            </button>

            <button
              type="button"
              data-no-drag="true"
              onClick={() => {
                setIsMenuOpen(false);
                if (onTestCelebration) onTestCelebration();
              }}
              className="w-full py-2 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-sm font-black flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-sm"
            >
              <Sparkles className="w-4 h-4" />
              <span>Test Celebration</span>
            </button>

            {(onTestDayLowAlert || onTestRiseFromLowAlert) && (
              <div className="grid grid-cols-2 gap-1.5">
                {onTestDayLowAlert && (
                  <button
                    type="button"
                    data-no-drag="true"
                    onClick={() => {
                      setIsMenuOpen(false);
                      onTestDayLowAlert();
                    }}
                    className="py-2 px-2 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 text-[11px] font-black flex items-center justify-center gap-1 transition-colors cursor-pointer shadow-sm"
                  >
                    <Anchor className="w-3 h-3" />
                    <span>Test Day Low</span>
                  </button>
                )}
                {onTestRiseFromLowAlert && (
                  <button
                    type="button"
                    data-no-drag="true"
                    onClick={() => {
                      setIsMenuOpen(false);
                      onTestRiseFromLowAlert();
                    }}
                    className="py-2 px-2 rounded-lg bg-orange-400 hover:bg-orange-300 text-slate-950 text-[11px] font-black flex items-center justify-center gap-1 transition-colors cursor-pointer shadow-sm"
                  >
                    <span>▲ Test +10/20/30%</span>
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              data-no-drag="true"
              onClick={handleResetPosition}
              className="w-full py-1.5 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Corner Position</span>
            </button>
          </div>
        </div>
      )}

      {/* Draggable Cartoon Popeye Buddy */}
      <div
        role="button"
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onClick={() => {
          if (!didDragRef.current) {
            setIsMenuOpen((prev) => !prev);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setIsMenuOpen((prev) => !prev);
          }
        }}
        className={`group relative flex items-center justify-center rounded-full transition-transform ${
          isDragging ? 'cursor-grabbing scale-105' : 'cursor-grab hover:scale-105'
        }`}
        title="Popeye The Sailor Man — Drag anywhere on screen or Click for controls"
      >
        {/* Cartoon Pipe Smoke Puff */}
        <span className="absolute top-3 right-0.5 w-2.5 h-2.5 bg-white/85 border border-slate-300 rounded-full mascot-pipe-puff pointer-events-none" />

        {/* Subtle Drag Handle Badge on Hover */}
        <span className="opacity-0 group-hover:opacity-100 transition-opacity absolute -top-1 right-0 p-1 rounded-full bg-slate-900/90 border border-slate-600 text-amber-300 shadow pointer-events-none">
          <Move className="w-2.5 h-2.5" />
        </span>

        {/* Live Target Count Badge */}
        {targetHitsToday > 0 && (
          <span className="absolute top-0 left-0 px-1.5 py-0.2 rounded-full bg-emerald-500 text-slate-950 text-[10px] font-black shadow border border-slate-950 pointer-events-none">
            {targetHitsToday}
          </span>
        )}

        {/* Muted Indicator Dot */}
        {!soundEnabled && (
          <span
            className="absolute bottom-1 left-0 p-0.5 rounded-full bg-slate-900 border border-slate-700 text-rose-400 pointer-events-none"
            title="Mascot sound muted"
          >
            <VolumeX className="w-2.5 h-2.5" />
          </span>
        )}

        <div className={isDragging ? '' : 'mascot-idle-bob'}>
          <PopeyeCartoonCharacter celebrating={false} frame={animFrame} blink={blink} size={86} />
        </div>
      </div>
    </div>
  );
}
