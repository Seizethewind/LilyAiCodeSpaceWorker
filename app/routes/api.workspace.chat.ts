import { type ActionFunctionArgs } from '@remix-run/cloudflare';
import { dispatchWorkspaceCommand } from '~/lib/.server/workspace/bridge';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env, 'chat:trigger');

  if (!auth.ok) {
    return auth.response;
  }

  const body = await request
    .json<{
      prompt?: string;
      title?: string;
      artifactId?: string;
      action?: { type: 'file' | 'shell'; filePath?: string; content: string };
    }>()
    .catch(() => null);

  if (!body) {
    return new Response(JSON.stringify({ error: 'Invalid JSON request body.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (typeof body.prompt === 'string' && body.prompt.trim()) {
    const result = await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'chat:prompt', {
      prompt: body.prompt.trim(),
    });

    return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (
    body.action &&
    typeof body.action.content === 'string' &&
    (body.action.type === 'file' || body.action.type === 'shell')
  ) {
    const result = await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'chat:action', {
      title: body.title || 'External AI Action',
      artifactId: body.artifactId,
      action: body.action,
    });

    return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ error: 'Provide either a prompt string or a structured action.' }), {
    status: 400,
    headers: { 'Content-Type': 'application/json' },
  });
}
