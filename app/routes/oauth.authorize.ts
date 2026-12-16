import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import {
  getAppOrigin,
  issueSessionAndApiToken,
  validateMutationOrigin,
  verifySessionFromRequest,
} from '~/lib/.server/workspace/auth';
import { getWorkspaceEpoch } from '~/lib/.server/workspace/bridge';
import { issueAuthorizationCode, parseOAuthScopes, validateOAuthRedirectUri } from '~/lib/.server/workspace/oauth';
import {
  renderOAuthConsentHtml,
  renderOAuthErrorHtml,
  renderOAuthRedirectHtml,
} from '~/lib/.server/workspace/oauth-html';

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);
  const url = new URL(request.url);
  const responseType = url.searchParams.get('response_type') || 'code';

  if (responseType !== 'code') {
    return new Response(renderOAuthErrorHtml(`Unsupported response_type '${responseType}'. Expected 'code'.`), {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  let redirectUri: string;

  try {
    redirectUri = validateOAuthRedirectUri(url.searchParams.get('redirect_uri'), appOrigin);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid redirect_uri.';

    return new Response(renderOAuthErrorHtml(message), {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const session = await verifySessionFromRequest(request, env);
  const requestedWorkspaceId = url.searchParams.get('workspace_id')?.trim();
  const workspaceId = session?.workspaceId || requestedWorkspaceId || crypto.randomUUID();
  const scopes = parseOAuthScopes(url.searchParams.get('scope') || url.searchParams.get('scopes'));
  const clientId = url.searchParams.get('client_id')?.trim() || 'External MCP Client';
  const state = url.searchParams.get('state') || undefined;
  const codeChallenge = url.searchParams.get('code_challenge') || undefined;
  const rawMethod = url.searchParams.get('code_challenge_method');
  const codeChallengeMethod = codeChallenge ? (rawMethod === 'plain' ? 'plain' : 'S256') : undefined;

  const html = renderOAuthConsentHtml({
    clientId,
    redirectUri,
    workspaceId,
    scopes,
    state,
    codeChallenge,
    codeChallengeMethod,
  });

  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);

  if (!validateMutationOrigin(request, env)) {
    return new Response(renderOAuthErrorHtml('Invalid request origin.'), {
      status: 403,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const form = await request.formData();
  const decision = String(form.get('decision') || 'approve');
  const rawRedirectUri = String(form.get('redirect_uri') || '');
  const state = String(form.get('state') || '').trim() || undefined;

  let redirectUri: string;

  try {
    redirectUri = validateOAuthRedirectUri(rawRedirectUri, appOrigin);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid redirect_uri.';

    return new Response(renderOAuthErrorHtml(message), {
      status: 400,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  if (decision === 'deny') {
    const denyTarget = new URL(redirectUri);
    denyTarget.searchParams.set('error', 'access_denied');

    if (state) {
      denyTarget.searchParams.set('state', state);
    }

    return Response.redirect(denyTarget.toString(), 302);
  }

  const session = await verifySessionFromRequest(request, env);
  const formWorkspaceId = String(form.get('workspace_id') || '').trim();
  const workspaceId = session?.workspaceId || formWorkspaceId || crypto.randomUUID();
  const scopes = parseOAuthScopes(String(form.get('scope') || ''));
  const clientId = String(form.get('client_id') || 'External MCP Client').trim() || 'External MCP Client';
  const codeChallenge = String(form.get('code_challenge') || '').trim() || undefined;
  const rawMethod = String(form.get('code_challenge_method') || '').trim();
  const codeChallengeMethod = codeChallenge ? (rawMethod === 'plain' ? 'plain' : 'S256') : undefined;

  const epoch = await getWorkspaceEpoch(env, workspaceId);
  const issued = await issueSessionAndApiToken(request, env, {
    workspaceId,
    scopes,
    epoch,
  });

  const code = await issueAuthorizationCode(env, {
    workspaceId,
    scopes,
    redirectUri,
    clientId,
    codeChallenge,
    codeChallengeMethod,
  });

  const redirectTarget = new URL(redirectUri);
  redirectTarget.searchParams.set('code', code);

  if (state) {
    redirectTarget.searchParams.set('state', state);
  }

  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  headers.append('Set-Cookie', issued.sessionCookie);

  return new Response(renderOAuthRedirectHtml({ redirectTarget: redirectTarget.toString(), workspaceId }), {
    status: 200,
    headers,
  });
}
