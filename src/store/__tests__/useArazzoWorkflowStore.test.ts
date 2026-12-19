import { beforeEach, describe, expect, it } from 'vitest';
import { type ArazzoStoredDocument, useArazzoWorkflowStore } from '../useArazzoWorkflowStore';

const doc = (id: string, collectionId = 'c1'): ArazzoStoredDocument => ({
  id,
  collectionId,
  fileName: `${id}.arazzo.yaml`,
  document: {
    arazzo: '1.1.0',
    info: { title: id, version: '1' },
    sourceDescriptions: [],
    workflows: [],
  } as unknown as ArazzoStoredDocument['document'],
  sources: {},
  createdAt: 1,
  updatedAt: 1,
});

describe('useArazzoWorkflowStore', () => {
  beforeEach(() => {
    useArazzoWorkflowStore.setState({ documents: [] });
  });

  it('sets and removes a broker login on one document only', () => {
    const store = useArazzoWorkflowStore.getState();
    store.addDocument(doc('a'));
    store.addDocument(doc('b'));
    store.setBrokerLogin('a', 'events.kafka', { username: 'svc', hasPassword: true });
    store.setBrokerLogin('a', 'events.mqtt', { username: 'dev', hasPassword: false });

    const [a, b] = useArazzoWorkflowStore.getState().documents;
    expect(a?.brokerLogins).toEqual({
      'events.kafka': { username: 'svc', hasPassword: true },
      'events.mqtt': { username: 'dev', hasPassword: false },
    });
    expect(a?.updatedAt).toBeGreaterThan(1);
    expect(b).toEqual(doc('b'));

    store.setBrokerLogin('a', 'events.kafka', undefined);
    expect(useArazzoWorkflowStore.getState().documents[0]?.brokerLogins).toEqual({
      'events.mqtt': { username: 'dev', hasPassword: false },
    });
  });

  it('removes documents by id and by collection', () => {
    const store = useArazzoWorkflowStore.getState();
    store.addDocument(doc('a', 'c1'));
    store.addDocument(doc('b', 'c1'));
    store.addDocument(doc('c', 'c2'));
    store.removeDocument('a');
    expect(useArazzoWorkflowStore.getState().documents.map((d) => d.id)).toEqual(['b', 'c']);
    store.removeDocumentsByCollectionId('c1');
    expect(useArazzoWorkflowStore.getState().documents.map((d) => d.id)).toEqual(['c']);
  });

  it('hydrates only well-formed Arazzo rows from persisted state', () => {
    const merge = useArazzoWorkflowStore.persist.getOptions().merge;
    if (!merge) throw new Error('merge is configured');
    const current = useArazzoWorkflowStore.getState();
    const good = doc('good');
    const persisted = {
      documents: [
        good,
        null,
        'row',
        { ...doc('x'), id: 7 },
        { ...doc('y'), collectionId: undefined },
        { ...doc('z'), document: { openapi: '3.0.0' } },
      ],
    };
    expect(merge(persisted, current).documents).toEqual([good]);
    expect(merge(undefined, current).documents).toEqual([]);
    expect(merge({ documents: 'nope' }, current).documents).toEqual([]);
    // Actions survive the merge.
    expect(merge(persisted, current).addDocument).toBe(current.addDocument);
  });
});
