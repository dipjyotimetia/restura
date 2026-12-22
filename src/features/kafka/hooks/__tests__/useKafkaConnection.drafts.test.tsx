import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ activeTabId: 'tab-a', putSecret: vi.fn() }));

vi.mock('@/store/selectors', () => ({ useActiveTabId: () => mocks.activeTabId }));
vi.mock('@/lib/shared/platform', () => ({
  getElectronAPI: () => null,
  isElectron: () => true,
}));
vi.mock('@/lib/shared/broker-secrets', () => ({
  putBrokerSecret: mocks.putSecret,
  removeBrokerSecret: vi.fn(async () => undefined),
}));
vi.mock('@/features/kafka/lib/kafkaManager', () => ({
  kafkaManager: { connect: vi.fn(), disconnect: vi.fn() },
  kafkaSecretKey: (connectionId: string, field: string) => `kafka:${connectionId}:${field}`,
}));

import { useKafkaStore } from '../../store/useKafkaStore';
import { useKafkaConnection } from '../useKafkaConnection';

describe('useKafkaConnection drafts across tab switches (T-10)', () => {
  beforeEach(() => {
    mocks.activeTabId = 'tab-a';
    mocks.putSecret.mockReset().mockResolvedValue(undefined);
    useKafkaStore.setState({
      connections: {},
      activeConnectionId: null,
      connectionByTabId: {},
      messageFilter: 'all',
      searchQuery: '',
    });
  });

  it('keeps typed SASL/TLS/registry drafts when switching away and back', () => {
    const { result, rerender } = renderHook(() => useKafkaConnection());
    const idA = result.current.activeConnectionId;
    expect(idA).toBeTruthy();

    act(() => {
      result.current.setSaslPasswordDraft('s3cret');
      result.current.setTlsPassphraseDraft('pass');
      result.current.setRegistryPasswordDraft('reg');
      result.current.setRegistryTokenDraft('tok');
      result.current.setBrokerDraft('broker:9092');
    });

    mocks.activeTabId = 'tab-b';
    rerender();
    expect(result.current.activeConnectionId).not.toBe(idA);
    expect(result.current.saslPasswordDraft).toBe('');
    expect(result.current.tlsPassphraseDraft).toBe('');

    mocks.activeTabId = 'tab-a';
    rerender();

    expect(result.current.activeConnectionId).toBe(idA);
    expect(result.current.saslPasswordDraft).toBe('s3cret');
    expect(result.current.tlsPassphraseDraft).toBe('pass');
    expect(result.current.registryPasswordDraft).toBe('reg');
    expect(result.current.registryTokenDraft).toBe('tok');
    expect(result.current.brokerDraft).toBe('broker:9092');
  });

  it('clears only its own draft when a connect finishes after a tab switch', async () => {
    let release: () => void = () => undefined;
    mocks.putSecret.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    const { result, rerender } = renderHook(() => useKafkaConnection());
    const idA = result.current.activeConnectionId ?? '';
    act(() => {
      result.current.updateAuth(idA, {
        securityProtocol: 'SASL_SSL',
        sasl: { mechanism: 'PLAIN', username: 'alice', password: '' },
      });
      result.current.setSaslPasswordDraft('password-a');
    });
    let connecting: Promise<void> = Promise.resolve();
    act(() => {
      connecting = result.current.connect();
    });

    mocks.activeTabId = 'tab-b';
    rerender();
    act(() => result.current.setSaslPasswordDraft('password-b'));
    await act(async () => {
      release();
      await connecting;
    });
    expect(result.current.saslPasswordDraft).toBe('password-b');

    // The stored password is no longer an unsaved draft of the first tab.
    mocks.activeTabId = 'tab-a';
    rerender();
    expect(result.current.saslPasswordDraft).toBe('');
  });
});
