import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import {
  ALL_WORKSPACE_SCOPES,
  createCallbackHandshake,
  parseScopes,
  validateMutationOrigin,
  verifySessionFromRequest,
} from '~/lib/.server/workspace/auth';

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const session = await verifySessionFromRequest(request, env);
  const url = new URL(request.url);

  if (url.searchParams.get('response_type') === 'code' || url.searchParams.has('code_challenge')) {
    const target = new URL('/oauth/authorize', url.origin);
    target.search = url.search;

    return Response.redirect(target.toString(), 302);
  }

  const callbackUrl = url.searchParams.get('callback_url') || url.searchParams.get('redirect_uri') || undefined;
  const clientState = url.searchParams.get('state') || undefined;
  const scopesParam = url.searchParams.get('scopes');
  const scopes = scopesParam ? parseScopes(scopesParam.split(',')) : [...ALL_WORKSPACE_SCOPES];

  try {
    const handshake = await createCallbackHandshake(request, env, {
      workspaceId: session?.workspaceId,
      scopes,
      callbackUrl,
      clientState,
    });

    const headers = new Headers({
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    headers.append('Set-Cookie', handshake.nonceCookie);

    return new Response(
      JSON.stringify({
        authUrl: handshake.authUrl,
        redirectUri: handshake.redirectUri,
        workspaceId: handshake.workspaceId,
        scopes: handshake.scopes,
      }),
      { status: 200, headers },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to initialize auth callback';

    return new Response(JSON.stringify({ error: message }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);

  if (!validateMutationOrigin(request, env)) {
    return new Response(JSON.stringify({ error: 'Invalid origin' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await verifySessionFromRequest(request, env);
  const body = await request.json<{ scopes?: string[]; callbackUrl?: string; workspaceId?: string }>().catch(() => ({
    scopes: undefined,
    callbackUrl: undefined,
    workspaceId: undefined,
  }));

  try {
    const handshake = await createCallbackHandshake(request, env, {
      workspaceId: session?.workspaceId || body.workspaceId,
      scopes: parseScopes(body.scopes),
      callbackUrl: body.callbackUrl,
    });

    const headers = new Headers({
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    headers.append('Set-Cookie', handshake.nonceCookie);

    return new Response(
      JSON.stringify({
        authUrl: handshake.authUrl,
        redirectUri: handshake.redirectUri,
        workspaceId: handshake.workspaceId,
        scopes: handshake.scopes,
      }),
      { status: 200, headers },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to initialize auth callback';

    return new Response(JSON.stringify({ error: message }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
