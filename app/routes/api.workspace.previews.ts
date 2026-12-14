import { type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { dispatchWorkspaceCommand } from '~/lib/.server/workspace/bridge';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env, 'preview:read');

  if (!auth.ok) {
    return auth.response;
  }

  const result = await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'previews:list', {});

  return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
    status: result.status,
    headers: { 'Content-Type': 'application/json' },
  });
}
