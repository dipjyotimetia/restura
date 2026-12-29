/** The scripts of a document an agent imports, for its approval card (ADR 0041). */

import { listResponseVariables } from '@shared/scripts/response-variable-rows';
import type { Collection, CollectionItem, HttpRequest } from '@/types';
import { type CardText, line } from '../cardText';

type MaybeScripted =
  Partial<Pick<HttpRequest, 'preRequestScript' | 'testScript' | 'responseVariables'>> | undefined;

interface LabelledScript {
  label: CardText;
  code: string;
}

function scriptsOf(owner: CardText, node: MaybeScripted): LabelledScript[] {
  return [
    { label: line`${owner} pre-request script`, code: node?.preRequestScript ?? '' },
    { label: line`${owner} test script`, code: node?.testScript ?? '' },
    // Expressions are code too, and can write saved variables.
    {
      label: line`${owner} response variables`,
      code: listResponseVariables(node?.responseVariables),
    },
  ].filter(({ code }) => code.trim() !== '');
}

/** Every non-empty script in a collection (collection, folders, requests), labelled. */
export function scriptsIn(collection: Collection): LabelledScript[] {
  const out = scriptsOf(line`Collection`, collection);
  const walk = (items: CollectionItem[], path: string) => {
    for (const item of items) {
      const isFolder = item.type === 'folder';
      const kind = isFolder ? line`Folder` : line`Request`;
      const owner = path ? line`${kind} “${item.name}” in “${path}”` : line`${kind} “${item.name}”`;
      out.push(...scriptsOf(owner, isFolder ? item : (item.request as MaybeScripted)));
      if (isFolder) walk(item.items ?? [], path ? `${path} / ${item.name}` : item.name);
    }
  };
  walk(collection.items, '');
  return out;
}
