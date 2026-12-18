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
    expect(screen.getByRole('heading', { name: /quality against cost/i })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /pass rate against cost/i })).toBeInTheDocument();
    expect(screen.getAllByText('Model A').length).toBeGreaterThan(1);
    expect(screen.getByText('$0.0040')).toBeInTheDocument();
    expect(screen.getAllByText('$0.25').length).toBeGreaterThan(0);
    expect(screen.getByText(/lowest effort near the best score/)).toBeInTheDocument();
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
    expect(screen.getByText(/x-axis shows tokens/)).toBeInTheDocument();
    expect(screen.getByText('unknown')).toBeInTheDocument();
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
