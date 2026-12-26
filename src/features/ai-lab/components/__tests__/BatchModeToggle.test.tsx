import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AiLabProviderConfig } from '../../types';
import { BatchModeToggle } from '../BatchModeToggle';

const providers: Record<string, AiLabProviderConfig> = {
  a: {
    id: 'a',
    provider: 'anthropic',
    label: 'A',
    pricingKnown: true,
    isLocal: false,
    models: [],
    createdAt: 0,
  },
  o: {
    id: 'o',
    provider: 'ollama',
    label: 'O',
    pricingKnown: false,
    isLocal: true,
    models: [],
    createdAt: 0,
  },
};

describe('BatchModeToggle', () => {
  it('toggles and names the models that will still run live', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <BatchModeToggle
        checked={false}
        blocker={null}
        models={[
          { providerConfigId: 'a', model: 'm' },
          { providerConfigId: 'o', model: 'l' },
        ]}
        providers={providers}
        onChange={onChange}
      />
    );
    fireEvent.click(screen.getByRole('checkbox', { name: /Batch mode/ }));
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.queryByText(/no batch mode/)).toBeNull();
    rerender(
      <BatchModeToggle
        checked
        blocker="Batch mode cannot grade latency"
        models={[
          { providerConfigId: 'a', model: 'm' },
          { providerConfigId: 'o', model: 'l' },
        ]}
        providers={providers}
        onChange={onChange}
      />
    );
    expect(screen.getByText(/1 selected model has no batch mode/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('cannot grade latency');
  });
});
