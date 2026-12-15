// Capability rows: Socket.IO.
// Order is significant: it is the row order of docs/CAPABILITY_MATRIX.md.
import type { CapabilityRow } from './types';

export const SOCKETIO_CAPABILITIES = {
  'socketio.basic': {
    label: 'Socket.IO client',
    web: true,
    desktop: true,
    notes:
      'Desktop refuses a redirected handshake or polling request and reports it; on web, the browser handles polling redirects. Every connect creates a fresh Manager (never multiplexed); the saved forceNew option has no effect',
  },
  'socketio.secretVariables': {
    label: 'Socket.IO desktop secret variables',
    web: false,
    desktop: true,
    notes:
      'A desktop secret variable (OS keychain or external) in the URL, namespace, path, query, extra header values, handshake auth (key-value or inside a JSON string), an emitted event name or args (inside a JSON string), or an ack reply is resolved by the main process at connect/send time; whatever the server sends back is redacted and the transcript shows the {{name}} token. A value that spells another secret token is refused. Web sends such a token literally and warns (#890)',
  },
} as const satisfies Record<string, CapabilityRow>;
