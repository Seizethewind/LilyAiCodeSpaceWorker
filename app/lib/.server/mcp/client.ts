import { getMCPConfig, type MCPConfig } from './config';
import type { MCPToolCallResult } from './schema';

export interface MCPToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface MCPToolDefinition {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: MCPToolAnnotations;
}

export interface MCPServerMetadata {
  configured: boolean;
  serverInfo?: {
    name?: string;
    version?: string;
  };
  instructions?: string;
  protocolVersion?: string;
  tools: MCPToolDefinition[];
  error?: string;
}

interface JsonRpcResponse<T> {
  jsonrpc: string;
  id: number | string | null;
  result?: T;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface InitializeResult {
  protocolVersion?: string;
  serverInfo?: {
    name?: string;
    version?: string;
  };
  instructions?: string;
}

interface CacheEntry {
  metadata: MCPServerMetadata;
  expiresAt: number;
}

const CACHE_TTL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
const TOOL_CALL_TIMEOUT_MS = 45_000;
const MCP_PROTOCOL_VERSION = '2025-03-26';

const globalMcpCache = globalThis as unknown as {
  __boltMcpMetadataCache?: Map<string, CacheEntry>;
};

function getMetadataCache(): Map<string, CacheEntry> {
  if (!globalMcpCache.__boltMcpMetadataCache) {
    globalMcpCache.__boltMcpMetadataCache = new Map();
  }

  return globalMcpCache.__boltMcpMetadataCache;
}

function parseSseJsonRpc<T>(rawText: string): JsonRpcResponse<T> {
  const lines = rawText.split('\n');
  let lastPayload: JsonRpcResponse<T> | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line.startsWith('data:')) {
      continue;
    }

    const data = line.slice(5).trim();

    if (!data || data === '[DONE]') {
      continue;
    }

    try {
      const parsed = JSON.parse(data) as JsonRpcResponse<T>;

      if (parsed && typeof parsed === 'object' && ('result' in parsed || 'error' in parsed)) {
        lastPayload = parsed;
      }
    } catch {
      // ignore non-JSON SSE keepalives
    }
  }

  if (!lastPayload) {
    throw new Error('Invalid SSE response from MCP server.');
  }

  return lastPayload;
}

async function sendJsonRpc<T>(
  config: MCPConfig,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<T> {
  if (!config.configured || !config.serverUrl) {
    throw new Error('MCP server is not configured.');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };

  if (config.apiKey) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }

  const response = await fetch(config.serverUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: Date.now(),
      method,
      params,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const contentType = response.headers.get('content-type') || '';
  const bodyText = await response.text();

  if (!response.ok) {
    throw new Error(`MCP request (${method}) failed with status ${response.status}`);
  }

  const parsed = contentType.includes('text/event-stream')
    ? parseSseJsonRpc<T>(bodyText)
    : (JSON.parse(bodyText) as JsonRpcResponse<T>);

  if (parsed.error) {
    throw new Error(parsed.error.message || `MCP error (${parsed.error.code})`);
  }

  if (parsed.result === undefined) {
    throw new Error(`MCP response for ${method} contained no result.`);
  }

  return parsed.result;
}

export async function getMCPServerMetadata(env?: Partial<Env>, forceRefresh = false): Promise<MCPServerMetadata> {
  const config = getMCPConfig(env);

  if (!config.configured) {
    return { configured: false, tools: [] };
  }

  const cache = getMetadataCache();
  const cacheKey = `${config.serverUrl}:${config.keyName || 'default'}`;
  const cached = cache.get(cacheKey);

  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    return cached.metadata;
  }

  try {
    const [initResult, listResult] = await Promise.all([
      sendJsonRpc<InitializeResult>(config, 'initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'bolt-workspace', version: '1.0.0' },
      }),
      sendJsonRpc<{ tools?: MCPToolDefinition[] }>(config, 'tools/list', {}),
    ]);

    const metadata: MCPServerMetadata = {
      configured: true,
      protocolVersion: initResult.protocolVersion,
      serverInfo: initResult.serverInfo,
      instructions: initResult.instructions,
      tools: Array.isArray(listResult.tools) ? listResult.tools : [],
    };

    cache.set(cacheKey, {
      metadata,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });

    return metadata;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to reach MCP server.';

    return {
      configured: true,
      tools: [],
      error: message,
    };
  }
}

export async function callMCPTool(
  env: Partial<Env> | undefined,
  name: string,
  args: Record<string, unknown> = {},
): Promise<MCPToolCallResult> {
  const config = getMCPConfig(env);

  if (!config.configured) {
    throw new Error('MCP server is not configured.');
  }

  return sendJsonRpc<MCPToolCallResult>(
    config,
    'tools/call',
    {
      name,
      arguments: args,
    },
    TOOL_CALL_TIMEOUT_MS,
  );
}
