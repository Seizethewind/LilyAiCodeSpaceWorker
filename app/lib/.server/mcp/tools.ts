import { jsonSchema, tool, type CoreTool } from 'ai';
import { callMCPTool, getMCPServerMetadata, type MCPToolDefinition } from './client';
import { formatMCPToolOutput, normalizeToolInputSchema } from './schema';

export interface MCPWorkspaceToolsContext {
  tools: Record<string, CoreTool>;
  systemAddendum: string;
  toolCount: number;
}

const VALID_TOOL_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

function buildMCPToolSystemAddendum(instructions: string | undefined, tools: MCPToolDefinition[]): string {
  if (tools.length === 0) {
    return '';
  }

  const names = tools.map((item) => item.name).join(', ');
  const trimmedInstructions = (instructions || '').trim().slice(0, 6000);

  return [
    '<mcp_workspace_tools>',
    `You have native access to ${tools.length} built-in MCP workspace tools: ${names}.`,
    'Call these tools directly when working with GitHub repositories, project memory, web research, process skills, or hidden tool discovery (find_tools + use_tool / use_write_tool).',
    ...(trimmedInstructions ? [`\nServer guidance:\n${trimmedInstructions}`] : []),
    '</mcp_workspace_tools>',
  ].join('\n');
}

export async function buildMCPWorkspaceTools(env?: Partial<Env>): Promise<MCPWorkspaceToolsContext> {
  const metadata = await getMCPServerMetadata(env);

  if (!metadata.configured || metadata.error || metadata.tools.length === 0) {
    return {
      tools: {},
      systemAddendum: '',
      toolCount: 0,
    };
  }

  const tools: Record<string, CoreTool> = {};

  for (const mcpTool of metadata.tools) {
    if (!VALID_TOOL_NAME_RE.test(mcpTool.name)) {
      continue;
    }

    tools[mcpTool.name] = tool({
      description: (mcpTool.description || mcpTool.name).slice(0, 1024),
      parameters: jsonSchema(normalizeToolInputSchema(mcpTool.inputSchema)),
      execute: async (args) => {
        const safeArgs =
          args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {};

        try {
          const result = await callMCPTool(env, mcpTool.name, safeArgs);

          return formatMCPToolOutput(result);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'MCP tool execution failed.';

          return `Tool error: ${message}`;
        }
      },
    });
  }

  const toolCount = Object.keys(tools).length;

  return {
    tools,
    systemAddendum: buildMCPToolSystemAddendum(metadata.instructions, metadata.tools),
    toolCount,
  };
}
