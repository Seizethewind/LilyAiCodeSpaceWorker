import { GITHUB_WORKSPACE_TOOLS } from '~/lib/.server/github/workspace-tools';
import type { WorkspaceScope } from './auth';
import type { WorkspaceAction } from './bridge';

export interface WorkspaceToolSpec {
  name: string;
  description: string;
  scope: WorkspaceScope;
  method: 'GET' | 'POST' | 'DELETE';
  endpoint: string;
  action?: WorkspaceAction;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const WORKSPACE_TOOL_CATALOG: WorkspaceToolSpec[] = [
  {
    name: 'workspace_status',
    description: 'Check whether the workspace browser session is connected and inspect granted scopes.',
    scope: 'files:read',
    method: 'GET',
    endpoint: '/api/workspace/status',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'workspace_list_files',
    description: 'List files and directories inside the active workspace WebContainer.',
    scope: 'files:read',
    method: 'GET',
    endpoint: '/api/workspace/files',
    action: 'files:list',
    inputSchema: {
      type: 'object',
      properties: {
        prefix: { type: 'string', description: 'Optional path prefix filter.' },
      },
      required: [],
    },
  },
  {
    name: 'workspace_read_file',
    description: 'Read a text or binary (base64) file from the workspace.',
    scope: 'files:read',
    method: 'GET',
    endpoint: '/api/workspace/files?path=...',
    action: 'files:read',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or workspace file path.' },
        encoding: { type: 'string', enum: ['utf-8', 'base64'], description: 'Optional encoding override.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'workspace_write_file',
    description: 'Create or update a single text or base64 binary file in the workspace.',
    scope: 'files:write',
    method: 'POST',
    endpoint: '/api/workspace/files',
    action: 'files:write',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Destination path relative to workspace root.' },
        content: { type: 'string', description: 'File text or base64-encoded bytes.' },
        encoding: { type: 'string', enum: ['utf-8', 'base64'], description: 'Default utf-8.' },
        open: { type: 'boolean', description: 'Open workbench and select file. Default true.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'workspace_send_files',
    description: 'Send one or multiple text or base64 binary files into the workspace in one batch.',
    scope: 'files:write',
    method: 'POST',
    endpoint: '/api/workspace/files',
    action: 'files:send',
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          description: 'List of files to write into the workspace (also accepts multipart/form-data on REST).',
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
        open: { type: 'boolean', description: 'Open workbench and select the first file. Default true.' },
      },
      required: ['files'],
    },
  },
  {
    name: 'workspace_delete_file',
    description: 'Delete a file or folder from the workspace.',
    scope: 'files:write',
    method: 'DELETE',
    endpoint: '/api/workspace/files',
    action: 'files:delete',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative or workspace path to remove.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'workspace_run_shell',
    description: 'Run a shell command inside the workspace WebContainer and return exitCode + output.',
    scope: 'shell:exec',
    method: 'POST',
    endpoint: '/api/workspace/shell',
    action: 'shell:exec',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to run.' },
        timeoutMs: { type: 'integer', description: 'Timeout in ms (1000-120000).' },
      },
      required: ['command'],
    },
  },
  {
    name: 'workspace_read_terminal',
    description: 'Read live or buffered terminal output from the workspace.',
    scope: 'shell:exec',
    method: 'GET',
    endpoint: '/api/workspace/terminal',
    action: 'terminal:read',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'workspace_list_previews',
    description: 'List active dev server preview URLs and ports in the workspace.',
    scope: 'preview:read',
    method: 'GET',
    endpoint: '/api/workspace/previews',
    action: 'previews:list',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'workspace_send_prompt',
    description: 'Send a user prompt directly into the active workspace AI chat.',
    scope: 'chat:trigger',
    method: 'POST',
    endpoint: '/api/workspace/chat',
    action: 'chat:prompt',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Prompt text to dispatch.' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'workspace_send_action',
    description: 'Push and execute a structured file or shell action card in the workspace.',
    scope: 'chat:trigger',
    method: 'POST',
    endpoint: '/api/workspace/chat',
    action: 'chat:action',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        artifactId: { type: 'string' },
        action: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['file', 'shell'] },
            filePath: { type: 'string' },
            content: { type: 'string' },
          },
          required: ['type', 'content'],
        },
      },
      required: ['action'],
    },
  },
  ...GITHUB_WORKSPACE_TOOLS,
];

export function findWorkspaceTool(name: string): WorkspaceToolSpec | undefined {
  return WORKSPACE_TOOL_CATALOG.find((tool) => tool.name === name);
}
