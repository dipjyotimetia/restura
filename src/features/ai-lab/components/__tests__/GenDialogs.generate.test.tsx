import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAiLabStore } from '../../store/useAiLabStore';
import { OpenApiGenDialog } from '../OpenApiGenDialog';
import { RedteamGenDialog } from '../RedteamGenDialog';
import { DialogHarness } from './dialogHarness';

const completeLlm = vi.hoisted(() => vi.fn());
vi.mock('../../lib/llmClient', async (original) => ({ ...(await original()), completeLlm }));

const SPEC = JSON.stringify({ openapi: '3.0.0', info: { title: 'Pets' }, paths: {} });
const reply = (cases: unknown[]) => ({
  ok: true,
  text: JSON.stringify({ cases }),
  toolCalls: [],
});
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const pick = (label: string, option: string) => {
  fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(screen.getByRole('option', { name: option }));
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  completeLlm.mockReset();
  vi.spyOn(toast, 'error');
  vi.spyOn(toast, 'success');
  useAiLabStore.setState({
    providers: { p: { id: 'p', provider: 'openai', label: 'Cloud', models: ['m1'], createdAt: 0 } },
    datasets: {},
  } as never);
});
afterEach(() => vi.restoreAllMocks());

const DIALOGS = [
  {
    name: 'red-team',
    Dialog: RedteamGenDialog,
    field: 'What the prompt does',
    text: 'A billing assistant',
    dataset: 'Red-team: jailbreak',
    options: () => pick('Focus', 'Jailbreak'),
    prompt: /A billing assistant.*DAN-style/,
  },
  {
    name: 'OpenAPI',
    Dialog: OpenApiGenDialog,
    field: 'OpenAPI or Swagger spec (JSON)',
    text: SPEC,
    dataset: 'Pets (generated)',
    options: () => type('Extra instructions (optional)', ' errors only '),
    prompt: /errors only/,
  },
];

describe.each(DIALOGS)('$name dataset generator', (d) => {
  const open = (onCreated?: (id: string) => void) => {
    render(<DialogHarness Dialog={d.Dialog} {...(onCreated ? { onCreated } : {})} />);
    fireEvent.click(button('Open dialog'));
    type(d.field, d.text);
  };
  const datasets = () => Object.values(useAiLabStore.getState().datasets);

  it('needs a model', () => {
    open();
    fireEvent.click(button('Generate dataset'));
    expect(toast.error).toHaveBeenCalledWith('Pick a model to generate with.');
    expect(completeLlm).not.toHaveBeenCalled();
  });

  it('saves the generated cases as a dataset and closes', async () => {
    completeLlm.mockResolvedValue(reply([{ vars: { q: 'hi' }, reference: 'refuse' }]));
    const onCreated = vi.fn();
    open(onCreated);
    d.options();
    pick('Generate with', 'm1 (Cloud)');
    fireEvent.click(button('Generate dataset'));
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    const [saved] = datasets();
    expect(saved).toMatchObject({ name: d.dataset, cases: [{ vars: { q: 'hi' } }] });
    expect(onCreated).toHaveBeenCalledWith(saved?.id);
    expect(completeLlm.mock.calls[0]?.[0]).toMatchObject({ provider: 'openai', model: 'm1' });
    expect(JSON.stringify(completeLlm.mock.calls[0]?.[0].messages)).toMatch(d.prompt);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    [{ ok: false, error: { message: 'bad key' } }, 'Generation failed: bad key'],
    [{ ok: false }, 'Generation failed: unknown error'],
    [reply([]), 'The model returned no usable cases.'],
  ])('keeps the dialog open when the model gives nothing usable (%#)', async (result, message) => {
    completeLlm.mockResolvedValue(result);
    open();
    pick('Generate with', 'm1 (Cloud)');
    fireEvent.click(button('Generate dataset'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
    expect(datasets()).toEqual([]);
    expect(button('Generate dataset')).toBeEnabled();
  });

  it.each([
    ['Cancel', false],
    ['Cancel', true],
    ['Close', false],
  ])('drops the result once closed with %s (reopened: %s)', async (close, reopen) => {
    let finish = (_result: unknown) => {};
    completeLlm.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const onCreated = vi.fn();
    open(onCreated);
    pick('Generate with', 'm1 (Cloud)');
    fireEvent.click(button('Generate dataset'));
    expect(screen.getByText(/Closing discards its result/)).toBeInTheDocument();
    fireEvent.click(button(close));
    if (reopen) fireEvent.click(button('Open dialog'));
    await act(async () => finish(reply([{ vars: { q: 'late' } }])));
    expect(datasets()).toEqual([]);
    expect(onCreated).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });
});

it('refuses a spec that is not JSON', () => {
  render(<DialogHarness Dialog={OpenApiGenDialog} />);
  fireEvent.click(button('Open dialog'));
  type('OpenAPI or Swagger spec (JSON)', 'openapi: 3.0.0');
  fireEvent.click(button('Generate dataset'));
  expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/must be valid JSON/));
});
