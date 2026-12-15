import { type ActionFunctionArgs } from '@remix-run/cloudflare';
import { parseRepoRef } from '~/lib/.server/github/api';
import { importGithubWithBackup } from '~/lib/.server/github/mcp-fallback';
import { validateMutationOrigin } from '~/lib/.server/workspace/auth';
import { dispatchWorkspaceCommand } from '~/lib/.server/workspace/bridge';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  let apiToken: { workspaceId: string; epoch: number } | null = null;

  if (request.headers.get('authorization')) {
    const wsAuth = await requireWorkspaceApiAuth(request, env, 'files:write');

    if (!wsAuth.ok) {
      return wsAuth.response;
    }

    apiToken = wsAuth.token;
  } else if (!validateMutationOrigin(request, env)) {
    return new Response(JSON.stringify({ error: 'Invalid origin.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const body = await request
    .json<{ repo?: string; owner?: string; ref?: string; pathPrefix?: string; targetDir?: string; sync?: boolean }>()
    .catch(() => null);

  if (!body || (!body.repo && !body.owner)) {
    return new Response(JSON.stringify({ error: 'Provide repo as "owner/repo".' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const { owner, repo } = parseRepoRef(body.owner || body.repo || '', body.owner ? body.repo : undefined);
    const imported = await importGithubWithBackup(env, request, {
      owner,
      repo,
      ref: body.ref,
      pathPrefix: body.pathPrefix,
      targetDir: body.targetDir,
    });

    if (apiToken && body.sync !== false && imported.files.length > 0) {
      await dispatchWorkspaceCommand(env, apiToken.workspaceId, apiToken.epoch, 'files:send', {
        files: imported.files,
        open: true,
      });
    }

    return new Response(
      JSON.stringify({
        ok: true,
        source: imported.source,
        owner: imported.owner,
        repo: imported.repo,
        ref: imported.ref,
        count: imported.files.length,
        skipped: imported.skipped,
        files: imported.files,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'GitHub import failed.';

    return new Response(JSON.stringify({ error: message }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
