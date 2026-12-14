import { type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { dispatchWorkspaceCommand, readBufferedTerminalOutput } from '~/lib/.server/workspace/bridge';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env, 'shell:exec');

  if (!auth.ok) {
    return auth.response;
  }

  const liveResult = await dispatchWorkspaceCommand<{ output: string }>(
    env,
    auth.token.workspaceId,
    auth.token.epoch,
    'terminal:read',
    {},
    10000,
  );

  if (liveResult.ok) {
    return new Response(JSON.stringify(liveResult.data), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const buffered = await readBufferedTerminalOutput(env, auth.token.workspaceId);

  return new Response(JSON.stringify({ output: buffered, offline: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}
