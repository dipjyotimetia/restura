// shared/protocol/ai/model-catalog-enrich.ts
/**
 * Fill the limits a provider's models API leaves out (OpenAI, Azure and most
 * gateways report only ids) from the built-in price table. A value the live
 * API reported is never replaced.
 */
import type { DiscoveredModel } from './model-discovery';
import { getProviderModule } from './providers';
import { findModelPrice } from './providers/types';
import type { Provider } from './types';

/** Azure lists OpenAI's models under their OpenAI ids. */
const CATALOG_OF: Partial<Record<Provider, Provider>> = { 'azure-openai': 'openai' };

export function enrichFromCatalog(
  provider: Provider,
  models: DiscoveredModel[]
): DiscoveredModel[] {
  const catalog = getProviderModule(CATALOG_OF[provider] ?? provider).models;
  if (catalog.length === 0) return models;
  return models.map((model) => {
    const info = findModelPrice(catalog, model.id);
    if (!info) return model;
    const out: DiscoveredModel = { ...model };
    if (out.contextLength === undefined && info.contextWindow > 0) {
      out.contextLength = info.contextWindow;
    }
    if (out.maxOutputTokens === undefined && info.maxOutputTokens !== undefined) {
      out.maxOutputTokens = info.maxOutputTokens;
    }
    if (out.label === undefined && info.label) out.label = info.label;
    return out;
  });
}
