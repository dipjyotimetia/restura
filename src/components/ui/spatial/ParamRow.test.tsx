import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ParamRow, type ParamRowData } from './ParamRow';

vi.mock('@/hooks/useVariableStatus', () => ({ useVariableDetails: () => [] }));

const row: ParamRowData = { id: 'r1', enabled: true, key: 'q', value: 'v', description: 'd' };

describe('ParamRow', () => {
  it('edits key, value and description, toggles and removes', () => {
    const onChange = vi.fn();
    const onRemove = vi.fn();
    render(<ParamRow row={row} onChange={onChange} onRemove={onRemove} />);

    fireEvent.change(screen.getByLabelText('Parameter key'), { target: { value: 'k2' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...row, key: 'k2' });
    fireEvent.change(screen.getByLabelText('Parameter value'), { target: { value: 'v2' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...row, value: 'v2' });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'd2' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...row, description: 'd2' });
    fireEvent.click(screen.getByRole('switch'));
    expect(onChange).toHaveBeenLastCalledWith({ ...row, enabled: false });
    fireEvent.click(screen.getByRole('button', { name: 'Remove parameter q' }));
    expect(onRemove).toHaveBeenCalledWith('r1');
  });

  it('names the remove button after the row key, with a generic fallback for an empty key', () => {
    const { rerender } = render(
      <ParamRow
        row={{ ...row, key: 'Accept' }}
        onChange={vi.fn()}
        onRemove={vi.fn()}
        itemLabel="header"
      />
    );
    expect(screen.getByRole('button', { name: 'Remove header Accept' })).toBeInTheDocument();
    rerender(
      <ParamRow
        row={{ ...row, key: '' }}
        onChange={vi.fn()}
        onRemove={vi.fn()}
        itemLabel="header"
      />
    );
    expect(screen.getByRole('button', { name: 'Remove empty header' })).toBeInTheDocument();
  });

  it('overlays {{vars}} in the value with their resolution status', () => {
    const { container } = render(
      <ParamRow
        row={{ ...row, value: '{{known}}-{{gone}}' }}
        onChange={vi.fn()}
        showVariableHighlight
        getStatus={(name) => (name === 'known' ? 'resolved' : 'unresolved')}
      />
    );
    expect(container.querySelector('[data-var="known"]')).toHaveClass('sp-variable');
    expect(container.querySelector('[data-var="gone"]')).toHaveClass('sp-variable-unresolved');
  });

  it('switches the value to a suggestion combobox when suggestions exist for the key', () => {
    render(
      <ParamRow
        row={{ ...row, key: 'Content-Type', value: '' }}
        onChange={vi.fn()}
        keySuggestions={[{ value: 'Content-Type' }]}
        valueSuggestionsFor={(key) => (key === 'Content-Type' ? ['application/json'] : undefined)}
      />
    );
    expect(screen.getAllByRole('combobox').length).toBeGreaterThanOrEqual(1);
  });
});
