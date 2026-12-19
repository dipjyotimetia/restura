import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { useArazzoWorkflowStore } from '@/store/useArazzoWorkflowStore';
import { parseArazzoImport } from '../../lib/arazzoIO';
import { ArazzoBrokerLoginsDialog } from '../ArazzoBrokerLoginsDialog';

const put = vi.fn(async (_key: string, _value: string, _label?: string) => undefined);
vi.mock('@/lib/shared/broker-secrets', () => ({
  putBrokerSecret: (key: string, value: string, label?: string) => put(key, value, label),
  removeBrokerSecret: vi.fn(async () => undefined),
  copyBrokerSecret: vi.fn(async () => true),
}));

const FIXTURES = join(__dirname, '../../../../../shared/arazzo/__tests__/fixtures');
const file = (name: string) => ({ name, text: readFileSync(join(FIXTURES, name), 'utf8') });

describe('ArazzoBrokerLoginsDialog', () => {
  it('lists each broker server and saves a login without keeping the password in the store', async () => {
    const imported = parseArazzoImport(
      [
        file('cross-protocol.arazzo.yaml'),
        file('shop.openapi.yaml'),
        file('shop-events.asyncapi.yaml'),
      ],
      'c'
    );
    if (!imported.ok) throw new Error(imported.error);
    useArazzoWorkflowStore.setState({ documents: [imported.stored] });
    const user = userEvent.setup();
    render(<ArazzoBrokerLoginsDialog stored={imported.stored} onClose={vi.fn()} />);

    expect(screen.getByText('shopEvents.kafka')).toBeInTheDocument();
    expect(screen.getByText('shopEvents.mqtt')).toBeInTheDocument();
    // Only the Kafka server offers a SASL mechanism.
    expect(screen.getAllByLabelText('SASL mechanism')).toHaveLength(1);

    const users = screen.getAllByLabelText('User name');
    const passwords = screen.getAllByLabelText('Password');
    await user.type(users[0] as HTMLElement, 'svc');
    await user.type(passwords[0] as HTMLElement, 's3cret');
    await user.click(screen.getAllByRole('button', { name: 'Save login' })[0] as HTMLElement);

    await waitFor(() =>
      expect(useArazzoWorkflowStore.getState().documents[0]?.brokerLogins).toEqual({
        'shopEvents.kafka': { username: 'svc', mechanism: 'PLAIN', hasPassword: true },
      })
    );
    expect(put).toHaveBeenCalledWith(
      `arazzo:${imported.stored.id}:shopEvents.kafka:password`,
      's3cret',
      'Arazzo broker login shopEvents.kafka'
    );
    expect(JSON.stringify(useArazzoWorkflowStore.getState())).not.toContain('s3cret');
    expect(passwords[0]).toHaveValue('');
  });
});
