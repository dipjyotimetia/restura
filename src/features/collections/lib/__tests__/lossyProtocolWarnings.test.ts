import { describe, expect, it } from 'vitest';
import { describeWarning } from '@/components/shared/ImportStatusBanner';
import type { Collection, CollectionItem } from '@/types';
import { exportBrunoCollection } from '../bruno-exporter';
import {
  formatExportWarningsToast,
  getCollectionExportWarnings,
  MAX_TOAST_WARNINGS,
  summarizeBrunoExportWarnings,
} from '../exportWarnings';
import { importBrunoCollection, importInsomniaCollection } from '../importers';
import {
  listNames,
  MAX_LISTED_NAMES,
  mergeProtocolDowngrades,
  protocolDowngrade,
} from '../importers/protocolDowngrades';
import { summarizeWarnings } from '../importers/types';

/** #909: every lossy gRPC / WebSocket conversion names the affected items. */

const downgrades = (warnings: Array<{ kind: string }>) =>
  warnings.filter((w) => w.kind === 'protocol-downgraded');

function requestNames(items: CollectionItem[]): string[] {
  return items.flatMap((item) =>
    item.type === 'folder' ? requestNames(item.items ?? []) : [item.name]
  );
}

describe('listNames', () => {
  it('quotes every name when within the bound', () => {
    expect(listNames(['A', 'B', 'C'])).toBe('"A", "B", "C"');
  });

  it('bounds long lists with "and N more"', () => {
    const names = Array.from({ length: MAX_LISTED_NAMES + 3 }, (_, i) => `R${i}`);
    expect(listNames(names)).toMatch(/"R7" and 3 more$/);
    expect(listNames(names)).not.toContain('"R8"');
  });
});

describe('mergeProtocolDowngrades', () => {
  it('folds per-item downgrades by format and protocol, keeping other warnings in order', () => {
    const merged = mergeProtocolDowngrades([
      protocolDowngrade('Bruno', 'grpc', 'A'),
      { kind: 'other' },
      protocolDowngrade('Bruno', 'ws', 'W'),
      protocolDowngrade('Bruno', 'grpc', 'B'),
    ] as Array<{ kind: string }>);
    expect(merged).toEqual([
      expect.objectContaining({ protocol: 'gRPC', requestNames: ['A', 'B'] }),
      { kind: 'other' },
      expect.objectContaining({ protocol: 'WebSocket', requestNames: ['W'] }),
    ]);
  });
});

describe('Insomnia v4 import of gRPC / WebSocket requests', () => {
  const v4 = {
    _type: 'export',
    __export_format: 4,
    resources: [
      { _id: 'wrk_1', _type: 'workspace', name: 'WS' },
      { _id: 'fld_1', _type: 'request_group', name: 'Folder', parentId: 'wrk_1' },
      {
        _id: 'req_1',
        _type: 'request',
        name: 'Plain',
        method: 'GET',
        url: 'https://x.test',
        parentId: 'wrk_1',
      },
      {
        _id: 'greq_1',
        _type: 'grpc_request',
        name: 'Greeter',
        url: 'localhost:50051',
        protoMethodName: '/hello.Greeter/SayHello',
        parentId: 'fld_1',
      },
      {
        _id: 'greq_2',
        _type: 'grpc_request',
        name: 'Health',
        url: 'localhost:50051',
        parentId: 'wrk_1',
      },
      {
        _id: 'ws-req_1',
        _type: 'websocket_request',
        name: 'Chat',
        url: 'wss://chat.test',
        parentId: 'fld_1',
      },
    ],
  };

  it('imports them as HTTP instead of dropping them, in their folders', () => {
    const result = importInsomniaCollection(v4);
    expect(requestNames(result.collection.items).sort()).toEqual([
      'Chat',
      'Greeter',
      'Health',
      'Plain',
    ]);
    const folder = result.collection.items.find((item) => item.name === 'Folder');
    expect(folder?.items?.map((item) => item.name)).toEqual(['Greeter', 'Chat']);
  });

  it('warns once per protocol, naming every affected request', () => {
    const { warnings } = importInsomniaCollection(v4);
    expect(downgrades(warnings)).toEqual([
      {
        kind: 'protocol-downgraded',
        format: 'Insomnia',
        protocol: 'gRPC',
        requestNames: ['Greeter', 'Health'],
      },
      {
        kind: 'protocol-downgraded',
        format: 'Insomnia',
        protocol: 'WebSocket',
        requestNames: ['Chat'],
      },
    ]);
    expect(warnings.map(describeWarning)).toEqual(
      expect.arrayContaining([
        '2 gRPC requests from Insomnia were imported as HTTP (protocol-specific data was dropped): "Greeter", "Health"',
        '1 WebSocket request from Insomnia was imported as HTTP (protocol-specific data was dropped): "Chat"',
      ])
    );
  });

  it('a plain v4 export has no downgrade warning', () => {
    const plain = { ...v4, resources: v4.resources.slice(0, 3) };
    expect(downgrades(importInsomniaCollection(plain).warnings)).toEqual([]);
  });
});

