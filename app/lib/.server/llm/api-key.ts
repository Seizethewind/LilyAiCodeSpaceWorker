import { env } from 'node:process';

export type LLMFormat = 'openai' | 'anthropic';

export interface LLMConfig {
  apiUrl: string;
  apiKey: string;
  model: string;
  format: LLMFormat;
}

export function getLLMConfig(cloudflareEnv?: Partial<Env>): LLMConfig {
  const apiUrl = (cloudflareEnv?.LLM_API_URL || env.LLM_API_URL || '').trim();
  const apiKey = (
    cloudflareEnv?.LLM_API_KEY ||
    env.LLM_API_KEY ||
    cloudflareEnv?.ANTHROPIC_API_KEY ||
    env.ANTHROPIC_API_KEY ||
    ''
  ).trim();
  const model = (cloudflareEnv?.LLM_MODEL || env.LLM_MODEL || 'claude-3-5-sonnet-20240620').trim();
  const rawFormat = (cloudflareEnv?.LLM_FORMAT || env.LLM_FORMAT || '').trim().toLowerCase();

  let format: LLMFormat = 'openai';

  if (rawFormat === 'anthropic' || (!apiUrl && Boolean(cloudflareEnv?.ANTHROPIC_API_KEY || env.ANTHROPIC_API_KEY))) {
    format = 'anthropic';
  } else if (rawFormat === 'openai') {
    format = 'openai';
  } else if (apiUrl.includes('anthropic.com') || apiUrl.endsWith('/messages')) {
    format = 'anthropic';
  }

  return {
    apiUrl,
    apiKey,
    model,
    format,
  };
}

export function getAPIKey(cloudflareEnv: Env) {
  return getLLMConfig(cloudflareEnv).apiKey;
}
