import {
  canCreateEnvironment,
  canExecuteWithEnvironment,
  getEnvironmentConsentLevel,
} from '@shared/mcp-server/consent';
import { DEFAULT_MCP_SERVER_SETTINGS } from '@shared/mcp-server/settings';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useSettingsStore } from '@/store/useSettingsStore';
import { getMcpServerSettings, useMcpServerSettings } from '../../../lib/settings';
import { AccessGroups } from '../AccessGroups';

const Group = ({ label, children }: { label?: string; children: ReactNode }) => (
  <section aria-label={label}>{children}</section>
);
const Row = ({ label, note, control }: { label: string; note?: ReactNode; control: ReactNode }) => (
  <div>
    {label}
    {note}
    {control}
  </div>
);

/** Wired to the real settings store, as the settings page is. */
function Harness() {
  return <AccessGroups settings={useMcpServerSettings()} Group={Group} Row={Row} />;
}

function setConsent(consent: Partial<typeof DEFAULT_MCP_SERVER_SETTINGS.consent>) {
  const { settings } = useSettingsStore.getState();
  useSettingsStore.setState({
    settings: {
      ...settings,
      mcpServer: {
        ...DEFAULT_MCP_SERVER_SETTINGS,
        consent: { ...DEFAULT_MCP_SERVER_SETTINGS.consent, ...consent },
      },
    },
  });
}

const checkbox = () => screen.getByRole('checkbox', { name: 'Agents may send with Staging' });

it('offers a default for new environments, hidden until changed', async () => {
  Element.prototype.scrollIntoView = vi.fn(); // jsdom has none; the open list calls it
  setConsent({});
  render(<Harness />);
  const select = screen.getByRole('combobox', { name: 'Default access for environments' });
  expect(select).toHaveTextContent('Hidden');
  expect(canCreateEnvironment(getMcpServerSettings().consent, new Set())).toBe(false);

  await userEvent.click(select);
  await userEvent.click(await screen.findByRole('option', { name: 'Read and edit' }));
  await waitFor(() =>
    expect(canCreateEnvironment(getMcpServerSettings().consent, new Set())).toBe(true)
  );
  setConsent({});
});

describe('AccessGroups — sending with an environment', () => {
  beforeEach(() => {
    useEnvironmentStore.setState({
      environments: [{ id: 'env-1', name: 'Staging', variables: [] }],
    });
  });
  afterEach(() => {
    useEnvironmentStore.setState({ environments: [] });
    setConsent({});
  });

  it('ticks and unticks, and changes nothing but the send permission', async () => {
    setConsent({ perEnvironment: { 'env-1': 'read-only' } });
    render(<Harness />);
    expect(checkbox()).not.toBeChecked();

    await userEvent.click(checkbox());
    await waitFor(() => expect(checkbox()).toBeChecked());
    expect(canExecuteWithEnvironment(getMcpServerSettings().consent, 'env-1')).toBe(true);
    expect(getEnvironmentConsentLevel(getMcpServerSettings().consent, 'env-1')).toBe('read-only');

    await userEvent.click(checkbox());
    await waitFor(() => expect(checkbox()).not.toBeChecked());
    expect(canExecuteWithEnvironment(getMcpServerSettings().consent, 'env-1')).toBe(false);
  });

  it('says a ticked box has no effect while the environment is hidden', () => {
    setConsent({ executableEnvironments: { 'env-1': true } });
    const { unmount } = render(<Harness />);
    expect(checkbox()).toBeChecked();
    expect(screen.getByText(/no effect while access is Hidden/)).toBeInTheDocument();
    unmount();

    setConsent({
      executableEnvironments: { 'env-1': true },
      perEnvironment: { 'env-1': 'read-only' },
    });
    render(<Harness />);
    expect(screen.queryByText(/no effect while access is Hidden/)).toBeNull();
  });
});
