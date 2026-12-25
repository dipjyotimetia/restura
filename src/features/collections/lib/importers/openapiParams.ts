/** OpenAPI query, header, path and cookie parameters as request rows. */

import { v4 as uuidv4 } from 'uuid';
import { LosslessNumber } from '@/lib/shared/losslessJson';
import type { KeyValue, OpenAPIParameter } from '@/types';
import { type OpenAPISchema31, valueText } from './openapiExamples';

/**
 * The parameter's sample value: its own example first (it overrides the schema's
 * per the spec), then the schema's, then a default, then the first value an enum
 * allows. The first with any text.
 */
function sampleValue(param: OpenAPIParameter): unknown {
  const schema: OpenAPISchema31 = param.schema ?? {};
  const items = schema.items ?? param.items;
  return [
    param.example,
    Object.values(param.examples ?? {})[0]?.value,
    schema.example,
    schema.const,
    schema.examples?.[0],
    schema.default,
    param.default,
    schema.enum?.[0],
    param.enum?.[0],
    items?.default,
    items?.enum?.[0],
  ].find((candidate) => valueText(candidate));
}

export function paramValue(param: OpenAPIParameter): string {
  return valueText(sampleValue(param));
}

/**
 * A path parameter's sample as it goes into the URL. A `/`, `?` or `#` in it would
 * end the segment, so such a value is escaped as a whole.
 */
export function pathParamValue(param: OpenAPIParameter): string {
  const text = paramValue(param);
  return /[/?#]/.test(text) ? encodeURIComponent(text) : text;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof LosslessNumber);

/** What joins the items of a list that goes out as one value. */
const JOINERS: Readonly<Record<string, string>> = {
  pipeDelimited: '|',
  spaceDelimited: ' ',
  pipes: '|',
  ssv: ' ',
  tsv: '\t',
};

/** `style: deepObject`: one `name[key]=value` per property, at any depth. */
function deepRows(name: string, value: unknown): Array<[string, string]> {
  const entries = isPlainObject(value)
    ? Object.entries(value)
    : Array.isArray(value)
      ? value.map((item) => ['', item] as const)
      : undefined;
  if (!entries) return [[name, valueText(value)]];
  return entries.flatMap(([key, item]) => deepRows(`${name}[${key}]`, item));
}

/** The `key=value` pairs a query parameter becomes, by its `style` / `collectionFormat`. */
function queryPairs(param: OpenAPIParameter): Array<[string, string]> {
  const sample = sampleValue(param);
  const { name } = param;
  const swagger2 = param.collectionFormat !== undefined || !param.schema;
  const style = param.style ?? 'form';

  if (style === 'deepObject') {
    const properties = Object.keys(param.schema?.properties ?? {});
    if (sample === undefined && properties.length > 0) {
      return properties.flatMap((key) =>
        deepRows(
          `${name}[${key}]`,
          sampleValue({ name, in: 'query', schema: param.schema?.properties?.[key] })
        )
      );
    }
    return deepRows(name, sample);
  }
  if (Array.isArray(sample)) {
    const repeats = swagger2
      ? param.collectionFormat === 'multi'
      : (param.explode ?? style === 'form');
    if (repeats) return sample.map((item) => [name, valueText(item)]);
    const joiner = JOINERS[swagger2 ? (param.collectionFormat ?? '') : style];
    return [[name, joiner ? sample.map(valueText).join(joiner) : valueText(sample)]];
  }
  if (isPlainObject(sample) && !swagger2 && style === 'form') {
    return param.explode === false
      ? [[name, Object.entries(sample).flat().map(valueText).join(',')]]
      : Object.entries(sample).map(([key, item]) => [key, valueText(item)]);
  }
  return [[name, valueText(sample)]];
}

export function convertOpenAPIParams(params: OpenAPIParameter[]): KeyValue[] {
  return params.flatMap((param) =>
    queryPairs(param).map(([key, value]) => ({
      id: uuidv4(),
      key,
      value,
      enabled: true,
      description: param.description,
    }))
  );
}

export function convertOpenAPIHeaders(params: OpenAPIParameter[]): KeyValue[] {
  return params.map((param) => ({
    id: uuidv4(),
    key: param.name,
    value: paramValue(param),
    enabled: true,
    description: param.description,
  }));
}
