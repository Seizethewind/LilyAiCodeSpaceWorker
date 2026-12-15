import type { ApiTokenPayload } from '~/lib/.server/workspace/auth';
import { dispatchWorkspaceCommand } from '~/lib/.server/workspace/bridge';
import type { WorkspaceToolExecutionResult } from '~/lib/.server/workspace/tool-executor';
import type { WorkspaceToolSpec } from '~/lib/.server/workspace/tools-catalog';
import { WORK_DIR } from '~/utils/constants';
import { listGithubRepos, parseRepoRef } from './api';
import { resolveGithubAuth } from './auth';
import type { GithubPrFileInput } from './import-pr';
import { createPrWithBackup, importGithubWithBackup } from './mcp-fallback';

export const GITHUB_WORKSPACE_TOOLS: WorkspaceToolSpec[] = [
  {
    name: 'github_list_repos',
    description: 'List GitHub repositories accessible via the active session PAT or GITHUB_TOKEN.',
    scope: 'files:read',
    method: 'GET',
    endpoint: '/api/github/repos',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional repository search filter.' },
      },
      required: [],
    },
  },
  {
    name: 'github_import_repo',
    description:
      'Import files from a GitHub repository using PAT first (with MCP backup) and sync them into the workspace.',
    scope: 'files:write',
    method: 'POST',
    endpoint: '/api/github/import',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository as owner/repo.' },
        ref: { type: 'string', description: 'Branch, tag, or commit ref.' },
        pathPrefix: { type: 'string', description: 'Optional subfolder prefix inside the repository.' },
        targetDir: { type: 'string', description: 'Optional destination folder inside the workspace.' },
        sync: { type: 'boolean', description: 'Sync imported files into the active workspace. Default true.' },
      },
      required: ['repo'],
    },
  },
  {
    name: 'github_create_pr',
    description:
      'Commit selected files (or workspace paths) to a new branch and open a GitHub Pull Request via PAT first (with MCP backup).',
    scope: 'chat:trigger',
    method: 'POST',
    endpoint: '/api/github/pr',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository as owner/repo.' },
        base: { type: 'string', description: 'Base branch (defaults to repository default branch).' },
        head: { type: 'string', description: 'New branch name for the Pull Request.' },
        title: { type: 'string', description: 'Pull Request title.' },
        body: { type: 'string', description: 'Optional Pull Request description.' },
        commitMessage: { type: 'string', description: 'Optional commit message.' },
        paths: {
          type: 'array',
          description: 'Optional list of workspace file paths to read and commit directly.',
          items: { type: 'string' },
        },
        files: {
          type: 'array',
          description: 'Explicit list of { path, content, encoding? } files to commit.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
              encoding: { type: 'string', enum: ['utf-8', 'base64'] },
            },
            required: ['path', 'content'],
          },
        },
      },
      required: ['repo', 'head', 'title'],
    },
  },
];

function stripWorkdirPrefix(filePath: string): string {
  const prefix = `${WORK_DIR}/`;

  if (filePath.startsWith(prefix)) {
    return filePath.slice(prefix.length);
  }

  return filePath.replace(/^\/+/, '');
}

