import { type ActionFunctionArgs } from '@remix-run/cloudflare';
import { clearSessionCookie, validateMutationOrigin } from '~/lib/.server/workspace/auth';

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);

  if (!validateMutationOrigin(request, env)) {
    return new Response(JSON.stringify({ error: 'Invalid origin' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const headers = new Headers({
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  headers.append('Set-Cookie', clearSessionCookie(request, env));

  return new Response(JSON.stringify({ disconnected: true }), { status: 200, headers });
}
