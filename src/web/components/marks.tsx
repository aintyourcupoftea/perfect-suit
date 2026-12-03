import { useId } from 'react';
import { Link } from 'react-router';
import type { Band, EngineStatus } from '../../shared/gap.ts';

/** The brand mark: a trig point standing on two contour lines. */
export function BrandMark({ className = 'brand-mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 30 30" aria-hidden="true">
      <path d="M2 25.5c5.5-2.6 9.8-2.4 14.6-.6 4.4 1.6 7.6 1.4 11.4-.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity="0.5" />
      <path d="M5 21.2c4-1.8 7.6-1.6 11-.3 3.2 1.2 5.8 1 9-.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" opacity="0.75" />
      <path d="M15 3.2 24 19H6Z" fill="none" stroke="var(--brand-mark, var(--accent))" strokeWidth="2.2" strokeLinejoin="round" />
      <circle cx="15" cy="13.6" r="2.3" fill="var(--brand-mark, var(--accent))" />
    </svg>
  );
}

const SCALE_TICKS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
const W = 1000;

/** The terrain's elevation at a gap value: always rising, so further from the role is always higher ground. */
function elevation(v: number, low: number, high: number): number {
  const t = Math.min(100, Math.max(0, v)) / 100;
  // Gentle foothills, then a steeper climb: the far end of the scale reads as mountains.
  return low + (high - low) * (0.62 * t + 0.38 * t * t * t);
}

/** Layer tints by gap: greens up to the limit, buff to brown above it. */
function tintBands(threshold: number): Array<{ from: number; to: number; fill: string }> {
  const greens = ['var(--tint-g1)', 'var(--tint-g2)', 'var(--tint-g3)'];
  const browns = ['var(--tint-b1)', 'var(--tint-b2)', 'var(--tint-b3)', 'var(--tint-b4)', 'var(--tint-b5)'];
  const t = Math.min(100, Math.max(0, threshold));
  const out = greens.map((fill, i) => ({ from: (t * i) / greens.length, to: (t * (i + 1)) / greens.length, fill }));
  const rest = 100 - t;
  return out.concat(browns.map((fill, i) => ({ from: t + (rest * i) / browns.length, to: t + (rest * (i + 1)) / browns.length, fill })));
}

/**
 * The one measuring scale, identical on every surface, drawn as terrain: the
 * 0-100% gap is a cross-section that climbs away from a perfect fit, tinted
 * green up to the user's limit (a bold index contour) and buff to brown above
 * it. The score is a trig point on the slope; the plausible range is a survey
 * bracket above it; a role over the limit shows the route back down to it.
 * Fixed scale so fittings compare at a glance.
 */
