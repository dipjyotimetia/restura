import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useAiLabStore } from '../../store/useAiLabStore';
import { useAiLabUiStore } from '../../store/useAiLabUiStore';
import type { AiLabProviderConfig } from '../../types';
import { EvalBuilder } from '../EvalBuilder';

const PROVIDER = {
  id: 'p1',
  provider: 'openai-compatible',
  label: 'Local',
  pricingKnown: false,
  isLocal: true,
  models: ['m1'],
  createdAt: 0,
} as AiLabProviderConfig;

describe('EvalBuilder with a scorer left blank', () => {
  it('blocks Run and says what is missing', () => {
    useAiLabStore.setState({
      providers: { p1: PROVIDER },
      datasets: { d: { id: 'd', name: 'Data', cases: [{ id: 'c', vars: {} }], createdAt: 0 } },
    } as never);
    useAiLabUiStore.getState().patchEvalDraft({
      datasetId: 'd',
      selected: ['p1:m1'],
      scorers: [{ id: 's', kind: 'contains', needle: '', caseInsensitive: true }],
    } as never);
    render(<EvalBuilder />);
    const runButton = () => screen.getByRole('button', { name: /^Run eval/ });
    expect(runButton()).toBeDisabled();
    expect(screen.getByText(/Enter the text to find for the/)).toBeInTheDocument();

    act(() =>
      useAiLabUiStore.getState().patchEvalDraft({
        scorers: [{ id: 's', kind: 'contains', needle: 'Paris', caseInsensitive: true }],
      } as never)
    );
    expect(runButton()).toBeEnabled();
  });
});
