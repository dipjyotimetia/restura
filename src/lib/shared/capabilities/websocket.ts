// Capability rows: WebSocket.
// Order is significant: it is the row order of docs/CAPABILITY_MATRIX.md.
import type { CapabilityRow } from './types';

export const WEBSOCKET_CAPABILITIES = {
  'websocket.basic': {
    label: 'WebSocket connect',
    web: true,
    desktop: true,
    notes:
      'The CLI (`restura run`) runs saved WebSocket items too (#881): variables, handshake headers, subprotocols and the opening message resolve, the SSRF guard and DNS-pinned dial apply, and it captures frames for --ws-duration / --ws-messages. Handshake auth (own or inherited) applies as in the app. CLI gaps: no saved-message templates, heartbeat or auto-reconnect. See “WebSocket / Socket.IO connections in collections” for collection-runner support',
  },
  'websocket.customHeaders': {
    label: 'WebSocket custom request headers',
    web: false,
    desktop: true,
    notes:
      'Browser WS API forbids handshake headers; web connects directly and warns when headers would be dropped. The /api/ws-ticket → /api/ws Worker relay exists but is not wired into the renderer yet',
  },
  'websocket.auth': {
    label: 'WebSocket handshake auth (Bearer, Basic, API key, OAuth 2.0)',
    web: false,
    desktop: true,
    notes:
      "The connection's own auth, or the folder / collection auth a saved item inherits, becomes handshake headers (#894). Desktop and the CLI send them, and a keychain-stored secret is applied in the main process. The browser WebSocket API cannot send headers, so web warns and only an API key sent as a query parameter reaches the server. Sign-at-wire auth (AWS Signature, OAuth 1.0, Digest, NTLM, WSSE) is refused everywhere. A desktop secret variable (OS keychain or external) in the URL, headers, subprotocols, auth or a sent text/JSON frame is resolved by the main process at connect/send time and a server echo of it is redacted; the transcript shows the {{name}} token. Web refuses such a connect and warns on such a frame (#890)",
  },
  'websocket.viaWorkerProxy': {
    label: 'WS through Worker (SSRF gate, header policy)',
    web: false,
    desktop: false,
    notes:
      'Worker routes exist (/api/ws-ticket, /api/ws) but the web renderer connects directly via the browser WebSocket API (as do Socket.IO and GraphQL subscriptions), so an in-app check refuses loopback / private / cloud-metadata targets unless "Allow private / internal IPs" is on, and confirms before sending credentials over ws:// (#898); desktop uses Node ws with the DNS-pinned guard',
  },
  'websocket.ping': {
    label: 'WebSocket ping / pong frames (with RTT)',
    web: false,
    desktop: true,
    notes:
      'The browser WebSocket API exposes no ping/pong control frames; web disables the Ping control with an explanatory tooltip. Custom close code/reason and the negotiated subprotocol/extensions work on both',
  },
  'websocket.perMessageDeflateToggle': {
    label: 'Disable WebSocket permessage-deflate per connection',
    web: false,
    desktop: true,
    notes: 'The browser always negotiates compression itself; desktop can turn the offer off',
  },
} as const satisfies Record<string, CapabilityRow>;