export function MeasureStrip({
  score,
  range,
  threshold,
  band,
  size = 'full',
  animate = false,
  route,
}: {
  score: number;
  range?: { min: number; max: number };
  threshold: number;
  band: Band;
  size?: 'full' | 'mini';
  /** The growth plan as waypoints: the gap after each step, in plan order. */
  route?: Array<{ at: number; n: number }>;
  /** Let the trig point settle onto the slope once. Its position is always the true value. */
  animate?: boolean;
}) {
  const motion = animate && typeof window !== 'undefined' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const full = size === 'full';
  const H = full ? 112 : 18;
  const low = full ? 14 : 4;
  const high = full ? 108 : 17;
  const x = (v: number): number => (Math.min(100, Math.max(0, v)) / 100) * W;
  const y = (v: number): number => H - elevation(v, low, high);
  const outside = band === 'outside' || score > threshold;
  const id = useId().replace(/:/g, '');
  const ridge = Array.from({ length: 51 }, (_, i) => i * 2).map((v) => `${x(v).toFixed(1)} ${y(v).toFixed(2)}`);
  const profile = `M${ridge.join(' L')}`;
  const area = `${profile} L${W} ${H} L0 ${H} Z`;
  const label = `Gap ${score}%${range ? `, plausible range ${range.min} to ${range.max}%` : ''}; your limit is ${threshold}%.`;
  const tints = (
    <g clipPath={`url(#t${id})`}>
      {tintBands(threshold).map((b) => (
        <rect key={b.from} x={x(b.from)} y="0" width={Math.max(0, x(b.to) - x(b.from)) + 0.5} height={H} fill={b.fill} />
      ))}
    </g>
  );
  if (!full) {
    return (
      <svg className="mini-terrain" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
        <defs>
          <clipPath id={`t${id}`}>
            <path d={area} />
          </clipPath>
        </defs>
        <rect x="0" y="0" width={W} height={H} fill="var(--ground-2)" />
        {tints}
        <line x1={x(threshold)} x2={x(threshold)} y1="0" y2={H} stroke="var(--accent)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
        <line x1={x(score)} x2={x(score)} y1="0" y2={H} stroke={outside ? 'var(--bad)' : 'var(--ink)'} strokeWidth="3" vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }
  const PAD = 22; // room above the strip for the limit label
  const sy = y(score);
  // The way down: through each growth-plan waypoint, or straight back to the limit when there is no plan to follow.
  const stops = route && route.length > 0 ? route.map((w) => Math.max(0, Math.min(score, w.at))) : outside ? [threshold] : [];
  const end = stops.length > 0 ? Math.min(...stops) : score;
  const path =
    stops.length > 0 && end < score
      ? `M${Array.from({ length: 31 }, (_, i) => score - ((score - end) * i) / 30)
          .map((v) => `${x(v).toFixed(1)} ${(y(v) - 7).toFixed(2)}`)
          .join(' L')}`
      : null;
  const waypoints = route && route.length > 0 ? stops : [];
  const strip = (
    <svg className="measure-strip" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label} style={{ height: H }}>
      <defs>
        <clipPath id={`t${id}`}>
          <path d={area} />
        </clipPath>
      </defs>
      {tints}
      {/* contours every 10 points */}
      <g clipPath={`url(#t${id})`}>
        {SCALE_TICKS.slice(1, -1).map((t) => (
          <line key={t} x1={x(t)} x2={x(t)} y1="0" y2={H} stroke="var(--contour)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        ))}
      </g>
      <path d={profile} fill="none" stroke="var(--profile-line)" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
      <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} stroke="var(--rule-strong)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      {/* the plausible range: a survey bracket above the slope */}
      {range && range.max > range.min && (
        <g stroke="var(--ink-2)" strokeWidth="1.25" vectorEffect="non-scaling-stroke" fill="none">
          <path d={`M${x(range.min)} ${sy - 22} V${sy - 28} H${x(range.max)} V${sy - 22}`} vectorEffect="non-scaling-stroke" />
        </g>
      )}
      {/* the route back down to the limit, when the role sits above it */}
      {path && <path d={path} fill="none" stroke="var(--accent)" strokeWidth="1.8" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />}
      {/* the limit: a bold index contour, full height */}
      <line x1={x(threshold)} x2={x(threshold)} y1={-PAD + 14} y2={H} stroke="var(--accent)" strokeWidth="3.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
  // Text and the trig point live in HTML so they never stretch with the scale's width.
  const nearRight = threshold > 82;
  return (
    <div className="measure-wrap">
      <span className="measure-limit" style={nearRight ? { right: `${100 - threshold}%`, marginRight: 9 } : { left: `${threshold}%`, marginLeft: 9 }}>
        Your limit {threshold}%
      </span>
      {strip}
      <svg
        className={`trig ${outside ? 'is-outside' : ''} ${motion ? 'trig-settle' : ''}`}
        viewBox="0 0 22 20"
        aria-hidden="true"
        style={{ left: `${Math.min(100, Math.max(0, score))}%`, top: PAD + sy - 17 }}
      >
        <path d="M11 1.5 20.5 18.5H1.5Z" fill="currentColor" stroke="var(--ground-1)" strokeWidth="1.5" strokeLinejoin="round" />
        <circle cx="11" cy="12.4" r="2.2" fill="var(--ground-1)" />
      </svg>
      {waypoints.map((v, i) => (
        <span key={i} className="waypoint" aria-hidden="true" style={{ left: `${v}%`, top: PAD + y(v) - 7 }}>
          {route![i]!.n}
        </span>
      ))}
      <div className="measure-ticks" aria-hidden="true">
        {SCALE_TICKS.map((t) => (
          <span key={t} style={{ left: `${t}%`, transform: t === 0 ? 'none' : t === 100 ? 'translateX(-100%)' : 'translateX(-50%)' }}>
            {t}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * The fitting room on one slope: every measured job as a trig point on the
 * same terrain, so they compare at a glance. The index contour follows the
 * limit it is given, so a limit being dragged moves it live.
 */
export function TerrainMap({
  points,
  threshold,
  active,
  onActive,
}: {
  points: Array<{ id: string; score: number; label: string; href: string }>;
  threshold: number;
  active: string | null;
  onActive: (id: string | null) => void;
}) {
  const H = 112;
  const x = (v: number): number => (Math.min(100, Math.max(0, v)) / 100) * W;
  const y = (v: number): number => H - elevation(v, 14, 108);
  const id = useId().replace(/:/g, '');
  const ridge = Array.from({ length: 51 }, (_, i) => i * 2).map((v) => `${x(v).toFixed(1)} ${y(v).toFixed(2)}`);
  const profile = `M${ridge.join(' L')}`;
  const area = `${profile} L${W} ${H} L0 ${H} Z`;
  const PAD = 22;
  const nearRight = threshold > 82;
  return (
    <div className="measure-wrap terrain-map">
      <span className="measure-limit" style={nearRight ? { right: `${100 - threshold}%`, marginRight: 9 } : { left: `${threshold}%`, marginLeft: 9 }}>
        Your limit {threshold}%
      </span>
      <svg className="measure-strip" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" style={{ height: H }}>
        <defs>
          <clipPath id={`m${id}`}>
            <path d={area} />
          </clipPath>
        </defs>
        <g clipPath={`url(#m${id})`}>
          {tintBands(threshold).map((b) => (
            <rect key={b.from} x={x(b.from)} y="0" width={Math.max(0, x(b.to) - x(b.from)) + 0.5} height={H} fill={b.fill} style={{ transition: 'x 160ms, width 160ms' }} />
          ))}
          {SCALE_TICKS.slice(1, -1).map((t) => (
            <line key={t} x1={x(t)} x2={x(t)} y1="0" y2={H} stroke="var(--contour)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          ))}
        </g>
        <path d={profile} fill="none" stroke="var(--profile-line)" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} stroke="var(--rule-strong)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        <line x1={x(threshold)} x2={x(threshold)} y1={-PAD + 14} y2={H} stroke="var(--accent)" strokeWidth="3.5" vectorEffect="non-scaling-stroke" />
      </svg>
      <ul className="list-plain" aria-label="Measured jobs on the gap scale">
        {points.map((p) => {
          const out = p.score > threshold;
          const on = active === p.id;
          return (
            <li key={p.id}>
              <Link
                to={p.href}
                className={`trig trig-link ${out ? 'is-outside' : ''} ${on ? 'is-active' : ''}`}
                style={{ left: `${Math.min(100, Math.max(0, p.score))}%`, top: PAD + y(p.score) - 17 }}
                aria-label={`${p.label}: gap ${p.score}%${out ? ', above your limit' : ', within your limit'}`}
                onMouseEnter={() => onActive(p.id)}
                onMouseLeave={() => onActive(null)}
                onFocus={() => onActive(p.id)}
                onBlur={() => onActive(null)}
              >
                <svg viewBox="0 0 22 20" aria-hidden="true">
                  <path d="M11 1.5 20.5 18.5H1.5Z" fill="currentColor" stroke="var(--ground-1)" strokeWidth="1.5" strokeLinejoin="round" />
                  <circle cx="11" cy="12.4" r="2.2" fill="var(--ground-1)" />
                </svg>
                {on && <span className="trig-tip">{p.label} · {p.score}%</span>}
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="measure-ticks" aria-hidden="true">
        {SCALE_TICKS.map((t) => (
          <span key={t} style={{ left: `${t}%`, transform: t === 0 ? 'none' : t === 100 ? 'translateX(-100%)' : 'translateX(-50%)' }}>
            {t}
          </span>
        ))}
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
 * hollow = not in profile, slashed = not met. A water-blue ring marks anything
 * the user stated themselves.
 */
export function EvidenceMark({ status, share = 8, mine = false, title }: { status: EngineStatus; share?: number; mine?: boolean; title?: string }) {
  const d = rampSize(share);
  const box = 22;
  const c = box / 2;
  const r = d / 2;
  const ink = status === 'contradicted' || status === 'user_denied' ? 'var(--bad)' : status === 'demonstrated' || status === 'user_confirmed' ? 'var(--ok)' : 'var(--ink-2)';
  return (
    <svg width={box} height={box} viewBox={`0 0 ${box} ${box}`} role="img" aria-label={title ?? status} style={{ flex: 'none', display: 'block' }}>
      {mine && <circle cx={c} cy={c} r={r + 3.5} fill="none" stroke="var(--water)" strokeWidth="1.4" />}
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
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--water)" strokeWidth="1.2" />
        <path d="M4.8 8.3 7 10.4 11.3 5.8" fill="none" stroke="var(--water)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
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
