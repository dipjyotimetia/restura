import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Collection } from '@/types';

vi.mock('@/features/auth/components/AuthConfig', () => ({ default: () => <div>auth</div> }));
vi.mock('@/features/scripts/components/ScriptsEditor', () => ({
  default: () => <div>scripts</div>,
}));

import { CollectionSettingsDialog } from '../CollectionSettingsDialog';

const collection: Collection = { id: 'c1', name: 'Shop', items: [], description: 'Old' };

describe('CollectionSettingsDialog', () => {
  it('closes straight away when nothing was edited', async () => {
    const onClose = vi.fn();
    render(
      <CollectionSettingsDialog target={{ scope: 'collection', collection }} onClose={onClose} />
    );
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks before discarding edited drafts on Cancel', async () => {
    const onClose = vi.fn();
    render(
      <CollectionSettingsDialog target={{ scope: 'collection', collection }} onClose={onClose} />
    );
    await userEvent.click(screen.getByRole('tab', { name: 'Docs' }));
    await userEvent.type(screen.getByPlaceholderText('What does this API do?'), ' more');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText('Discard unsaved settings changes?')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
