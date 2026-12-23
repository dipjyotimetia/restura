/**
 * Generates human-readable API documentation from a collection.
 *
 * Walks the collection tree into a backend-agnostic DocModel, then renders
 * either Markdown (for export / README embedding) or a self-contained HTML
 * page (for the in-app viewer and offline sharing). HTML is built here with
 * explicit escaping rather than via a Markdown library — no extra dependency
 * and no untrusted-HTML surface.
 */
import { redactUrlCredentialsForStorage } from '@shared/collections/postman/text-redaction';
import { isSecretFieldName } from '@shared/secrets/key-value-redaction';
import type { Collection, CollectionItem, KeyValue, Request, RequestBody } from '@/types';
import { isConnectionPresetRequest } from '@/types';
import { namesCredentialValue } from './bodyCredentials';

export interface DocParam {
  name: string;
  value: string;
  description?: string;
}

export interface DocOperation {
  id: string;
  /** Folder path leading to this request, e.g. "Users / Admin". */
  path: string;
  name: string;
  /** HTTP method, or the protocol name uppercased for non-HTTP requests. */
  method: string;
  protocol: Request['type'];
  url: string;
  description?: string;
  headers: DocParam[];
  params: DocParam[];
  bodyType?: string;
  body?: string;
  /** Fields of a multipart or urlencoded body. */
  formFields?: DocParam[];
  authType: string;
}

export interface DocModel {
  title: string;
  description?: string;
  operations: DocOperation[];
}

const REDACTED = '••••••';

function redactJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactJsonValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSecretFieldName(k) ? REDACTED : redactJsonValue(v);
    }
    return out;
  }
  return value;
}

/**
 * Redact secret-named fields in an exported body. JSON bodies are redacted
 * recursively; urlencoded bodies by field name; any other body that
 * gives a credential a value is hidden whole, except plain text, which is left as-is.
 * `{{var}}` references are not resolved here, so they pass through untouched.
 */
function redactBody(raw: string, bodyType: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    const redacted = redactJsonValue(parsed);
    // Untouched bodies keep their original formatting.
    return JSON.stringify(redacted) === JSON.stringify(parsed)
      ? raw
      : JSON.stringify(redacted, null, 2);
  } catch {
    // not JSON
  }
  if (bodyType === 'x-www-form-urlencoded' || bodyType === 'form-urlencoded') {
    return raw
      .split('&')
      .map((pair) => {
        const eq = pair.indexOf('=');
        if (eq < 0) return pair;
        let name = pair.slice(0, eq);
        try {
          name = decodeURIComponent(name.replace(/\+/g, ' '));
        } catch {
          // keep raw name
        }
        return isSecretFieldName(name) ? `${pair.slice(0, eq)}=${REDACTED}` : pair;
      })
      .join('&');
  }
  return bodyType !== 'text' && namesCredentialValue(raw) ? REDACTED : raw;
}

function enabledKeyValues(list: KeyValue[] | undefined): DocParam[] {
  return (list ?? [])
    .filter((kv) => kv.enabled && kv.key)
    .map((kv) => ({
      name: kv.key,
      value: kv.secret || isSecretFieldName(kv.key) ? REDACTED : kv.value,
      ...(kv.description ? { description: kv.description } : {}),
    }));
}

function formFields(body: RequestBody): DocParam[] {
  if (body.type !== 'form-data' && body.type !== 'x-www-form-urlencoded') return [];
  return (body.formData ?? [])
    .filter((field) => field.enabled && field.key)
    .map((field) => ({
      name: field.key,
      // A file row's value is the file's bytes.
      value:
        field.type === 'file'
          ? `file: ${field.fileName || 'not chosen'}`
          : field.secret || isSecretFieldName(field.key)
            ? REDACTED
            : field.value,
      ...(field.description ? { description: field.description } : {}),
    }));
}

