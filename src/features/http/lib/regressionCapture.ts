export interface RegressionCapture {
  responseId: string;
  requestId: string;
  collectionId: string;
  status: number;
  token: string;
}
const byTab = new Map<string, RegressionCapture>();

export function clearRegressionCapture(tabId: string): void {
  byTab.delete(tabId);
}

export function markRegressionCapture(
  tabId: string,
  requestId: string | undefined,
  collectionId: string | undefined,
  response: {
    id: string;
    status: number;
    partial?: boolean;
    bodyNotice?: string;
    regressionToken?: string;
  }
): void {
  if (
    !response.regressionToken ||
    !requestId ||
    !collectionId ||
    response.status < 100 ||
    response.status > 599 ||
    response.partial ||
    response.bodyNotice
  )
    return;
  const capture = {
    responseId: response.id,
    requestId,
    collectionId,
    status: response.status,
    token: response.regressionToken,
  };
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
