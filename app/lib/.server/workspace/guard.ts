import { verifyApiBearerToken, type ApiTokenPayload, type WorkspaceScope } from '~/lib/.server/workspace/auth';
import { getWorkspaceEpoch } from '~/lib/.server/workspace/bridge';

export async function requireWorkspaceApiAuth(
  request: Request,
  env: Partial<Env>,
  requiredScope?: WorkspaceScope,
): Promise<{ ok: true; token: ApiTokenPayload } | { ok: false; response: Response }> {
  const token = await verifyApiBearerToken(request, env);

  if (!token) {
    return {
      ok: false,
      response: new Response(JSON.stringify({ error: 'Missing or invalid workspace Bearer token.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
  }

  const currentEpoch = await getWorkspaceEpoch(env, token.workspaceId);

  if (token.epoch < currentEpoch) {
    return {
      ok: false,
      response: new Response(JSON.stringify({ error: 'Workspace token has been revoked.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
  }

  if (requiredScope && !token.scopes.includes(requiredScope)) {
    return {
      ok: false,
      response: new Response(JSON.stringify({ error: `Missing required scope '${requiredScope}'.` }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }),
    };
  }

  return { ok: true, token };
}
