import { type ActionFunctionArgs } from '@remix-run/cloudflare';
import { callMCPTool, getMCPServerMetadata } from '~/lib/.server/mcp/client';
import { formatMCPToolOutput } from '~/lib/.server/mcp/schema';
import { getAppOrigin } from '~/lib/.server/workspace/auth';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

const VALID_TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

function isSameOriginBrowserRequest(request: Request, env: Partial<Env>): boolean {
  const expectedOrigin = getAppOrigin(request, env);
  const requestOrigin = new URL(request.url).origin;
  const origin = request.headers.get('origin');

  if (origin) {
    return origin === expectedOrigin || origin === requestOrigin;
  }

  const referer = request.headers.get('referer');

  if (referer) {
    try {
      const refOrigin = new URL(referer).origin;

      return refOrigin === expectedOrigin || refOrigin === requestOrigin;
    } catch {
      return false;
    }
  }

  return false;
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);

  if (request.headers.get('authorization')) {
    const auth = await requireWorkspaceApiAuth(request, env, 'chat:trigger');

    if (!auth.ok) {
      return auth.response;
    }
  } else if (!isSameOriginBrowserRequest(request, env)) {
    return new Response(JSON.stringify({ error: 'Authentication or same-origin workspace request required.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const body = await request.json<{ name?: unknown; arguments?: unknown }>().catch(() => null);

  if (!body || typeof body.name !== 'string' || !VALID_TOOL_NAME_RE.test(body.name)) {
    return new Response(JSON.stringify({ error: 'Invalid or missing MCP tool name.' }), {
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

  const metadata = await getMCPServerMetadata(env);

  if (!metadata.configured) {
    return new Response(JSON.stringify({ error: 'MCP server is not configured.' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const toolExists = metadata.tools.some((item) => item.name === body.name);

  if (!toolExists) {
    return new Response(JSON.stringify({ error: `Unknown MCP tool '${body.name}'.` }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const args = (body.arguments as Record<string, unknown> | undefined) ?? {};
    const result = await callMCPTool(env, body.name, args);

    return new Response(
      JSON.stringify({
        ok: !result.isError,
        isError: Boolean(result.isError),
        text: formatMCPToolOutput(result),
        result,
      }),
      {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'MCP tool execution failed.';

    return new Response(JSON.stringify({ error: message }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
