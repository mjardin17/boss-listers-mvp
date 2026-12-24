import React from "react";
import {
  AbsoluteFill,
  Audio,
  Img,
  Loop,
  OffthreadVideo,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";

// Generic, original animated backdrops for stock commercials. No franchise
// names, logos, characters or art anywhere: only abstract motion (foil
// sweeps, sparkle, halftone dots, burst panels, speed lines, track lights,
// spotlight cones, metallic shine) in each background's palette. The item's
// real photo is placed by StockCommercialComposition into the safe area.

export interface StockPalette {
  deep: string;
  mid: string;
  accent: string;
  accent2: string;
}

export interface StockSafeArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StockSegment {
  title: string;
  priceText: string | null;
  shippingLine: string | null;
  badgeText: string | null;
  photoUrl: string;
  safeArea: StockSafeArea;
  tiltDegrees: number;
}

export interface StockBackgroundProps {
  pattern: string;
  palette: StockPalette;
  seconds: number;
  seedText?: string;
}

// Built by buildBannerLayer in lib/stockCommercials.js. Absent when off.
export interface StockBanner {
  mode: string;
  text: string;
  contactLine: string | null;
  windows: { start: number; end: number }[];
  box: StockSafeArea;
  ribbonHeight: number;
  textSize: number;
  contactSize: number;
}

export interface StockCaptionCue {
  index?: number;
  start: number;
  end: number;
  text: string;
  lines?: string[];
}

export interface StockCaptionStyle {
  size?: string;
  position?: string;
  color?: string;
  fontSize?: number;
  yCenter?: number;
  fill?: string;
  stroke?: string;
  box?: string;
}

export interface StockCaptionsLayer {
  cues: StockCaptionCue[];
  style?: StockCaptionStyle;
}

export interface StockCommercialProps {
  pattern: string;
  palette: StockPalette;
  seconds: number;
  seedText?: string;
  backgroundStaticPath?: string | null;
  introText: string;
  outroText: string;
  // Font size and speed picked on the Make video screen. Older drafts have
  // none of these and keep the medium size and normal speed.
  fontScale?: number;
  introSize?: number;
  motion?: number;
  segmentSeconds: number;
  totalSeconds: number;
  segments: StockSegment[];
  banner?: StockBanner | null;
  captions?: StockCaptionsLayer | null;
  audioStaticPath?: string | null;
  audioSrc?: string | null;
}

const W = 1080;
const H = 1920;

// Small deterministic PRNG so sparkle/dot fields are stable per background.
function seededRandom(text: string) {
  let hash = 2166136261;
  const input = String(text || "stock");
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let state = hash >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function sparklePoints(seedText: string, count: number) {
  const rand = seededRandom(seedText);
  return Array.from({ length: count }, (_, i) => ({
    x: 40 + rand() * (W - 80),
    y: 40 + rand() * (H - 80),
    r: 5 + rand() * 13,
    phase: rand() * Math.PI * 2,
    drift: 18 + rand() * 42,
    id: i,
  }));
}

function Star({ x, y, r, opacity, color }: { x: number; y: number; r: number; opacity: number; color: string }) {
  const points = Array.from({ length: 8 }, (_, i) => {
    const angle = (i * Math.PI) / 4;
    const radius = i % 2 === 0 ? r : r * 0.32;
    return `${x + Math.cos(angle) * radius},${y + Math.sin(angle) * radius}`;
  }).join(" ");
  return <polygon points={points} fill={color} opacity={opacity} />;
}

const PatternDefs: React.FC<{ pattern: string; palette: StockPalette; phase: number; seedText: string; fps: number }> = ({
  pattern,
  palette,
  phase,
  seedText,
  fps,
}) => {
  const sweep = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2); // 0..1..0 per loop
  const sway = Math.sin(phase * Math.PI * 2);
  const sparkles = sparklePoints(seedText, 26);
  const sparkleEls = sparkles.map((s) => {
    const tw = 0.35 + 0.65 * Math.abs(Math.sin(phase * Math.PI * 2 + s.phase));
    return (
      <Star
        key={s.id}
        x={s.x + Math.sin(phase * Math.PI * 2 + s.phase) * s.drift * 0.4}
        y={s.y + Math.cos(phase * Math.PI * 2 + s.phase) * s.drift * 0.4}
        r={s.r}
        opacity={0.75 * tw}
        color={s.id % 2 ? palette.accent : palette.accent2}
      />
    );
  });

  switch (pattern) {
    case "holo-sweep": {
      const x = -320 + sweep * (W + 640);
      return (
        <>
          <rect x={x - 420} y={-240} width={520} height={H + 480} fill={palette.accent} opacity={0.42} transform={`rotate(18 ${x} ${H / 2})`} />
          <rect x={x - 140} y={-240} width={180} height={H + 480} fill="#ffffff" opacity={0.52} transform={`rotate(18 ${x} ${H / 2})`} />
          <rect x={x + 90} y={-240} width={70} height={H + 480} fill={palette.accent2} opacity={0.44} transform={`rotate(18 ${x} ${H / 2})`} />
          {sparkleEls}
        </>
      );
    }
    case "sparkle-burst": {
      const rays = Array.from({ length: 18 }, (_, i) => {
        const angle = ((i * 20 + phase * 24) * Math.PI) / 180;
        const len = 1180 + (i % 2 ? 220 : 0);
        return (
          <line
            key={i}
            x1={W / 2}
            y1={H * 0.46}
            x2={W / 2 + Math.cos(angle) * len}
            y2={H * 0.46 + Math.sin(angle) * len}
            stroke={i % 2 ? palette.accent : palette.accent2}
            strokeWidth={i % 2 ? 10 : 5}
            opacity={0.16}
          />
        );
      });
      return (
        <>
          {rays}
          <circle cx={W / 2} cy={H * 0.46} r={360 + sway * 36} fill="none" stroke={palette.accent} strokeWidth={3} opacity={0.35} />
          <circle cx={W / 2} cy={H * 0.46} r={520 + sway * 44} fill="none" stroke={palette.accent2} strokeWidth={2} opacity={0.22} />
          {sparkleEls}
        </>
      );
    }
    case "prism-shine": {
      const bandX = -200 + sweep * (W + 400);
      return (
        <>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <rect
              key={i}
              x={i * 190 - 60 + Math.sin(phase * Math.PI * 2 + i) * 14}
              y={-200}
              width={110}
              height={H + 400}
              fill={i % 2 ? palette.accent : palette.accent2}
              opacity={0.1 + 0.08 * Math.abs(Math.sin(phase * Math.PI * 2 + i * 1.3))}
              transform="rotate(14 540 960)"
            />
          ))}
          <rect x={bandX - 120} y={-240} width={220} height={H + 480} fill="#ffffff" opacity={0.2} transform="rotate(14 540 960)" />
          {sparkleEls}
        </>
      );
    }
    case "halftone-burst": {
      const dots: React.ReactNode[] = [];
      const step = 62;
      for (let row = 0; row * step < H; row += 1) {
        for (let col = 0; col * step < W; col += 1) {
          const cx = col * step + (row % 2 ? step / 2 : 0);
          const cy = row * step;
          const dist = Math.hypot(cx - W / 2, cy - H * 0.44) / H;
          const r = Math.max(1.5, (1 - dist) * 17 * (0.8 + 0.25 * sway));
          dots.push(
            <circle key={`${row}-${col}`} cx={cx} cy={cy} r={r} fill={row % 3 ? palette.accent : palette.accent2} opacity={0.34} />
          );
        }
      }
      const rays = Array.from({ length: 16 }, (_, i) => {
        const angle = ((i * 22.5 + phase * 10) * Math.PI) / 180;
        return (
          <line
            key={i}
            x1={W / 2}
            y1={H * 0.44}
            x2={W / 2 + Math.cos(angle) * 1250}
            y2={H * 0.44 + Math.sin(angle) * 1250}
            stroke="#ffffff"
            strokeWidth={16}
            opacity={0.07}
          />
        );
      });
      return (
        <>
          {rays}
          {dots}
        </>
      );
    }
    case "pop-panels": {
      const panels = [
        { x: -140, y: 60, w: 420, h: 300, r: -8, c: palette.accent },
        { x: 780, y: 120, w: 440, h: 320, r: 7, c: palette.accent2 },
        { x: -180, y: 1420, w: 460, h: 340, r: 6, c: palette.accent2 },
        { x: 760, y: 1500, w: 470, h: 330, r: -7, c: palette.accent },
        { x: 40, y: 300, w: 240, h: 170, r: 10, c: "#ffffff" },
        { x: 820, y: 1280, w: 240, h: 170, r: -10, c: "#ffffff" },
      ];
      return (
        <>
          {panels.map((p, i) => (
            <rect
              key={i}
              x={p.x}
              y={p.y}
              width={p.w}
              height={p.h}
              rx={18}
              fill="none"
              stroke={p.c}
              strokeWidth={10}
              opacity={0.5}
              transform={`rotate(${p.r + sway * 2} ${p.x + p.w / 2} ${p.y + p.h / 2}) scale(${1 + sway * 0.03})`}
            />
          ))}
          {sparkleEls}
        </>
      );
    }
    case "burst-lines":
    case "speed-lines":
    case "track-lights":
    case "night-drive": {
      const rand = seededRandom(`${seedText}-lines`);
      const streaks = Array.from({ length: 46 }, (_, i) => {
        const speed = 0.6 + rand() * 1.5;
        const y = rand() * H;
        const len = 120 + rand() * 420;
        const x = (((rand() * (W + 600) + phase * speed * (W + 600)) % (W + 600)) - 300);
        return (
          <rect
            key={i}
            x={x}
            y={y}
            width={len}
            height={5 + rand() * 9}
            rx={5}
            fill={i % 3 ? palette.accent : i % 3 ? palette.accent2 : "#ffffff"}
            opacity={0.34 + rand() * 0.45}
          />
        );
      });
      const lamps = Array.from({ length: 12 }, (_, i) => {
        const x = 60 + i * 88;
        const on = Math.sin(phase * Math.PI * 2 + i * 0.9) > -0.2;
        return <circle key={i} cx={x} cy={H - 150} r={13} fill={i % 2 ? palette.accent : palette.accent2} opacity={on ? 0.95 : 0.25} />;
      });
      const underglow =
        pattern === "night-drive" ? (
          <>
            <rect x={-80} y={H - 420} width={W + 160} height={90} rx={45} fill={palette.accent} opacity={0.28} />
            <rect x={-80} y={H - 330} width={W + 160} height={46} rx={23} fill={palette.accent2} opacity={0.3} />
          </>
        ) : null;
      return (
        <>
          {streaks}
          {lamps}
          {underglow}
          {pattern === "track-lights" ? (
            <path
              d={`M -60 ${H - 260} C 300 ${H - 420}, 700 ${H - 120}, 1140 ${H - 300}`}
              fill="none"
              stroke={palette.accent}
              strokeWidth={14}
              opacity={0.35}
              strokeDasharray="46 30"
              strokeDashoffset={-phase * 700}
            />
          ) : null}
        </>
      );
    }
    case "spotlight-sweep":
    case "spotlight-soft":
    case "stage-lights": {
      const cone = (apexX: number, baseCx: number, color: string, opacity: number) => (
        <polygon
          points={`${apexX},-40 ${baseCx - 330},${H + 60} ${baseCx + 330},${H + 60}`}
          fill={color}
          opacity={opacity}
        />
      );
      if (pattern === "spotlight-soft") {
        return (
          <>
            {cone(W / 2 + sway * 120, W / 2 + sway * 160, palette.accent, 0.13)}
            <ellipse cx={W / 2 + sway * 160} cy={H - 170} rx={380} ry={80} fill={palette.accent2} opacity={0.18} />
            {sparkleEls}
          </>
        );
      }
      return (
        <>
          {cone(90 + sway * 140, 330 + sway * 220, palette.accent, 0.16)}
          {cone(W - 90 - sway * 140, W - 330 - sway * 220, palette.accent2, 0.16)}
          {pattern === "stage-lights" ? cone(W / 2, W / 2 + sway * 90, "#ffffff", 0.1) : null}
          <ellipse cx={W / 2 + sway * 120} cy={H - 150} rx={430} ry={86} fill={palette.accent} opacity={0.16} />
          {sparkleEls}
        </>
      );
    }
    case "metallic-shine": {
      const bandX = -260 + sweep * (W + 520);
      const brush = Array.from({ length: 46 }, (_, i) => (
        <rect key={i} x={i * 26 - 40} y={-240} width={7} height={H + 480} fill={i % 2 ? "#ffffff" : palette.accent2} opacity={0.05} transform="rotate(24 540 960)" />
      ));
      return (
        <>
          {brush}
          <rect x={bandX - 90} y={-240} width={170} height={H + 480} fill="#ffffff" opacity={0.22} transform="rotate(24 540 960)" />
          <rect x={bandX + 110} y={-240} width={60} height={H + 480} fill={palette.accent} opacity={0.25} transform="rotate(24 540 960)" />
        </>
      );
    }
    case "confetti-drop": {
      const rand = seededRandom(`${seedText}-confetti`);
      const pieces = Array.from({ length: 70 }, (_, i) => {
        const speed = 0.5 + rand() * 1.1;
        const x = rand() * W;
        const y = (rand() * H + phase * speed * H) % H;
        return (
          <rect
            key={i}
            x={x}
            y={y}
            width={9 + rand() * 12}
            height={5 + rand() * 8}
            rx={2}
            fill={i % 3 === 0 ? palette.accent : i % 3 === 1 ? palette.accent2 : "#ffffff"}
            opacity={0.5 + rand() * 0.4}
            transform={`rotate(${(rand() * 90 + phase * 160) % 180} ${x} ${y})`}
          />
        );
      });
      return (
        <>
          {pieces}
          {sparkleEls}
        </>
      );
    }
    case "soft-shine":
    default: {
      const bandX = -260 + sweep * (W + 520);
      return (
        <>
          <ellipse cx={W * 0.3 + sway * 70} cy={H * 0.3} rx={430} ry={560} fill={palette.accent} opacity={0.13} />
          <ellipse cx={W * 0.74 - sway * 70} cy={H * 0.68} rx={460} ry={580} fill={palette.accent2} opacity={0.12} />
          <rect x={bandX - 160} y={-240} width={300} height={H + 480} fill="#ffffff" opacity={0.1} transform="rotate(16 540 960)" />
          {sparkleEls}
        </>
      );
    }
  }
};

