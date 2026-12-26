import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { ScorerConfig } from '../../types';
import { ScorerEditor } from '../ScorerEditor';

let current: ScorerConfig[] = [];
function Harness({ initial }: { initial: ScorerConfig[] }) {
  const [scorers, setScorers] = useState(initial);
  current = scorers;
  return (
    <ScorerEditor
      scorers={scorers}
      modelOptions={[]}
      firstModelRef={undefined}
      onChange={setScorers}
    />
  );
}

const judgeModel = { providerConfigId: 'p', model: 'm' };
const pairwise = (id: string): ScorerConfig => ({
  id,
  kind: 'pairwise',
  judgeModel,
  baseline: 'reference',
  passThreshold: 0.5,
  swapPositions: true,
});
const judge = (id: string): ScorerConfig => ({
  id,
  kind: 'judge',
  judgeModel,
  criteria: [{ name: 'c', rubric: 'r', weight: 1 }],
  passThreshold: 0.7,
  samples: 1,
});

describe('ScorerEditor', () => {
  it('a label acts on its own scorer when two of a kind are configured', () => {
    render(<Harness initial={[pairwise('one'), pairwise('two'), judge('three'), judge('four')]} />);
    fireEvent.click(screen.getAllByText('Judge in both orders')[1]!);
    expect(current.map((s) => (s.kind === 'pairwise' ? s.swapPositions : null))).toEqual([
      true,
      false,
      null,
      null,
    ]);
    fireEvent.click(screen.getAllByText('Must pass')[1]!);
    expect(current[2]).toMatchObject({ criteria: [{ weight: 1 }] });
    expect(current[2]).not.toMatchObject({ criteria: [{ gate: true }] });
    expect(current[3]).toMatchObject({ criteria: [{ gate: true }] });
  });

  it('keeps a half-typed number and never saves an unusable one', () => {
    render(<Harness initial={[judge('one')]} />);
    const weight = screen.getByLabelText('Criterion weight');
    fireEvent.change(weight, { target: { value: '0' } });
    expect(weight).toHaveValue(0);
    expect(current[0]).toMatchObject({ criteria: [{ weight: 1 }] });
    fireEvent.change(weight, { target: { value: '0.5' } });
    expect(current[0]).toMatchObject({ criteria: [{ weight: 0.5 }] });
    fireEvent.change(weight, { target: { value: '' } });
    fireEvent.blur(weight);
    expect(weight).toHaveValue(0.5);

    const samples = screen.getByRole('spinbutton', { name: 'Judge runs per result' });
    fireEvent.change(samples, { target: { value: '9' } });
    expect(current[0]).toMatchObject({ samples: 5 });
    fireEvent.change(samples, { target: { value: '3' } });
    expect(current[0]).toMatchObject({ samples: 3 });
  });
});
