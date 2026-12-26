import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { EffortSweep } from '../../lib/effortSweep';
import { EffortSweepChart } from '../EffortSweepChart';

const point = (effort: 'low' | 'high', passRate: number, costUSD: number | null) => ({
  effort,
  modelKey: 'p:a',
  label: 'Model A',
  passRate,
  cells: 4,
  costUSD,
  outputTokens: 1500,
  runId: effort,
});

describe('EffortSweepChart', () => {
  it('draws the sweep with a legend and a table of every value', () => {
    const sweep: EffortSweep = {
      efforts: ['low', 'high'],
      axis: 'cost',
      points: [point('low', 0.5, 0.004), point('high', 1, 0.25)],
    };
    render(<EffortSweepChart sweep={sweep} />);
    expect(screen.getByRole('heading', { name: 'Pass rate by effort level' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /pass rate against cost/i })).toBeInTheDocument();
    expect(screen.getAllByText('Model A')).toHaveLength(2);
    expect(screen.getByText('$0.0040')).toBeInTheDocument();
    expect(screen.getAllByText('$0.25').length).toBeGreaterThan(0);
    expect(screen.getByText(/Lowest near the best pass rate/)).toBeInTheDocument();
  });

  it('names the models only when there are several, and marks a single point', () => {
    const { container } = render(
      <EffortSweepChart
        sweep={{
          efforts: ['low', 'high'],
          axis: 'cost',
          points: [
            point('low', 0.5, 0.004),
            point('high', 1, 0.25),
            { ...point('high', 0.75, 0.1), modelKey: 'p:b', label: 'Model B' },
          ],
        }}
      />
    );
    expect(container.querySelectorAll('[data-mark]')).toHaveLength(3);
    // Once in the legend, once in the table.
    expect(screen.getAllByText('Model B')).toHaveLength(2);
  });

  it('labels a tokens axis and unknown costs', () => {
    render(
      <EffortSweepChart
        sweep={{
          efforts: ['low', 'high'],
          axis: 'tokens',
          points: [point('low', 1, null), point('high', 1, 0.1)],
        }}
      />
    );
    expect(
      screen.getByRole('img', { name: /pass rate against output tokens/i })
    ).toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    expect(screen.getAllByText('1.5K').length).toBeGreaterThan(0);
  });

  it('draws nothing for a single effort', () => {
    const { container } = render(
      <EffortSweepChart sweep={{ efforts: ['low'], axis: 'cost', points: [point('low', 1, 0)] }} />
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('EffortSweepChart edges', () => {
  it('draws a free sweep on a cost axis, and nothing for one effort', () => {
    const { container, rerender } = render(
      <EffortSweepChart
        sweep={{
          efforts: ['low', 'high'],
          axis: 'cost',
          points: [point('low', 1, 0), point('high', 1, null)],
        }}
      />
    );
    expect(container.querySelector('svg')).not.toBeNull();
    expect(screen.getAllByText('$0.0000').length).toBeGreaterThan(0);
    rerender(
      <EffortSweepChart sweep={{ efforts: ['low'], axis: 'cost', points: [point('low', 1, 0)] }} />
    );
    expect(container.innerHTML).toBe('');
  });
});
