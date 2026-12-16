import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import {
  getAppOrigin,
  getCallbackSecret,
  issueSessionAndApiToken,
  parseScopes,
  storeOneTimeHandoff,
  validateMutationOrigin,
  verifyCallbackState,
  verifyExternalCallbackPayload,
  type WorkspaceScope,
} from '~/lib/.server/workspace/auth';
import { getWorkspaceEpoch } from '~/lib/.server/workspace/bridge';
import { createCorsPreflightResponse, withWorkspaceCors } from '~/lib/.server/workspace/cors';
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

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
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
  <head><meta charset="utf-8" /><title>Workspace Callback</title></head>
  <body style="font-family: system-ui, sans-serif; padding: 24px; background: #0f1117; color: #f3f4f6;">
    <script>
      (function () {
        var data = ${safeJson};
        var targetOrigin = ${safeOrigin};
        if (data && data.type === 'WORKSPACE_AUTH_SUCCESS') {
          try {
            if (typeof BroadcastChannel !== 'undefined') {
              var ch = new BroadcastChannel('bolt_workspace_bridge');
              ch.postMessage({ type: 'WORKSPACE_AUTH_UPDATED', workspaceId: data.workspaceId });
              ch.close();
            }
          } catch (e) {}
          try {
            localStorage.setItem('bolt_workspace_sync_ts', String(Date.now()));
          } catch (e) {}
        }
        if (window.opener) {
          try { window.opener.postMessage(data, window.location.origin); } catch (e) {}
          try { window.opener.postMessage(data, targetOrigin); } catch (e) {}
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${escapeHtml(message)}</p>
  </body>
</html>`;
}

function renderConsentHtml(
  stateParam: string,
  sigParam: string,
  scopes: WorkspaceScope[],
  callbackUrl?: string,
): string {
  const destination = callbackUrl ? escapeHtml(callbackUrl) : 'your connected AI client';

  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Authorize Workspace Access</title></head>
  <body style="font-family: system-ui, sans-serif; padding: 32px; background: #0f1117; color: #f3f4f6; max-width: 460px; margin: 40px auto;">
    <h2 style="margin: 0 0 12px; font-size: 18px;">Authorize Workspace Access</h2>
    <p style="margin: 0 0 16px; color: #9ca3af; font-size: 14px;">Allow ${destination} to access this Bolt workspace (${escapeHtml(scopes.join(', '))}).</p>
    <form method="POST" action="/auth/callback">
      <input type="hidden" name="intent" value="approve" />
      <input type="hidden" name="state" value="${escapeHtml(stateParam)}" />
      <input type="hidden" name="sig" value="${escapeHtml(sigParam)}" />
      <button type="submit" style="padding: 10px 16px; border-radius: 6px; border: 0; background: #10b981; color: #052e16; font-weight: 600; cursor: pointer;">Approve Connection</button>
    </form>
  </body>
</html>`;
}

async function deliverWebhook(env: Partial<Env>, callbackUrl: string | undefined, payload: Record<string, unknown>) {
  if (!callbackUrl) {
    return;
  }

  try {
    const bodyText = JSON.stringify(payload);
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(await getCallbackSecret(env)),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(bodyText));
    const hexSig = Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    await fetch(callbackUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bolt-Signature': hexSig },
      body: bodyText,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.error('Callback delivery failed:', error);
  }
}

async function completeCallbackHandshake(
  request: Request,
  env: Partial<Env>,
  appOrigin: string,
  stateData: { workspaceId: string; scopes: WorkspaceScope[]; callbackUrl?: string; clientState?: string },
) {
  const epoch = await getWorkspaceEpoch(env, stateData.workspaceId);
  const issued = await issueSessionAndApiToken(request, env, {
    workspaceId: stateData.workspaceId,
    scopes: stateData.scopes,
    epoch,
  });

  storeOneTimeHandoff(stateData.workspaceId, issued.apiToken, stateData.scopes, issued.expiresAt);

  await deliverWebhook(env, stateData.callbackUrl, {
    event: 'workspace.connected',
    workspaceId: stateData.workspaceId,
    scopes: stateData.scopes,
    token: issued.apiToken,
    expiresAt: issued.expiresAt,
    ...(stateData.clientState ? { state: stateData.clientState } : {}),
    apiBaseUrl: `${appOrigin}/api/workspace`,
    toolsUrl: `${appOrigin}/api/workspace/tools`,
    mcpUrl: `${appOrigin}/api/workspace/mcp`,
    tools: buildScopedToolsSummary(stateData.scopes, appOrigin),
  });

  const headers = new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  headers.append('Set-Cookie', issued.sessionCookie);
  headers.append('Set-Cookie', issued.clearNonceCookie);

  return new Response(
    renderCallbackHtml({ type: 'WORKSPACE_AUTH_SUCCESS', workspaceId: stateData.workspaceId }, appOrigin),
    {
      status: 200,
      headers,
    },
  );
}

export async function loader({ context, request }: LoaderFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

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

  const verified = await verifyCallbackState(request, env, stateParam, sigParam, { allowMissingNonce: true });

  if (!verified.ok) {
    return new Response(renderCallbackHtml({ type: 'WORKSPACE_AUTH_ERROR', error: verified.error }, appOrigin), {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  if (!verified.hasNonceCookie) {
    return new Response(
      renderConsentHtml(stateParam, sigParam || '', verified.state.scopes, verified.state.callbackUrl),
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
    );
  }

  return completeCallbackHandshake(request, env, appOrigin, verified.state);
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);
  const contentType = request.headers.get('content-type') || '';

  if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
    if (!validateMutationOrigin(request, env)) {
      return new Response(renderCallbackHtml({ type: 'WORKSPACE_AUTH_ERROR', error: 'Invalid origin.' }, appOrigin), {
        status: 403,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    const form = await request.formData();
    const stateParam = String(form.get('state') || '');
    const sigParam = String(form.get('sig') || '');
    const verified = await verifyCallbackState(request, env, stateParam, sigParam, { allowMissingNonce: true });

    if (!verified.ok) {
      return new Response(renderCallbackHtml({ type: 'WORKSPACE_AUTH_ERROR', error: verified.error }, appOrigin), {
        status: 400,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }

    return completeCallbackHandshake(request, env, appOrigin, verified.state);
  }

  const body = await request
    .json<{ workspaceId?: string; timestamp?: number; scopes?: WorkspaceScope[]; signature?: string }>()
    .catch(() => null);

  if (!body?.workspaceId || typeof body.timestamp !== 'number' || !body.signature) {
    return withWorkspaceCors(
      new Response(JSON.stringify({ error: 'Missing signed callback fields.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  }

  const scopes = parseScopes(body.scopes);
  const validSig = await verifyExternalCallbackPayload(env, {
    workspaceId: body.workspaceId,
    timestamp: body.timestamp,
    scopes,
    signature: body.signature,
  });

  if (!validSig) {
    return withWorkspaceCors(
      new Response(JSON.stringify({ error: 'Invalid callback signature or expired timestamp.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  }

  const epoch = await getWorkspaceEpoch(env, body.workspaceId);
  const issued = await issueSessionAndApiToken(request, env, {
    workspaceId: body.workspaceId,
    scopes,
    epoch,
  });

  return withWorkspaceCors(
    new Response(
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
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    ),
  );
}
