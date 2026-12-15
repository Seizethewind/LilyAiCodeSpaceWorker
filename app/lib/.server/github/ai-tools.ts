import { jsonSchema, tool, type CoreTool } from 'ai';
import { verifySessionFromRequest } from '~/lib/.server/workspace/auth';
import { dispatchWorkspaceCommand } from '~/lib/.server/workspace/bridge';
import { listGithubRepos, parseRepoRef } from './api';
import { resolveGithubAuth } from './auth';
import { createPrWithBackup, importGithubWithBackup } from './mcp-fallback';

export function buildGithubAISDKTools(env: Partial<Env>, request?: Request): Record<string, CoreTool> {
  return {
    github_list_repos: tool({
      description: 'List GitHub repositories accessible via the active PAT (or fallback GITHUB_TOKEN).',
      parameters: jsonSchema({
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Optional filter substring.' },
        },
        required: [],
      }),
      execute: async (args) => {
        const query = typeof (args as { query?: unknown }).query === 'string' ? (args as { query: string }).query : '';
        const auth = await resolveGithubAuth(request, env);

        if (!auth.token) {
          return 'No GitHub PAT configured in session or GITHUB_TOKEN env. Ask the user to save a PAT in Workspace API -> GitHub, or use MCP find_tools/get_file_contents directly if a repo owner/name is known.';
        }

        try {
          const repos = await listGithubRepos(auth.token, query);

          return JSON.stringify(repos.slice(0, 30), null, 2);
        } catch (error) {
          return `GitHub error: ${error instanceof Error ? error.message : 'Failed to list repos.'}`;
        }
      },
    }),

    github_import_repo: tool({
      description:
        'Import files from a GitHub repository using PAT first (with MCP backup) and sync them into the workspace if connected.',
      parameters: jsonSchema({
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as owner/repo.' },
          ref: { type: 'string', description: 'Branch or tag name (defaults to default branch).' },
          pathPrefix: { type: 'string', description: 'Optional subfolder inside repo.' },
          targetDir: { type: 'string', description: 'Optional destination folder in workspace.' },
        },
        required: ['repo'],
      }),
      execute: async (args) => {
        const input = args as { repo: string; ref?: string; pathPrefix?: string; targetDir?: string };

        try {
          const { owner, repo } = parseRepoRef(input.repo);
          const imported = await importGithubWithBackup(env, request, {
            owner,
            repo,
            ref: input.ref,
            pathPrefix: input.pathPrefix,
            targetDir: input.targetDir,
          });

          let syncedToWorkspace = false;

          if (request) {
            const session = await verifySessionFromRequest(request, env);

            if (session && imported.files.length > 0) {
              const res = await dispatchWorkspaceCommand(env, session.workspaceId, session.epoch, 'files:send', {
                files: imported.files,
                open: true,
              });
              syncedToWorkspace = res.ok;
            }
          }

          return JSON.stringify({
            source: imported.source,
            owner: imported.owner,
            repo: imported.repo,
            ref: imported.ref,
            fileCount: imported.files.length,
            skipped: imported.skipped,
            syncedToWorkspace,
            paths: imported.files.map((f) => f.path),
          });
        } catch (error) {
          return `Import error: ${error instanceof Error ? error.message : 'Failed to import repo.'}`;
        }
      },
    }),

    github_create_pr: tool({
      description:
        'Push selected files to a new branch and open a GitHub Pull Request using PAT first (with MCP backup).',
      parameters: jsonSchema({
        type: 'object',
        properties: {
          repo: { type: 'string', description: 'Repository as owner/repo.' },
          base: { type: 'string', description: 'Target base branch (defaults to repo default branch).' },
          head: { type: 'string', description: 'New branch name for the PR.' },
          title: { type: 'string', description: 'Pull request title.' },
          body: { type: 'string', description: 'Pull request description.' },
          commitMessage: { type: 'string', description: 'Commit message.' },
          files: {
            type: 'array',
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
        required: ['repo', 'head', 'title', 'files'],
      }),
      execute: async (args) => {
        const input = args as {
          repo: string;
          base?: string;
          head: string;
          title: string;
          body?: string;
          commitMessage?: string;
          files: Array<{ path: string; content: string; encoding?: 'utf-8' | 'base64' }>;
        };

        try {
          const { owner, repo } = parseRepoRef(input.repo);
          const pr = await createPrWithBackup(env, request, {
            owner,
            repo,
            base: input.base,
            head: input.head,
            title: input.title,
            body: input.body,
            commitMessage: input.commitMessage,
            files: input.files,
          });

          return JSON.stringify(pr, null, 2);
        } catch (error) {
          return `PR error: ${error instanceof Error ? error.message : 'Failed to create PR.'}`;
        }
      },
    }),
  };
}
