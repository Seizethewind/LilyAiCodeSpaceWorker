import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getAppOrigin } from '~/lib/.server/workspace/auth';
import { createCorsPreflightResponse, withWorkspaceCors } from '~/lib/.server/workspace/cors';
import { validateOAuthRedirectUri } from '~/lib/.server/workspace/oauth';

export async function loader({ request }: LoaderFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

  return withWorkspaceCors(
    new Response(JSON.stringify({ error: 'Method not allowed. Use POST for client registration.' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);

  const body = await request
    .json<{
      client_name?: string;
      redirect_uris?: string[];
      grant_types?: string[];
      response_types?: string[];
      token_endpoint_auth_method?: string;
      scope?: string;
    }>()
    .catch(() => null);

  if (!body || !Array.isArray(body.redirect_uris) || body.redirect_uris.length === 0) {
    return withWorkspaceCors(
      new Response(
        JSON.stringify({ error: 'invalid_client_metadata', error_description: 'redirect_uris is required.' }),
        {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );
  }

  let validatedUris: string[];

  try {
    validatedUris = body.redirect_uris.map((uri) => validateOAuthRedirectUri(uri, appOrigin));
  } catch (error) {
    return withWorkspaceCors(
      new Response(
        JSON.stringify({
          error: 'invalid_redirect_uri',
          error_description: error instanceof Error ? error.message : 'Invalid redirect_uri.',
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      ),
    );
  }

  const clientId = `bolt_client_${crypto.randomUUID().slice(0, 12)}`;

  return withWorkspaceCors(
    new Response(
      JSON.stringify({
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: body.client_name || 'External MCP Client',
        redirect_uris: validatedUris,
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: body.token_endpoint_auth_method || 'none',
        scope: body.scope || 'files:read files:write shell:exec chat:trigger preview:read',
      }),
      { status: 201, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    ),
  );
}
