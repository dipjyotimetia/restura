import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  type McpArgumentField as Field,
  McpArgumentField,
  mcpNumberRangeError,
} from '../McpArgumentField';

const base: Field = { name: 'arg', type: 'string', required: false, isComplex: false };

function setup(field: Partial<Field>, props: { value?: string; error?: string } = {}) {
  const onChange = vi.fn();
  render(
    <McpArgumentField
      field={{ ...base, ...field }}
      value={props.value ?? ''}
      {...(props.error ? { error: props.error } : {})}
      onChange={onChange}
    />
  );
  return onChange;
}

describe('mcpNumberRangeError', () => {
  const f: Field = { ...base, type: 'number', minimum: 2, maximum: 5 };
  it('reports below-min and above-max, and accepts in-range or non-number values', () => {
    expect(mcpNumberRangeError(f, 1)).toBe('Must be at least 2.');
    expect(mcpNumberRangeError(f, 6)).toBe('Must be at most 5.');
    expect(mcpNumberRangeError(f, 3)).toBeNull();
    expect(mcpNumberRangeError(f, '9')).toBeNull();
    expect(mcpNumberRangeError(base, 100)).toBeNull();
  });
});

describe('McpArgumentField', () => {
  it('says that a value is required and keeps the description in a tip', async () => {
    setup({ required: true, description: 'Pick one' });
    expect(screen.getByText('required')).toBeInTheDocument();
    expect(screen.queryByText('Pick one')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'About arg' }));
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Pick one');
  });

  it('renders a required enum with a Choose prompt and reports the selection', () => {
    const onChange = setup({ required: true, enumValues: ['a', 'b'] });
    expect(screen.getByRole('option', { name: 'Choose…' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('arg'), { target: { value: 'b' } });
    expect(onChange).toHaveBeenCalledWith('b');
  });

  it('offers "Not set" for an optional enum but no blank option once a required value is chosen', () => {
    setup({ enumValues: ['a'] });
    expect(screen.getByRole('option', { name: 'Not set' })).toBeInTheDocument();
  });

  it('omits the blank option for a required enum with a valid selection', () => {
    setup({ required: true, enumValues: ['a', 'b'] }, { value: 'a' });
    expect(screen.queryByRole('option', { name: 'Choose…' })).toBeNull();
  });

  it('renders booleans as a switch that emits true/false', () => {
    const onChange = setup({ type: 'boolean' }, { value: 'false' });
    expect(screen.queryByText('Not set')).toBeNull();
    expect(screen.getByRole('switch', { name: 'arg' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('switch', { name: 'arg' }));
    expect(onChange).toHaveBeenCalledWith('true');
  });

  it('says "Not set" for a boolean with no value', () => {
    setup({ type: 'boolean' });
    expect(screen.getByText('Not set')).toBeInTheDocument();
  });

  it.each([
    ['array', '[]'],
    ['json', 'JSON'],
    ['object', '{}'],
  ])('uses a textarea with the right placeholder for complex %s fields', (type, placeholder) => {
    const onChange = setup({ type, isComplex: true });
    const area = screen.getByLabelText('arg');
    expect(area).toHaveAttribute('placeholder', placeholder);
    fireEvent.change(area, { target: { value: '[1]' } });
    expect(onChange).toHaveBeenCalledWith('[1]');
  });

  it('uses a numeric text box that accepts {{var}} tokens and describes bounds', () => {
    const onChange = setup({ type: 'integer', minimum: 1, maximum: 9 });
    const input = screen.getByLabelText('arg');
    expect(input).not.toHaveAttribute('type', 'number');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(screen.getByText('integer, 1 to 9')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: '{{limit}}' } });
    expect(onChange).toHaveBeenCalledWith('{{limit}}');
  });

  it('uses a decimal keyboard for number fields and describes one-sided bounds', () => {
    setup({ type: 'number', minimum: 0 });
    expect(screen.getByLabelText('arg')).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByText('number, at least 0')).toBeInTheDocument();
  });

  it('describes a maximum-only bound', () => {
    setup({ type: 'number', maximum: 4 });
    expect(screen.getByText('number, at most 4')).toBeInTheDocument();
  });

  it('masks sensitive fields and warns', () => {
    setup({ sensitive: true });
    expect(screen.getByLabelText('arg')).toHaveAttribute('type', 'password');
    expect(screen.getByRole('note')).toHaveTextContent('looks like a secret');
  });

  it('links an error message to the control via aria-describedby', () => {
    setup({}, { error: 'bad value' });
    expect(screen.getByRole('alert')).toHaveTextContent('bad value');
    expect(screen.getByLabelText('arg')).toHaveAttribute('aria-describedby', 'arg-error');
    expect(screen.getByLabelText('arg')).toHaveAttribute('aria-invalid', 'true');
  });

  it('reports typing in a plain text field', () => {
    const onChange = setup({});
    fireEvent.change(screen.getByLabelText('arg'), { target: { value: 'hi' } });
    expect(onChange).toHaveBeenCalledWith('hi');
  });
});
