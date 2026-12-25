import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), download: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: mocks.error, success: mocks.success } }));
vi.mock('@/lib/shared/file-utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  downloadBlob: mocks.download,
}));

import { useAiLabStore } from '../../store/useAiLabStore';
import { useAiLabUiStore } from '../../store/useAiLabUiStore';
import type { DatasetCase } from '../../types';
import { DatasetEditor } from '../DatasetEditor';

const lab = () => useAiLabStore.getState();
const add = (name: string, cases: DatasetCase[]) => lab().upsertDataset({ name, cases });
const open = (id: string | null) => {
  useAiLabUiStore.setState({ datasetId: id, datasetDraft: null });
  return render(<DatasetEditor />);
};
const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const choose = async (menu: string, item: string) => {
  await click(menu);
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
};
const pick = (name: string) => userEvent.click(screen.getByRole('radio', { name }));
const set = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const json = () => screen.getByDisplayValue<HTMLTextAreaElement>(/^\s*[[{]/);

describe('DatasetEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAiLabStore.setState({ datasets: {} });
  });

  it('creates a dataset, fills in a case and saves it', async () => {
    open(null);
    expect(screen.getByText(/Select or create a dataset/)).toBeInTheDocument();
    await choose('New dataset', 'Empty dataset');
    expect(await screen.findByText(/No cases yet/)).toBeInTheDocument();
    await click('Add case');
    await click('Add variable');
    set('Variable name', 'q');
    set('Variable value', '1');
    set('Expected (optional)', 'e');
    set('Reference (optional)', 'r');
    await pick('Test');
    set('Name', '  ');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    await click('Save dataset');

    expect(screen.queryByText('Unsaved changes')).toBeNull();
    expect(Object.values(lab().datasets)).toMatchObject([
      {
        name: 'Untitled',
        cases: [{ vars: { q: '1' }, expected: 'e', reference: 'r', split: 'test' }],
      },
    ]);
  });

  it('shows and keeps the line breaks of a value', async () => {
    const id = add('Set', [{ id: 'a', vars: { note: 'multi\nline' }, expected: 'x\ny' }]);
    open(id);
    const value = screen.getByLabelText('Variable value');
    expect(value).toHaveValue('multi\nline');
    expect(value).toHaveAttribute('rows', '2');
    set('Variable value', 'one\ntwo\nthree');
    await click('Save dataset');
    expect(lab().datasets[id]?.cases).toEqual([
      { id: 'a', vars: { note: 'one\ntwo\nthree' }, expected: 'x\ny' },
    ]);
  });

  it('clears optional fields, and keeps the ids of the cases that stay', async () => {
    const turns = [{ role: 'user' as const, content: 'hi' }];
    const id = add('Set', [
      { id: 'a', vars: { q: '1', r: '2' }, expected: 'e', reference: 'r', split: 'train', turns },
      { id: 'b', vars: {} },
    ]);
    open(id);
    await click('Remove case 2');
    expect(screen.getByText(/This case has a conversation/)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Remove variable' })[0]!);
    set('Expected (optional)', '');
    set('Reference (optional)', '');
    await pick('Untagged');
    await click('Save dataset');
    expect(lab().datasets[id]?.cases).toEqual([{ id: 'a', vars: { r: '2' }, turns }]);
  });

  it('keeps both variables while one name passes through the other', async () => {
    const id = add('Set', [{ id: 'a', vars: { q: '1', other: '2' } }]);
    open(id);
    const name = (row: number) => screen.getAllByLabelText('Variable name')[row]!;
    fireEvent.change(name(1), { target: { value: 'q' } });
    expect(screen.getByText(/Duplicate variable name \(q\)/)).toBeInTheDocument();
    fireEvent.change(name(1), { target: { value: '2' } });
    expect(name(0)).toHaveValue('q');
    await click('Save dataset');
    expect(lab().datasets[id]?.cases[0]?.vars).toEqual({ q: '1', 2: '2' });
  });

  it('collapses and expands a row, and all rows of a long dataset', async () => {
    const id = add(
      'Long',
      Array.from({ length: 21 }, (_, i) => ({ id: `c${i}`, vars: { q: String(i) } }))
    );
    open(id);
    expect(screen.queryByLabelText('Variable name')).toBeNull();
    await click('Expand case 1');
    expect(screen.getAllByLabelText('Variable name')).toHaveLength(1);
    await click('Collapse case 1');
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getAllByLabelText('Variable name')).toHaveLength(21);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryByLabelText('Variable name')).toBeNull();
  });

  it('shows the first 50 cases, and a case added past them', async () => {
    const id = add(
      'Long',
      Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, vars: { q: String(i) } }))
    );
    open(id);
    expect(screen.queryByRole('button', { name: 'Expand case 51' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show more (10 left)' }));
    expect(screen.getByRole('button', { name: 'Expand case 60' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add case' }));
    expect(screen.getByRole('button', { name: 'Collapse case 61' })).toBeInTheDocument();
  });

  it.each([
    ['From OpenAPI', 'Generate dataset from OpenAPI'],
    ['From history', 'Import dataset from history'],
    ['Red-team cases', 'Generate red-team dataset'],
  ])('opens %s from the New dataset menu', async (item, title) => {
    open(null);
    await choose('New dataset', item);
    expect(await screen.findByRole('dialog', { name: title })).toBeInTheDocument();
  });

  it('edits cases as JSON and refuses to save or leave text that is invalid', async () => {
    const id = add('Set', [{ id: 'a', vars: { q: '1' } }]);
    open(id);
    await pick('JSON');
    // Untouched text keeps the case and its id.
    await pick('Structured');
    await pick('JSON');
    fireEvent.change(json(), { target: { value: '[{' } });
    expect(await screen.findByText(/^Invalid JSON:/)).toBeInTheDocument();
    await click('Save dataset');
    await pick('Structured');
    expect(mocks.error).toHaveBeenCalledTimes(2);
    expect(lab().datasets[id]?.cases).toEqual([{ id: 'a', vars: { q: '1' } }]);

    fireEvent.change(json(), { target: { value: '[{"vars":{"q":"2"}}]' } });
    await click('Save dataset');
    expect(lab().datasets[id]?.cases).toMatchObject([{ vars: { q: '2' } }]);
    await pick('Structured');
    expect(screen.getByLabelText('Variable value')).toHaveValue('2');
  });

  it('asks before leaving unsaved edits, by switching or by creating', async () => {
    const first = add('First', []);
    const second = add('Second', []);
    open(first);
    set('Name', 'First edited');
    await click(/^Second/);
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByText('Cancel'));
    await choose('New dataset', 'Empty dataset');
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByText('Cancel'));
    expect(useAiLabUiStore.getState().datasetId).toBe(first);
    expect(Object.keys(lab().datasets)).toHaveLength(2);

    await click(/^Second/);
    await click('Discard changes');
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Second'));
    expect(useAiLabUiStore.getState().datasetId).toBe(second);
  });

  it('deletes a dataset only after the confirm', async () => {
    const id = add('Set', []);
    open(id);
    await click('Delete dataset');
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByText('Cancel'));
    expect(lab().datasets[id]).toBeDefined();
    await click('Delete dataset');
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByText('Delete dataset')
    );
    await waitFor(() => expect(lab().datasets[id]).toBeUndefined());
    expect(screen.getByText(/Select or create a dataset/)).toBeInTheDocument();
  });

  it('exports under a safe file name, without the case ids', async () => {
    open(add('My set/1', [{ id: 'case-id', vars: { q: '1' } }]));
    await choose('Export', 'JSONL');
    await choose('Export', 'CSV');
    expect(mocks.download.mock.calls.map((call) => call[1])).toEqual([
      'My_set_1.jsonl',
      'My_set_1.csv',
    ]);
    expect(JSON.stringify(mocks.download.mock.calls)).not.toContain('case-id');
  });

  it('imports CSV into the JSON tab, and says why a file has no cases', async () => {
    const id = add('Set', []);
    open(id);
    await pick('JSON');
    const importFile = (name: string, text: string) =>
      fireEvent.change(screen.getByLabelText('Import dataset file'), {
        target: { files: [new File([text], name)] },
      });
    importFile('empty.jsonl', '');
    await waitFor(() => expect(mocks.error).toHaveBeenCalledWith('No cases found in file.'));
    importFile('bad.jsonl', '{oops');
    await waitFor(() =>
      expect(mocks.error).toHaveBeenLastCalledWith(expect.stringMatching(/^Import failed: /))
    );
    importFile('cases.csv', 'q\n1\n');
    await waitFor(() => expect(lab().datasets[id]?.cases).toHaveLength(1));
    expect(JSON.parse(json().value)).toMatchObject([{ vars: { q: '1' } }]);
  });
});
