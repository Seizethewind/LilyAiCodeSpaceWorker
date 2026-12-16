import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getMCPServerMetadata } from '~/lib/.server/mcp/client';
import { getAppOrigin, type ApiTokenPayload } from '~/lib/.server/workspace/auth';
import { createCorsPreflightResponse, withWorkspaceCors } from '~/lib/.server/workspace/cors';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';
import { executeWorkspaceTool } from '~/lib/.server/workspace/tool-executor';
import { WORKSPACE_TOOL_CATALOG } from '~/lib/.server/workspace/tools-catalog';

const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07']);

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
}

function negotiateProtocolVersion(requested: unknown): string {
  if (typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.has(requested.trim())) {
    return requested.trim();
  }

  return DEFAULT_PROTOCOL_VERSION;
}

function jsonRpcError(id: unknown, code: number, message: string, status = 200) {
  return withWorkspaceCors(
    new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    }),
  );
}

async function handleSingleRpc(
  rpc: JsonRpcRequest,
  env: Partial<Env>,
  request: Request,
  token: ApiTokenPayload,
): Promise<{ payload: Record<string, unknown> | null; sessionId?: string }> {
  if (!rpc || typeof rpc.method !== 'string') {
    return { payload: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request.' } } };
  }

  const isNotification = rpc.id === undefined;

  switch (rpc.method) {
    case 'initialize': {
      const protocolVersion = negotiateProtocolVersion(rpc.params?.protocolVersion);

      return {
        sessionId: token.workspaceId,
        payload: {
          jsonrpc: '2.0',
          id: rpc.id ?? null,
          result: {
            protocolVersion,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'bolt-workspace-mcp', version: '1.0.0' },
            instructions: [
              'Connected to a Bolt browser workspace.',
              'Use workspace_status to check browser connection state.',
              'Use workspace_list_files / workspace_read_file to inspect files.',
              'Use workspace_write_file or workspace_send_files (utf-8 or base64) to send files into the workspace.',
              'Use workspace_run_shell / workspace_read_terminal to run commands and check output.',
              'Use workspace_list_previews to inspect live preview URLs.',
            ].join(' '),
          },
        },
      };
    }

    case 'notifications/initialized':
    case 'notifications/cancelled': {
      return {
        payload: isNotification ? null : { jsonrpc: '2.0', id: rpc.id ?? null, result: {} },
      };
    }

    case 'ping': {
      return { payload: { jsonrpc: '2.0', id: rpc.id ?? null, result: {} } };
    }

    case 'tools/list': {
      const workspaceTools = WORKSPACE_TOOL_CATALOG.filter((tool) => token.scopes.includes(tool.scope)).map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      }));

      let bridgedTools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> = [];

      if (token.scopes.includes('chat:trigger')) {
        const mcpMeta = await getMCPServerMetadata(env);
        bridgedTools = mcpMeta.tools.map((tool) => ({
          name: tool.name,
          description: tool.description || tool.name,
          inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
        }));
      }

      return {
        payload: { jsonrpc: '2.0', id: rpc.id ?? null, result: { tools: [...workspaceTools, ...bridgedTools] } },
      };
    }

    case 'tools/call': {
      const name = typeof rpc.params?.name === 'string' ? rpc.params.name.trim() : '';
      const rawArgs = rpc.params?.arguments;

      if (!name) {
        return {
          payload: {
            jsonrpc: '2.0',
            id: rpc.id ?? null,
            error: { code: -32602, message: 'Missing required tool name.' },
          },
        };
      }

      if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
        return {
          payload: {
            jsonrpc: '2.0',
            id: rpc.id ?? null,
            error: { code: -32602, message: 'Tool arguments must be a JSON object.' },
          },
        };
      }

      const args = (rawArgs as Record<string, unknown> | undefined) ?? {};
      const result = await executeWorkspaceTool(env, token, name, args, request);

      if (!result.ok) {
        return {
          payload: {
            jsonrpc: '2.0',
            id: rpc.id ?? null,
            result: {
              content: [{ type: 'text', text: result.error || 'Workspace tool execution failed.' }],
              isError: true,
            },
          },
        };
      }

      const dataText = typeof result.data === 'string' ? result.data : JSON.stringify(result.data, null, 2);

      return {
        payload: {
          jsonrpc: '2.0',
          id: rpc.id ?? null,
          result: {
            content: [{ type: 'text', text: dataText }],
            structuredContent: result.data,
            isError: false,
          },
        },
      };
    }

    default: {
      return {
        payload: isNotification
          ? null
          : {
              jsonrpc: '2.0',
              id: rpc.id ?? null,
              error: { code: -32601, message: `Method '${rpc.method}' not found.` },
            },
      };
    }
  }
}

export async function loader({ context, request }: LoaderFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);

  if (request.headers.get('accept')?.includes('text/event-stream')) {
    const auth = await requireWorkspaceApiAuth(request, env);

    if (!auth.ok) {
      return withWorkspaceCors(auth.response);
    }

    const endpoint = `${appOrigin}/api/workspace/mcp`;
    const body = `event: endpoint\ndata: ${endpoint}\n\n`;

    return withWorkspaceCors(
      new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Mcp-Session-Id': auth.token.workspaceId,
        },
      }),
    );
  }

  return withWorkspaceCors(
    new Response(
      JSON.stringify({
        name: 'bolt-workspace-mcp',
        protocolVersion: DEFAULT_PROTOCOL_VERSION,
        supportedProtocolVersions: Array.from(SUPPORTED_PROTOCOL_VERSIONS),
        transport: 'streamable-http',
        toolsUrl: `${appOrigin}/api/workspace/tools`,
        auth: 'Authorization: Bearer <bolt_ws_token>',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    ),
  );
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env);

  if (!auth.ok) {
    return withWorkspaceCors(auth.response);
  }

  const rawBody = await request.json<JsonRpcRequest | JsonRpcRequest[]>().catch(() => null);

  if (!rawBody) {
    return jsonRpcError(null, -32600, 'Invalid JSON-RPC request.', 400);
  }

  if (Array.isArray(rawBody)) {
    const responses: Record<string, unknown>[] = [];
    let sessionId: string | undefined;

    for (const item of rawBody) {
      const outcome = await handleSingleRpc(item, env, request, auth.token);

      if (outcome.sessionId) {
        sessionId = outcome.sessionId;
      }

      if (outcome.payload) {
        responses.push(outcome.payload);
      }
    }

    return withWorkspaceCors(
      new Response(responses.length > 0 ? JSON.stringify(responses) : null, {
        status: responses.length > 0 ? 200 : 202,
        headers: {
          ...(responses.length > 0 ? { 'Content-Type': 'application/json' } : {}),
          'Cache-Control': 'no-store',
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        },
      }),
    );
  }

  const outcome = await handleSingleRpc(rawBody, env, request, auth.token);

  if (!outcome.payload) {
    return withWorkspaceCors(new Response(null, { status: 202, headers: { 'Cache-Control': 'no-store' } }));
  }

  return withWorkspaceCors(
    new Response(JSON.stringify(outcome.payload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(outcome.sessionId ? { 'Mcp-Session-Id': outcome.sessionId } : {}),
      },
    }),
  );
}
