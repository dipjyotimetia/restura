import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ProtoChip } from '../ProtoChip';

describe('ProtoChip', () => {
  it('is the protocol name in its colour, with no fill or glyph', () => {
    const { container, rerender } = render(<ProtoChip protocol="grpc" size="sm" />);
    expect(screen.getByText('gRPC')).toHaveClass('min-w-9');
    rerender(<ProtoChip protocol="grpc" />);
    const chip = screen.getByText('gRPC');
    expect(chip.style.color).toBe('var(--color-proto-grpc)');
    expect(chip.style.background).toBe('');
    expect(container.querySelector('svg')).toBeNull();
  });

  it('keeps the name as written, never in capitals', () => {
    render(<ProtoChip protocol="kafka" />);
    expect(screen.getByText('Kafka')).not.toHaveClass('uppercase');
  });
});
