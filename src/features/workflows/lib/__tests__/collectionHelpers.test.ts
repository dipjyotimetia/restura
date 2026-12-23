import { isOwsTaskBinding, owsResourceId } from '@shared/ows/bindings';
import { describe, expect, it } from 'vitest';
import type { CollectionItem, HttpRequest } from '@/types';
import {
  findItemByReference,
  findRequestByReference,
  findRequestInItems,
  flattenRequests,
} from '../collectionHelpers';

function httpRequest(id: string, name: string, bodyType: HttpRequest['body']['type'] = 'none') {
  return {
    id,
    name,
    type: 'http',
    method: 'GET',
    url: 'https://example.test',
    headers: [],
    params: [],
    body: { type: bodyType },
    auth: { type: 'none' },
  } as HttpRequest;
}

const items: CollectionItem[] = [
  { id: 'empty-folder', name: 'Empty', type: 'folder' },
  {
    id: 'users-folder',
    name: 'Users & teams',
    type: 'folder',
    items: [
      {
        id: 'http-item',
        name: 'Get user',
        type: 'request',
        request: httpRequest('http-1', 'Get user'),
      },
      {
        id: 'graphql-item',
        name: 'Lookup',
        type: 'request',
        request: httpRequest('graphql-1', 'Lookup', 'graphql'),
      },
      { id: 'missing-request', name: 'Broken', type: 'request' },
    ],
  },
  {
    id: 'mcp-item',
    name: 'Tool call',
    type: 'request',
    request: { id: 'mcp-1', name: 'Tool call', type: 'mcp' } as CollectionItem['request'],
  },
];

describe('workflow collection helpers', () => {
  it('finds saved requests by renderer id and portable encoded reference', () => {
    expect(findRequestInItems(items, 'graphql-1')).toMatchObject({ name: 'Lookup' });
    expect(findRequestInItems(items, 'missing')).toBeUndefined();
    expect(findRequestByReference(items, 'Users%20%26%20teams/Get%20user')).toMatchObject({
      id: 'http-1',
    });
    expect(findRequestByReference(items, 'Users%20%26%20teams/Missing')).toBeUndefined();
  });

  it('summarizes only executable saved requests with their workflow protocol and breadcrumbs', () => {
    expect(flattenRequests(items)).toEqual([
      {
        id: 'http-1',
        name: 'Get user',
        method: 'GET',
        kind: 'http',
        workflowProtocol: 'http',
        path: 'Users & teams / Get user',
        segments: ['Users & teams', 'Get user'],
      },
      {
        id: 'graphql-1',
        name: 'Lookup',
        method: 'GET',
        kind: 'http',
        workflowProtocol: 'graphql',
        path: 'Users & teams / Lookup',
        segments: ['Users & teams', 'Lookup'],
      },
      {
        id: 'mcp-1',
        name: 'Tool call',
        method: 'MCP',
        kind: 'mcp',
        workflowProtocol: null,
        path: 'Tool call',
        segments: ['Tool call'],
      },
    ]);
  });

  it('never resolves connection presets (Kafka / WebSocket) as workflow requests', () => {
    const presets = [
      {
        id: 'k',
        name: 'Topic',
        type: 'request',
        request: { id: 'kafka-1', name: 'Topic', type: 'kafka' },
      },
      {
        id: 'w',
        name: 'Socket',
        type: 'request',
        request: { id: 'ws-1', name: 'Socket', type: 'websocket' },
      },
    ] as never;
    expect(findRequestInItems(presets, 'kafka-1')).toBeUndefined();
    expect(findRequestInItems(presets, 'ws-1')).toBeUndefined();
    expect(findRequestByReference(presets, 'Topic')).toBeUndefined();
    expect(findItemByReference(presets, 'Socket')).toBeUndefined();
  });

  it('resolves references and ids through nested folders and ignores folders without a match', () => {
    const nested = [
      { id: 'a', name: 'A', type: 'folder', items: [{ id: 'x', name: 'X', type: 'folder' }] },
      {
        id: 'b',
        name: 'B',
        type: 'folder',
        items: [
          {
            id: 'c',
            name: 'C',
            type: 'folder',
            items: [
              {
                id: 'r',
                name: 'Deep',
                type: 'request',
                request: httpRequest('deep-1', 'Deep'),
              },
            ],
          },
        ],
      },
    ] as CollectionItem[];
    expect(findRequestInItems(nested, 'deep-1')).toMatchObject({ id: 'deep-1' });
    expect(findRequestByReference(nested, 'B/C/Deep')).toMatchObject({ id: 'deep-1' });
    expect(findRequestByReference(nested, 'C/Deep')).toBeUndefined();
    expect(findItemByReference(nested, 'B/C/Deep', '')?.id).toBe('r');
    // A non-empty parentPath prefixes every logical path (used when walking subtrees).
    expect(findItemByReference(nested[1]?.items ?? [], 'B/C/Deep', 'B')?.id).toBe('r');
  });

  it('classifies a request-typed item without a request payload as not a summary', () => {
    expect(flattenRequests([{ id: 'n', name: 'N', type: 'request' }])).toEqual([]);
    expect(flattenRequests([])).toEqual([]);
  });

  it('keeps names containing " / " as single segments and resolvable references', () => {
    const slashItems = [
      {
        id: 'f',
        name: 'A / B',
        type: 'folder',
        items: [
          {
            id: 'r',
            name: 'Get / one',
            type: 'request',
            request: {
              id: 'http-9',
              name: 'Get / one',
              type: 'http',
              method: 'GET',
              body: { type: 'none' },
            },
          },
        ],
      },
    ] as never;
    const [summary] = flattenRequests(slashItems);
    expect(summary?.segments).toEqual(['A / B', 'Get / one']);
    const reference = owsResourceId(summary?.segments ?? []);
    expect(findRequestByReference(slashItems, reference)).toMatchObject({ id: 'http-9' });
    expect(findItemByReference(slashItems, reference)?.id).toBe('r');
  });

  it.each([
    'Get user (v2)',
    '[v2] Create',
    '🚀 Deploy',
    "Bob's *best* ~call!",
    '_internal',
    '.well-known',
  ])('binds a request named %s', (name) => {
    const items = [
      { id: 'r', name, type: 'request', request: httpRequest('http-1', name) },
    ] as CollectionItem[];
    const resourceId = owsResourceId(flattenRequests(items)[0]?.segments ?? []);

    expect(isOwsTaskBinding({ kind: 'saved-request', call: 'http', resourceId })).toBe(true);
    expect(findItemByReference(items, resourceId)?.id).toBe('r');
  });

  it.each(['.', '..', 'Users/..'])('still refuses the dot segment in %s', (resourceId) => {
    expect(isOwsTaskBinding({ kind: 'saved-request', call: 'http', resourceId })).toBe(false);
  });
});
