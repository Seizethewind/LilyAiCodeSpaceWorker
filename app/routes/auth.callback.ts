import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import {
  getAppOrigin,
  issueSessionAndApiToken,
  parseScopes,
  storeOneTimeHandoff,
  verifyCallbackState,
  verifyExternalCallbackPayload,
  type WorkspaceScope,
} from '~/lib/.server/workspace/auth';
import { getWorkspaceEpoch } from '~/lib/.server/workspace/bridge';
import { WORKSPACE_TOOL_CATALOG } from '~/lib/.server/workspace/tools-catalog';

function buildScopedToolsSummary(scopes: WorkspaceScope[], appOrigin: string) {
  return WORKSPACE_TOOL_CATALOG.filter((tool) => scopes.includes(tool.scope)).map((tool) => ({
    name: tool.name,
    description: tool.description,
    scope: tool.scope,
    method: tool.method,
    endpoint: `${appOrigin}${tool.endpoint}`,
  }));
}

function renderCallbackHtml(
  payload: { type: 'WORKSPACE_AUTH_SUCCESS' | 'WORKSPACE_AUTH_ERROR'; workspaceId?: string; error?: string },
  appOrigin: string,
): string {
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const safeOrigin = JSON.stringify(appOrigin);
  const message =
    payload.type === 'WORKSPACE_AUTH_SUCCESS'
      ? 'Workspace connected. This window will close automatically.'
      : `Connection failed: ${payload.error || 'Authentication error'}`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Workspace Callback</title>
  </head>
  <body style="font-family: system-ui, sans-serif; padding: 24px; background: #0f1117; color: #f3f4f6;">
    <script>
      (function () {
        var data = ${safeJson};
        var targetOrigin = ${safeOrigin};
        if (window.opener) {
          try {
            window.opener.postMessage(data, window.location.origin);
          } catch (e) {}
          try {
            window.opener.postMessage(data, targetOrigin);
          } catch (e) {}
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${message.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>
  </body>
</html>`;
}

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);
  const url = new URL(request.url);
  const stateParam = url.searchParams.get('state');
  const sigParam = url.searchParams.get('sig');

  if (!stateParam) {
    return new Response(
      renderCallbackHtml({ type: 'WORKSPACE_AUTH_ERROR', error: 'Missing callback state parameter.' }, appOrigin),
      { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
    );
  }

  const verified = await verifyCallbackState(request, env, stateParam, sigParam);

  if (!verified.ok) {
    return new Response(renderCallbackHtml({ type: 'WORKSPACE_AUTH_ERROR', error: verified.error }, appOrigin), {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const { workspaceId, scopes, callbackUrl } = verified.state;
  const epoch = await getWorkspaceEpoch(env, workspaceId);
  const issued = await issueSessionAndApiToken(request, env, {
    workspaceId,
    scopes,
    epoch,
  });

  storeOneTimeHandoff(workspaceId, issued.apiToken, scopes, issued.expiresAt);

  if (callbackUrl) {
    try {
      await fetch(callbackUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'workspace.connected',
          workspaceId,
          scopes,
          token: issued.apiToken,
          expiresAt: issued.expiresAt,
          apiBaseUrl: `${appOrigin}/api/workspace`,
          toolsUrl: `${appOrigin}/api/workspace/tools`,
          mcpUrl: `${appOrigin}/api/workspace/mcp`,
          tools: buildScopedToolsSummary(scopes, appOrigin),
        }),
      });
    } catch (error) {
      console.error('Callback delivery failed:', error);
    }
  }

  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  headers.append('Set-Cookie', issued.sessionCookie);
  headers.append('Set-Cookie', issued.clearNonceCookie);

  return new Response(renderCallbackHtml({ type: 'WORKSPACE_AUTH_SUCCESS', workspaceId }, appOrigin), {
    status: 200,
    headers,
  });
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);

  const body = await request
    .json<{
      workspaceId?: string;
      timestamp?: number;
      scopes?: WorkspaceScope[];
      signature?: string;
    }>()
    .catch(() => null);

  if (!body?.workspaceId || typeof body.timestamp !== 'number' || !body.signature) {
    return new Response(JSON.stringify({ error: 'Missing signed callback fields.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const scopes = parseScopes(body.scopes);
  const validSig = await verifyExternalCallbackPayload(env, {
    workspaceId: body.workspaceId,
    timestamp: body.timestamp,
    scopes,
    signature: body.signature,
  });

  if (!validSig) {
    return new Response(JSON.stringify({ error: 'Invalid callback signature or expired timestamp.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const epoch = await getWorkspaceEpoch(env, body.workspaceId);
  const issued = await issueSessionAndApiToken(request, env, {
    workspaceId: body.workspaceId,
    scopes,
    epoch,
  });

  return new Response(
    JSON.stringify({
      workspaceId: body.workspaceId,
      token: issued.apiToken,
      scopes,
      expiresAt: issued.expiresAt,
      apiBaseUrl: `${appOrigin}/api/workspace`,
      toolsUrl: `${appOrigin}/api/workspace/tools`,
      mcpUrl: `${appOrigin}/api/workspace/mcp`,
      tools: buildScopedToolsSummary(scopes, appOrigin),
    }),
    {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    },
  );
}
