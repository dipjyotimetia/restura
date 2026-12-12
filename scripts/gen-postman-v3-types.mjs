import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { compileFromFile } from 'json-schema-to-typescript';

import { prefixPostmanTypes } from './prefix-postman-types.mjs';

const SCHEMA = 'vendor/postman/v3.0.0/schema.json';
const OUT = 'shared/collections/postman/v3-types.ts';

const banner = `/* biome-ignore-all lint */
/**
 * THIS FILE IS AUTO-GENERATED. DO NOT EDIT BY HAND.
 * Source: ${SCHEMA}
 * Regenerate with: npm run gen:postman-v3-types
 */`;

const ts = await compileFromFile(SCHEMA, {
  bannerComment: banner,
  unreachableDefinitions: true,
  additionalProperties: false,
  declareExternallyReferenced: true,
  enableConstEnums: false,
});

const prefixed = prefixPostmanTypes(ts, 'PostmanV3');

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, prefixed);
console.log('Wrote', OUT, prefixed.split('\n').length, 'lines');
