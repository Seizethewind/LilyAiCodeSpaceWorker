import { type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getWorkspaceStatus } from '~/lib/.server/workspace/bridge';
import { createCorsPreflightResponse, withWorkspaceCors } from '~/lib/.server/workspace/cors';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

export async function loader({ context, request }: LoaderFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env);

  if (!auth.ok) {
    return withWorkspaceCors(auth.response);
  }

  const status = await getWorkspaceStatus(env, auth.token.workspaceId);

  return withWorkspaceCors(
    new Response(
      JSON.stringify({
        workspaceId: auth.token.workspaceId,
        scopes: auth.token.scopes,
        connected: status.connected,
        lastSeen: status.lastSeen,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    ),
  );
}
