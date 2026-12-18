import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAiChatStore } from '@/features/ai/store';
import { buildModelOptions } from '../../lib/modelOptions';
import type { AiLabProviderConfig } from '../../types';

vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (v: string) => void;
    children: React.ReactNode;
  }) => (
    <div data-value={value}>
      {children}
      <button type="button" onClick={() => onValueChange('cfg:gemini-3-pro')}>
        pick gemini
      </button>
      <button type="button" onClick={() => onValueChange('__assistant-own__')}>
        pick own
      </button>
      <button type="button" onClick={() => onValueChange('gone:model')}>
        pick stale
      </button>
    </div>
  ),
  SelectTrigger: ({ children, id }: { children: React.ReactNode; id: string }) => (
    <span id={id}>{children}</span>
  ),
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <ul>{children}</ul>,
  SelectItem: ({ children, value }: { children: React.ReactNode; value: string }) => (
    <li data-value={value}>{children}</li>
  ),
}));

import { AssistantProviderPicker } from '../AssistantProviderPicker';

const cfg: AiLabProviderConfig = {
  id: 'cfg',
  provider: 'gemini',
  label: 'Gemini',
  pricingKnown: true,
  isLocal: false,
  models: ['gemini-3-pro'],
  createdAt: 0,
  apiKeyHandleId: '11111111-1111-4111-8111-111111111111',
};
const options = buildModelOptions({ cfg });

describe('AssistantProviderPicker', () => {
  beforeEach(() => useAiChatStore.setState({ sharedProvider: null }));

  it('points the assistant at an AI Lab model and back to its own settings', () => {
    render(<AssistantProviderPicker options={options} />);
    fireEvent.click(screen.getByText('pick stale'));
    expect(useAiChatStore.getState().sharedProvider).toBeNull();
    fireEvent.click(screen.getByText('pick gemini'));
    expect(useAiChatStore.getState().sharedProvider).toMatchObject({
      labConfigId: 'cfg',
      provider: 'gemini',
      model: 'gemini-3-pro',
    });
    fireEvent.click(screen.getByText('pick own'));
    expect(useAiChatStore.getState().sharedProvider).toBeNull();
  });

  it('still lists a chosen model the catalog no longer has', () => {
    useAiChatStore.setState({
      sharedProvider: { labConfigId: 'cfg', label: 'Gemini', provider: 'gemini', model: 'old' },
    });
    render(<AssistantProviderPicker options={options} />);
    expect(screen.getByText('Gemini · old')).toBeInTheDocument();
  });
});
