import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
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
});
