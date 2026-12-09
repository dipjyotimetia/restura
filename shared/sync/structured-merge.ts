/**
 * Structured 3-way merge over parsed YAML/JSON documents (OpenCollection
 * files). Records merge per key; arrays whose elements are all plain objects
 * with a unique `id` (or, failing that, `name`) merge per element — headers,
 * params and variables stop conflicting as a whole when two sides touch
 * different rows. Every other array is atomic. Conflict paths are JSON
 * Pointers; inside a keyed array the segment is the element's index in the
 * provisional `result` (local order, then incoming additions).
 *
 * Used by the desktop git merge (ADR 0043) and by collection sync (ADR 0047).
 */
export type StructuredChoice = 'base' | 'local' | 'incoming' | 'delete';

export type StructuredMergeValue =
  | { present: false }
  | {
      present: true;
      value: unknown;
    };

export interface StructuredConflict {
  path: string;
  base: StructuredMergeValue;
  local: StructuredMergeValue;
  incoming: StructuredMergeValue;
}

export interface StructuredMerge {
  /** Provisional result. Conflicting paths default to the local value. */
  result: unknown;
  conflicts: StructuredConflict[];
}

const MISSING: StructuredMergeValue = Object.freeze({ present: false });

export function createStructuredMerge(
  base: unknown,
  local: unknown,
  incoming: unknown
): StructuredMerge {
  const conflicts: StructuredConflict[] = [];
  const merged = mergeValue(
    toMergeValue(base),
    toMergeValue(local),
    toMergeValue(incoming),
    '',
    conflicts
  );
  return {
    result: merged.present ? cloneValue(merged.value) : undefined,
    conflicts,
  };
}

export function applyStructuredChoices(
  merge: StructuredMerge,
  choices: Readonly<Record<string, StructuredChoice>>
): unknown {
  const conflictPaths = new Set(merge.conflicts.map((conflict) => conflict.path));
  for (const path of Object.keys(choices)) {
    if (!conflictPaths.has(path)) {
      throw new Error(`Unknown conflict path: ${path}`);
    }
  }

  let result: unknown = cloneValue(merge.result);
  for (const conflict of merge.conflicts) {
    const choice = choices[conflict.path];
    if (!choice) throw new Error(`A choice is required for conflict ${conflict.path}`);
    const selected =
      choice === 'delete'
        ? MISSING
        : choice === 'base'
          ? conflict.base
          : choice === 'local'
            ? conflict.local
            : conflict.incoming;
    result = setPointerValue(result, conflict.path, selected);
  }
  return stripDeleted(result);
}

function mergeValue(
  base: StructuredMergeValue,
  local: StructuredMergeValue,
  incoming: StructuredMergeValue,
  path: string,
  conflicts: StructuredConflict[]
): StructuredMergeValue {
  if (mergeValuesEqual(local, incoming)) return cloneMergeValue(local);
  if (mergeValuesEqual(base, local)) return cloneMergeValue(incoming);
  if (mergeValuesEqual(base, incoming)) return cloneMergeValue(local);

  if (
    base.present &&
    local.present &&
    incoming.present &&
    isPlainRecord(base.value) &&
    isPlainRecord(local.value) &&
    isPlainRecord(incoming.value)
  ) {
    return {
      present: true,
      value: mergeRecords(base.value, local.value, incoming.value, path, conflicts),
    };
  }

  if (
    base.present &&
    local.present &&
    incoming.present &&
    Array.isArray(base.value) &&
    Array.isArray(local.value) &&
    Array.isArray(incoming.value)
  ) {
    const merged = mergeKeyedArrays(base.value, local.value, incoming.value, path);
    if (merged) {
      conflicts.push(...merged.conflicts);
      return { present: true, value: merged.value };
    }
  }

  conflicts.push({
    path: path || '',
    base: cloneMergeValue(base),
    local: cloneMergeValue(local),
    incoming: cloneMergeValue(incoming),
  });
  return cloneMergeValue(local);
}

function mergeRecords(
  base: Record<string, unknown>,
  local: Record<string, unknown>,
  incoming: Record<string, unknown>,
  parentPath: string,
  conflicts: StructuredConflict[]
): Record<string, unknown> {
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(incoming)]);
  const entries: Array<[string, unknown]> = [];
  for (const key of keys) {
    const merged = mergeValue(
      propertyValue(base, key),
      propertyValue(local, key),
      propertyValue(incoming, key),
      `${parentPath}/${escapePointerSegment(key)}`,
      conflicts
    );
    if (merged.present) entries.push([key, cloneValue(merged.value)]);
  }
  return Object.fromEntries(entries);
}

const ARRAY_KEY_FIELDS = ['id', 'name'] as const;

/** Picks the identity field shared by every element of all three arrays, or null. */
function arrayKeyField(arrays: ReadonlyArray<readonly unknown[]>): 'id' | 'name' | null {
  if (arrays.every((array) => array.length === 0)) return null;
  for (const field of ARRAY_KEY_FIELDS) {
    const usable = arrays.every((array) => {
      const seen = new Set<string>();
      for (const element of array) {
        if (!isPlainRecord(element)) return false;
        const key = elementKey(element, field);
        if (key === null || seen.has(key)) return false;
        seen.add(key);
      }
      return true;
    });
    if (usable) return field;
  }
  return null;
}

function elementKey(element: Record<string, unknown>, field: 'id' | 'name'): string | null {
  const value = element[field];
  if (typeof value === 'string') return `s:${value}`;
  if (typeof value === 'number' && Number.isFinite(value)) return `n:${value}`;
  return null;
}

function keyedMap(
  array: readonly unknown[],
  field: 'id' | 'name'
): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const element of array) {
    const record = element as Record<string, unknown>;
    map.set(elementKey(record, field) as string, record);
  }
  return map;
}

