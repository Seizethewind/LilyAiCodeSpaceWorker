import { type ActionFunctionArgs } from '@remix-run/cloudflare';
import {
  ALL_WORKSPACE_SCOPES,
  consumeOneTimeHandoff,
  issueSessionAndApiToken,
  parseScopes,
  validateMutationOrigin,
  verifySessionFromRequest,
} from '~/lib/.server/workspace/auth';
import { getWorkspaceEpoch } from '~/lib/.server/workspace/bridge';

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

  const currentEpoch = await getWorkspaceEpoch(env, session.workspaceId);

  if (session.epoch < currentEpoch) {
    return new Response(JSON.stringify({ error: 'Session revoked' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const body = await request
    .json<{ mode?: 'handoff' | 'mint'; scopes?: string[] }>()
    .catch(() => ({ mode: 'handoff' as const, scopes: undefined }));

  if (body.mode !== 'mint') {
    const handoff = consumeOneTimeHandoff(session.workspaceId);

    if (handoff) {
      return new Response(
        JSON.stringify({
          workspaceId: session.workspaceId,
          token: handoff.token,
          scopes: handoff.scopes,
          expiresAt: Math.floor(handoff.expiresAt / 1000),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
      );
    }
  }

  const scopes = body.scopes ? parseScopes(body.scopes) : [...ALL_WORKSPACE_SCOPES];
  const issued = await issueSessionAndApiToken(request, env, {
    workspaceId: session.workspaceId,
    scopes,
    epoch: currentEpoch,
  });

  return new Response(
    JSON.stringify({
      workspaceId: session.workspaceId,
      token: issued.apiToken,
      scopes,
      expiresAt: issued.expiresAt,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
  );
}