export const StockPatternLayer: React.FC<{
  pattern: string;
  palette: StockPalette;
  seconds: number;
  seedText: string;
  safeArea?: StockSafeArea;
}> = ({ pattern, palette, seconds, seedText, safeArea }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const loopFrames = Math.max(1, Math.round(seconds * fps));
  const phase = (frame % loopFrames) / loopFrames;
  const calm = safeArea
    ? {
        cx: safeArea.x + safeArea.width / 2,
        cy: safeArea.y + safeArea.height / 2,
        rx: safeArea.width * 0.72,
        ry: safeArea.height * 0.66,
      }
    : { cx: W / 2, cy: H * 0.46, rx: 620, ry: 760 };

  return (
    <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: "block" }}>
      <defs>
        <linearGradient id="stock-bg-grad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={palette.mid} stopOpacity={0.85} />
          <stop offset="45%" stopColor={palette.deep} />
          <stop offset="100%" stopColor={palette.mid} stopOpacity={0.55} />
        </linearGradient>
        <radialGradient id="stock-calm-grad" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={palette.deep} stopOpacity={0.62} />
          <stop offset="72%" stopColor={palette.deep} stopOpacity={0.38} />
          <stop offset="100%" stopColor={palette.deep} stopOpacity={0} />
        </radialGradient>
      </defs>
      <rect x={0} y={0} width={W} height={H} fill={`url(#stock-bg-grad)`} />
      <PatternDefs pattern={pattern} palette={palette} phase={phase} seedText={seedText} fps={fps} />
      {/* Calm the centre so the real item photo always reads clearly. */}
      <ellipse cx={calm.cx} cy={calm.cy} rx={calm.rx} ry={calm.ry} fill="url(#stock-calm-grad)" />
    </svg>
  );
};

