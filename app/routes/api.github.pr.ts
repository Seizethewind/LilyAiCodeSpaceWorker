import { type ActionFunctionArgs } from '@remix-run/cloudflare';
import { parseRepoRef } from '~/lib/.server/github/api';
import type { GithubPrFileInput } from '~/lib/.server/github/import-pr';
import { createPrWithBackup } from '~/lib/.server/github/mcp-fallback';
import { validateMutationOrigin } from '~/lib/.server/workspace/auth';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

const MAX_PR_FILES = 100;

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);

  if (request.headers.get('authorization')) {
    const wsAuth = await requireWorkspaceApiAuth(request, env, 'chat:trigger');

    if (!wsAuth.ok) {
      return wsAuth.response;
    }
  } else if (!validateMutationOrigin(request, env)) {
    return new Response(JSON.stringify({ error: 'Invalid origin.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const body = await request
    .json<{
      repo?: string;
      owner?: string;
      base?: string;
      head?: string;
      title?: string;
      body?: string;
      commitMessage?: string;
      files?: GithubPrFileInput[];
    }>()
    .catch(() => null);

  if (!body || (!body.repo && !body.owner) || !body.head?.trim() || !body.title?.trim()) {
    return new Response(JSON.stringify({ error: 'repo, head branch, and PR title are required.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!Array.isArray(body.files) || body.files.length === 0) {
    return new Response(JSON.stringify({ error: 'Select at least one file to include in the Pull Request.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (body.files.length > MAX_PR_FILES) {
    return new Response(JSON.stringify({ error: `Maximum ${MAX_PR_FILES} files per Pull Request.` }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const validFiles = body.files.filter((item): item is GithubPrFileInput =>
    Boolean(item && typeof item.path === 'string' && typeof item.content === 'string'),
  );

  if (validFiles.length !== body.files.length) {
    return new Response(JSON.stringify({ error: 'Every file entry must include string path and content.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const { owner, repo } = parseRepoRef(body.owner || body.repo || '', body.owner ? body.repo : undefined);
    const pr = await createPrWithBackup(env, request, {
      owner,
      repo,
      base: body.base,
      head: body.head,
      title: body.title,
      body: body.body,
      commitMessage: body.commitMessage,
      files: validFiles,
    });

    return new Response(JSON.stringify({ ok: true, pr }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to create Pull Request.';

    return new Response(JSON.stringify({ error: message }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
