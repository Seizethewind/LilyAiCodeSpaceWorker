import { createAnthropic } from '@ai-sdk/anthropic';
import { type LanguageModelV1 } from 'ai';
import type { LLMConfig } from './api-key';
import { createOpenAIRouterModel } from './openai-router';

export function getModel(config: LLMConfig): LanguageModelV1 {
  if (!config.apiUrl && !config.apiKey) {
    throw new Error('Missing LLM_API_URL or LLM_API_KEY configuration.');
  }

  if (config.format === 'anthropic') {
    const anthropic = createAnthropic({
      apiKey: config.apiKey,
      ...(config.apiUrl ? { baseURL: config.apiUrl.replace(/\/+$/, '') } : {}),
    });

    return anthropic(config.model) as unknown as LanguageModelV1;
  }

  if (!config.apiUrl) {
    throw new Error('Missing LLM_API_URL for router configuration.');
  }

  return createOpenAIRouterModel(config);
}

export function getAnthropicModel(apiKey: string) {
  const anthropic = createAnthropic({
    apiKey,
  });

  return anthropic('claude-3-5-sonnet-20240620');
}
