export interface RegressionCapture {
  responseId: string;
  requestId: string;
  collectionId: string;
  status: number;
}
const byTab = new Map<string, RegressionCapture>();

export function clearRegressionCapture(tabId: string): void {
  byTab.delete(tabId);
}

export function markRegressionCapture(tabId: string, capture: RegressionCapture): void {
  if (byTab.size >= 100 && !byTab.has(tabId)) {
    const oldest = byTab.keys().next().value;
    if (oldest) byTab.delete(oldest);
  }
  byTab.set(tabId, capture);
}

export function getRegressionCapture(tabId: string | undefined, responseId: string | undefined) {
  const capture = tabId ? byTab.get(tabId) : undefined;
  return capture?.responseId === responseId ? capture : undefined;
}