function operationFromRequest(req: Request, path: string): DocOperation {
  const description = (req as { description?: string }).description;
  const base = {
    id: req.id,
    path,
    name: req.name,
    protocol: req.type,
    // Docs have no redact-or-include prompt, so URLs are always redacted.
    url: 'url' in req ? redactUrlCredentialsForStorage(req.url) : '',
    authType: 'auth' in req && req.auth ? req.auth.type : 'none',
    ...(description ? { description } : {}),
  };

  if (req.type === 'http') {
    const op: DocOperation = {
      ...base,
      method: req.method,
      headers: enabledKeyValues(req.headers),
      params: enabledKeyValues(req.params),
    };
    if (req.body && req.body.type !== 'none') {
      op.bodyType = req.body.type;
      const fields = formFields(req.body);
      // A field-based body leaves `raw` empty or stale.
      if (fields.length > 0) op.formFields = fields;
      else if (req.body.raw) op.body = redactBody(req.body.raw, req.body.type);
    }
    return op;
  }

  // Non-HTTP protocols: surface what's broadly available without per-protocol
  // special-casing. Method column shows the protocol so the table reads well.
  return {
    ...base,
    method: req.type.toUpperCase(),
    headers: 'headers' in req ? enabledKeyValues(req.headers) : [],
    params: 'params' in req ? enabledKeyValues(req.params) : [],
  };
}

export function buildDocModel(collection: Collection): DocModel {
  const operations: DocOperation[] = [];

  const walk = (items: CollectionItem[] | undefined, path: string) => {
    if (!items) return;
    for (const item of items) {
      if (item.type === 'folder') {
        walk(item.items, path ? `${path} / ${item.name}` : item.name);
      } else if (
        item.type === 'request' &&
        item.request &&
        !isConnectionPresetRequest(item.request)
      ) {
        // Connection presets (Kafka / MQTT #984, WebSocket / Socket.IO #1209) are not API operations.
        operations.push(operationFromRequest(item.request, path));
      }
    }
  };
  walk(collection.items, '');

  const model: DocModel = {
    title: collection.name,
    operations,
  };
  if (collection.description) model.description = collection.description;
  return model;
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

/** A run of backticks longer than any in `text`, so the text can't close it. */
function backticks(text: string, min: number): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(min, longest + 1));
}

