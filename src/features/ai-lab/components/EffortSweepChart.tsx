import { useId, useMemo } from 'react';
import { cheapestGoodEffort, type EffortSweep, type EffortSweepPoint } from '../lib/effortSweep';

/**
 * Categorical slots in fixed order (validated light/dark pairs); a model keeps
 * its slot by entry order, and models past the eighth are listed in the table
 * only.
 */
const SERIES = [
  'light-dark(#257de0, #338ced)',
  'light-dark(#f47230, #e76624)',
  'light-dark(#00b894, #00a888)',
  'light-dark(#f2a600, #d28e05)',
  'light-dark(#ee7fac, #e24d8b)',
  'light-dark(#008a17, #0aac23)',
  'light-dark(#6a4ce2, #9887ef)',
  'light-dark(#8c6d4f, #b08d6c)',
];

const W = 520;
const H = 240;
const PAD = { top: 12, right: 16, bottom: 36, left: 44 };

const formatX = (axis: EffortSweep['axis'], value: number): string =>
  axis === 'cost'
    ? `$${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`
    : value >= 1000
      ? `${(value / 1000).toFixed(1)}K`
      : String(Math.round(value));

const pointText = (axis: EffortSweep['axis'], p: EffortSweepPoint): string =>
  `${p.label} · ${p.effort}: ${Math.round(p.passRate * 100)}% pass, ${
    axis === 'cost'
      ? formatX('cost', p.costUSD ?? 0)
      : `${formatX('tokens', p.outputTokens)} tokens`
  }`;

const xOf = (axis: EffortSweep['axis'], p: EffortSweepPoint): number =>
  axis === 'cost' ? (p.costUSD ?? 0) : p.outputTokens;

/**
 * Quality (pass rate) against cost, one line per model through its effort
 * levels. Falls back to output tokens on the x-axis when any cost is unknown,
 * so a priced and an unpriced model never share a misleading dollar axis.
 */
export function EffortSweepChart({ sweep }: { sweep: EffortSweep }) {
  const titleId = useId();
  const series = useMemo(() => {
    const byModel = new Map<string, EffortSweepPoint[]>();
    for (const p of sweep.points) byModel.set(p.modelKey, [...(byModel.get(p.modelKey) ?? []), p]);
    return [...byModel.entries()].slice(0, SERIES.length);
  }, [sweep.points]);
  const best = useMemo(() => cheapestGoodEffort(sweep), [sweep]);
  if (sweep.efforts.length < 2 || sweep.points.length === 0) return null;

  const maxX = Math.max(...sweep.points.map((p) => xOf(sweep.axis, p)), 0) || 1;
  const sx = (v: number) => PAD.left + (v / maxX) * (W - PAD.left - PAD.right);
  const sy = (rate: number) => PAD.top + (1 - rate) * (H - PAD.top - PAD.bottom);
  const xTicks = [0, maxX / 2, maxX];
  const axisLabel = sweep.axis === 'cost' ? 'Cost of the run (USD)' : 'Output tokens';

  return (
    <section
      className="mt-4 rounded-sp-card border border-sp-line bg-sp-surface p-3"
      aria-labelledby={titleId}
    >
      <h3 id={titleId} className="sp-label mb-1">
        Effort sweep: quality against {sweep.axis === 'cost' ? 'cost' : 'output tokens'}
      </h3>
      <p className="mb-2 text-sp-11 text-sp-muted">
        The latest finished run at each effort ({sweep.efforts.join(', ')}).
        {sweep.axis === 'tokens' ? ' Some costs are unknown, so the x-axis shows tokens.' : ''}
      </p>
      <div className="mb-2 flex flex-wrap gap-3 text-sp-11 text-sp-text">
        {series.map(([key, pts], i) => (
          <span key={key} className="inline-flex items-center gap-1">
            <span
              aria-hidden
              className="inline-block h-2 w-3 rounded-full"
              style={{ background: SERIES[i] }}
            />
            {pts[0]?.label ?? key}
          </span>
        ))}
      </div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full max-w-[40rem]"
          role="img"
          aria-label={`Pass rate against ${axisLabel.toLowerCase()} for each effort level; the table below has the values.`}
        >
          {[0, 0.5, 1].map((r) => (
            <g key={r}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={sy(r)}
                y2={sy(r)}
                stroke="var(--sp-line)"
                strokeWidth={1}
              />
              <text
                x={PAD.left - 6}
                y={sy(r) + 4}
                textAnchor="end"
                fontSize={10}
                fill="var(--sp-text-muted)"
              >
                {Math.round(r * 100)}%
              </text>
            </g>
          ))}
          {xTicks.map((t) => (
            <text
              key={t}
              x={sx(t)}
              y={H - PAD.bottom + 14}
              textAnchor="middle"
              fontSize={10}
              fill="var(--sp-text-muted)"
            >
              {formatX(sweep.axis, t)}
            </text>
          ))}
          <text x={W / 2} y={H - 4} textAnchor="middle" fontSize={10} fill="var(--sp-text-muted)">
            {axisLabel}
          </text>
          {series.map(([key, pts], i) => (
            <g key={key}>
              <polyline
                fill="none"
                stroke={SERIES[i]}
                strokeWidth={2}
                points={pts.map((p) => `${sx(xOf(sweep.axis, p))},${sy(p.passRate)}`).join(' ')}
              />
              {pts.map((p) => (
                <g key={p.effort}>
                  <title>{pointText(sweep.axis, p)}</title>
                  <circle
                    cx={sx(xOf(sweep.axis, p))}
                    cy={sy(p.passRate)}
                    r={10}
                    fill="transparent"
                  />
                  <circle
                    cx={sx(xOf(sweep.axis, p))}
                    cy={sy(p.passRate)}
                    r={4}
                    fill={SERIES[i]}
                    stroke="var(--sp-solid)"
                    strokeWidth={2}
                  />
                </g>
              ))}
            </g>
          ))}
        </svg>
      </div>
      <table className="mt-2 w-full text-sp-11">
        <thead>
          <tr className="border-b border-sp-line text-left text-sp-muted">
            <th className="py-1 pr-2 font-medium">Model</th>
            <th className="py-1 pr-2 font-medium">Effort</th>
            <th className="py-1 pr-2 text-right font-medium">Pass rate</th>
            <th className="py-1 pr-2 text-right font-medium">Cost</th>
            <th className="py-1 text-right font-medium">Output tokens</th>
          </tr>
        </thead>
        <tbody>
          {sweep.points.map((p) => (
            <tr key={`${p.modelKey}|${p.effort}`} className="border-b border-sp-line">
              <td className="py-1 pr-2 text-sp-text">{p.label}</td>
              <td className="py-1 pr-2">
                {p.effort}
                {best.get(p.modelKey) === p.effort ? (
                  <span className="ml-1 text-sp-muted">(lowest effort near the best score)</span>
                ) : null}
              </td>
              <td className="py-1 pr-2 text-right tabular-nums">{Math.round(p.passRate * 100)}%</td>
              <td className="py-1 pr-2 text-right tabular-nums">
                {p.costUSD === null ? 'unknown' : formatX('cost', p.costUSD)}
              </td>
              <td className="py-1 text-right tabular-nums">{p.outputTokens}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
