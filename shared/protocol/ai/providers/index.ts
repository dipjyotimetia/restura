import type { CloudProvider, Provider } from '@shared/protocol/ai/types';
import { anthropicModule } from './anthropic';
import { azureOpenAiModule } from './azure-openai';
import { bedrockModule } from './bedrock';
import { geminiModule } from './gemini';
import { huggingfaceModule } from './huggingface';
import { ollamaModule } from './ollama';
import { openaiModule } from './openai';
import { openaiCompatibleModule } from './openai-compatible';
import { openrouterModule } from './openrouter';
import type { ProviderModule } from './types';

const REGISTRY: Record<Provider, ProviderModule> = {
  openai: openaiModule,
  anthropic: anthropicModule,
  openrouter: openrouterModule,
  ollama: ollamaModule,
  huggingface: huggingfaceModule,
  'openai-compatible': openaiCompatibleModule,
  'azure-openai': azureOpenAiModule,
  gemini: geminiModule,
  bedrock: bedrockModule,
};

/** Cloud providers with hardcoded-safe endpoints + known pricing (the chat panel). */
export const CLOUD_PROVIDERS: CloudProvider[] = ['openai', 'anthropic', 'openrouter'];

export function getProviderModule(provider: Provider): ProviderModule {
  return REGISTRY[provider];
}

export type { ProviderModule } from './types';
export {
  anthropicModule,
  azureOpenAiModule,
  bedrockModule,
  geminiModule,
  huggingfaceModule,
  ollamaModule,
  openaiCompatibleModule,
  openaiModule,
  openrouterModule,
};
