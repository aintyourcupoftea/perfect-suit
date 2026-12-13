import type { CSSProperties } from 'react';
import type { Band, EngineStatus } from '../../shared/gap.ts';

/** The brand mark: a suit's V neckline and its button, on an indigo tile. */
export function BrandMark({ className = 'brand-mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="var(--accent)" />
      <path d="M9.2 8.6 16 19.4l6.8-10.8" fill="none" stroke="#fff" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="24.2" r="1.9" fill="#fff" />
    </svg>
  );
}

const SCALE_TICKS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
const clamp = (v: number): number => Math.min(100, Math.max(0, v));

/** One colour per band, the same on every surface: green well within, indigo within, amber at the limit, red above it. */
function bandClass(band: Band, score: number, threshold: number): string {
  if (band === 'outside' || score > threshold) return 'is-outside';
  if (band === 'strong') return 'is-strong';
  if (band === 'at_limit') return 'is-limit';
  return '';
}

function motionAllowed(animate: boolean): boolean {
  return animate && typeof window !== 'undefined' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function gapLabel(score: number, threshold: number, range?: { min: number; max: number }): string {
  const where = score > threshold ? 'above' : 'within';
  return `Gap ${score}%${range && range.max > range.min ? `, plausible range ${range.min} to ${range.max}%` : ''}, ${where} your ${threshold}% limit.`;
}

/**
 * The gap on its fixed 0–100 scale, identical on every surface: the bar fills
 * as far as the gap reaches, the zone up to your limit is tinted, and the limit
 * itself is a tick. A full meter also shows the plausible range as a bracket;
 * a mini meter is the list form.
 */
export function MeasureStrip({
  score,
  range,
  threshold,
  band,
  size = 'full',
  animate = false,
}: {
  score: number;
  range?: { min: number; max: number };
  threshold: number;
  band: Band;
  size?: 'full' | 'mini';
  /** Let the bar fill once. Its length is always the true value. */
  animate?: boolean;
}) {
  const cls = bandClass(band, score, threshold);
  const label = gapLabel(score, threshold, range);
  if (size === 'mini') {
    return (
      <span className={`gap-bar ${cls}`} role="img" aria-label={label}>
        <span className="gap-bar-fill" style={{ width: `${clamp(score)}%` }} />
        <span className="gap-bar-limit" style={{ left: `${clamp(threshold)}%` }} />
      </span>
    );
  }
  const nearRight = threshold > 82;
  return (
    <div className={`meter ${cls} ${motionAllowed(animate) ? 'meter-draw' : ''}`} role="img" aria-label={label}>
      <span className="meter-limit-label" style={nearRight ? { right: `${100 - threshold}%`, marginRight: 8 } : { left: `${threshold}%`, marginLeft: 8 }}>
        Your limit {threshold}%
      </span>
      <div className="meter-track" aria-hidden="true">
        <span className="meter-zone" style={{ width: `${clamp(threshold)}%` }} />
        <span className="meter-fill" style={{ width: `${clamp(score)}%` }} />
      </div>
      {range && range.max > range.min && <span className="meter-range" aria-hidden="true" style={{ left: `${clamp(range.min)}%`, width: `${clamp(range.max) - clamp(range.min)}%` }} />}
      <span className="meter-limit" aria-hidden="true" style={{ left: `${clamp(threshold)}%` }} />
      <span className="meter-score" aria-hidden="true" style={{ left: `${clamp(score)}%` }} />
      <div className="meter-ticks" aria-hidden="true">
        {SCALE_TICKS.map((t) => (
          <span key={t} className={t === threshold ? 'is-limit' : undefined} style={{ left: `${t}%`, transform: t === 0 ? 'none' : t === 100 ? 'translateX(-100%)' : 'translateX(-50%)' }}>
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * The gap as a ring for the head of a fit report: the arc reaches as far as the
 * gap, and a tick on the ring marks your limit, so "under the line" reads at a glance.
 */
export function GapRing({
  score,
  threshold,
  band,
  size = 148,
  animate = false,
  label = 'gap',
  className = '',
}: {
  score: number;
  threshold: number;
  band: Band;
  size?: number;
  animate?: boolean;
  label?: string;
  className?: string;
}) {
  const r = 42;
  const C = 2 * Math.PI * r;
  const arc = (clamp(score) / 100) * C;
  const a = (clamp(threshold) / 100) * 2 * Math.PI;
  const tick = (d: number) => `${(50 + (r + d) * Math.cos(a)).toFixed(2)} ${(50 + (r + d) * Math.sin(a)).toFixed(2)}`;
  return (
    <div
      className={`gap-ring ${bandClass(band, score, threshold)} ${motionAllowed(animate) ? 'gap-ring-draw' : ''} ${className}`.trim()}
      style={{ '--ring-size': `${size}px` } as CSSProperties}
      role="img"
      aria-label={gapLabel(score, threshold)}
    >
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="gap-ring-track" cx="50" cy="50" r={r} fill="none" strokeWidth="9" />
        {score > 0 && <circle className="gap-ring-arc" cx="50" cy="50" r={r} fill="none" strokeWidth="9" strokeLinecap="round" strokeDasharray={`${arc.toFixed(2)} ${C.toFixed(2)}`} />}
        <path className="gap-ring-limit" d={`M${tick(-8.5)} L${tick(8.5)}`} strokeWidth="2.6" strokeLinecap="round" />
      </svg>
      <div className="gap-ring-text" aria-hidden="true">
        <div className="gap-ring-value">
          {score}
          <sup>%</sup>
        </div>
        <div className="gap-ring-label">{label}</div>
      </div>
    </div>
  );
}

const RAMP = [7, 9, 11, 13];

/** Mark size on a fixed ramp by the requirement's share of total weight. */
export function rampSize(share: number): number {
  if (share >= 12) return RAMP[3]!;
  if (share >= 8) return RAMP[2]!;
  if (share >= 4) return RAMP[1]!;
  return RAMP[0]!;
}

/**
 * Evidence marks: solid = demonstrated, half = partial, dotted = implied,
 * hollow = not in profile, slashed = not met. An indigo ring marks anything the
 * user stated themselves.
 */
export function EvidenceMark({ status, share = 8, mine = false, title }: { status: EngineStatus; share?: number; mine?: boolean; title?: string }) {
  const d = rampSize(share);
  const box = 22;
  const c = box / 2;
  const r = d / 2;
  const ink = status === 'contradicted' || status === 'user_denied' ? 'var(--bad-fill)' : status === 'demonstrated' || status === 'user_confirmed' ? 'var(--ok-fill)' : 'var(--ink-2)';
  return (
    <svg width={box} height={box} viewBox={`0 0 ${box} ${box}`} role="img" aria-label={title ?? status} style={{ flex: 'none', display: 'block' }}>
      {mine && <circle cx={c} cy={c} r={r + 3.5} fill="none" stroke="var(--accent)" strokeWidth="1.4" />}
      {(status === 'demonstrated' || status === 'user_confirmed') && <circle cx={c} cy={c} r={r} fill={ink} />}
      {(status === 'partial' || status === 'user_limited') && (
        <>
          <circle cx={c} cy={c} r={r - 0.6} fill="none" stroke={ink} strokeWidth="1.2" />
          <path d={`M ${c} ${c - r} A ${r} ${r} 0 0 0 ${c} ${c + r} Z`} fill={ink} />
        </>
      )}
      {status === 'inferred' && <circle cx={c} cy={c} r={r - 0.6} fill="none" stroke={ink} strokeWidth="1.3" strokeDasharray="2 2.2" />}
      {status === 'unknown' && <circle cx={c} cy={c} r={r - 0.6} fill="none" stroke={ink} strokeWidth="1.2" />}
      {(status === 'contradicted' || status === 'user_denied') && (
        <>
          <circle cx={c} cy={c} r={r - 0.6} fill="none" stroke={ink} strokeWidth="1.2" />
          <line x1={c - r} y1={c + r} x2={c + r} y2={c - r} stroke={ink} strokeWidth="1.4" />
        </>
      )}
    </svg>
  );
}

/** Small drawn state glyphs for check lists and stages (no unicode stand-ins). */
export function StateGlyph({ state }: { state: 'pass' | 'fixed' | 'warning' | 'fail' | 'pending' | 'active' | 'done' | 'skipped' | 'failed' }) {
  const s = 16;
  if (state === 'pass' || state === 'done') {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--ok)" strokeWidth="1.2" />
        <path d="M4.8 8.3 7 10.4 11.3 5.8" fill="none" stroke="var(--ok)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (state === 'fixed') {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--accent)" strokeWidth="1.2" />
        <path d="M4.8 8.3 7 10.4 11.3 5.8" fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (state === 'warning') {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--warn)" strokeWidth="1.2" />
        <rect x="7.3" y="4" width="1.4" height="5.2" fill="var(--warn)" />
        <rect x="7.3" y="10.6" width="1.4" height="1.4" fill="var(--warn)" />
      </svg>
    );
  }
  if (state === 'fail' || state === 'failed') {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--bad)" strokeWidth="1.2" />
        <path d="M5.5 5.5l5 5M10.5 5.5l-5 5" stroke="var(--bad)" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (state === 'active') {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--rule-strong)" strokeWidth="1.2" />
        <path d="M8 0.75 A7.25 7.25 0 0 1 15.25 8" fill="none" stroke="var(--accent)" strokeWidth="1.6" strokeLinecap="round">
          <animateTransform attributeName="transform" type="rotate" from="0 8 8" to="360 8 8" dur="1s" repeatCount="indefinite" />
        </path>
      </svg>
    );
  }
  return (
    <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--rule-strong)" strokeWidth="1.2" strokeDasharray={state === 'skipped' ? '2 2' : undefined} />
    </svg>
  );
}