/**
 * Per-element merge of an array keyed by `id`/`name`. Returns null (the whole
 * array becomes one conflict) when the array is not keyed, or when the
 * local-ordered result cannot represent both sides faithfully:
 * - local deleted an element incoming edited (no index for it in the result);
 * - incoming reordered rows into an order local does not share (the result
 *   keeps local order, so the incoming reorder would be lost silently);
 * - both sides deleted a row and both added new rows (a rename on both sides:
 *   merging per row would keep both new names, e.g. a duplicated header).
 */
function mergeKeyedArrays(
  base: readonly unknown[],
  local: readonly unknown[],
  incoming: readonly unknown[],
  path: string
): { value: unknown[]; conflicts: StructuredConflict[] } | null {
  const field = arrayKeyField([base, local, incoming]);
  if (!field) return null;
  const baseMap = keyedMap(base, field);
  const localMap = keyedMap(local, field);
  const incomingMap = keyedMap(incoming, field);

  for (const [key, baseElement] of baseMap) {
    const incomingElement = incomingMap.get(key);
    if (
      !localMap.has(key) &&
      incomingElement !== undefined &&
      !valuesEqual(baseElement, incomingElement)
    ) {
      return null;
    }
  }

  const sharedOrder = (map: Map<string, unknown>) =>
    [...map.keys()].filter((key) => baseMap.has(key) && localMap.has(key) && incomingMap.has(key));
  const incomingOrder = sharedOrder(incomingMap);
  if (
    !valuesEqual(incomingOrder, sharedOrder(baseMap)) &&
    !valuesEqual(incomingOrder, sharedOrder(localMap))
  ) {
    return null;
  }

  const addsKeys = (map: Map<string, unknown>) => [...map.keys()].some((key) => !baseMap.has(key));
  const deletedOnBothSides = [...baseMap.keys()].some(
    (key) => !localMap.has(key) && !incomingMap.has(key)
  );
  if (deletedOnBothSides && addsKeys(localMap) && addsKeys(incomingMap)) return null;

  const conflicts: StructuredConflict[] = [];
  const value: unknown[] = [];
  const at = (record: Record<string, unknown> | undefined): StructuredMergeValue =>
    record === undefined ? MISSING : { present: true, value: record };

  for (const [key, localElement] of localMap) {
    const merged = mergeValue(
      at(baseMap.get(key)),
      at(localElement),
      at(incomingMap.get(key)),
      `${path}/${value.length}`,
      conflicts
    );
    if (merged.present) value.push(cloneValue(merged.value));
  }
  for (const [key, incomingElement] of incomingMap) {
    if (localMap.has(key) || baseMap.has(key)) continue;
    value.push(cloneValue(incomingElement));
  }
  return { value, conflicts };
}

function propertyValue(record: Record<string, unknown>, key: string): StructuredMergeValue {
  return Object.hasOwn(record, key) ? { present: true, value: record[key] } : MISSING;
}

function toMergeValue(value: unknown): StructuredMergeValue {
  return { present: true, value };
}

function cloneMergeValue(value: StructuredMergeValue): StructuredMergeValue {
  return value.present ? { present: true, value: cloneValue(value.value) } : MISSING;
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

function mergeValuesEqual(left: StructuredMergeValue, right: StructuredMergeValue): boolean {
  if (left.present !== right.present) return false;
  return !left.present || !right.present || valuesEqual(left.value, right.value);
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => valuesEqual(value, right[index]));
  }
  if (!isPlainRecord(left) || !isPlainRecord(right)) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => Object.hasOwn(right, key) && valuesEqual(left[key], right[key]))
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function escapePointerSegment(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1');
}

function unescapePointerSegment(value: string): string {
  return value.replaceAll('~1', '/').replaceAll('~0', '~');
}

/** Marks an array slot removed by a `delete` choice; stripped after all choices apply. */
const DELETED: unique symbol = Symbol('deleted');

/**
 * Writes an own data property. Plain assignment would run inherited setters:
 * `obj['__proto__'] = value` replaces the prototype instead of storing data.
 */
function defineOwn(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** Mutates `root` in place (the caller owns a fresh clone) and returns the new root. */
function setPointerValue(root: unknown, pointer: string, selected: StructuredMergeValue): unknown {
  if (pointer === '') return selected.present ? cloneValue(selected.value) : undefined;
  const segments = pointer.slice(1).split('/').map(unescapePointerSegment);
  const result = isPlainRecord(root) || Array.isArray(root) ? root : {};
  let cursor = result as Record<string, unknown> | unknown[];
  for (const segment of segments.slice(0, -1)) {
    const container = cursor as Record<string, unknown>;
    // Own properties only: an inherited `__proto__`/`constructor` must never become the cursor.
    let next = Object.hasOwn(container, segment) ? container[segment] : undefined;
    if (!isPlainRecord(next) && !Array.isArray(next)) {
      next = {};
      defineOwn(container, segment, next);
    }
    cursor = next as Record<string, unknown> | unknown[];
  }
  const leaf = segments.at(-1);
  if (leaf === undefined) return result;
  if (Array.isArray(cursor)) {
    const index = Number(leaf);
    if (!Number.isInteger(index) || index < 0) return result;
    cursor[index] = selected.present ? cloneValue(selected.value) : DELETED;
  } else if (selected.present) {
    defineOwn(cursor, leaf, cloneValue(selected.value));
  } else if (Object.hasOwn(cursor, leaf)) {
    delete cursor[leaf];
  }
  return result;
}

function stripDeleted(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.filter((element) => element !== DELETED).map(stripDeleted);
  }
  if (isPlainRecord(value)) {
    for (const key of Object.keys(value)) defineOwn(value, key, stripDeleted(value[key]));
  }
  return value;
}
