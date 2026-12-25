import { LosslessNumber } from '@/lib/shared/losslessJson';
import type { ImportWarning } from './types';

/**
 * Insomnia Nunjucks → Restura `{{var}}` template translation, shared by the
 * HTTP and the gRPC / WebSocket request conversions.
 */

// `{{ _.name }}`, `{{_.a.b}}`, `{{ _['name'] }}`, `{{ _["name"] }}`
const INSOMNIA_ENV_VAR =
  /\{\{\s*_(?:\.([A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)*)|\[\s*(['"])([^'"]+)\2\s*\])\s*\}\}/g;

/**
 * Translate Insomnia's Nunjucks environment references to Restura's
 * `{{name}}` syntax. Anything else Nunjucks-only (template tags such as
 * `{% response %}` / `{% uuid %}`, filters, expressions) is kept verbatim.
 */
export function translateInsomniaTemplate(text: string): string {
  return text.replace(
    INSOMNIA_ENV_VAR,
    (_match, dotted: string | undefined, _quote, bracketed: string | undefined) =>
      `{{${dotted ?? bracketed}}}`
  );
}

/** Nunjucks the translation left in place: template tags and `_.`-expressions. */
function hasUntranslatedTemplate(text: string): boolean {
  return /\{%[\s\S]*?%\}|\{\{\s*_[.[]/.test(text);
}

/** Translate every string inside an Insomnia value (strings, arrays, objects). */
function translateDeep<T>(value: T, onString: (text: string) => void): T {
  if (typeof value === 'string') {
    const translated = translateInsomniaTemplate(value);
    onString(translated);
    return translated as T;
  }
  if (Array.isArray(value)) return value.map((entry) => translateDeep(entry, onString)) as T;
  if (value && typeof value === 'object' && !(value instanceof LosslessNumber)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, translateDeep(entry, onString)])
    ) as T;
  }
  return value;
}

/**
 * Translate every string in `fields` (see {@link translateInsomniaTemplate}),
 * reporting once per request when Nunjucks was kept verbatim.
 */
export function translateTemplated<T>(
  fields: T,
  requestName: string,
  warnings: ImportWarning[]
): T {
  let untranslated = false;
  const translated = translateDeep(fields, (text) => {
    untranslated ||= hasUntranslatedTemplate(text);
  });
  if (untranslated) {
    warnings.push({
      kind: 'unmodelled-construct',
      construct: 'insomnia-template-tag',
      requestName,
      detail: 'Insomnia template tags ({% … %}) or Nunjucks expressions were kept verbatim',
    });
  }
  return translated;
}

/** Translate a value whose template tags need no report (folder auth). */
export function translateQuietly<T>(value: T): T {
  return translateDeep(value, () => {});
}
