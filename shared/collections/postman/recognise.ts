import { isObj, type Raw } from './common';

/** The Postman API answers `GET /collections/:id` with `{ "collection": { … } }`. */
export function unwrapPostmanCollection(data: Raw): Raw {
  const { collection } = data;
  return !('info' in data) && !('item' in data) && isObj(collection) && isObj(collection.info)
    ? collection
    : data;
}

const HOW_TO_EXPORT =
  'In Postman, open the menu of the collection, choose Export > Collection v2.1, and import that file.';

/**
 * Why a JSON object is not a collection Restura can read, or undefined when it is.
 * Without this a data dump or any other JSON imports as an empty collection.
 */
export function postmanRefusal(data: Raw): string | undefined {
  if (Array.isArray(data.item)) return undefined;
  if (isObj(data.info) && ('schema' in data.info || '_postman_id' in data.info)) return undefined;
  if (Array.isArray(data.collections)) {
    const names = data.collections
      .filter(isObj)
      .map((c) => c.name)
      .filter((name) => typeof name === 'string');
    const listed = names.slice(0, 5).join(', ') + (names.length > 5 ? ', …' : '');
    return `This is a Postman data dump with ${data.collections.length} collections${listed ? ` (${listed})` : ''}. Restura cannot read a dump. ${HOW_TO_EXPORT}`;
  }
  if (Array.isArray(data.requests)) {
    return `This is a Postman v1 collection, a format Restura cannot read. ${HOW_TO_EXPORT}`;
  }
  return 'This JSON file is not a Postman collection.';
}
