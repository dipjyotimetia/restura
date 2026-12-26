import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MODE_DESCRIPTORS, MODES_IN_MENU_ORDER } from '@/features/registry/modes';
import { focusUrlIfRequested, requestUrlFocus } from '@/lib/shared/urlFocus';
import { PROTOCOL_OPTIONS, ProtocolPicker } from '../ProtocolPicker';

const platform = vi.hoisted(() => ({ electron: true }));
vi.mock('@/lib/shared/platform', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/shared/platform')>();
  return { ...actual, isElectron: () => platform.electron };
});

describe('ProtocolPicker', () => {
  beforeEach(() => {
    platform.electron = true;
  });

  it('lists every mode once, in one order, with full names', () => {
    expect(PROTOCOL_OPTIONS.map((o) => [o.mode, o.label])).toMatchInlineSnapshot(`
      [
        [
          "http",
          "HTTP",
        ],
        [
          "graphql",
          "GraphQL",
        ],
        [
          "grpc",
          "gRPC",
        ],
        [
          "websocket",
          "WebSocket",
        ],
        [
          "socketio",
          "Socket.IO",
        ],
        [
          "sse",
          "SSE",
        ],
        [
          "mcp",
          "MCP",
        ],
        [
          "kafka",
          "Kafka",
        ],
        [
          "mqtt",
          "MQTT",
        ],
      ]
    `);
  });

  it('uses one "New … request" label style in the palette', () => {
    expect(MODES_IN_MENU_ORDER.map((m) => MODE_DESCRIPTORS[m].commandLabel)).toMatchInlineSnapshot(`
      [
        "New HTTP request",
        "New GraphQL request",
        "New gRPC request",
        "New WebSocket request",
        "New Socket.IO request",
        "New SSE request",
        "New MCP request",
        "New Kafka request",
        "New MQTT request",
      ]
    `);
  });

  it('renders a menu of full names and calls onSelect', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<ProtocolPicker onSelect={onSelect} trigger={<button type="button">Pick</button>} />);
    await user.click(screen.getByRole('button', { name: 'Pick' }));
    expect(
      screen.getAllByRole('menuitem').map((el) => el.getAttribute('aria-label') ?? el.textContent)
    ).toMatchInlineSnapshot(`
        [
          "HTTP",
          "GraphQL",
          "gRPC",
          "WebSocket",
          "Socket.IO",
          "SSE",
          "MCP",
          "Kafka",
          "MQTT",
        ]
      `);
    await user.click(screen.getByRole('menuitem', { name: 'GraphQL' }));
    expect(onSelect).toHaveBeenCalledWith('graphql');
  });

  it('returns focus to the trigger when dismissed but not after a pick', async () => {
    const user = userEvent.setup();
    render(
      <>
        <input aria-label="URL" />
        <ProtocolPicker
          onSelect={() => {
            requestUrlFocus();
            focusUrlIfRequested(screen.getByLabelText('URL', { selector: 'input' }));
          }}
          trigger={<button type="button">Pick</button>}
        />
      </>
    );
    await user.click(screen.getByRole('button', { name: 'Pick' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Pick' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('menuitem', { name: 'gRPC' }));
    expect(screen.getByLabelText('URL')).toHaveFocus();
  });

  it('gates desktop-only modes on web with aria-disabled and a badge, never native disabled', async () => {
    platform.electron = false;
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<ProtocolPicker onSelect={onSelect} trigger={<button type="button">Pick</button>} />);
    await user.click(screen.getByRole('button', { name: 'Pick' }));
    const kafka = screen.getByRole('menuitem', { name: /Kafka/ });
    expect(kafka).toHaveAttribute('aria-disabled', 'true');
    expect(kafka).not.toHaveAttribute('data-disabled');
    expect(kafka.getAttribute('aria-description')).toMatch(/desktop/i);
    expect(kafka).toHaveTextContent('Desktop only');
    await user.click(kafka);
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(screen.getByRole('menuitem', { name: /WebSocket/ }));
    expect(onSelect).toHaveBeenCalledWith('websocket');
  });
});
