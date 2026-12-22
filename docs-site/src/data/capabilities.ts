import data from './capabilities.json';

/** One capability row, generated from src/lib/shared/capabilities.ts. */
export interface Capability {
  name: string;
  area: string;
  label: string;
  web: boolean;
  desktop: boolean;
  notes?: string;
}

export const capabilities: Capability[] = data.rows;

/** How the capability matrix page groups areas. Every area in the data must
 * appear in exactly one group (docs-site/tests/capabilities.test.ts). */
export const capabilityGroups = [
  { id: 'http', label: 'HTTP and load testing', areas: ['http', 'loadTesting'] },
  { id: 'graphql', label: 'GraphQL', areas: ['graphql'] },
  { id: 'grpc', label: 'gRPC', areas: ['grpc'] },
  { id: 'websocket', label: 'WebSocket', areas: ['websocket'] },
  { id: 'socketio', label: 'Socket.IO', areas: ['socketio'] },
  { id: 'sse', label: 'Server-Sent Events', areas: ['sse'] },
  { id: 'kafka', label: 'Kafka', areas: ['kafka'] },
  { id: 'mqtt', label: 'MQTT', areas: ['mqtt'] },
  { id: 'mcp', label: 'MCP', areas: ['mcp'] },
  { id: 'scripts', label: 'Scripts', areas: ['scripts'] },
  {
    id: 'workspace',
    label: 'Collections, workflows and capture',
    areas: ['collections', 'workflows', 'mock', 'capture'],
  },
  {
    id: 'storage',
    label: 'Storage and desktop integration',
    areas: ['storage', 'native', 'console'],
  },
  { id: 'ai', label: 'AI assistant and AI Lab', areas: ['ai', 'aiLab'] },
] as const;

export type CapabilityGroupId = (typeof capabilityGroups)[number]['id'];

export function capabilitiesIn(groupId: CapabilityGroupId): Capability[] {
  const group = capabilityGroups.find((candidate) => candidate.id === groupId);
  if (!group) throw new Error(`Unknown capability group: ${groupId}`);
  const areas: readonly string[] = group.areas;
  return capabilities.filter((row) => areas.includes(row.area));
}

export function capability(name: string): Capability {
  const row = capabilities.find((candidate) => candidate.name === name);
  if (!row) throw new Error(`Unknown capability: ${name} (see src/lib/shared/capabilities.ts)`);
  return row;
}

/** Notes are plain text with `code` spans. Escape HTML, then turn the spans
 * into <code> elements. */
export function notesHtml(notes: string): string {
  const escaped = notes
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
  return escaped.replace(/`([^`]+)`/g, '<code>$1</code>');
}
