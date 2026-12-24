/**
 * Tabs whose user has edited the GraphQL variables by hand. Only untouched
 * variables follow the query's `$variables`; once the user has typed (even back
 * to `{}`), the template must not come back.
 */
const editedTabs = new Set<string>();

export function markVariablesEdited(tabId: string | undefined): void {
  if (tabId) editedTabs.add(tabId);
}

export function areVariablesEdited(tabId: string | undefined): boolean {
  return tabId ? editedTabs.has(tabId) : false;
}

/** Per tab, the template last written into the variables: still ours to replace. */
const autoText = new Map<string, string>();

/**
 * The text to write into the variables editor so it follows the query, or null
 * to leave it alone. `template` belongs to the query as it reads now; `current`
 * is replaced only while it is empty or still the template written before.
 */
export function nextAutoVariables(
  tabId: string | undefined,
  current: string,
  template: string
): string | null {
  if (areVariablesEdited(tabId)) return null;
  const previous = tabId ? autoText.get(tabId) : undefined;
  const isBlank = !current || current === '{}';
  if (current === template || (!isBlank && current !== previous)) {
    if (tabId && current === template) autoText.set(tabId, template);
    return null;
  }
  if (isBlank && template === '{}') return null;
  if (tabId) autoText.set(tabId, template);
  return template;
}
