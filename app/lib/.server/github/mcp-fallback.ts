import { callMCPTool, getMCPServerMetadata } from '~/lib/.server/mcp/client';
import { formatMCPToolOutput } from '~/lib/.server/mcp/schema';
import { sanitizeSafeRepoPath } from './api';
import { resolveGithubAuth } from './auth';
import {
  createGithubAtomicPullRequest,
  importGithubRepoTree,
  type GithubCreatePrInput,
  type GithubImportResult,
  type GithubPullRequestResult,
  type ImportedRepoFile,
} from './import-pr';

const MAX_MCP_IMPORT_FILES = 60;

async function collectMcpDirFiles(
  env: Partial<Env>,
  owner: string,
  repo: string,
  path: string,
  ref: string | undefined,
  targetDir: string,
  prefix: string,
  files: ImportedRepoFile[],
) {
  if (files.length >= MAX_MCP_IMPORT_FILES) {
    return;
  }

  const res = await callMCPTool(env, 'get_file_contents', { owner, repo, path, ...(ref ? { ref } : {}) });
  const rawText = formatMCPToolOutput(res);

  if (res.isError) {
    throw new Error(rawText);
  }

  try {
    const parsed = JSON.parse(rawText) as
      Array<{ type?: string; path?: string; name?: string }> | { type?: string; content?: string; path?: string };

    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (files.length >= MAX_MCP_IMPORT_FILES) {
          break;
        }

        const entryPath = entry.path || (path ? `${path}/${entry.name}` : entry.name || '');
        const safe = sanitizeSafeRepoPath(entryPath);

        if (!safe) {
          continue;
        }

        if (entry.type === 'dir') {
          await collectMcpDirFiles(env, owner, repo, safe, ref, targetDir, prefix, files);
        } else if (entry.type === 'file') {
          const fileRes = await callMCPTool(env, 'get_file_contents', {
            owner,
            repo,
            path: safe,
            ...(ref ? { ref } : {}),
          });
          const fileText = formatMCPToolOutput(fileRes);
          let content = fileText;

          try {
            const fileObj = JSON.parse(fileText) as { content?: string };

            if (typeof fileObj.content === 'string') {
              content = fileObj.content;
            }
          } catch {
            // raw text response
          }

          const rel = prefix && safe.startsWith(`${prefix}/`) ? safe.slice(prefix.length + 1) : safe;
          files.push({ path: targetDir ? `${targetDir}/${rel}` : rel, content, encoding: 'utf-8' });
        }
      }

      return;
    }

    if (parsed && typeof parsed === 'object' && typeof parsed.content === 'string') {
      const safe = sanitizeSafeRepoPath(parsed.path || path);

      if (safe) {
        const rel = prefix && safe.startsWith(`${prefix}/`) ? safe.slice(prefix.length + 1) : safe;
        files.push({ path: targetDir ? `${targetDir}/${rel}` : rel, content: parsed.content, encoding: 'utf-8' });
      }

      return;
    }
  } catch {
    const safe = sanitizeSafeRepoPath(path);

    if (safe) {
      files.push({ path: targetDir ? `${targetDir}/${safe}` : safe, content: rawText, encoding: 'utf-8' });
    }
  }
}

export async function importGithubWithBackup(
  env: Partial<Env>,
  request: Request | undefined,
  options: { owner: string; repo: string; ref?: string; pathPrefix?: string; targetDir?: string },
): Promise<GithubImportResult> {
  const auth = await resolveGithubAuth(request, env);

  if (auth.token) {
    return importGithubRepoTree(auth.token, options);
  }

  const mcpMeta = await getMCPServerMetadata(env);

  if (!mcpMeta.configured || mcpMeta.error) {
    throw new Error('GitHub PAT is not configured and MCP backup server is unavailable.');
  }

  const files: ImportedRepoFile[] = [];
  const prefix = (options.pathPrefix || '').replace(/^\/+|\/+$/g, '');
  const targetDir = (options.targetDir || '').replace(/^\/+|\/+$/g, '');

  await collectMcpDirFiles(env, options.owner, options.repo, prefix, options.ref, targetDir, prefix, files);

  return {
    owner: options.owner,
    repo: options.repo,
    ref: options.ref?.trim() || 'default',
    files,
    skipped: 0,
    source: 'mcp',
  };
}

export async function createPrWithBackup(
  env: Partial<Env>,
  request: Request | undefined,
  input: GithubCreatePrInput,
): Promise<GithubPullRequestResult> {
  const auth = await resolveGithubAuth(request, env);

  if (auth.token) {
    return createGithubAtomicPullRequest(auth.token, input);
  }

  const mcpMeta = await getMCPServerMetadata(env);

  if (!mcpMeta.configured || mcpMeta.error) {
    throw new Error('GitHub PAT is not configured and MCP backup server is unavailable.');
  }

  const head = input.head.trim().replace(/^refs\/heads\//, '');
  const base = input.base?.trim() || 'main';

  const branchRes = await callMCPTool(env, 'create_branch', {
    owner: input.owner,
    repo: input.repo,
    branch: head,
    from_branch: base,
  });

  if (branchRes.isError) {
    throw new Error(formatMCPToolOutput(branchRes));
  }

  const pushRes = await callMCPTool(env, 'push_files', {
    owner: input.owner,
    repo: input.repo,
    branch: head,
    message: input.commitMessage?.trim() || input.title.trim(),
    files: input.files.map((f) => ({ path: f.path, content: f.content })),
  });

  if (pushRes.isError) {
    throw new Error(formatMCPToolOutput(pushRes));
  }

  const prRes = await callMCPTool(env, 'pr_create', {
    owner: input.owner,
    repo: input.repo,
    title: input.title.trim(),
    head,
    base,
    body: input.body?.trim() || '',
  });
  const prText = formatMCPToolOutput(prRes);

  if (prRes.isError) {
    throw new Error(prText);
  }

  let prNumber = 0;
  let htmlUrl = '';

  try {
    const parsed = JSON.parse(prText) as { number?: number; html_url?: string };
    prNumber = parsed.number ?? 0;
    htmlUrl = parsed.html_url ?? '';
  } catch {
    const urlMatch = prText.match(/https:\/\/github\.com\/[^\s)]+/);
    htmlUrl = urlMatch ? urlMatch[0] : '';
  }

  return {
    number: prNumber,
    htmlUrl,
    title: input.title.trim(),
    head,
    base,
    state: 'open',
    source: 'mcp',
  };
}
