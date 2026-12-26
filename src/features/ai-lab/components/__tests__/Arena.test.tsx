import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useAiLabStore } from '../../store/useAiLabStore';
import { useAiLabUiStore } from '../../store/useAiLabUiStore';
import { useArenaStore } from '../../store/useArenaStore';
import type { ArenaMatch, ArenaRun } from '../../types';
import { Arena } from '../Arena';

const match = (winner: ArenaMatch['winner'], extra: Partial<ArenaMatch> = {}) =>
  ({ a: 'p:a', b: 'p:b', winner, ...extra }) as ArenaMatch;
const RUN = {
  id: 'r',
  datasetId: 'd',
  datasetName: 'Questions',
  modelKeys: ['p:a', 'p:b'],
  modelLabels: { 'p:a': 'Alpha', 'p:b': 'Beta' },
  startedAt: 0,
  status: 'done',
  matches: [match('a'), match('a'), match('b')],
} as unknown as ArenaRun;

const setDraft = (patch: object) =>
  useAiLabUiStore.setState((s) => ({
    arenaRunId: null,
    arenaDraft: { ...s.arenaDraft, datasetId: 'd', selected: [], judgeKey: '', ...patch },
  }));

describe('Arena', () => {
  beforeEach(() => {
    useAiLabStore.setState({
      providers: {
        p: {
          id: 'p',
          provider: 'ollama',
          label: 'Local',
          models: ['a', 'b', 'judge'],
          createdAt: 0,
        },
      },
      datasets: {
        d: { id: 'd', name: 'Questions', cases: [{ id: 'c', vars: { prompt: 'hi' } }] },
      },
      runReports: {},
    } as never);
    useArenaStore.setState({ runs: {} });
    setDraft({});
  });

  it('says what a run still needs, and what it costs once ready', () => {
    const view = render(<Arena />);
    const run = () => screen.getByRole('button', { name: 'Run arena' });
    expect(run()).toBeDisabled();
    expect(screen.getByText('Select at least two models.')).toBeInTheDocument();
    view.unmount();
    setDraft({ selected: ['p:a', 'p:b'], judgeKey: 'p:judge' });
    render(<Arena />);
    expect(run()).toBeEnabled();
    expect(screen.getByTestId('arena-cost-estimate')).toHaveTextContent('$0 for 4 model calls');
  });

  it('refuses a judge that is being compared, and says so once', () => {
    setDraft({ selected: ['p:a', 'p:b'], judgeKey: 'p:a' });
    render(<Arena />);
    expect(screen.getByRole('button', { name: 'Run arena' })).toBeDisabled();
    expect(screen.getAllByText(/judge/i).filter((el) => el.role === 'alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Pick a different judge');
  });

  it('warns about cases with no question in them', () => {
    useAiLabStore.setState({
      datasets: { d: { id: 'd', name: 'Questions', cases: [{ id: 'c', vars: { city: 'x' } }] } },
    } as never);
    render(<Arena />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      '1 case of this dataset has no prompt, input or question variable'
    );
  });

  it('ranks the models, and says when two are too close', () => {
    useArenaStore.setState({ runs: { r: RUN } });
    render(<Arena />);
    const rows = within(screen.getByRole('table', { name: 'Leaderboard' })).getAllByRole('row');
    expect(rows[1]).toHaveTextContent(/^1Alpha/);
    expect(rows[2]).toHaveTextContent(/^2Beta/);
    expect(screen.getByText(/Alpha and Beta are too close to rank/)).toBeInTheDocument();
    expect(screen.getByText('67%')).toBeInTheDocument();
  });

  it('leaves failed matches out and gives their reason', () => {
    useArenaStore.setState({
      runs: {
        r: { ...RUN, status: 'partial', matches: [match('error', { error: 'rate limit' })] },
      },
    });
    render(<Arena />);
    expect(screen.getByRole('alert')).toHaveTextContent(/1 match failed.*rate limit/);
    expect(screen.getAllByText('Not rated')).toHaveLength(2);
    fireEvent.click(screen.getByRole('combobox', { name: 'Arena run' }));
    expect(screen.getByRole('option')).toHaveTextContent(/some matches failed\)$/);
  });
});
