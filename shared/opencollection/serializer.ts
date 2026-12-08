import { dump, JSON_SCHEMA, load } from 'js-yaml';
import { assertBoundedDocument, type OpenCollection, openCollectionSchema } from './schemas';

export function parseOpenCollectionYAML(raw: string): OpenCollection {
  let doc: unknown;
  try {
    doc = load(raw, { schema: JSON_SCHEMA });
  } catch (err) {
    throw new Error(`Invalid YAML: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Guard depth before the recursive schema validates the tree (see schemas.ts).
  assertBoundedDocument(doc);
  const result = openCollectionSchema.safeParse(doc);
  if (!result.success) {
    throw new Error(`Invalid OpenCollection: ${JSON.stringify(result.error.issues, null, 2)}`);
  }
  return result.data;
}

export function serializeOpenCollectionYAML(oc: OpenCollection): string {
  return dump(oc, {
    indent: 2,
    lineWidth: 120,
    noRefs: true,
    sortKeys: false,
    // js-yaml v5 renamed `quotingType: '"'` to `quoteStyle: 'double'`.
    quoteStyle: 'double',
    forceQuotes: true,
  });
}