export const StockBackgroundComposition: React.FC<{ background?: Partial<StockBackgroundProps> }> = ({ background = {} }) => {
  const palette: StockPalette = background.palette || { deep: "#0b0620", mid: "#2a1160", accent: "#7df9ff", accent2: "#ff6ec7" };
  const pattern = background.pattern || "holo-sweep";
  const seconds = background.seconds || 10;
  const seedText = background.seedText || "cards-holo-sweep-1";
  return (
    <AbsoluteFill style={{ backgroundColor: palette.deep }}>
      <StockPatternLayer pattern={pattern} palette={palette} seconds={seconds} seedText={seedText} />
    </AbsoluteFill>
  );
};

function SegmentView({ segment, palette, visible, fontScale, motion }: { segment: StockSegment; palette: StockPalette; visible: boolean; fontScale: number; motion: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (!visible || !segment?.photoUrl) return null;
  const sway = Math.sin((frame / fps) * 2.1 * motion) * 1.1;
  const tilt = (Number(segment.tiltDegrees) || 0) + sway;
  const { x, y, width, height } = segment.safeArea;
  return (
    <div style={{ position: "absolute", left: x, top: y, width, height }}>
      <div
        style={{
          width: "100%",
          height: "100%",
          borderRadius: 26,
          padding: 10,
          background: `linear-gradient(135deg, ${palette.accent} 0%, #ffffff 38%, ${palette.accent2} 72%, ${palette.accent} 100%)`,
          boxShadow: `0 34px 80px rgba(0,0,0,0.75), 0 0 46px ${palette.accent}66`,
          transform: `rotate(${tilt}deg)`,
          transformOrigin: "center center",
        }}
      >
        <div style={{ width: "100%", height: "100%", borderRadius: 18, overflow: "hidden", backgroundColor: palette.deep, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <Img src={segment.photoUrl} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
        </div>
      </div>
      {segment.badgeText ? (
        <div
          style={{
            position: "absolute",
            top: -26,
            right: -18,
            backgroundColor: palette.accent2,
            color: "#14100a",
            fontWeight: 900,
            fontSize: Math.round(30 * fontScale),
            padding: "10px 22px",
            borderRadius: 999,
            boxShadow: "0 10px 26px rgba(0,0,0,0.55)",
            transform: `rotate(${tilt}deg)`,
            fontFamily: "Arial, sans-serif",
            whiteSpace: "nowrap",
          }}
        >
          {segment.badgeText}
        </div>
      ) : null}
    </div>
  );
}

// Buy banner ribbon: slides in, shines and pulses, and slides back out unless
// its window runs to the end of the video.
function BannerView({ banner, palette, totalSeconds }: { banner: StockBanner; palette: StockPalette; totalSeconds: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const current = banner.windows.find((w) => t >= w.start && t < w.end);
  if (!current) return null;
  const slideIn = Math.min(1, (t - current.start) / 0.3);
  const slideOut = current.end < totalSeconds ? Math.min(1, (current.end - t) / 0.3) : 1;
  const shown = 1 - (1 - Math.min(slideIn, slideOut)) ** 3;
  const { x, y, width, height } = banner.box;
  const shineX = ((t % 1.6) / 1.6) * (width + 400) - 300;
  return (
    <div
      data-layer="buy-banner"
      style={{
        position: "absolute",
        left: x,
        top: y,
        width,
        height,
        overflow: "hidden",
        backgroundColor: "#0b0b12",
        transform: `translateX(${(shown - 1) * width}px)`,
        boxShadow: "0 12px 34px rgba(0,0,0,0.6)",
      }}
    >
      <div
        style={{
          position: "relative",
          height: banner.ribbonHeight,
          overflow: "hidden",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: `linear-gradient(90deg, ${palette.accent2} 0%, #ffffff 50%, ${palette.accent} 100%)`,
        }}
      >
        <div style={{ position: "absolute", top: 0, bottom: 0, left: shineX, width: 130, backgroundColor: "rgba(255,255,255,0.6)", transform: "skewX(-24deg)" }} />
        <span style={{ position: "relative", color: "#14100a", fontWeight: 900, fontSize: banner.textSize, lineHeight: 1, whiteSpace: "nowrap", transform: `scale(${1 + Math.sin(t * 6) * 0.025})` }}>
          {banner.text}
        </span>
      </div>
      {banner.contactLine ? (
        <div style={{ height: height - banner.ribbonHeight, display: "flex", alignItems: "center", justifyContent: "center", color: "#ffffff", fontWeight: 800, fontSize: banner.contactSize, lineHeight: 1, whiteSpace: "nowrap" }}>
          {banner.contactLine}
        </div>
      ) : null}
    </div>
  );
}

// Burned-in timed captions, sized and high-contrast for phone viewing.
function CaptionsOverlay({ captions }: { captions: StockCaptionsLayer }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const t = frame / fps;
  const cues = Array.isArray(captions?.cues) ? captions.cues : [];
  const active = cues.find((c) => t >= c.start && t < c.end);
  if (!active) return null;
  const lines = Array.isArray(active.lines) && active.lines.length ? active.lines : [active.text].filter(Boolean);
  if (!lines.length) return null;
  const style = captions.style || {};
  const fontSize = Math.max(36, Math.min(84, Number(style.fontSize) || 64));
  const yCenter = Math.max(180, Math.min(1760, Number(style.yCenter) || 1320));
  const fill = style.fill || "#ffffff";
  const stroke = style.stroke || "#000000";
  const box = style.box || "rgba(8,10,18,0.82)";

  return (
    <div
      data-layer="captions"
      style={{
        position: "absolute",
        left: 48,
        right: 48,
        top: yCenter,
        transform: "translateY(-50%)",
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          backgroundColor: box,
          borderRadius: 22,
          padding: "18px 34px",
          maxWidth: 980,
          textAlign: "center",
          boxShadow: "0 14px 36px rgba(0,0,0,0.68)",
        }}
      >
        {lines.map((line, idx) => (
          <div
            key={idx}
            style={{
              color: fill,
              fontFamily: "Arial, sans-serif",
              fontWeight: 900,
              fontSize,
              lineHeight: 1.18,
              letterSpacing: 0.4,
              WebkitTextStroke: `3px ${stroke}`,
              paintOrder: "stroke fill",
              textShadow: `0 4px 12px ${stroke}, 0 0 6px ${stroke}`,
            }}
          >
            {line}
          </div>
        ))}
      </div>
    </div>
  );
}

export const StockCommercialComposition: React.FC<{ commercial?: Partial<StockCommercialProps> }> = ({ commercial = {} }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const palette: StockPalette = commercial.palette || { deep: "#0b0620", mid: "#2a1160", accent: "#7df9ff", accent2: "#ff6ec7" };
  const pattern = commercial.pattern || "holo-sweep";
  const seconds = commercial.seconds || 10;
  const seedText = commercial.seedText || "cards-holo-sweep-1";
  const fontScale = Number(commercial.fontScale) || 1;
  const motion = Number(commercial.motion) || 1;
  const segments = Array.isArray(commercial.segments) ? commercial.segments : [];
  const segmentSeconds = Math.max(1, Number(commercial.segmentSeconds) || 3);
  const introFrames = Math.round(1.5 * fps);
  const outroFrames = Math.round(1.5 * fps);

  const activeIndex = Math.min(
    Math.max(0, segments.length - 1),
    Math.floor(Math.max(0, frame - introFrames) / Math.round(segmentSeconds * fps))
  );
  const segment = segments[activeIndex] || null;

  const introOpacity = interpolate(frame, [0, 10, introFrames - 12, introFrames], [0, 1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const outroStart = Math.max(0, Math.round((Number(commercial.totalSeconds) || 0) * fps) - outroFrames);
  const outroOpacity = interpolate(frame, [outroStart, outroStart + 12], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill style={{ backgroundColor: palette.deep, fontFamily: "Arial, sans-serif", overflow: "hidden" }}>
      {commercial.backgroundStaticPath ? (
        <AbsoluteFill>
          <Loop durationInFrames={Math.max(1, Math.floor((seconds * fps) / motion))}>
            <OffthreadVideo src={staticFile(commercial.backgroundStaticPath)} playbackRate={motion} muted style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          </Loop>
        </AbsoluteFill>
      ) : (
        <AbsoluteFill>
          <StockPatternLayer pattern={pattern} palette={palette} seconds={seconds / motion} seedText={seedText} safeArea={segment?.safeArea} />
        </AbsoluteFill>
      )}

      {segment ? <SegmentView segment={segment} palette={palette} visible fontScale={fontScale} motion={motion} /> : null}

      {commercial.introText ? (
        <div
          style={{
            position: "absolute",
            top: 150,
            left: 0,
            right: 0,
            textAlign: "center",
            opacity: introOpacity,
            transform: `translateY(${interpolate(frame, [0, 14], [26, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })}px)`,
          }}
        >
          <span
            style={{
              display: "inline-block",
              backgroundColor: palette.accent,
              color: "#14100a",
              fontWeight: 900,
              fontSize: commercial.introSize || 46,
              letterSpacing: 2,
              whiteSpace: "nowrap",
              padding: "16px 42px",
              borderRadius: 999,
              boxShadow: "0 14px 36px rgba(0,0,0,0.55)",
              textTransform: "uppercase",
            }}
          >
            {commercial.introText}
          </span>
        </div>
      ) : null}

      {segment ? (
        <div style={{ position: "absolute", left: 60, right: 60, top: 1530, textAlign: "center" }}>
          <div style={{ color: "#ffffff", fontWeight: 900, fontSize: Math.round(54 * fontScale), lineHeight: 1.12, textShadow: "0 4px 22px rgba(0,0,0,0.85)", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
            {segment.title}
          </div>
          <div style={{ marginTop: 18, display: "flex", justifyContent: "center", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
            {segment.priceText ? (
              <span style={{ backgroundColor: palette.accent2, color: "#14100a", fontWeight: 900, fontSize: Math.round(38 * fontScale), padding: "10px 30px", borderRadius: 14 }}>
                {segment.priceText}
              </span>
            ) : null}
            {segment.shippingLine ? (
              <span style={{ color: palette.accent, fontWeight: 800, fontSize: Math.round(32 * fontScale), textShadow: "0 2px 12px rgba(0,0,0,0.8)" }}>{segment.shippingLine}</span>
            ) : null}
          </div>
        </div>
      ) : null}

      {commercial.outroText ? (
        <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", opacity: outroOpacity, pointerEvents: "none" }}>
          <div
            style={{
              backgroundColor: "rgba(8,8,16,0.72)",
              border: `4px solid ${palette.accent}`,
              borderRadius: 28,
              padding: "34px 54px",
              color: "#ffffff",
              fontWeight: 900,
              fontSize: Math.round(52 * fontScale),
              maxWidth: 960,
              textAlign: "center",
              boxShadow: "0 24px 60px rgba(0,0,0,0.7)",
            }}
          >
            {commercial.outroText}
          </div>
        </div>
      ) : null}

      {commercial.banner ? <BannerView banner={commercial.banner} palette={palette} totalSeconds={Number(commercial.totalSeconds) || 0} /> : null}
      {commercial.captions && Array.isArray(commercial.captions.cues) && commercial.captions.cues.length ? (
        <CaptionsOverlay captions={commercial.captions} />
      ) : null}
      {commercial.audioStaticPath ? (
        <Audio src={staticFile(commercial.audioStaticPath)} />
      ) : commercial.audioSrc ? (
        <Audio src={commercial.audioSrc} />
      ) : null}
    </AbsoluteFill>
  );
};

export const defaultStockCommercialProps: StockCommercialProps = {
  pattern: "holo-sweep",
  palette: { deep: "#0b0620", mid: "#2a1160", accent: "#7df9ff", accent2: "#ff6ec7" },
  seconds: 10,
  seedText: "cards-holo-sweep-1",
  backgroundStaticPath: null,
  introText: "Trading card drop",
  outroText: "New cards every week",
  segmentSeconds: 6,
  totalSeconds: 9,
  segments: [],
};

export const defaultStockBackgroundProps: StockBackgroundProps = {
  pattern: "holo-sweep",
  palette: { deep: "#0b0620", mid: "#2a1160", accent: "#7df9ff", accent2: "#ff6ec7" },
  seconds: 10,
  seedText: "cards-holo-sweep-1",
};
