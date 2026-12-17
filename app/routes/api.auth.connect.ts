import { type ActionFunctionArgs } from '@remix-run/cloudflare';
import {
  getAppOrigin,
  getCallbackSecret,
  issueSessionAndApiToken,
  issueWsTicket,
  parseScopes,
  validateCallbackUrl,
  validateMutationOrigin,
  verifySessionFromRequest,
} from '~/lib/.server/workspace/auth';
import { getWorkspaceEpoch, isDurableObjectBridgeActive } from '~/lib/.server/workspace/bridge';
import { WORKSPACE_TOOL_CATALOG } from '~/lib/.server/workspace/tools-catalog';

async function signWebhookPayload(secret: string, bodyText: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(bodyText));

  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);

  if (!validateMutationOrigin(request, env)) {
    return new Response(JSON.stringify({ error: 'Invalid origin' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const body = await request
    .json<{ scopes?: string[]; callbackUrl?: string; workspaceId?: string }>()
    .catch(() => ({ scopes: undefined, callbackUrl: undefined, workspaceId: undefined }));

  const appOrigin = getAppOrigin(request, env);
  const existingSession = await verifySessionFromRequest(request, env);
  const workspaceId = existingSession?.workspaceId || body.workspaceId?.trim() || crypto.randomUUID();
  const scopes = parseScopes(body.scopes);

  let callbackUrl: string | undefined;

  try {
    callbackUrl = validateCallbackUrl(body.callbackUrl, appOrigin);
  } catch (error) {
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'Invalid callback URL.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const epoch = await getWorkspaceEpoch(env, workspaceId);
  const issued = await issueSessionAndApiToken(request, env, {
    workspaceId,
    scopes,
    epoch,
  });
  const wsTicket = await issueWsTicket(env, { workspaceId, epoch });

  let callbackDelivery: { attempted: boolean; ok: boolean; status?: number; error?: string } = {
    attempted: false,
    ok: true,
  };

  if (callbackUrl) {
    const payloadText = JSON.stringify({
      event: 'workspace.connected',
      workspaceId,
      scopes,
      token: issued.apiToken,
      expiresAt: issued.expiresAt,
      apiBaseUrl: `${appOrigin}/api/workspace`,
      toolsUrl: `${appOrigin}/api/workspace/tools`,
      mcpUrl: `${appOrigin}/api/workspace/mcp`,
      tools: WORKSPACE_TOOL_CATALOG.filter((tool) => scopes.includes(tool.scope)).map((tool) => ({
        name: tool.name,
        description: tool.description,
        scope: tool.scope,
        method: tool.method,
        endpoint: `${appOrigin}${tool.endpoint}`,
      })),
    });

    try {
      const signature = await signWebhookPayload(await getCallbackSecret(env), payloadText);
      const deliveryRes = await fetch(callbackUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bolt-Signature': signature,
        },
        body: payloadText,
        signal: AbortSignal.timeout(10_000),
      });

      callbackDelivery = {
        attempted: true,
        ok: deliveryRes.ok,
        status: deliveryRes.status,
        ...(deliveryRes.ok ? {} : { error: `Webhook returned HTTP ${deliveryRes.status}` }),
      };
    } catch (error) {
      callbackDelivery = {
        attempted: true,
        ok: false,
        error: error instanceof Error ? error.message : 'Webhook request failed.',
      };
    }
  }

  const headers = new Headers({
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  headers.append('Set-Cookie', issued.sessionCookie);

  return new Response(
    JSON.stringify({
      authenticated: true,
      supportsWebSocket: isDurableObjectBridgeActive(env),
      workspaceId,
      scopes,
      wsTicket,
      token: issued.apiToken,
      expiresAt: issued.expiresAt,
      apiBaseUrl: `${appOrigin}/api/workspace`,
      toolsUrl: `${appOrigin}/api/workspace/tools`,
      mcpUrl: `${appOrigin}/api/workspace/mcp`,
      callbackDelivery,
    }),
    { status: 200, headers },
  );
}
