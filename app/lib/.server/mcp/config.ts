import { env as processEnv } from 'node:process';

export interface MCPConfig {
  configured: boolean;
  serverUrl: string;
  apiKey: string;
  keyName?: string;
}

const DEFAULT_MCP_SERVER_URL = 'https://lilyaiclaudememorymcpplugin-7lke.onrender.com/mcp';

function validateMcpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();

  if (!trimmed) {
    return '';
  }

  try {
    const parsed = new URL(trimmed);

    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }

    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return parsed.toString();
    }

    return '';
  } catch {
    return '';
  }
}

export function parseNamedApiKeys(rawKeys: string): { apiKey: string; keyName?: string } {
  const trimmed = rawKeys.trim();

  if (!trimmed) {
    return { apiKey: '' };
  }

  if (!trimmed.includes('=')) {
    return { apiKey: trimmed };
  }

  const entries = trimmed
    .split(/[\n,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

  const parsedPairs: Array<{ name: string; key: string }> = [];

  for (const entry of entries) {
    const eqIndex = entry.indexOf('=');

    if (eqIndex <= 0) {
      continue;
    }

    const name = entry.slice(0, eqIndex).trim();
    const key = entry.slice(eqIndex + 1).trim();

    if (name && key) {
      parsedPairs.push({ name, key });
    }
  }

  if (parsedPairs.length === 0) {
    return { apiKey: '' };
  }

  const preferred = parsedPairs.find((pair) => pair.name.toLowerCase() === 'terminal') ?? parsedPairs[0];

  return {
    apiKey: preferred.key,
    keyName: preferred.name,
  };
}

export function getMCPConfig(cloudflareEnv?: Partial<Env>): MCPConfig {
  const rawUrl = (cloudflareEnv?.MCP_SERVER_URL || processEnv?.MCP_SERVER_URL || '').trim();
  const rawApiKey = (cloudflareEnv?.MCP_API_KEY || processEnv?.MCP_API_KEY || '').trim();
  const rawApiKeys = (cloudflareEnv?.MCP_API_KEYS || processEnv?.MCP_API_KEYS || '').trim();

  const fromNamed = parseNamedApiKeys(rawApiKeys);
  const apiKey = rawApiKey || fromNamed.apiKey;
  const keyName = rawApiKey ? undefined : fromNamed.keyName;

  const explicitUrl = validateMcpUrl(rawUrl);
  const serverUrl = explicitUrl || (apiKey ? DEFAULT_MCP_SERVER_URL : '');

  return {
    configured: Boolean(serverUrl),
    serverUrl,
    apiKey,
    ...(keyName ? { keyName } : {}),
  };
}
