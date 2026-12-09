import { beforeEach, describe, expect, it } from 'vitest';
import { useRequestStore } from '@/store/useRequestStore';
import { patchFormDataItemOnTab, writeBinaryBodyToTab } from '../tabBodyWrites';

const row = { id: 'f1', key: 'file', value: '', enabled: true, type: 'file' as const };
const tab = (id: string, body: Record<string, unknown>) => ({
  id,
  isDirty: false,
  request: {
    id: `req-${id}`,
    name: id,
    type: 'http' as const,
    method: 'POST' as const,
    url: `https://${id}.dev`,
    headers: [],
    params: [],
    body: body as never,
    auth: { type: 'none' as const },
  },
});
const body = (id: string) =>
  (useRequestStore.getState().tabs.find((t) => t.id === id)?.request as { body: unknown }).body;

describe('tab-bound body writes', () => {
  beforeEach(() => {
    useRequestStore.setState({
      tabs: [
        tab('a', { type: 'binary', raw: '', formData: [row] }),
        tab('b', { type: 'json', raw: '{"b":true}' }),
      ],
      // Another tab is active by the time the file read finishes.
      activeTabId: 'b',
      isLoading: false,
    });
  });

  it('writes a picked file to the tab it was picked on, merged into its current body', () => {
    writeBinaryBodyToTab('a', 'AAEC');
    patchFormDataItemOnTab('a', 'f1', { value: 'ZZ', fileName: 'x.bin' });

    expect(body('a')).toEqual({
      type: 'binary',
      raw: 'AAEC',
      formData: [{ ...row, value: 'ZZ', fileName: 'x.bin' }],
    });
    expect(body('b')).toEqual({ type: 'json', raw: '{"b":true}' });
  });

  it('does nothing once that tab is closed', () => {
    useRequestStore.setState({ tabs: [tab('b', { type: 'json', raw: '{"b":true}' })] });
    writeBinaryBodyToTab('a', 'AAEC');
    patchFormDataItemOnTab('a', 'f1', { value: 'ZZ' });
    expect(body('b')).toEqual({ type: 'json', raw: '{"b":true}' });
  });
});
