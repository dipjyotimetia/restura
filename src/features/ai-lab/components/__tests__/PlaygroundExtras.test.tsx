import type { ChatAttachment } from '@shared/protocol/ai/types';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AttachmentPicker,
  CellThread,
  FollowUpComposer,
  SamplingAndTools,
  toolCallText,
} from '../PlaygroundExtras';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));

const fakeFile = (name: string, type: string, size = 3) => ({
  name,
  type,
  size,
  arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
});
const png = (name: string): ChatAttachment => ({
  kind: 'image',
  mediaType: 'image/png',
  name,
  data: 'AQID',
});

function fileInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector('input[type="file"]');
  if (!(input instanceof HTMLInputElement)) throw new Error('no file input');
  return input;
}

beforeEach(() => toastError.mockClear());

describe('SamplingAndTools', () => {
  it('shows help when valid and the error when not', () => {
    const onTemperatureText = vi.fn();
    const onToolsText = vi.fn();
    const { rerender } = render(
      <SamplingAndTools
        temperatureText=""
        onTemperatureText={onTemperatureText}
        temperatureError={null}
        toolsText=""
        onToolsText={onToolsText}
        toolsError={null}
      />
    );
    expect(screen.getByRole('button', { name: /About Temperature/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /About Tools/ })).toBeTruthy();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Temperature (optional)' }), {
      target: { value: '0.5' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /^Tools/ }), {
      target: { value: '[]' },
    });
    expect(onTemperatureText).toHaveBeenCalledWith('0.5');
    expect(onToolsText).toHaveBeenCalledWith('[]');
    rerender(
      <SamplingAndTools
        temperatureText="9"
        onTemperatureText={onTemperatureText}
        temperatureError="Temperature must be 0 to 2."
        toolsText="x"
        onToolsText={onToolsText}
        toolsError="Tools must be a JSON array."
      />
    );
    expect(screen.getByText('Temperature must be 0 to 2.').className).toContain('text-destructive');
    expect(screen.getByRole('textbox', { name: /^Tools/ }).getAttribute('aria-invalid')).toBe(
      'true'
    );
  });
});

describe('AttachmentPicker', () => {
  it('adds images and PDFs, reports refused files, and removes one', async () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <AttachmentPicker attachments={[]} onChange={onChange} />
    );
    fireEvent.change(fileInput(container), {
      target: {
        files: [
          fakeFile('a.png', 'image/png'),
          fakeFile('notes.txt', 'text/plain'),
          fakeFile('b.pdf', 'application/pdf'),
        ],
      },
    });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const added = onChange.mock.calls[0]?.[0] as ChatAttachment[];
    expect(added.map((a) => a.name)).toEqual(['a.png', 'b.pdf']);
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('notes.txt'));

    rerender(<AttachmentPicker attachments={added} onChange={onChange} />);
    expect(screen.getByRole('list', { name: 'Attachments' }).children).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Remove a.png' }));
    expect((onChange.mock.calls[1]?.[0] as ChatAttachment[]).map((a) => a.name)).toEqual(['b.pdf']);
  });

  it('stops at the attachment limit and ignores an empty pick', async () => {
    const onChange = vi.fn();
    const three = [png('1.png'), png('2.png'), png('3.png')];
    const { container } = render(<AttachmentPicker attachments={three} onChange={onChange} />);
    fireEvent.change(fileInput(container), { target: { files: null } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(fileInput(container), {
      target: { files: [fakeFile('4.png', 'image/png'), fakeFile('5.png', 'image/png')] },
    });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(onChange.mock.calls[0]?.[0]).toHaveLength(4);
    expect(toastError).toHaveBeenCalledWith('At most 4 attachments per message.');
  });

  it('disables picking once full', () => {
    const four = [png('1.png'), png('2.png'), png('3.png'), png('4.png')];
    render(<AttachmentPicker attachments={four} onChange={vi.fn()} label="Attach" />);
    expect(screen.getByRole('button', { name: /Attach/ }).hasAttribute('disabled')).toBe(true);
  });
});

describe('FollowUpComposer', () => {
  it('sends with the button, ignores empty text, and hides attachments for tool results', () => {
    const onSend = vi.fn();
    const { rerender } = render(
      <FollowUpComposer toolCallers={0} modelCount={2} onSend={onSend} />
    );
    const send = screen.getByRole('button', { name: /Send/ });
    expect(send.hasAttribute('disabled')).toBe(true);
    const box = screen.getByLabelText('Follow-up to 2 models');
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'why?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(send);
    expect(onSend).toHaveBeenCalledWith('why?', []);
    expect((box as HTMLTextAreaElement).value).toBe('');
    expect(screen.getByRole('button', { name: /Attach/ })).toBeTruthy();

    rerender(<FollowUpComposer toolCallers={2} modelCount={2} onSend={onSend} />);
    const toolBox = screen.getByLabelText('Tool result to 2 models');
    expect(toolBox.getAttribute('placeholder')).toContain('temperature');
    expect(screen.queryByRole('button', { name: /Attach/ })).toBeNull();
  });
});

describe('CellThread', () => {
  it('shows nothing for a first turn', () => {
    const { container } = render(
      <CellThread
        messages={[
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'hi' },
        ]}
      />
    );
    expect(container.innerHTML).toBe('');
  });

  it('labels each turn and shows tool calls and attachment names', () => {
    render(
      <CellThread
        messages={[
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'look', attachments: [png('chart.png')] },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'c', name: 'get_weather', input: '{"city":"Lima"}' }],
          },
          { role: 'tool', content: '{"t":21}', toolCallId: 'c' },
          { role: 'assistant', content: '' },
        ]}
      />
    );
    expect(screen.getByText('Conversation so far')).toBeTruthy();
    expect(screen.getByText(/look \[chart\.png\]/)).toBeTruthy();
    expect(screen.getByText('called get_weather({"city":"Lima"})')).toBeTruthy();
    expect(screen.getByText('Tool result:')).toBeTruthy();
    expect(screen.getAllByText('Model:')).toHaveLength(2);
    expect(screen.getByText('You:')).toBeTruthy();
  });

  it('writes no text for a turn without tool calls', () => {
    expect(toolCallText({})).toBe('');
  });
});
