import { streamText as _streamText, convertToCoreMessages, type CoreTool, type ToolInvocation } from 'ai';
import { buildGithubAISDKTools } from '~/lib/.server/github/ai-tools';
import { getLLMConfig } from '~/lib/.server/llm/api-key';
import { getModel } from '~/lib/.server/llm/model';
import { buildMCPWorkspaceTools } from '~/lib/.server/mcp/tools';
import { MAX_TOKENS } from './constants';
import { getSystemPrompt } from './prompts';

interface Message {
  role: 'user' | 'assistant';
  content: string;
  toolInvocations?: ToolInvocation[];
}

export type Messages = Message[];

export type StreamingOptions = Omit<Parameters<typeof _streamText>[0], 'model'> & {
  useMcpTools?: boolean;
  request?: Request;
};

function sanitizeMessages(messages: Messages): Messages {
  return messages.map((message) => {
    if (message.role !== 'assistant' || !Array.isArray(message.toolInvocations)) {
      return message;
    }

    const completed = message.toolInvocations.filter((inv) => inv && 'result' in inv);

    if (completed.length === 0) {
      const { toolInvocations: _unused, ...rest } = message;

      return rest;
    }

    return {
      ...message,
      toolInvocations: completed,
    };
  });
}

export async function streamText(messages: Messages, env: Env, options?: StreamingOptions) {
  const config = getLLMConfig(env);
  const { useMcpTools = false, request, ...restOptions } = options ?? {};

  let system = getSystemPrompt();
  let mcpTools: Record<string, CoreTool> | undefined;

  if (useMcpTools) {
    const githubTools = buildGithubAISDKTools(env, request);
    mcpTools = { ...githubTools };
    system = `${system}\n\n<github_workspace_tools>\nYou have built-in GitHub PAT tools (github_list_repos, github_import_repo, github_create_pr) that use the user's configured PAT or GITHUB_TOKEN first and automatically fall back to the MCP server if no PAT is configured.\n</github_workspace_tools>`;

    try {
      const mcp = await buildMCPWorkspaceTools(env);

      if (mcp.toolCount > 0) {
        mcpTools = { ...mcp.tools, ...githubTools };
        system = `${system}\n\n${mcp.systemAddendum}`;
      }
    } catch (error) {
      console.error('Failed to load MCP tools:', error);
    }
  }

  const tools = restOptions.tools ?? mcpTools;

  return _streamText({
    model: getModel(config),
    system,
    maxTokens: MAX_TOKENS,
    ...(tools ? { tools, maxSteps: restOptions.maxSteps ?? 8 } : {}),
    ...(config.format === 'anthropic'
      ? {
          headers: {
            'anthropic-beta': 'max-tokens-3-5-sonnet-2024-07-15',
          },
        }
      : {}),
    messages: convertToCoreMessages(sanitizeMessages(messages), tools ? { tools } : undefined),
    ...restOptions,
  });
}
