import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { dispatchWorkspaceCommand } from '~/lib/.server/workspace/bridge';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env, 'files:read');

  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  const path = url.searchParams.get('path');

  const result = path
    ? await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'files:read', { path })
    : await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'files:list', {
        prefix: url.searchParams.get('prefix') || undefined,
      });

  return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
    status: result.status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env, 'files:write');

  if (!auth.ok) {
    return auth.response;
  }

  if (request.method === 'DELETE') {
    const url = new URL(request.url);
    const body = await request.json<{ path?: string }>().catch(() => ({ path: undefined }));
    const path = url.searchParams.get('path') || body.path;

    if (!path || typeof path !== 'string') {
      return new Response(JSON.stringify({ error: 'Missing required file path.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const result = await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'files:delete', {
      path,
    });

    return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (request.method === 'POST' || request.method === 'PUT') {
    const body = await request.json<{ path?: string; content?: string }>().catch(() => null);

    if (!body || typeof body.path !== 'string' || typeof body.content !== 'string') {
      return new Response(JSON.stringify({ error: 'Request body must include string path and content.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const result = await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'files:write', {
      path: body.path,
      content: body.content,
    });

    return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ error: 'Method not allowed' }), {
    status: 405,
    headers: { 'Content-Type': 'application/json' },
  });
}
