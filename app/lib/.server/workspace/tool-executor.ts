import { executeGithubWorkspaceTool } from '~/lib/.server/github/workspace-tools';
import { callMCPTool, getMCPServerMetadata } from '~/lib/.server/mcp/client';
import { formatMCPToolOutput } from '~/lib/.server/mcp/schema';
import type { ApiTokenPayload } from './auth';
import { dispatchWorkspaceCommand, getWorkspaceStatus, readBufferedTerminalOutput } from './bridge';
import { findWorkspaceTool } from './tools-catalog';

export interface WorkspaceToolExecutionResult {
  ok: boolean;
  status: number;
  data?: unknown;
  error?: string;
}

export async function executeWorkspaceTool(
  env: Partial<Env>,
  token: ApiTokenPayload,
  name: string,
  args: Record<string, unknown> = {},
  request?: Request,
): Promise<WorkspaceToolExecutionResult> {
  const spec = findWorkspaceTool(name);

  if (spec) {
    if (!token.scopes.includes(spec.scope)) {
      return {
        ok: false,
        status: 403,
        error: `Missing required scope '${spec.scope}' for tool '${name}'.`,
      };
    }

    if (name === 'workspace_status') {
      const status = await getWorkspaceStatus(env, token.workspaceId);

      return {
        ok: true,
        status: 200,
        data: {
          workspaceId: token.workspaceId,
          scopes: token.scopes,
          connected: status.connected,
          lastSeen: status.lastSeen,
        },
      };
    }

    if (name === 'workspace_read_terminal') {
      const live = await dispatchWorkspaceCommand<{ output: string }>(
        env,
        token.workspaceId,
        token.epoch,
        'terminal:read',
        {},
        10000,
      );

      if (live.ok) {
        return live;
      }

      const buffered = await readBufferedTerminalOutput(env, token.workspaceId);

      return { ok: true, status: 200, data: { output: buffered, offline: true } };
    }

    if (name === 'workspace_run_shell') {
      const command = typeof args.command === 'string' ? args.command : '';

      if (!command.trim()) {
        return { ok: false, status: 400, error: 'command must be a non-empty string.' };
      }

      const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 60000, 1000), 120000);

      return dispatchWorkspaceCommand(env, token.workspaceId, token.epoch, 'shell:exec', { command }, timeoutMs);
    }

    if (name === 'workspace_send_files') {
      if (!Array.isArray(args.files) || args.files.length === 0) {
        return { ok: false, status: 400, error: 'files must be a non-empty array of { path, content } objects.' };
      }

      if (args.files.length > 100) {
        return { ok: false, status: 400, error: 'Maximum 100 files per batch.' };
      }
    }

    if (spec.name.startsWith('github_')) {
      return executeGithubWorkspaceTool(env, token, spec, args, request);
    }

    if (!spec.action) {
      return { ok: false, status: 400, error: `Tool '${name}' has no executable action.` };
    }

    return dispatchWorkspaceCommand(env, token.workspaceId, token.epoch, spec.action, args);
  }

  if (!token.scopes.includes('chat:trigger')) {
    return {
      ok: false,
      status: 403,
      error: "Missing required scope 'chat:trigger' for external MCP tool execution.",
    };
  }

  const metadata = await getMCPServerMetadata(env);
  const mcpTool = metadata.tools.find((item) => item.name === name);

  if (!metadata.configured || !mcpTool) {
    return { ok: false, status: 404, error: `Unknown tool '${name}'.` };
  }

  try {
    const result = await callMCPTool(env, name, args);

    return {
      ok: !result.isError,
      status: result.isError ? 400 : 200,
      data: {
        isError: Boolean(result.isError),
        text: formatMCPToolOutput(result),
        result,
      },
      ...(result.isError ? { error: formatMCPToolOutput(result) } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'MCP tool execution failed.';

    return { ok: false, status: 502, error: message };
  }
}
