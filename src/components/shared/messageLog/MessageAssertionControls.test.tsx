import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  MessageAssertionBadge,
  MessageAssertionButton,
  MessageAssertionDetails,
} from './MessageAssertionControls';

describe('MessageAssertionBadge', () => {
  it('renders nothing without a result', () => {
    const { container } = render(<MessageAssertionBadge result={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows pass, fail and error summaries', () => {
    const { rerender } = render(
      <MessageAssertionBadge
        result={{ status: 'passed', tests: [{ name: 'a', passed: true }], errors: [] }}
      />
    );
    expect(screen.getByTestId('message-assertion-badge').textContent).toBe('✓ 1/1');
    rerender(
      <MessageAssertionBadge
        result={{
          status: 'failed',
          tests: [
            { name: 'a', passed: true },
            { name: 'b', passed: false },
          ],
          errors: [],
        }}
      />
    );
    expect(screen.getByTestId('message-assertion-badge').textContent).toBe('✗ 1/2');
    rerender(<MessageAssertionBadge result={{ status: 'error', tests: [], errors: ['x'] }} />);
    expect(screen.getByTestId('message-assertion-badge').textContent).toBe('! err');
  });
});

describe('MessageAssertionDetails', () => {
  it('lists tests and, for errors, the error messages', () => {
    const { rerender } = render(<MessageAssertionDetails result={undefined} />);
    expect(screen.queryByRole('list')).toBeNull();
    rerender(
      <MessageAssertionDetails
        result={{
          status: 'failed',
          tests: [
            { name: 'is json', passed: true },
            { name: 'has type', passed: false, error: 'expected 1 to equal 2' },
          ],
          errors: ['dup'],
        }}
      />
    );
    expect(screen.getByText(/has type — expected 1 to equal 2/)).toBeInTheDocument();
    expect(screen.queryByText(/dup/)).toBeNull();
    rerender(
      <MessageAssertionDetails result={{ status: 'error', tests: [], errors: ['SyntaxError'] }} />
    );
    expect(screen.getByText(/SyntaxError/)).toBeInTheDocument();
  });
});

describe('MessageAssertionButton', () => {
  it('saves an edit when Escape closes the editor, and nothing when there is none', () => {
    const onChange = vi.fn();
    render(<MessageAssertionButton config={undefined} onChange={onChange} />);
    const trigger = screen.getByRole('button', { name: 'Message assertions' });
    const editor = () => screen.getByRole('textbox', { name: 'Message assertion script' });
    fireEvent.click(trigger);
    fireEvent.keyDown(editor(), { key: 'Escape' });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(trigger);
    fireEvent.change(editor(), { target: { value: 'pm.test()' } });
    fireEvent.keyDown(editor(), { key: 'Escape' });
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ enabled: false, script: 'pm.test()' });
  });

  it('edits the script on blur and toggles enablement', () => {
    const onChange = vi.fn();
    render(<MessageAssertionButton noun="frame" config={undefined} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Frame assertions' }));
    const editor = screen.getByRole('textbox', { name: 'Frame assertion script' });
    fireEvent.change(editor, { target: { value: 'pm.test("t", () => {})' } });
    fireEvent.blur(editor);
    expect(onChange).toHaveBeenLastCalledWith({ enabled: false, script: 'pm.test("t", () => {})' });
    fireEvent.click(screen.getByRole('switch', { name: 'Enable frame assertions' }));
    expect(onChange).toHaveBeenLastCalledWith({ enabled: true, script: 'pm.test("t", () => {})' });
  });

  it('does not emit a change when the script is unchanged', () => {
    const onChange = vi.fn();
    render(
      <MessageAssertionButton
        noun="frame"
        config={{ enabled: true, script: 'x' }}
        onChange={onChange}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Frame assertions' }));
    fireEvent.blur(screen.getByRole('textbox', { name: 'Frame assertion script' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('defaults to "message" labels and shows a protocol hint', () => {
    render(
      <MessageAssertionButton
        config={{ enabled: false, script: '' }}
        onChange={vi.fn()}
        hint={<span>Topic is a header.</span>}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Message assertions' }));
    expect(screen.getByRole('textbox', { name: 'Message assertion script' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Enable message assertions' })).toBeInTheDocument();
    expect(screen.getByText('Topic is a header.')).toBeInTheDocument();
  });
});
