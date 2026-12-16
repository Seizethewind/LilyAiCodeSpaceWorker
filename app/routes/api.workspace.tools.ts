import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getMCPServerMetadata } from '~/lib/.server/mcp/client';
import { getAppOrigin, type ApiTokenPayload } from '~/lib/.server/workspace/auth';
import { createCorsPreflightResponse, withWorkspaceCors } from '~/lib/.server/workspace/cors';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';
import { executeWorkspaceTool } from '~/lib/.server/workspace/tool-executor';
import { WORKSPACE_TOOL_CATALOG } from '~/lib/.server/workspace/tools-catalog';

export async function loader({ context, request }: LoaderFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);
  let token: ApiTokenPayload | null = null;

  if (request.headers.get('authorization')) {
    const auth = await requireWorkspaceApiAuth(request, env);

    if (!auth.ok) {
      return withWorkspaceCors(auth.response);
    }

    token = auth.token;
  }

  const mcpMeta = await getMCPServerMetadata(env);
  const tools = WORKSPACE_TOOL_CATALOG.map((tool) => ({
    ...tool,
    url: `${appOrigin}${tool.endpoint}`,
    ...(token ? { authorized: token.scopes.includes(tool.scope) } : {}),
  }));

  const mcpTools = mcpMeta.configured
    ? mcpMeta.tools.map((tool) => ({
        name: tool.name,
        description: tool.description || tool.name,
        scope: 'chat:trigger' as const,
        method: 'POST' as const,
        endpoint: '/api/workspace/tools',
        url: `${appOrigin}/api/workspace/tools`,
        inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
        ...(token ? { authorized: token.scopes.includes('chat:trigger') } : {}),
      }))
    : [];

  return withWorkspaceCors(
    new Response(
      JSON.stringify({
        name: 'bolt-workspace',
        authenticated: Boolean(token),
        ...(token ? { workspaceId: token.workspaceId, grantedScopes: token.scopes } : {}),
        endpoints: {
          apiBaseUrl: `${appOrigin}/api/workspace`,
          toolsUrl: `${appOrigin}/api/workspace/tools`,
          mcpUrl: `${appOrigin}/api/workspace/mcp`,
          filesUrl: `${appOrigin}/api/workspace/files`,
          authHeader: 'Authorization: Bearer <bolt_ws_token>',
        },
        fileTransfer: {
          singleFileJson: 'POST /api/workspace/files { path, content, encoding?: "utf-8" | "base64", open?: boolean }',
          batchFilesJson: 'POST /api/workspace/files { files: [{ path, content, encoding?: "utf-8" | "base64" }] }',
          multipartUpload: 'POST /api/workspace/files (multipart/form-data with file/files + optional targetDir)',
        },
        tools,
        mcpTools,
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      },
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

  const body = await request.json<{ name?: unknown; arguments?: unknown }>().catch(() => null);

  if (!body || typeof body.name !== 'string' || !body.name.trim()) {
    return new Response(JSON.stringify({ error: 'Request body must include a string tool name.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (
    body.arguments !== undefined &&
    (typeof body.arguments !== 'object' || body.arguments === null || Array.isArray(body.arguments))
  ) {
    return new Response(JSON.stringify({ error: 'Tool arguments must be a JSON object.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const args = (body.arguments as Record<string, unknown> | undefined) ?? {};
  const result = await executeWorkspaceTool(env, auth.token, body.name.trim(), args, request);

  return withWorkspaceCors(
    new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
      status: result.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    }),
  );
}
