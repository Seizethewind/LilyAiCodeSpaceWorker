import { type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { listGithubBranches, listGithubRepos, parseRepoRef } from '~/lib/.server/github/api';
import { resolveGithubAuth } from '~/lib/.server/github/auth';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);

  if (request.headers.get('authorization')) {
    const wsAuth = await requireWorkspaceApiAuth(request, env, 'files:read');

    if (!wsAuth.ok) {
      return wsAuth.response;
    }
  }

  const auth = await resolveGithubAuth(request, env);

  if (!auth.token) {
    return new Response(
      JSON.stringify({
        configured: false,
        repos: [],
        branches: [],
        error: 'No GitHub PAT configured. Save a PAT in Workspace API -> GitHub or set GITHUB_TOKEN.',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  }

  const url = new URL(request.url);
  const ownerRepo = url.searchParams.get('repo') || '';
  const query = url.searchParams.get('q') || '';

  try {
    if (ownerRepo) {
      const { owner, repo } = parseRepoRef(ownerRepo);
      const branches = await listGithubBranches(auth.token, owner, repo);

      return new Response(JSON.stringify({ configured: true, owner, repo, branches }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }

    const repos = await listGithubRepos(auth.token, query);

    return new Response(JSON.stringify({ configured: true, source: auth.source, repos }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to fetch GitHub repositories.';

    return new Response(JSON.stringify({ configured: true, repos: [], branches: [], error: message }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
