import { hasVariableToken } from '@shared/variables/tokens';

// A JSON string literal, or a `{{token}}` standing outside one. The alternation
// skips whole literals, so only bare tokens reach the replacer.
const LITERAL_OR_TOKEN = /"(?:\\.|[^"\\])*"|\{\{[^{}]+\}\}/g;

/**
 * Make JSON with bare `{{variable}}` values (`{"count": {{n}}}`) parseable before
 * the variables are resolved: each bare token becomes a string literal holding
 * `label(token)`, by default the token itself. Tokens inside strings and text
 * without tokens are left as they are.
 */
export function quoteBareTokens(
  json: string,
  label: (token: string) => string = (token) => token
): string {
  if (!hasVariableToken(json)) return json;
  return json.replace(LITERAL_OR_TOKEN, (match) =>
    match.startsWith('"') || !hasVariableToken(match) ? match : JSON.stringify(label(match))
  );
}
