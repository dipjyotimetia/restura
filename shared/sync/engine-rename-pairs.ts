/**
 * Pairs of items that are the same under a new name, among those that neither
 * content nor name paired. Conservative: a wrong pair would give a new request
 * the id (open tabs, history) and the private variables of another one.
 *
 * - A request: the same type and URL, once on each side.
 * - A folder: at least half of the requests it held are in the other folder
 *   (same name, type and URL), and no other folder has as many.
 */
import type { CollectionItem } from '../types';

interface Candidate {
  item: CollectionItem;
  index: number;
}

const urlOf = ({ request }: CollectionItem): string =>
  request && 'url' in request && typeof request.url === 'string' ? request.url : '';

/** Every request below a folder, by the names that lead to it. */
function requestsIn(folder: CollectionItem, path = ''): string[] {
  return (folder.items ?? []).flatMap((item) => {
    const at = `${path}/${JSON.stringify(item.name)}`;
    return item.type === 'folder'
      ? requestsIn(item, at)
      : [`${at}|${item.request?.type}|${urlOf(item)}`];
  });
}

/** 0 when the two cannot be the same item, up to 1 when nothing but the name differs. */
function likeness(now: CollectionItem, before: CollectionItem): number {
  if (now.type !== before.type) return 0;
  if (now.type !== 'folder') {
    return urlOf(now) && urlOf(now) === urlOf(before) && now.request?.type === before.request?.type
      ? 1
      : 0;
  }
  const held = requestsIn(before);
  const holds = new Set(requestsIn(now));
  return held.length === 0 ? 0 : held.filter((request) => holds.has(request)).length / held.length;
}

/** `[pulled index, local index]` of each pair. */
export function pairRenamed(
  pulled: readonly Candidate[],
  local: readonly Candidate[]
): Array<[number, number]> {
  const best = (item: Candidate, others: readonly Candidate[], pulledSide: boolean) => {
    const scores = others.map((other) =>
      pulledSide ? likeness(item.item, other.item) : likeness(other.item, item.item)
    );
    const top = Math.max(0, ...scores);
    // Two candidates that fit equally well are no answer.
    return top >= 0.5 && scores.filter((score) => score === top).length === 1
      ? others[scores.indexOf(top)]
      : undefined;
  };
  return pulled.flatMap((now): Array<[number, number]> => {
    const before = best(now, local, true);
    return before && best(before, pulled, false) === now ? [[now.index, before.index]] : [];
  });
}