function codeSpan(text: string): string {
  const fence = backticks(text, 1);
  return fence.length > 1 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function codeBlock(text: string): string[] {
  const fence = backticks(text, 3);
  return [fence, text, fence, ''];
}

/** One table cell: a `|` would start another, and a line break would end the table. */
function cell(text: string): string {
  return text.replace(/[\\|]/g, '\\$&').replace(/\r\n?|\n/g, '<br>');
}

/** A name as code, or as text when it has a backslash, which can't be escaped inside code. */
function nameCell(name: string): string {
  return cell(name.includes('\\') ? name : codeSpan(name));
}

function paramTable(rows: DocParam[]): string {
  const lines = ['| Name | Value | Description |', '| --- | --- | --- |'];
  for (const r of rows) {
    lines.push(`| ${nameCell(r.name)} | ${cell(r.value || '—')} | ${cell(r.description ?? '')} |`);
  }
  return lines.join('\n');
}

export function docModelToMarkdown(model: DocModel): string {
  const out: string[] = [`# ${model.title}`, ''];
  if (model.description) out.push(model.description, '');

  if (model.operations.length === 0) {
    out.push('_No requests in this collection._', '');
    return out.join('\n');
  }

  out.push('## Endpoints', '');
  for (const op of model.operations) {
    const heading = op.path ? `${op.path} / ${op.name}` : op.name;
    out.push(`### ${op.method} — ${heading}`, '');
    if (op.description) out.push(op.description.replace(/^/gm, '> '), '');
    out.push(...codeBlock(`${op.method} ${op.url}`));
    if (op.headers.length > 0) out.push('**Headers**', '', paramTable(op.headers), '');
    if (op.params.length > 0) out.push('**Query parameters**', '', paramTable(op.params), '');
    if (op.formFields) {
      out.push(`**Body** (\`${op.bodyType}\`)`, '', paramTable(op.formFields), '');
    } else if (op.body) {
      out.push(`**Body** (\`${op.bodyType}\`)`, '', ...codeBlock(op.body));
    } else if (op.bodyType) {
      out.push(`**Body:** \`${op.bodyType}\``, '');
    }
    if (op.authType !== 'none') out.push(`**Auth:** \`${op.authType}\``, '');
    out.push('---', '');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// HTML (self-contained)
// ---------------------------------------------------------------------------

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function htmlParamTable(rows: DocParam[]): string {
  const body = rows
    .map(
      (r) =>
        `<tr><td><code>${escapeHtml(r.name)}</code></td><td>${escapeHtml(r.value || '—')}</td><td>${escapeHtml(r.description ?? '')}</td></tr>`
    )
    .join('');
  return `<table><thead><tr><th>Name</th><th>Value</th><th>Description</th></tr></thead><tbody>${body}</tbody></table>`;
}

const HTML_STYLES = `
:root { color-scheme: light dark; }
body { font: 15px/1.6 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; margin: 0; padding: 2rem; max-width: 920px; margin-inline: auto; color: #10162a; background: #f7f9fe; }
@media (prefers-color-scheme: dark) { body { color: #eceff8; background: #141a2b; } code, pre, th { background: #0d1220 !important; } pre code { background: none !important; } .path { color: #a3abc0; } }
h1 { font-size: 1.8rem; } h3 { margin-top: 2.2rem; border-top: 1px solid #8884; padding-top: 1.2rem; }
code { font-family: ui-monospace, 'SF Mono', Menlo, monospace; background: #e9eef8; padding: 0.1em 0.35em; border-radius: 4px; font-size: 0.9em; }
pre { background: #eef2fa; padding: 0.9rem 1rem; border-radius: 8px; overflow-x: auto; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 0.6rem 0; font-size: 0.92em; }
th, td { text-align: left; padding: 0.4rem 0.6rem; border: 1px solid #8883; vertical-align: top; }
th { background: #eef2fa; }
.method { font-weight: 700; font-family: ui-monospace, monospace; }
.path { color: #5a637a; font-weight: 400; }
.toc a { display: block; padding: 0.15rem 0; text-decoration: none; color: inherit; }
.toc a:hover { text-decoration: underline; }
`;

export function docModelToHtml(model: DocModel): string {
  const sections: string[] = [];
  const toc: string[] = [];

  model.operations.forEach((op, i) => {
    const anchor = `op-${i}`;
    const heading = op.path ? `${op.path} / ${op.name}` : op.name;
    toc.push(
      `<a href="#${anchor}"><span class="method">${escapeHtml(op.method)}</span> ${escapeHtml(heading)}</a>`
    );

    const parts: string[] = [
      `<h3 id="${anchor}"><span class="method">${escapeHtml(op.method)}</span> ${escapeHtml(op.name)} <span class="path">${escapeHtml(op.path)}</span></h3>`,
    ];
    if (op.description) parts.push(`<p>${escapeHtml(op.description)}</p>`);
    parts.push(`<pre><code>${escapeHtml(op.method)} ${escapeHtml(op.url)}</code></pre>`);
    if (op.headers.length > 0) parts.push('<h4>Headers</h4>', htmlParamTable(op.headers));
    if (op.params.length > 0) parts.push('<h4>Query parameters</h4>', htmlParamTable(op.params));
    if (op.formFields) {
      parts.push(
        `<h4>Body <code>${escapeHtml(op.bodyType ?? '')}</code></h4>`,
        htmlParamTable(op.formFields)
      );
    } else if (op.body) {
      parts.push(
        `<h4>Body <code>${escapeHtml(op.bodyType ?? '')}</code></h4>`,
        `<pre><code>${escapeHtml(op.body)}</code></pre>`
      );
    } else if (op.bodyType) {
      parts.push(`<p><strong>Body:</strong> <code>${escapeHtml(op.bodyType)}</code></p>`);
    }
    if (op.authType !== 'none') {
      parts.push(`<p><strong>Auth:</strong> <code>${escapeHtml(op.authType)}</code></p>`);
    }
    sections.push(parts.join('\n'));
  });

  const desc = model.description ? `<p>${escapeHtml(model.description)}</p>` : '';
  const tocBlock = toc.length > 0 ? `<nav class="toc"><h2>Endpoints</h2>${toc.join('')}</nav>` : '';
  const body =
    model.operations.length === 0
      ? '<p><em>No requests in this collection.</em></p>'
      : `${tocBlock}${sections.join('\n')}`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(model.title)} — API docs</title>
<style>${HTML_STYLES}</style>
</head>
<body>
<h1>${escapeHtml(model.title)}</h1>
${desc}
${body}
</body>
</html>`;
}
