import { type ActionFunctionArgs } from '@remix-run/cloudflare';
import { dispatchWorkspaceCommand } from '~/lib/.server/workspace/bridge';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env, 'shell:exec');

  if (!auth.ok) {
    return auth.response;
  }

  const body = await request.json<{ command?: string; timeoutMs?: number }>().catch(() => null);

  if (!body || typeof body.command !== 'string' || !body.command.trim()) {
    return new Response(JSON.stringify({ error: 'Request body must include a non-empty command string.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const timeoutMs = Math.min(Math.max(Number(body.timeoutMs) || 60000, 1000), 120000);
  const result = await dispatchWorkspaceCommand(
    env,
    auth.token.workspaceId,
    auth.token.epoch,
    'shell:exec',
    { command: body.command },
    timeoutMs,
  );

  return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
    status: result.status,
    headers: { 'Content-Type': 'application/json' },
  });
}
