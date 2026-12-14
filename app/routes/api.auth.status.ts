import { type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getAppOrigin, verifySessionFromRequest } from '~/lib/.server/workspace/auth';
import { getWorkspaceStatus } from '~/lib/.server/workspace/bridge';

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);
  const session = await verifySessionFromRequest(request, env);

  if (!session) {
    return new Response(
      JSON.stringify({
        authenticated: false,
        connected: false,
        workspaceId: null,
        callbackUrl: `${appOrigin}/auth/callback`,
        apiBaseUrl: `${appOrigin}/api/workspace`,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }

  const status = await getWorkspaceStatus(env, session.workspaceId);

  if (session.epoch < status.revokedEpoch) {
    return new Response(
      JSON.stringify({
        authenticated: false,
        connected: false,
        workspaceId: null,
        callbackUrl: `${appOrigin}/auth/callback`,
        apiBaseUrl: `${appOrigin}/api/workspace`,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }

  return new Response(
    JSON.stringify({
      authenticated: true,
      connected: status.connected,
      workspaceId: session.workspaceId,
      epoch: session.epoch,
      lastSeen: status.lastSeen,
      callbackUrl: `${appOrigin}/auth/callback`,
      apiBaseUrl: `${appOrigin}/api/workspace`,
    }),
    { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
  );
}
