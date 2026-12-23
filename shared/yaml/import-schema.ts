import { CORE_SCHEMA, mergeTag } from 'js-yaml';

/**
 * YAML schema for documents people bring from elsewhere (OpenAPI specs,
 * exports of other tools). js-yaml's default leaves merge keys (`<<: *base`)
 * as a literal `<<` property, which silently loses the merged fields.
 */
export const YAML_IMPORT_SCHEMA = CORE_SCHEMA.withTags(mergeTag);
