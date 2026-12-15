import { env as processEnv } from 'node:process';
import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { fetchGithubUser } from '~/lib/.server/github/api';
import { clearGithubPatCookie, resolveGithubAuth, sealGithubPatCookie } from '~/lib/.server/github/auth';
import { validateMutationOrigin } from '~/lib/.server/workspace/auth';

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await resolveGithubAuth(request, env);
  const envFallbackAvailable = Boolean((env.GITHUB_TOKEN || processEnv?.GITHUB_TOKEN || '').trim());

  if (!auth.token) {
    return new Response(
      JSON.stringify({
        connected: false,
        source: 'none',
        username: null,
        envFallbackAvailable,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const user = await fetchGithubUser(auth.token);

    return new Response(
      JSON.stringify({
        connected: true,
        source: auth.source,
        username: user.login,
        name: user.name ?? null,
        envFallbackAvailable,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'GitHub token validation failed.';

    return new Response(
      JSON.stringify({
        connected: false,
        source: auth.source,
        username: null,
        envFallbackAvailable,
        error: message,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);

  if (!validateMutationOrigin(request, env)) {
    return new Response(JSON.stringify({ error: 'Invalid origin.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (request.method === 'DELETE') {
    const envFallbackAvailable = Boolean((env.GITHUB_TOKEN || processEnv?.GITHUB_TOKEN || '').trim());

    return new Response(
      JSON.stringify({
        connected: envFallbackAvailable,
        source: envFallbackAvailable ? 'env' : 'none',
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Set-Cookie': clearGithubPatCookie(request, env),
        },
      },
    );
  }

  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const body = await request.json<{ token?: unknown }>().catch(() => null);
  const pat = typeof body?.token === 'string' ? body.token.trim() : '';

  if (!pat) {
    return new Response(JSON.stringify({ error: 'GitHub Personal Access Token is required.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const user = await fetchGithubUser(pat);
    const cookie = await sealGithubPatCookie(request, env, pat);

    return new Response(
      JSON.stringify({
        connected: true,
        source: 'session',
        username: user.login,
        name: user.name ?? null,
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Set-Cookie': cookie,
        },
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid GitHub token.';

    return new Response(JSON.stringify({ error: message }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
