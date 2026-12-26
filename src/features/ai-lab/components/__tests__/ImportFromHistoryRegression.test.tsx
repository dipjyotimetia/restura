import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useHistoryStore } from '@/store/useHistoryStore';
import { useAiLabStore } from '../../store/useAiLabStore';
import { ImportFromHistoryDialog } from '../ImportFromHistoryDialog';
import { DialogHarness } from './dialogHarness';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));

const request = {
  id: 'r1',
  type: 'http',
  name: 'Orders',
  method: 'GET',
  url: 'https://api.example.com/orders',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
};

describe('ImportFromHistoryDialog regression cases', () => {
  beforeEach(() => {
    useAiLabStore.setState({ datasets: {} });
    vi.spyOn(useHistoryStore.getState(), 'getHttpHistory').mockReturnValue([
      {
        id: 'h1',
        request,
        response: { status: 500, body: '{"error":"boom"}', headers: {} },
        timestamp: 1,
      } as never,
    ]);
  });

  const addFromHistory = (onCreated: (id: string) => void) => {
    render(<DialogHarness Dialog={ImportFromHistoryDialog} onCreated={onCreated} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open dialog' }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /review redactions/i }));
    fireEvent.click(screen.getByRole('button', { name: /add to regression cases/i }));
  };

  it('appends a real request to the regression dataset, once', () => {
    const onCreated = vi.fn();
    addFromHistory(onCreated);
    const [dataset] = Object.values(useAiLabStore.getState().datasets);
    expect(dataset?.name).toBe('Regression cases');
    expect(dataset?.cases).toHaveLength(1);
    expect(dataset?.cases[0]).toMatchObject({
      vars: expect.objectContaining({ method: 'GET' }),
      reference: '{"error":"boom"}',
    });
    expect(onCreated).toHaveBeenCalledWith(dataset?.id);

    cleanup();
    addFromHistory(vi.fn());
    expect(Object.values(useAiLabStore.getState().datasets)[0]?.cases).toHaveLength(1);
  });
});
