// shared/protocol/ai/model-discovery-bedrock.ts
/**
 * Amazon Bedrock model discovery. The runtime host (`bedrock-runtime.*`) has
 * no catalog; the control plane (`bedrock.{region}.amazonaws.com`) lists
 * foundation models and the cross-region inference profiles that newer
 * models are only callable through.
 */
import type { DiscoveredModel } from './model-discovery';
import { type DiscoverArgs, fetchJson } from './model-discovery-http';
import { defaultAwsSigner } from './provider-routes';
import { parseBedrockIamCredentials } from './providers/bedrock';

const RUNTIME_HOST = /^bedrock-runtime(-fips)?\.([a-z0-9-]+)\.amazonaws\.com(\.cn)?$/;

/**
 * The control-plane base URL for a Bedrock runtime URL, or undefined when the
 * runtime URL is not an AWS Bedrock runtime host (a proxy or gateway).
 */
export function bedrockControlPlaneBase(runtimeUrl: string): string | undefined {
  let host: string;
  try {
    host = new URL(runtimeUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  const match = RUNTIME_HOST.exec(host);
  if (!match) return undefined;
  const [, fips = '', region, cn = ''] = match;
  return `https://bedrock${fips}.${region}.amazonaws.com${cn}`;
}

function regionOf(controlBase: string): string {
  return new URL(controlBase).hostname.split('.')[1] ?? '';
}

interface FoundationModelWire {
  modelId?: string;
  modelName?: string;
  providerName?: string;
  inputModalities?: string[];
  outputModalities?: string[];
  inferenceTypesSupported?: string[];
  modelLifecycle?: { status?: string };
}

interface InferenceProfileWire {
  inferenceProfileId?: string;
  inferenceProfileName?: string;
  status?: string;
}

const accessHint = (status: number): string | undefined =>
  status === 401 || status === 403
    ? 'Listing Bedrock models needs bedrock:ListFoundationModels and bedrock:ListInferenceProfiles; you can still type a model id by hand.'
    : undefined;

/** The object entries of an array field from untrusted JSON (anything else is empty). */
function listOf<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value.filter((v) => v !== null && typeof v === 'object' && !Array.isArray(v)) as T[])
    : [];
}

async function getControlPlane(url: string, args: DiscoverArgs, region: string): Promise<unknown> {
  const iam = args.apiKey ? parseBedrockIamCredentials(args.apiKey) : undefined;
  let headers: Record<string, string> = {};
  if (iam) {
    const signer = args.awsSigner ?? defaultAwsSigner;
    headers = await signer(
      { method: 'GET', url, headers: { Accept: 'application/json' }, body: '' },
      { ...iam, region, service: 'bedrock' }
    );
  } else if (args.apiKey) {
    headers = { Authorization: `Bearer ${args.apiKey}` };
  }
  return fetchJson(url, args, {
    headers,
    ...(args.controlPlaneFetcher ? { fetcher: args.controlPlaneFetcher } : {}),
    hint: accessHint,
  });
}

const MAX_PROFILE_PAGES = 10;

async function listInferenceProfiles(
  controlBase: string,
  args: DiscoverArgs,
  region: string
): Promise<DiscoveredModel[]> {
  const out: DiscoveredModel[] = [];
  let nextToken: string | undefined;
  for (let page = 0; page < MAX_PROFILE_PAGES; page++) {
    const query = `maxResults=1000${nextToken ? `&nextToken=${encodeURIComponent(nextToken)}` : ''}`;
    const json = (await getControlPlane(
      `${controlBase}/inference-profiles?${query}`,
      args,
      region
    )) as { inferenceProfileSummaries?: unknown; nextToken?: unknown } | null;
    if (!json || typeof json !== 'object') break;
    for (const p of listOf<InferenceProfileWire>(json.inferenceProfileSummaries)) {
      if (typeof p.inferenceProfileId !== 'string' || !p.inferenceProfileId) continue;
      if (p.status && p.status !== 'ACTIVE') continue;
      out.push({
        id: p.inferenceProfileId,
        ...(p.inferenceProfileName ? { label: p.inferenceProfileName } : {}),
      });
    }
    if (typeof json.nextToken !== 'string' || !json.nextToken || json.nextToken === nextToken) {
      break;
    }
    nextToken = json.nextToken;
  }
  return out;
}

/**
 * Text-output models callable on demand, plus the region's inference
 * profiles. A Bedrock proxy URL (not an AWS runtime host) has no control
 * plane to ask, so it returns an empty list and ids are typed by hand.
 */
export async function listBedrockModels(args: DiscoverArgs): Promise<DiscoveredModel[]> {
  const controlBase = bedrockControlPlaneBase(args.baseUrl);
  if (!controlBase) return [];
  const region = regionOf(controlBase);
  const json = (await getControlPlane(
    `${controlBase}/foundation-models?byOutputModality=TEXT`,
    args,
    region
  )) as { modelSummaries?: unknown } | null;
  const models: DiscoveredModel[] = [];
  for (const m of listOf<FoundationModelWire>(json?.modelSummaries)) {
    if (typeof m.modelId !== 'string' || !m.modelId) continue;
    // Models offered only through a profile or provisioned throughput fail
    // when called by their bare id.
    if (!Array.isArray(m.inferenceTypesSupported)) continue;
    if (!m.inferenceTypesSupported.includes('ON_DEMAND')) continue;
    if (m.modelLifecycle?.status && m.modelLifecycle.status !== 'ACTIVE') continue;
    models.push({
      id: m.modelId,
      ...(m.modelName ? { label: m.modelName } : {}),
      ...(m.providerName ? { vendor: m.providerName.toLowerCase() } : {}),
      ...(Array.isArray(m.inputModalities)
        ? { inputModalities: m.inputModalities.map((x) => String(x).toLowerCase()) }
        : {}),
      ...(Array.isArray(m.outputModalities)
        ? { outputModalities: m.outputModalities.map((x) => String(x).toLowerCase()) }
        : {}),
    });
  }
  // Profiles are a second call; a key allowed to list models but not profiles
  // still gets the models.
  try {
    models.push(...(await listInferenceProfiles(controlBase, args, region)));
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw e;
    if (models.length === 0) throw e;
  }
  return models;
}
