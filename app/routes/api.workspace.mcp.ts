import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getMCPServerMetadata } from '~/lib/.server/mcp/client';
import { getAppOrigin } from '~/lib/.server/workspace/auth';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';
import { executeWorkspaceTool } from '~/lib/.server/workspace/tool-executor';
import { WORKSPACE_TOOL_CATALOG } from '~/lib/.server/workspace/tools-catalog';

const PROTOCOL_VERSION = '2025-03-26';

function jsonRpcOk(id: unknown, result: unknown) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result }), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function jsonRpcError(id: unknown, code: number, message: string, status = 200) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);

  return new Response(
    JSON.stringify({
      name: 'bolt-workspace-mcp',
      protocolVersion: PROTOCOL_VERSION,
      transport: 'streamable-http',
      toolsUrl: `${appOrigin}/api/workspace/tools`,
      auth: 'Authorization: Bearer <bolt_ws_token>',
    }),
    { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
  );
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env);

  if (!auth.ok) {
    return auth.response;
  }

  const rpc = await request
    .json<{ jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }>()
    .catch(() => null);

  if (!rpc || typeof rpc.method !== 'string') {
    return jsonRpcError(null, -32600, 'Invalid JSON-RPC request.', 400);
  }

  switch (rpc.method) {
    case 'initialize': {
      return jsonRpcOk(rpc.id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'bolt-workspace-mcp', version: '1.0.0' },
        instructions: [
          'Connected to a Bolt browser workspace.',
          'Use workspace_list_files / workspace_read_file to inspect files.',
          'Use workspace_write_file or workspace_send_files (utf-8 or base64) to send files into the workspace.',
          'Use workspace_run_shell / workspace_read_terminal to run commands and check output.',
          'Use workspace_list_previews to inspect live preview URLs.',
        ].join(' '),
      });
    }

    case 'notifications/initialized':
    case 'ping': {
      return jsonRpcOk(rpc.id, {});
    }

    case 'tools/list': {
      const workspaceTools = WORKSPACE_TOOL_CATALOG.filter((tool) => auth.token.scopes.includes(tool.scope)).map(
        (tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        }),
      );

      let bridgedTools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> = [];

      if (auth.token.scopes.includes('chat:trigger')) {
        const mcpMeta = await getMCPServerMetadata(env);
        bridgedTools = mcpMeta.tools.map((tool) => ({
          name: tool.name,
          description: tool.description || tool.name,
          inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
        }));
      }

      return jsonRpcOk(rpc.id, { tools: [...workspaceTools, ...bridgedTools] });
    }

    case 'tools/call': {
      const name = typeof rpc.params?.name === 'string' ? rpc.params.name.trim() : '';
      const rawArgs = rpc.params?.arguments;

      if (!name) {
        return jsonRpcError(rpc.id, -32602, 'Missing required tool name.');
      }

      if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
        return jsonRpcError(rpc.id, -32602, 'Tool arguments must be a JSON object.');
      }

      const args = (rawArgs as Record<string, unknown> | undefined) ?? {};
      const result = await executeWorkspaceTool(env, auth.token, name, args, request);

      if (!result.ok) {
        return jsonRpcOk(rpc.id, {
          content: [{ type: 'text', text: result.error || 'Workspace tool execution failed.' }],
          isError: true,
        });
      }

      const dataText = typeof result.data === 'string' ? result.data : JSON.stringify(result.data, null, 2);

      return jsonRpcOk(rpc.id, {
        content: [{ type: 'text', text: dataText }],
        structuredContent: result.data,
        isError: false,
      });
    }

    default: {
      return jsonRpcError(rpc.id, -32601, `Method '${rpc.method}' not found.`);
    }
  }
}
