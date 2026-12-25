/**
 * The bytes a save puts in each file. Files whose item did not change go back
 * exactly as they are, with their comments and layout; see keep-content.ts.
 */

import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { keepUnreadableExtensions, type PlacedItem } from '@shared/opencollection/item-files';
import {
  isSameContent,
  rewrittenRoot,
  type SettledFile,
  settleFiles,
  withSequence,
} from '@shared/opencollection/keep-content';
import {
  type CollectionLayout,
  collectionToLayout,
  type LayoutNode,
  type LayoutOptions,
  serializeDocument,
} from '@shared/opencollection/layout';
import type { LoadedCollectionDirectory } from '@shared/opencollection/node/fs-reader';
import type { OpenCollection } from '@shared/opencollection/schemas';
import type { SourceFile } from '@shared/opencollection/source-files';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { redactOcBag } from '@shared/secrets/collection-redaction';

export type FileContents = Record<string, string | Uint8Array>;

export interface SaveContent {
  files: FileContents;
  /** Files that get other content than they had. */
  rewritten: string[];
  /** Item ids ('' for the collection) whose secrets are in their file, and stay there. */
  secretsInFile: Set<string>;
  /** Items whose file loses a credential that was in it. */
  secretsRemovedFrom: string[];
}

interface ContentInput {
  /** What the window holds, its secrets included. */
  withSecrets: OpenCollection;
  directoryPath: string;
  layout: CollectionLayout;
  layoutOptions: LayoutOptions;
  placed: readonly PlacedItem[];
  onDisk: Pick<LoadedCollectionDirectory, 'collection'> | undefined;
}

export async function contentOfSave(input: ContentInput): Promise<SaveContent> {
  const { directoryPath, layout, placed, onDisk } = input;
  const rootFile = input.layoutOptions.rootFile ?? '';
  const withSecrets = collectionToLayout(input.withSecrets, input.layoutOptions);
  const root = onDisk && {
    path: rootFile,
    document: rootDocument(onDisk.collection),
    rewritten: rewrittenRootOf(onDisk.collection),
  };
  const settled = settleFiles({ layout, placed, withSecrets, root });

  const owners = new Map<string, Owner>([
    [
      rootFile,
      {
        id: '',
        name: '<collection>',
        source: root && { path: rootFile, name: '', document: root.document },
        isImplied: false,
      },
    ],
    ...placed.map(({ item, node }): [string, Owner] => [
      node.path,
      { id: item.id, name: item.name, source: node.source, isImplied: isImplied(node, layout) },
    ]),
  ]);

  const result: SaveContent = {
    files: {},
    rewritten: [],
    secretsInFile: new Set(),
    secretsRemovedFrom: [],
  };
  for (const [file, text] of Object.entries(layout.files)) {
    const owner = owners.get(file);
    const after = settled.get(file);
    if (owner?.isImplied) continue;
    if (!owner?.source || !after) {
      result.files[file] = text;
      result.rewritten.push(file);
      continue;
    }
    const { id, name, source } = owner;
    const content = await contentAfter(directoryPath, source, after);
    result.files[file] = content;
    if (typeof content === 'string') result.rewritten.push(file);
    if (!holdsCredential(source.document)) continue;
    if (!holdsCredential(after.document)) result.secretsRemovedFrom.push(name);
    else if (isSameContent(withSecrets.documents[file], source.document)) {
      result.secretsInFile.add(id);
    }
  }
  return result;
}

interface Owner {
  id: string;
  name: string;
  source: SourceFile | undefined;
  /** A folder that is only a directory: it needs no settings file to keep its name. */
  isImplied: boolean;
}

export function isImplied({ path: file, source, children }: LayoutNode, layout: CollectionLayout) {
  if (!source || source.document || !children?.length) return false;
  // Moved to where its directory could not keep its name (`users-2`).
  if (path.posix.basename(path.posix.dirname(file)) !== source.name) return false;
  const document = layout.documents[file];
  const info = { name: source.name };
  return JSON.stringify(document) === JSON.stringify({ info });
}

const holdsCredential = (document: unknown): boolean =>
  JSON.stringify(redactOcBag(document)) !== JSON.stringify(document);

function rootDocument({ items: _items, ...root }: OpenCollection): Record<string, unknown> {
  return root;
}

function rewrittenRootOf(collection: OpenCollection): Record<string, unknown> {
  const internal = ocToInternal(collection);
  const root = rewrittenRoot(internal) as OpenCollection;
  // What belongs to files that cannot be read stays in the root document, see item-files.ts.
  return { ...keepUnreadableExtensions(root, collection, [internal]) };
}

/** Bytes: the file as it is. Text: a new version of it. */
async function contentAfter(
  directoryPath: string,
  { path: file, seq }: SourceFile,
  { unchanged, document }: SettledFile
): Promise<string | Uint8Array> {
  if (!unchanged) return serializeDocument(document);
  const bytes = await fsp.readFile(path.join(directoryPath, file));
  const next = (document.info as { seq?: number } | undefined)?.seq;
  if (next === seq) return bytes;
  const text = bytes.toString('utf8');
  const patched = Buffer.from(text).equals(bytes) ? withSequence(text, next) : undefined;
  return patched ?? serializeDocument(document);
}
