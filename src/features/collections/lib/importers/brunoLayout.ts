/**
 * Find the collection inside the files of a zip. Compressing the folder (Finder,
 * Explorer) or downloading a repository puts every file under a top folder, while
 * `bruno.json` and `collection.bru` are looked up at the root.
 */

type Entry = { relativePath: string; content: string };

export interface BrunoLayout {
  entries: Entry[];
  /** Request files that lie outside the collection folder and were left out. */
  outside: string[];
  /** Folder the collection was found in ('' at the root). */
  folder: string;
}

const isAppleDouble = (path: string) => /(^|\/)\._[^/]*$/.test(path);

export function brunoCollectionLayout(all: readonly Entry[]): BrunoLayout {
  const entries = all.filter((e) => !isAppleDouble(e.relativePath));
  const folder = collectionFolder(entries.map((e) => e.relativePath));
  if (folder === '') return { entries, outside: [], folder };
  const prefix = `${folder}/`;
  return {
    folder,
    entries: entries
      .filter((e) => e.relativePath.startsWith(prefix))
      .map((e) => ({ ...e, relativePath: e.relativePath.slice(prefix.length) })),
    outside: entries
      .map((e) => e.relativePath)
      .filter((path) => !path.startsWith(prefix) && path.endsWith('.bru')),
  };
}

/** The one folder that holds the collection's own file; '' for the root or when there is none. */
function collectionFolder(paths: readonly string[]): string {
  for (const name of ['bruno.json', 'collection.bru']) {
    const folders = paths
      .filter((path) => path === name || path.endsWith(`/${name}`))
      .map((path) => path.slice(0, -(name.length + 1)));
    if (folders.includes('')) return '';
    if (folders.length === 1) return folders[0] ?? '';
    if (folders.length > 1) {
      throw new Error(
        `This zip holds ${folders.length} Bruno collections (${folders.join(', ')}). Zip one collection folder and import that.`
      );
    }
  }
  return '';
}
