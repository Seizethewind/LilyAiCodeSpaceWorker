import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getAppOrigin, issueSessionAndApiToken } from '~/lib/.server/workspace/auth';
import { getWorkspaceEpoch } from '~/lib/.server/workspace/bridge';
import { createCorsPreflightResponse, withWorkspaceCors } from '~/lib/.server/workspace/cors';
import { verifyAndConsumeAuthorizationCode } from '~/lib/.server/workspace/oauth';

function oauthTokenError(error: string, errorDescription: string, status = 400) {
  return withWorkspaceCors(
    new Response(JSON.stringify({ error, error_description: errorDescription }), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    }),
  );
}

async function parseTokenRequestParams(request: Request): Promise<Record<string, string>> {
  const contentType = (request.headers.get('content-type') || '').toLowerCase();

  if (contentType.includes('application/json')) {
    const json = await request.json<Record<string, unknown>>().catch(() => ({}));
    const result: Record<string, string> = {};

    for (const [key, value] of Object.entries(json)) {
      if (typeof value === 'string') {
        result[key] = value;
      }
    }

    return result;
  }

  const text = await request.text().catch(() => '');
  const search = new URLSearchParams(text);
  const result: Record<string, string> = {};

  for (const [key, value] of search.entries()) {
    result[key] = value;
  }

  return result;
}

export async function loader({ request }: LoaderFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

  return oauthTokenError('invalid_request', 'Use POST for OAuth token exchange.', 405);
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);
  const params = await parseTokenRequestParams(request);
  const grantType = params.grant_type || '';

  if (grantType !== 'authorization_code') {
    return oauthTokenError('unsupported_grant_type', `Unsupported grant_type '${grantType}'.`);
  }

  const code = params.code || '';

  if (!code) {
    return oauthTokenError('invalid_request', 'Missing authorization code.');
  }

  const verified = await verifyAndConsumeAuthorizationCode(env, code, params.redirect_uri, params.code_verifier);

  if (!verified.ok) {
    return oauthTokenError('invalid_grant', verified.error);
  }

  const { workspaceId, scopes } = verified.payload;
  const epoch = await getWorkspaceEpoch(env, workspaceId);
  const issued = await issueSessionAndApiToken(request, env, {
    workspaceId,
    scopes,
    epoch,
  });

  const expiresIn = Math.max(60, issued.expiresAt - Math.floor(Date.now() / 1000));

  return withWorkspaceCors(
    new Response(
      JSON.stringify({
        access_token: issued.apiToken,
        token_type: 'Bearer',
        expires_in: expiresIn,
        scope: scopes.join(' '),
        workspace_id: workspaceId,
        mcp_url: `${appOrigin}/api/workspace/mcp`,
        api_base_url: `${appOrigin}/api/workspace`,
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
