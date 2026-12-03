/**
 * Tabs whose user has edited the GraphQL variables by hand. Only an untouched
 * `{}` is auto-templated from the query's `$variables`; once the user has typed
 * (even back to `{}`), the template must not come back.
 */
const editedTabs = new Set<string>();

export function markVariablesEdited(tabId: string | undefined): void {
  if (tabId) editedTabs.add(tabId);
}

export function areVariablesEdited(tabId: string | undefined): boolean {
  return tabId ? editedTabs.has(tabId) : false;
}
