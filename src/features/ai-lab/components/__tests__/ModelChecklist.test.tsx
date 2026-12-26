import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModelChecklist, type ModelChecklistEntry } from '../ModelChecklist';

const MODELS: ModelChecklistEntry[] = Array.from({ length: 12 }, (_, i) => ({
  key: `p1:model-${i}`,
  label: `Model ${i}`,
  group: i < 6 ? 'Local Ollama' : 'OpenRouter',
  id: `model-${i}`,
}));

describe('ModelChecklist', () => {
  it('says there are no models and links to where they are added', () => {
    const onOpenModels = vi.fn();
    render(
      <ModelChecklist
        models={[]}
        selected={new Set()}
        onToggle={() => {}}
        onOpenModels={onOpenModels}
      />
    );
    expect(screen.getByText('No models yet.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Models' }));
    expect(onOpenModels).toHaveBeenCalledTimes(1);
  });

  it('groups entries under provider headers', () => {
    render(
      <ModelChecklist
        models={MODELS}
        selected={new Set()}
        onToggle={() => {}}
        onOpenModels={() => {}}
      />
    );
    expect(screen.getByText('Local Ollama')).toBeInTheDocument();
    expect(screen.getByText('OpenRouter')).toBeInTheDocument();
  });

  it('filters by label/id and select-all applies to the filtered subset', () => {
    const onChangeSelected = vi.fn();
    render(
      <ModelChecklist
        models={MODELS}
        selected={new Set()}
        onToggle={() => {}}
        onChangeSelected={onChangeSelected}
        onOpenModels={() => {}}
      />
    );
    fireEvent.change(screen.getByLabelText('Filter models'), { target: { value: 'Model 1' } });
    // "Model 1", "Model 10", "Model 11" match.
    expect(screen.queryByText('Model 2')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Select matching'));
    const next = onChangeSelected.mock.calls[0]![0] as Set<string>;
    expect([...next].sort()).toEqual(['p1:model-1', 'p1:model-10', 'p1:model-11']);
  });

  it('shows the selection count', () => {
    render(
      <ModelChecklist
        models={MODELS}
        selected={new Set(['p1:model-3'])}
        onToggle={() => {}}
        onChangeSelected={() => {}}
        onOpenModels={() => {}}
      />
    );
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('shows what tells models apart and tolerates invalid values', () => {
    const models: ModelChecklistEntry[] = [
      {
        key: 'rich',
        label: 'Rich model',
        id: 'provider/rich-model',
        detail: {
          parameterSize: '3.2B',
          quantizationLevel: 'Q4_K_M',
          contextLength: 1_500_000,
          vendor: 'vendor',
        },
      },
      { key: 'million', label: 'Million', detail: { contextLength: 2_000_000 } },
      { key: 'thousand', label: 'Thousand', detail: { contextLength: 32_000 } },
      { key: 'small', label: 'Small', detail: { contextLength: 512 } },
      {
        key: 'invalid',
        label: 'Invalid',
        id: 'provider/invalid',
        detail: { contextLength: Number.NaN },
      },
    ];

    render(
      <ModelChecklist
        models={models}
        selected={new Set()}
        onToggle={() => {}}
        onOpenModels={() => {}}
      />
    );

    for (const text of [
      '3.2B',
      'Q4_K_M',
      '1.5M context',
      '2M context',
      '32K context',
      '512 context',
    ]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(screen.queryByText('vendor')).not.toBeInTheDocument();
    expect(screen.getByTitle('provider/rich-model')).toHaveTextContent('Rich model');
  });

  it('shows no-match state, clears selections, and finds group/id matches', () => {
    const onChangeSelected = vi.fn();
    render(
      <ModelChecklist
        models={MODELS}
        selected={new Set(['p1:model-1'])}
        onToggle={() => {}}
        onChangeSelected={onChangeSelected}
        onOpenModels={() => {}}
      />
    );

    fireEvent.change(screen.getByLabelText('Filter models'), { target: { value: 'missing' } });
    expect(screen.getByText('No models match “missing”.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter models'), { target: { value: 'openrouter' } });
    expect(screen.getByText('Model 11')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onChangeSelected).toHaveBeenLastCalledWith(new Set());
  });

  it('toggles an ungrouped compact entry and safely no-ops bulk selection without a handler', () => {
    const onToggle = vi.fn();
    const compact = Array.from({ length: 9 }, (_, index) => ({
      key: `m-${index}`,
      label: index === 0 ? 'same-id' : `Model ${index}`,
      id: index === 0 ? 'same-id' : `provider/model-${index}`,
    }));
    render(
      <ModelChecklist
        models={compact}
        selected={new Set()}
        onToggle={onToggle}
        onOpenModels={() => {}}
      />
    );

    fireEvent.click(screen.getAllByRole('checkbox')[0]!);
    expect(onToggle).toHaveBeenCalledWith('m-0');
    expect(screen.queryByText('__ungrouped')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select all' })).not.toBeInTheDocument();
  });
});