describe('Insomnia v5 import of gRPC / WebSocket requests', () => {
  const v5 = {
    type: 'collection.insomnia.rest/5.0',
    name: 'V5',
    collection: [
      { name: 'Plain', meta: { id: 'req_1' }, method: 'GET', url: 'https://x.test' },
      {
        name: 'Folder',
        meta: { id: 'fld_1' },
        children: [
          {
            name: 'Greeter',
            meta: { id: 'greq_1' },
            url: 'localhost:50051',
            protoFileId: 'pf_1',
            protoMethodName: '/hello.Greeter/SayHello',
          },
          { name: 'Chat', meta: { id: 'ws-req_1' }, url: 'wss://chat.test' },
        ],
      },
      { name: 'Ticker', meta: { id: 'some-id' }, url: 'ws://ticker.test' },
      { meta: { id: 'greq_2' }, url: 'localhost:1' },
    ],
  };

  it('keeps importing them as HTTP but now names each one in a warning', () => {
    const result = importInsomniaCollection(v5);
    expect(requestNames(result.collection.items)).toHaveLength(5);
    expect(downgrades(result.warnings)).toEqual([
      expect.objectContaining({ protocol: 'gRPC', requestNames: ['Greeter', 'Unnamed Request'] }),
      expect.objectContaining({ protocol: 'WebSocket', requestNames: ['Chat', 'Ticker'] }),
    ]);
  });

  it('summarizeWarnings describes the downgrade with its names', () => {
    const summary = summarizeWarnings(importInsomniaCollection(v5).warnings);
    expect(summary.find((s) => s.kind === 'protocol-downgraded')?.sample).toContain('"Greeter"');
  });
});

describe('Bruno import of gRPC / WebSocket requests', () => {
  const bru = (name: string, type: string) => `meta {
  name: ${name}
  type: ${type}
  seq: 1
}

get {
  url: https://x.test/${name}
  body: none
  auth: none
}
`;

  it('merges the per-request downgrades into one warning per protocol', async () => {
    const result = await importBrunoCollection({
      kind: 'directory',
      entries: [
        { relativePath: 'bruno.json', content: '{"name":"B"}' },
        { relativePath: 'a.bru', content: bru('Alpha', 'grpc') },
        { relativePath: 'b.bru', content: bru('Beta', 'grpc') },
        { relativePath: 'c.bru', content: bru('Gamma', 'ws') },
        { relativePath: 'd.bru', content: bru('Delta', 'http') },
      ],
    });
    expect(downgrades(result.warnings)).toEqual([
      expect.objectContaining({
        format: 'Bruno',
        protocol: 'gRPC',
        requestNames: ['Alpha', 'Beta'],
      }),
      expect.objectContaining({ format: 'Bruno', protocol: 'WebSocket', requestNames: ['Gamma'] }),
    ]);
  });
});

function nonHttp(name: string, type: string): CollectionItem {
  return {
    id: `i-${name}`,
    name,
    type: 'request',
    request: { id: `r-${name}`, name, type, url: 'grpc://x.test' } as never,
  };
}

describe('export warnings name every lossy item', () => {
  const collection: Collection = {
    id: 'c',
    name: 'C',
    items: [
      nonHttp('Greeter', 'grpc'),
      { id: 'f', name: 'Folder', type: 'folder', items: [nonHttp('Health', 'grpc')] },
      nonHttp('Chat', 'websocket'),
    ],
  };

  it('Insomnia export lists each stubbed request by protocol', () => {
    expect(getCollectionExportWarnings(collection, 'insomnia')).toEqual([
      '2 GRPC requests are exported as non-runnable stubs: "Greeter", "Health"',
      '1 WEBSOCKET request is exported as a non-runnable stub: "Chat"',
    ]);
  });

  it('bounds a long list of names', () => {
    const many: Collection = {
      id: 'm',
      name: 'M',
      items: Array.from({ length: 12 }, (_, i) => nonHttp(`G${i}`, 'grpc')),
    };
    const [line] = getCollectionExportWarnings(many, 'insomnia');
    expect(line).toMatch(/^12 GRPC requests .*"G7" and 4 more$/);
  });

  it('Bruno export summary lists the URL-only stubs by name', async () => {
    const exported = await exportBrunoCollection(collection);
    if (exported.kind !== 'directory') throw new Error('expected directory output');
    expect(summarizeBrunoExportWarnings(exported.warnings)).toEqual([
      '2 GRPC requests are exported as URL-only stubs (Bruno .bru is HTTP-only): "Greeter", "Health"',
      '1 WEBSOCKET request is exported as a URL-only stub (Bruno .bru is HTTP-only): "Chat"',
    ]);
  });

  it('Bruno summary passes other warnings through unchanged', () => {
    expect(
      summarizeBrunoExportWarnings([
        { kind: 'secret-value-omitted', path: 'environments/dev.bru', message: 'secrets gone' },
      ])
    ).toEqual(['secrets gone']);
  });
});

describe('formatExportWarningsToast', () => {
  it('returns nothing when there are no warnings', () => {
    expect(formatExportWarningsToast([], 'Insomnia export')).toBeUndefined();
  });

  it('puts a single warning in the title', () => {
    expect(formatExportWarningsToast(['only'], 'Bruno export')).toEqual({
      title: 'Bruno export: only',
    });
  });

  it('lists every warning line in the description', () => {
    expect(formatExportWarningsToast(['a: "X"', 'b: "Y"'], 'Insomnia export')).toEqual({
      title: 'Insomnia export: 2 warnings',
      description: '• a: "X"\n• b: "Y"',
    });
  });

  it('bounds the lines and counts the rest', () => {
    const warnings = Array.from({ length: MAX_TOAST_WARNINGS + 2 }, (_, i) => `w${i}`);
    const toast = formatExportWarningsToast(warnings, 'OpenAPI export');
    expect(toast?.title).toBe(`OpenAPI export: ${warnings.length} warnings`);
    expect(toast?.description?.split('\n')).toHaveLength(MAX_TOAST_WARNINGS + 1);
    expect(toast?.description).toMatch(/…and 2 more warnings$/);
  });
});
