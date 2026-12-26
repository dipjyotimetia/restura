/** #914 — the per-request wire protocol selector in the gRPC Settings tab. */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

import { GrpcSettingsPanel } from '../GrpcSettingsPanel';

function renderPanel(wireProtocol?: 'grpc' | 'connect' | 'grpc-web' | 'grpc-web-text') {
  const onWireProtocolChange = vi.fn();
  render(
    <GrpcSettingsPanel
      retryMaxAttempts={1}
      retryDelayMs={0}
      useCompression={false}
      onRetryMaxAttemptsChange={vi.fn()}
      onRetryDelayMsChange={vi.fn()}
      onUseCompressionChange={vi.fn()}
      wireProtocol={wireProtocol}
      onWireProtocolChange={onWireProtocolChange}
    />
  );
  return onWireProtocolChange;
}

describe('GrpcSettingsPanel wire protocol', () => {
  it('web offers gRPC-Web (binary + text) and Connect, not native gRPC', () => {
    platform.electron = false;
    const onChange = renderPanel();
    const group = screen.getByRole('radiogroup', { name: 'gRPC wire protocol' });
    expect(group).toHaveTextContent('gRPC-Web text');
    expect(screen.queryByRole('radio', { name: 'gRPC' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'gRPC-Web' }));
    expect(onChange).toHaveBeenCalledWith('grpc-web');
  });

  it('desktop offers native gRPC but not the text mode; Auto clears the field', () => {
    platform.electron = true;
    const onChange = renderPanel('grpc-web');
    expect(screen.getByRole('radio', { name: 'gRPC' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'gRPC-Web text' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'gRPC-Web' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: 'Auto' }));
    expect(onChange).toHaveBeenCalledWith(undefined);
  });
});

describe('GrpcSettingsPanel wire protocol help', () => {
  const help = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'About protocol' }));
    return (await screen.findByRole('tooltip')).textContent;
  };

  it('explains the choices of this platform in the tip', async () => {
    platform.electron = false;
    renderPanel();
    expect(await help()).toMatch(/Auto uses Connect, which needs no schema/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('desktop: says when Auto falls back', async () => {
    platform.electron = true;
    renderPanel('grpc');
    expect(await help()).toMatch(/falls back to Connect.*gRPC never falls back/);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    [false, 'grpc', /Native gRPC needs the desktop app/],
    [true, 'grpc-web-text', /works in the web app only/],
  ] as const)('electron=%s wire=%s says it cannot be sent here', (electron, wire, problem) => {
    platform.electron = electron;
    renderPanel(wire);
    expect(screen.getByRole('alert')).toHaveTextContent(problem);
  });
});

describe('GrpcSettingsPanel retry and compression', () => {
  function renderSettings(props: { retryMaxAttempts: number; useCompression?: boolean }) {
    const handlers = {
      onRetryMaxAttemptsChange: vi.fn(),
      onRetryDelayMsChange: vi.fn(),
      onUseCompressionChange: vi.fn(),
    };
    render(
      <GrpcSettingsPanel
        retryMaxAttempts={props.retryMaxAttempts}
        retryDelayMs={250}
        useCompression={props.useCompression ?? false}
        {...handlers}
      />
    );
    return handlers;
  }

  it('clamps retry attempts to 1–10 and the delay to non-negative numbers', () => {
    platform.electron = true;
    const h = renderSettings({ retryMaxAttempts: 1 });
    const attempts = screen.getByLabelText('Max retry attempts');
    fireEvent.change(attempts, { target: { value: '42' } });
    fireEvent.change(attempts, { target: { value: '0' } });
    // An emptied field is still being typed in: nothing is saved for it.
    fireEvent.change(attempts, { target: { value: '' } });
    expect(h.onRetryMaxAttemptsChange.mock.calls).toEqual([[10], [1]]);
    const delay = screen.getByLabelText('Retry delay in milliseconds');
    fireEvent.change(delay, { target: { value: '-5' } });
    fireEvent.change(delay, { target: { value: '' } });
    expect(h.onRetryDelayMsChange.mock.calls).toEqual([[0]]);
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('web: compression is locked and marked desktop only', () => {
    platform.electron = false;
    const h = renderSettings({ retryMaxAttempts: 1, useCompression: true });
    const toggle = screen.getByRole('switch', { name: 'Send gzip-compressed requests' });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(h.onUseCompressionChange).not.toHaveBeenCalled();
    expect(screen.getByText('Desktop only')).toBeInTheDocument();
  });

  it('desktop: compression can be turned on', () => {
    platform.electron = true;
    const h = renderSettings({ retryMaxAttempts: 1 });
    fireEvent.click(screen.getByRole('switch', { name: 'Send gzip-compressed requests' }));
    expect(h.onUseCompressionChange).toHaveBeenCalledWith(true);
    expect(screen.queryByText('Desktop only')).toBeNull();
  });
});
