import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  store: vi.fn(async () => ({ ok: true as boolean, id: 'handle-12345678', error: '' })),
  remove: vi.fn(async () => undefined),
}));

vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  getElectronAPI: () => ({ secrets: { store: h.store, delete: h.remove } }),
}));

import { useSettingsStore } from '@/store/useSettingsStore';
import { DEFAULT_JUDGE_SETTINGS } from '@/types';
import { JudgeSettingsSection } from '../JudgeSettingsSection';

function judge() {
  return useSettingsStore.getState().settings.judge ?? DEFAULT_JUDGE_SETTINGS;
}

describe('JudgeSettingsSection', () => {
  beforeEach(() => {
    h.store.mockClear();
    h.remove.mockClear();
    act(() => {
      useSettingsStore.getState().updateJudge({
        ...DEFAULT_JUDGE_SETTINGS,
        enabled: true,
        provider: 'openai',
        apiKeyHandleId: undefined,
      });
    });
  });

  it('edits the model, toggles and stores a cloud API key', async () => {
    render(<JudgeSettingsSection />);
    fireEvent.change(screen.getByPlaceholderText('gpt-6-luna'), { target: { value: 'm1' } });
    expect(judge().model).toBe('m1');
    expect(screen.getByText('API key')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Redact before judging'));
    fireEvent.change(screen.getByPlaceholderText('sk-…'), { target: { value: ' key ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(judge().apiKeyHandleId).toBe('handle-12345678'));
    expect(h.store).toHaveBeenCalledWith({ scope: 'ai:judge', value: 'key', label: 'judge key' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete key' }));
    await waitFor(() => expect(judge().apiKeyHandleId).toBeUndefined());
    expect(h.remove).toHaveBeenCalledWith('handle-12345678');
  });

  it('warns in view only while responses are not redacted', () => {
    render(<JudgeSettingsSection />);
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(screen.getByLabelText('Redact before judging'));
    expect(judge().redactBeforeJudge).toBe(false);
    expect(screen.getByRole('note')).toHaveTextContent(
      'Responses are sent to the judge with any tokens and credentials in them.'
    );
    fireEvent.click(screen.getByLabelText('Redact before judging'));
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('keeps the key when the keychain refuses it', async () => {
    h.store.mockResolvedValueOnce({ ok: false, id: '', error: 'locked' });
    render(<JudgeSettingsSection />);
    fireEvent.change(screen.getByPlaceholderText('sk-…'), { target: { value: 'k' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(h.store).toHaveBeenCalled());
    expect(judge().apiKeyHandleId).toBeUndefined();
  });

  it('asks for a base URL for a local judge', () => {
    render(<JudgeSettingsSection />);
    act(() => {
      useSettingsStore.getState().updateJudge({ provider: 'ollama' });
    });
    fireEvent.change(screen.getByPlaceholderText('http://localhost:11434'), {
      target: { value: 'http://localhost:11434' },
    });
    expect(judge().baseUrl).toBe('http://localhost:11434');
    expect(screen.getByText('API key (optional)')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Enable LLM judge'));
    expect(judge().enabled).toBe(false);
    expect(screen.queryByLabelText('Judge base URL')).toBeNull();
  });
});
