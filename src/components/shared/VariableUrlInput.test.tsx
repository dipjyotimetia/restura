import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ECHO_URLS } from '@/lib/shared/echo-defaults';
import { requestUrlFocus, restoreUrlFocus } from '@/lib/shared/urlFocus';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { VariableUrlInput } from './VariableUrlInput';

function Harness({ initial, invalid }: { initial: string; invalid?: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <VariableUrlInput
      value={value}
      onValueChange={setValue}
      variableScope="connection"
      aria-label="WebSocket URL"
      invalid={invalid}
    />
  );
}

describe('VariableUrlInput', () => {
  beforeEach(() => {
    useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
    useGlobalsStore.setState({ vars: { host: 'echo.dev' } });
  });

  it('edits the value and overlays {{variables}} with their status', () => {
    const { container } = render(<Harness initial="" />);
    const input = screen.getByRole('textbox', { name: 'WebSocket URL' });
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();

    fireEvent.change(input, { target: { value: 'wss://{{host}}/{{missing}}' } });
    expect(input).toHaveValue('wss://{{host}}/{{missing}}');
    const overlay = container.querySelector('[aria-hidden="true"]');
    expect(overlay).toHaveTextContent('wss://{{host}}/{{missing}}');
    expect(input.className).toContain('text-transparent');
  });

  it('skips the overlay and flags the field when invalid', () => {
    const { container } = render(<Harness initial="{{host}}" invalid />);
    const input = screen.getByRole('textbox', { name: 'WebSocket URL' });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.className).toContain('text-danger');
    expect(container.querySelector('.pointer-events-none')).toBeNull();
  });

  it('scrolls the overlay with the input so the drawn text stays under the caret', () => {
    const { container } = render(<Harness initial="wss://{{host}}/a/very/long/path" />);
    const input = screen.getByRole('textbox', { name: 'WebSocket URL' });
    input.scrollLeft = 120;
    fireEvent.scroll(input);
    expect(container.querySelector('[aria-hidden="true"]')?.scrollLeft).toBe(120);
  });

  it('takes focus once when a new tab asked for it', () => {
    const first = render(<Harness initial="wss://echo.dev" />);
    expect(screen.getByRole('textbox')).not.toHaveFocus();
    first.unmount();

    requestUrlFocus();
    render(<Harness initial="wss://echo.dev" />);
    const input = screen.getByRole<HTMLInputElement>('textbox');
    expect(input).toHaveFocus();
    expect(input.selectionEnd).toBe('wss://echo.dev'.length);

    // A menu's focus trap may take it back until the menu has closed.
    input.blur();
    restoreUrlFocus();
    expect(input).toHaveFocus();
    input.blur();
    restoreUrlFocus();
    expect(input).not.toHaveFocus();
  });

  describe('a new tab with the example URL', () => {
    const selected = (input: HTMLInputElement) =>
      input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0);
    const field = () => screen.getByRole<HTMLInputElement>('textbox');

    it('is selected by the first click, so a paste replaces it', async () => {
      render(<Harness initial={ECHO_URLS.http} />);
      await userEvent.click(field());
      await waitFor(() => expect(selected(field())).toBe(ECHO_URLS.http));
      await userEvent.paste('http://127.0.0.1:9766/echo');
      expect(field()).toHaveValue('http://127.0.0.1:9766/echo');
    });

    it('is selected by a right click, not by a second click or a drag', async () => {
      render(<Harness initial={ECHO_URLS.http} />);
      field().focus();
      field().setSelectionRange(3, 3);
      fireEvent.mouseDown(field());
      fireEvent.mouseUp(field());
      field().blur();
      fireEvent.mouseDown(field(), { clientX: 10 });
      fireEvent.mouseUp(field(), { clientX: 60 });
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(selected(field())).toBe('');
      fireEvent.mouseDown(field(), { button: 2 });
      fireEvent.contextMenu(field());
      await waitFor(() => expect(selected(field())).toBe(ECHO_URLS.http));
    });

    it('leaves a URL of the user alone', async () => {
      render(<Harness initial="https://api.test/users" />);
      await userEvent.click(field());
      expect(selected(field())).toBe('');
    });
  });

  it('joins a pasted URL that was wrapped over two lines', async () => {
    render(<Harness initial="https://x.dev/echo?old=1" />);
    const input = screen.getByRole<HTMLInputElement>('textbox');
    input.focus();
    input.select();
    await userEvent.paste('  https://api.test/echo?a=1\n  &b=2 \r\n');
    expect(input).toHaveValue('https://api.test/echo?a=1&b=2');
    input.setSelectionRange(21, 21);
    await userEvent.paste('\n/v2');
    expect(input).toHaveValue('https://api.test/echo/v2?a=1&b=2');
    await waitFor(() => expect(input.selectionStart).toBe(24));
  });

  it('leaves a paste to its owner when that handled it', () => {
    const onChange = vi.fn();
    render(
      <VariableUrlInput value="" onValueChange={onChange} onPaste={(e) => e.preventDefault()} />
    );
    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { getData: () => 'curl\nx' } });
    expect(onChange).not.toHaveBeenCalled();
  });
});
