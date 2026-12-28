import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSampleCollection } from '@/features/collections/lib/sampleCollection';
import { consumeAutoSend, queueAutoSend } from '@/features/http/lib/autoSend';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { DEMO_REQUEST_URL, FirstRunWelcome } from '../FirstRunWelcome';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

function renderWelcome() {
  const props = {
    onRunDemo: vi.fn(),
    onNewRequest: vi.fn(),
    onOpenImport: vi.fn(),
    onDismiss: vi.fn(),
  };
  render(<FirstRunWelcome {...props} />);
  return props;
}

describe('FirstRunWelcome', () => {
  beforeEach(() => useCollectionStore.setState({ collections: [] }));
  afterEach(() => {
    platform.electron = false;
    act(() => {
      useSettingsStore.getState().updateSettings({ telemetry: { errorsEnabled: true } });
    });
  });

  it('shows the demo request and runs it on click', () => {
    const props = renderWelcome();
    expect(screen.getByText(DEMO_REQUEST_URL)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(props.onRunDemo).toHaveBeenCalledOnce();
  });

  it('adds the sample collection and leaves the welcome screen', async () => {
    const props = renderWelcome();
    fireEvent.click(screen.getByRole('button', { name: /open the sample collection/i }));
    await waitFor(() => expect(useCollectionStore.getState().collections).toHaveLength(1));
    expect(props.onDismiss).toHaveBeenCalledOnce();
  });

  it('does not offer the sample collection when it is there already', () => {
    useCollectionStore.setState({ collections: [buildSampleCollection()] });
    renderWelcome();
    expect(screen.queryByRole('button', { name: /sample collection/i })).toBeNull();
  });

  it('routes import and skip to their handlers', () => {
    const props = renderWelcome();
    fireEvent.click(screen.getByRole('button', { name: 'Import a collection' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip to workspace' }));
    expect(props.onOpenImport).toHaveBeenCalledOnce();
    expect(props.onDismiss).toHaveBeenCalledOnce();
  });

  it('starts a new request of any protocol from one menu', async () => {
    const user = userEvent.setup();
    const props = renderWelcome();
    await user.click(screen.getByRole('button', { name: 'New request' }));
    await user.click(screen.getByRole('menuitem', { name: 'gRPC' }));
    expect(props.onNewRequest).toHaveBeenCalledWith('grpc');
  });

  it('carries the crash-report opt-out and says what is sent', () => {
    renderWelcome();
    expect(screen.getByText(/never your requests, URLs, headers or responses/)).toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: 'Send crash and error reports' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    expect(useSettingsStore.getState().settings.telemetry?.errorsEnabled).toBe(false);
  });

  it('says that launches carry the install ID and error reports do not, on desktop only', () => {
    platform.electron = true;
    renderWelcome();
    expect(
      screen.getByText(
        /Each launch is also reported with a random install ID, which error reports don't carry/
      )
    ).toBeInTheDocument();
    cleanup();
    platform.electron = false;
    renderWelcome();
    expect(screen.getByText(/app build and browser version/)).toBeInTheDocument();
    expect(screen.queryByText(/install ID/)).toBeNull();
  });

  it('links to the docs quick start', () => {
    renderWelcome();
    expect(screen.getByRole('link', { name: /read the docs/i })).toHaveAttribute(
      'href',
      'https://docs.restura.dev/overview/quick-start/'
    );
  });

  it('offers the desktop download on web', () => {
    renderWelcome();
    expect(screen.getByRole('link', { name: /download desktop app/i })).toHaveAttribute(
      'href',
      'https://github.com/dipjyotimetia/restura/releases/latest'
    );
  });
});

describe('autoSend queue', () => {
  it('fires once, and only for the queued tab', () => {
    queueAutoSend('tab-1');
    expect(consumeAutoSend('tab-2')).toBe(false);
    expect(consumeAutoSend(null)).toBe(false);
    expect(consumeAutoSend('tab-1')).toBe(true);
    expect(consumeAutoSend('tab-1')).toBe(false);
  });
});
