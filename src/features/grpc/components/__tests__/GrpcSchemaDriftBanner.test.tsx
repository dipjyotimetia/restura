/** #937 — the "schema changed since saved" notice in the gRPC builder. */
import type { GrpcSchemaChange } from '@shared/protocol/grpc-schema-drift';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { UseGrpcSchemaDrift } from '@/features/grpc/hooks/useGrpcSchemaDrift';
import { GrpcSchemaDriftBanner } from '../GrpcSchemaDriftBanner';

const SNAPSHOT = { kind: 'proto', fileName: 's.proto', text: 'syntax = "proto3";' } as const;

function state(changes: GrpcSchemaChange[]): UseGrpcSchemaDrift {
  const breaking = changes.filter((c) => c.severity === 'breaking').length;
  return {
    drift: {
      saved: SNAPSHOT,
      next: SNAPSHOT,
      diff: { changes, breaking, nonBreaking: changes.length - breaking },
    },
    onServiceReflected: vi.fn(),
    saveUpload: vi.fn(),
    clearUpload: vi.fn(),
    accept: vi.fn(),
    dismiss: vi.fn(),
  };
}

const added: GrpcSchemaChange = {
  rule: 'RPC_ADDED',
  severity: 'non-breaking',
  path: 'shop.v1.Shop.List',
  message: 'Method shop.v1.Shop.List was added',
};
const removed: GrpcSchemaChange = {
  rule: 'FIELD_NO_DELETE',
  severity: 'breaking',
  path: 'shop.v1.Item.qty',
  message: 'Field qty (#2) was removed',
};

describe('GrpcSchemaDriftBanner', () => {
  it('renders nothing without pending drift', () => {
    const { container } = render(<GrpcSchemaDriftBanner drift={{ ...state([]), drift: null }} />);
    expect(container.firstChild).toBeNull();
  });

  it('summarises additive-only drift', () => {
    render(<GrpcSchemaDriftBanner drift={state([added])} />);
    const banner = screen.getByRole('status', { name: 'gRPC schema drift' });
    expect(banner).toHaveTextContent("The server's schema changed: 1 non-breaking");
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByRole('listitem')).toHaveTextContent(
      /^Non-breakingMethod shop\.v1\.Shop\.List was added$/
    );
  });

  it('lists breaking changes, says what each applies to, and wires the actions', () => {
    const drift = state([removed, added]);
    render(<GrpcSchemaDriftBanner drift={drift} />);
    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent('1 breaking, 1 non-breaking');
    const details = screen.getByRole('button', { name: 'Details' });
    fireEvent.click(details);
    expect(details).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(
      'Breakingshop.v1.Item.qtyField qty (#2) was removed'
    );
    fireEvent.click(details);
    expect(screen.queryByRole('listitem')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Keep saved schema' }));
    fireEvent.click(screen.getByRole('button', { name: 'Use new schema' }));
    expect(drift.dismiss).toHaveBeenCalledOnce();
    expect(drift.accept).toHaveBeenCalledOnce();
  });
});
