import { type ActionFunctionArgs } from '@remix-run/cloudflare';
import {
  ALL_WORKSPACE_SCOPES,
  issueSessionAndApiToken,
  validateMutationOrigin,
  verifySessionFromRequest,
} from '~/lib/.server/workspace/auth';
import { revokeWorkspaceTokens } from '~/lib/.server/workspace/bridge';

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);

  if (!validateMutationOrigin(request, env)) {
    return new Response(JSON.stringify({ error: 'Invalid origin' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const session = await verifySessionFromRequest(request, env);

  if (!session) {
    return new Response(JSON.stringify({ error: 'Not authenticated' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { revokedEpoch } = await revokeWorkspaceTokens(env, session.workspaceId, false);
  const rotated = await issueSessionAndApiToken(request, env, {
    workspaceId: session.workspaceId,
    scopes: [...ALL_WORKSPACE_SCOPES],
    epoch: revokedEpoch,
  });

  const headers = new Headers({
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  headers.append('Set-Cookie', rotated.sessionCookie);

  return new Response(JSON.stringify({ revoked: true, epoch: revokedEpoch }), { status: 200, headers });
}
