import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { VariableInput } from '../VariableInput';

const send = vi.fn();

function Field({ initial = '' }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <VariableInput
        aria-label="URL"
        value={value}
        onValueChange={setValue}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.defaultPrevented) send();
        }}
      />
      <button type="button">next</button>
    </>
  );
}

const field = () => screen.getByLabelText<HTMLInputElement>('URL');
const option = (name: string) => screen.queryByRole('option', { name: new RegExp(`^${name}`) });

// jsdom has no layout; cmdk scrolls the selected row into view.
Element.prototype.scrollIntoView ??= () => {};

describe('VariableInput suggestions from the keyboard', () => {
  beforeEach(() => {
    send.mockReset();
    useGlobalsStore.setState({ vars: { baseA: 'v', baseB: 'v', baseC: 'v' } });
  });

  it('inserts the first match with Enter, without sending, and sends on the next Enter', async () => {
    const u = userEvent.setup();
    render(<Field />);
    await u.type(field(), '{{{{baseA');
    expect(option('baseA')).toHaveAttribute('aria-selected', 'true');
    await u.keyboard('{Enter}');
    expect(field()).toHaveValue('{{baseA}}');
    expect(send).not.toHaveBeenCalled();
    await u.keyboard('{Enter}');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('moves with the arrow keys and inserts with Tab, keeping focus in the field', async () => {
    const u = userEvent.setup();
    render(<Field />);
    await u.type(field(), '{{{{base');
    await u.keyboard('{ArrowDown}{ArrowDown}{ArrowUp}');
    expect(option('baseB')).toHaveAttribute('aria-selected', 'true');
    await u.keyboard('{Tab}');
    expect(field()).toHaveValue('{{baseB}}');
    expect(field()).toHaveFocus();
  });

  it('closes on Escape and leaves Enter to the field when nothing matches', async () => {
    const u = userEvent.setup();
    render(<Field />);
    await u.type(field(), '{{{{base');
    await u.keyboard('{Escape}');
    expect(option('baseA')).toBeNull();
    await u.keyboard('{Enter}');
    expect(send).toHaveBeenCalledTimes(1);
    await u.type(field(), 'zzzz');
    await u.keyboard('{Enter}');
    expect(send).toHaveBeenCalledTimes(2);
    expect(field()).toHaveValue('{{basezzzz');
  });

  it('replaces the whole token when choosing inside an existing one', async () => {
    const u = userEvent.setup();
    render(<Field initial="{{ol}}/x/{{keep}}" />);
    await u.click(field());
    field().setSelectionRange(3, 3);
    await u.keyboard('{Backspace}base');
    await u.keyboard('{Enter}');
    expect(field()).toHaveValue('{{baseA}}/x/{{keep}}');
  });
});
