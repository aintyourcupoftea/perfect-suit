import type { Band, EngineStatus } from '../../shared/gap.ts';

/** The brand mark: a limit bar standing on a measured scale. */
export function BrandMark({ className = 'brand-mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 26 26" aria-hidden="true">
      <rect x="1" y="19" width="24" height="1.5" fill="currentColor" />
      {[1, 5.6, 10.2, 14.8, 19.4, 24].map((x) => (
        <rect key={x} x={x - 0.5} y="21.5" width="1" height="2.5" fill="currentColor" opacity="0.55" />
      ))}
      <rect x="8.2" y="3" width="3.2" height="17.5" fill="var(--chalk)" />
    </svg>
  );
}

const SCALE_TICKS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

/**
 * The one measuring scale, identical on every surface: 0-100% gap, the
 * user's limit as a chalk bar, the plausible range as a bracket, the score as
 * a solid marker. Fixed scale so fittings compare at a glance.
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
  /** Draw the score marker in from zero once. The true position is always the base value. */
  animate?: boolean;
}) {
  const motion = animate && typeof window !== 'undefined' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const full = size === 'full';
  const W = 1000;
  const H = full ? 52 : 16; // baseline at 40, ticks hang 9 below it
  const base = full ? 40 : 10;
  const x = (v: number): number => (Math.min(100, Math.max(0, v)) / 100) * W;
  const scoreColor = band === 'outside' ? 'var(--red)' : 'var(--ink)';
  const label = `Gap ${score}%${range ? `, plausible range ${range.min} to ${range.max}%` : ''}; your limit is ${threshold}%.`;
  const strip = (
    <svg className="measure-strip" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label} style={{ height: H }}>
      {/* the fit zone, 0 to the limit */}
      <rect x="0" y={base - (full ? 18 : 6)} width={x(threshold)} height={full ? 18 : 6} fill="rgba(237,235,229,0.06)" />
      <rect x="0" y={base} width={W} height="1" fill="var(--rule-strong)" />
      {full && SCALE_TICKS.map((t) => <rect key={t} x={x(t) - (t === 100 ? 1 : 0)} y={base} width="1" height={t % 50 === 0 ? 9 : 6} fill="var(--ink-3)" />)}
      {range && range.max > range.min && (
        <g>
          <rect x={x(range.min)} y={base - (full ? 9 : 3)} width={Math.max(2, x(range.max) - x(range.min))} height={full ? 2 : 1.5} fill="var(--ink-2)" opacity="0.7" />
          {full && (
            <>
              <rect x={x(range.min)} y={base - 13} width="1" height="10" fill="var(--ink-2)" opacity="0.7" />
              <rect x={x(range.max) - 1} y={base - 13} width="1" height="10" fill="var(--ink-2)" opacity="0.7" />
            </>
          )}
        </g>
      )}
      {/* the limit */}
      <rect x={x(threshold) - (full ? 2 : 1.5)} y={full ? 4 : 0} width={full ? 4 : 3} height={full ? base - 4 + 10 : H} fill="var(--chalk)" />

      {/* the score */}
      <rect x={x(score) - (full ? 3 : 2)} y={full ? base - 26 : 1} width={full ? 6 : 4} height={full ? 33 : H - 2} fill={scoreColor}>
        {motion && <animate attributeName="x" from={-3} to={x(score) - (full ? 3 : 2)} dur="0.9s" calcMode="spline" keySplines="0.16 1 0.3 1" keyTimes="0;1" fill="freeze" />}
      </rect>
    </svg>
  );
  if (!full) return strip;
  // Text lives in HTML so it never stretches with the scale's width.
  const nearRight = threshold > 82;
  return (
    <div className="measure-wrap">
      <span className="measure-limit" style={nearRight ? { right: `${100 - threshold}%`, marginRight: 9 } : { left: `${threshold}%`, marginLeft: 9 }}>
        Your limit {threshold}%
      </span>
      {strip}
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
 * hollow = not in profile, slashed = not met. A chalk ring marks anything the
 * user stated themselves.
 */
export function EvidenceMark({ status, share = 8, mine = false, title }: { status: EngineStatus; share?: number; mine?: boolean; title?: string }) {
  const d = rampSize(share);
  const box = 22;
  const c = box / 2;
  const r = d / 2;
  const ink = status === 'contradicted' || status === 'user_denied' ? 'var(--red)' : status === 'demonstrated' || status === 'user_confirmed' ? 'var(--sage)' : 'var(--ink-2)';
  return (
    <svg width={box} height={box} viewBox={`0 0 ${box} ${box}`} role="img" aria-label={title ?? status} style={{ flex: 'none', display: 'block' }}>
      {mine && <circle cx={c} cy={c} r={r + 3.5} fill="none" stroke="var(--chalk)" strokeWidth="1.2" />}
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
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--sage)" strokeWidth="1.2" />
        <path d="M4.8 8.3 7 10.4 11.3 5.8" fill="none" stroke="var(--sage)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (state === 'fixed') {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--chalk)" strokeWidth="1.2" />
        <path d="M4.8 8.3 7 10.4 11.3 5.8" fill="none" stroke="var(--chalk)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (state === 'warning') {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--chalk)" strokeWidth="1.2" />
        <rect x="7.3" y="4" width="1.4" height="5.2" fill="var(--chalk)" />
        <rect x="7.3" y="10.6" width="1.4" height="1.4" fill="var(--chalk)" />
      </svg>
    );
  }
  if (state === 'fail' || state === 'failed') {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--red)" strokeWidth="1.2" />
        <path d="M5.5 5.5l5 5M10.5 5.5l-5 5" stroke="var(--red)" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (state === 'active') {
    return (
      <svg width={s} height={s} viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="7.25" fill="none" stroke="var(--rule-strong)" strokeWidth="1.2" />
        <path d="M8 0.75 A7.25 7.25 0 0 1 15.25 8" fill="none" stroke="var(--chalk)" strokeWidth="1.6" strokeLinecap="round">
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
