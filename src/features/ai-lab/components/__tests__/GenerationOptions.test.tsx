import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GenerationOptions } from '../GenerationOptions';

function setup(schemaError: string | null) {
  const onEffortChange = vi.fn();
  const onSchemaTextChange = vi.fn();
  render(
    <GenerationOptions
      idPrefix="t"
      effort=""
      onEffortChange={onEffortChange}
      schemaText=""
      onSchemaTextChange={onSchemaTextChange}
      schemaError={schemaError}
    />
  );
  return { onEffortChange, onSchemaTextChange };
}

describe('GenerationOptions', () => {
  it('passes effort and schema edits up, ignoring unknown effort values', () => {
    const { onEffortChange, onSchemaTextChange } = setup(null);
    const select = screen.getByLabelText('Reasoning effort') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'high' } });
    expect(onEffortChange).toHaveBeenCalledWith('high');
    const bogus = document.createElement('option');
    bogus.value = 'turbo';
    select.appendChild(bogus);
    fireEvent.change(select, { target: { value: 'turbo' } });
    expect(onEffortChange).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText(/JSON Schema/), { target: { value: '{}' } });
    expect(onSchemaTextChange).toHaveBeenCalledWith('{}');
    expect(screen.getByText(/structured output/)).toBeInTheDocument();
  });

  it('shows a schema error and marks the box invalid', () => {
    setup('Unexpected token');
    expect(screen.getByText('Invalid schema: Unexpected token')).toBeInTheDocument();
    expect(screen.getByLabelText(/JSON Schema/)).toHaveAttribute('aria-invalid', 'true');
  });
});
