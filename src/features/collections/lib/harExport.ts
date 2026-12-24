import { redactVariableValue } from '@shared/collections/postman/text-redaction';
import { withDefaultScheme } from '@shared/protocol/default-scheme';
import { expandVariablesInOrder } from '@shared/variables/resolver';
import { scanVariableTokens } from '@shared/variables/tokens';
import { shapeGraphQLBody } from '@/features/http/lib/graphqlBody';
import { prepareCodegen } from '@/lib/shared/codeGenerators/prepare';
import { urlWithParams } from '@/lib/shared/codeGenerators/types';
import { urlEncodedRaw } from '@/lib/shared/urlEncodedBody';
import type {
  Collection,
  CollectionItem,
  FormDataItem,
  HttpRequest,
  ScopedVariable,
} from '@/types';
import { fieldBodyItems } from './fieldBody';

interface HarPostData {
  mimeType: string;
  text?: string;
  params?: Array<{ name: string; value?: string; fileName?: string; contentType?: string }>;
}

/** What an export may print: enabled, not secret, not kept local, not credential-looking. */
function shareableValues(scopes: ReadonlyArray<ScopedVariable[] | undefined>) {
  const values: Record<string, string> = {};
  for (const variable of scopes.flatMap((scope) => scope ?? [])) {
    const key = variable.key.trim();
    if (!variable.enabled || !key) continue;
    // A nearer scope decides the name, also when its value may not be shown.
    const shown =
      !variable.secret &&
      !variable.secretRef &&
      !variable.private &&
      redactVariableValue(key, variable.value) === variable.value;
    if (shown) values[key] = variable.value;
    else delete values[key];
  }
  // A value may use variables defined below it, as when the request is sent.
  const entries = Object.entries(values);
  return Object.fromEntries(
    entries.map(([key]) => [key, expandVariablesInOrder(`{{${key}}}`, entries)])
  );
}

/**
 * The collection's HTTP requests as a HAR 1.2 log. Each request is written as it
 * would be sent (the shared rules for path variables, query encoding and default
 * Content-Type), with collection and folder variables filled in. A variable
 * without a shareable value (secret, or only set by an environment) stays as
 * `{{name}}` and is reported in `warnings`.
 */
export function exportToHAR(collection: Collection, warnings: string[] = []): object {
  const entries: object[] = [];
  const unresolved = new Set<string>();
  const startedDateTime = new Date().toISOString();

  const addRequest = (request: HttpRequest, values: Record<string, string>) => {
    const resolve = (text: string) =>
      text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (token, name: string) =>
        Object.hasOwn(values, name) ? (values[name] ?? token) : token
      );
    const prepared = prepareCodegen({
      request,
      auth: { type: 'none' },
      values,
      secretNames: new Set(),
      // Typed credentials are the export's own redaction choice, made before this.
      maskSecrets: false,
      shapeGraphQL: shapeGraphQLBody,
    });
    const url = harUrl(prepared.resolvedUrl);
    const postData = harPostData(prepared.request.body, resolve);
    const headers = Object.entries(prepared.resolvedHeaders).map(([name, value]) => ({
      name,
      value,
    }));
    for (const text of [url, JSON.stringify(headers), JSON.stringify(postData ?? '')]) {
      for (const { name } of scanVariableTokens(text)) unresolved.add(name);
    }
    entries.push({
      // Nothing was captured, so the time of the export; readers need a valid date.
      startedDateTime,
      time: 0,
      request: {
        method: request.method,
        url,
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers,
        queryString: queryOf(url),
        ...(postData ? { postData } : {}),
        headersSize: -1,
        bodySize: postData?.text !== undefined ? new Blob([postData.text]).size : postData ? -1 : 0,
      },
      response: {
        status: 0,
        statusText: '',
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: [],
        content: { size: 0, mimeType: 'text/plain' },
        redirectURL: '',
        headersSize: -1,
        bodySize: -1,
      },
      cache: {},
      timings: { send: 0, wait: 0, receive: 0 },
    });
  };

  const visit = (items: readonly CollectionItem[], scopes: Array<ScopedVariable[] | undefined>) => {
    for (const item of items) {
      if (item.type === 'folder') visit(item.items ?? [], [...scopes, item.variables]);
      else if (item.request?.type === 'http') addRequest(item.request, shareableValues(scopes));
    }
  };
  visit(collection.items, [collection.variables]);

  if (unresolved.size > 0) {
    warnings.push(
      `HAR export left ${[...unresolved].map((name) => `{{${name}}}`).join(', ')} as written: a secret or environment value is not part of the collection's shareable variables`
    );
  }
  return {
    log: { version: '1.2', creator: { name: 'Restura', version: '1.0' }, entries },
  };
}

/** Absolute and serialised as a client sends it; `{{name}}` stays readable. */
function harUrl(url: string): string {
  const absolute = withDefaultScheme(url);
  try {
    return urlWithParams(new URL(absolute), {});
  } catch {
    return absolute;
  }
}

function queryOf(url: string): Array<{ name: string; value: string }> {
  try {
    return [...new URL(url).searchParams].map(([name, value]) => ({ name, value }));
  } catch {
    return [];
  }
}

const MIME_TYPES: Record<string, string> = {
  json: 'application/json',
  xml: 'application/xml',
  text: 'text/plain',
  'x-www-form-urlencoded': 'application/x-www-form-urlencoded',
  'form-data': 'multipart/form-data',
  graphql: 'application/json',
};

function harPostData(
  body: HttpRequest['body'],
  resolve: (text: string) => string
): HarPostData | undefined {
  const fields = fieldBodyItems(body)
    ?.filter((field) => field.enabled && field.key)
    .map(
      (field): FormDataItem => ({
        ...field,
        key: resolve(field.key),
        ...(field.type === 'file' ? {} : { value: resolve(field.value) }),
      })
    );
  if (fields?.length) {
    const params = fields.map((field) =>
      field.type === 'file'
        ? {
            name: field.key,
            fileName: field.fileName ?? '',
            ...(field.contentType ? { contentType: field.contentType } : {}),
          }
        : { name: field.key, value: field.value }
    );
    return body.type === 'x-www-form-urlencoded'
      ? {
          mimeType: 'application/x-www-form-urlencoded',
          params,
          text: urlEncodedRaw(fields.filter((field) => field.type !== 'file')),
        }
      : { mimeType: 'multipart/form-data', params };
  }
  if (body.type === 'none' || !body.raw) return undefined;
  return { mimeType: MIME_TYPES[body.type] ?? 'text/plain', text: body.raw };
}
