import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useAiLabStore } from '../../store/useAiLabStore';
import { useAiLabUiStore } from '../../store/useAiLabUiStore';
import { DatasetEditor } from '../DatasetEditor';

const importFile = () =>
  fireEvent.change(screen.getByLabelText('Import dataset file'), {
    target: { files: [new File(['{"vars":{"q":"new"}}\n'], 'cases.jsonl')] },
  });
const questions = (id: string) => useAiLabStore.getState().datasets[id]?.cases.map((c) => c.vars.q);

describe('importing a file into a dataset', () => {
  let id = '';
  const open = (cases: Array<{ id: string; vars: Record<string, string> }>) => {
    id = useAiLabStore.getState().upsertDataset({ name: 'Set', cases });
    useAiLabUiStore.setState({ datasetId: id, datasetDraft: null });
    render(<DatasetEditor />);
  };
  beforeEach(() => {
    useAiLabStore.setState({ datasets: {} });
  });

  it('asks before replacing existing cases, and keeps them on Cancel', async () => {
    const user = userEvent.setup();
    open([{ id: 'a', vars: { q: 'old' } }]);
    importFile();
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(questions(id)).toEqual(['old']);

    importFile();
    await user.click(await screen.findByRole('button', { name: 'Replace cases' }));
    await waitFor(() => expect(questions(id)).toEqual(['new']));
  });

  it('imports straight into an empty dataset', async () => {
    open([]);
    importFile();
    await waitFor(() => expect(questions(id)).toEqual(['new']));
  });
});
