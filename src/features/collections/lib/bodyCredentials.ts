import { isSecretFieldName } from '@shared/secrets/key-value-redaction';

/**
 * A name given a value in free text: `"name": …`, `name=…`, `name: …` (GraphQL),
 * `<name>…`. A value that is blank, a `{{variable}}` or a GraphQL `$variable` holds no
 * credential, and neither does the declaration of one (`$name: String`).
 */
const NAMED_VALUE =
  /(?<![$\w.-])([A-Za-z_][\w.-]*)[\\"']*\s*[:=>](?!\s*(?:\$|[\\"']*(?:\{\{[^{}]*\}\}[\\"']*)?\s*(?:[,}\]<)&]|$)))/g;

/**
 * True when body text that can't be parsed gives a value to a credential-named field.
 * Such text is left out of generated documents whole: its syntax is unknown, so there
 * is no safe way to cut out only the value.
 */
export function namesCredentialValue(text: string): boolean {
  for (const [, name = ''] of text.matchAll(NAMED_VALUE)) if (isSecretFieldName(name)) return true;
  return false;
}