export async function executeGithubWorkspaceTool(
  env: Partial<Env>,
  token: ApiTokenPayload,
  spec: WorkspaceToolSpec,
  args: Record<string, unknown>,
  request?: Request,
): Promise<WorkspaceToolExecutionResult> {
  if (spec.name === 'github_list_repos') {
    const auth = await resolveGithubAuth(request, env);

    if (!auth.token) {
      return {
        ok: false,
        status: 400,
        error: 'No GitHub PAT configured in session or GITHUB_TOKEN env.',
      };
    }

    try {
      const query = typeof args.query === 'string' ? args.query : '';
      const repos = await listGithubRepos(auth.token, query);

      return { ok: true, status: 200, data: { source: auth.source, repos } };
    } catch (error) {
      return { ok: false, status: 502, error: error instanceof Error ? error.message : 'Failed to list repos.' };
    }
  }

  if (spec.name === 'github_import_repo') {
    const rawRepo = typeof args.repo === 'string' ? args.repo : '';

    if (!rawRepo.trim()) {
      return { ok: false, status: 400, error: 'repo is required as owner/repo.' };
    }

    try {
      const { owner, repo } = parseRepoRef(rawRepo);
      const imported = await importGithubWithBackup(env, request, {
        owner,
        repo,
        ref: typeof args.ref === 'string' ? args.ref : undefined,
        pathPrefix: typeof args.pathPrefix === 'string' ? args.pathPrefix : undefined,
        targetDir: typeof args.targetDir === 'string' ? args.targetDir : undefined,
      });

      let synced = false;

      if (args.sync !== false && imported.files.length > 0) {
        const sendResult = await dispatchWorkspaceCommand(env, token.workspaceId, token.epoch, 'files:send', {
          files: imported.files,
          open: true,
        });
        synced = sendResult.ok;
      }

      return {
        ok: true,
        status: 200,
        data: {
          source: imported.source,
          owner: imported.owner,
          repo: imported.repo,
          ref: imported.ref,
          count: imported.files.length,
          skipped: imported.skipped,
          synced,
          files: imported.files,
        },
      };
    } catch (error) {
      return { ok: false, status: 400, error: error instanceof Error ? error.message : 'GitHub import failed.' };
    }
  }

  if (spec.name === 'github_create_pr') {
    const rawRepo = typeof args.repo === 'string' ? args.repo : '';
    const head = typeof args.head === 'string' ? args.head : '';
    const title = typeof args.title === 'string' ? args.title : '';

    if (!rawRepo.trim() || !head.trim() || !title.trim()) {
      return { ok: false, status: 400, error: 'repo, head branch, and title are required.' };
    }

    let files: GithubPrFileInput[] = Array.isArray(args.files) ? (args.files as GithubPrFileInput[]) : [];

    if (files.length === 0 && Array.isArray(args.paths) && args.paths.length > 0) {
      const resolvedFiles: GithubPrFileInput[] = [];

      for (const rawPath of args.paths.slice(0, 100)) {
        if (typeof rawPath !== 'string' || !rawPath.trim()) {
          continue;
        }

        const readRes = await dispatchWorkspaceCommand<{
          path: string;
          content: string;
          encoding?: 'utf-8' | 'base64';
        }>(env, token.workspaceId, token.epoch, 'files:read', { path: rawPath });

        if (!readRes.ok || !readRes.data) {
          return { ok: false, status: 400, error: readRes.error || `Could not read workspace file: ${rawPath}` };
        }

        resolvedFiles.push({
          path: stripWorkdirPrefix(readRes.data.path || rawPath),
          content: readRes.data.content,
          encoding: readRes.data.encoding === 'base64' ? 'base64' : 'utf-8',
        });
      }

      files = resolvedFiles;
    }

    if (files.length === 0) {
      return { ok: false, status: 400, error: 'Provide either files or workspace paths to commit.' };
    }

    try {
      const { owner, repo } = parseRepoRef(rawRepo);
      const pr = await createPrWithBackup(env, request, {
        owner,
        repo,
        base: typeof args.base === 'string' ? args.base : undefined,
        head,
        title,
        body: typeof args.body === 'string' ? args.body : undefined,
        commitMessage: typeof args.commitMessage === 'string' ? args.commitMessage : undefined,
        files,
      });

      return { ok: true, status: 200, data: { ok: true, pr } };
    } catch (error) {
      return {
        ok: false,
        status: 400,
        error: error instanceof Error ? error.message : 'Failed to create Pull Request.',
      };
    }
  }

  return { ok: false, status: 404, error: `Unknown GitHub tool '${spec.name}'.` };
}
