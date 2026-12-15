import type { LanguageModelV1CallOptions, LanguageModelV1Prompt } from 'ai';

export type FinishReason = 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'other' | 'unknown';

export interface FunctionToolCall {
  toolCallType: 'function';
  toolCallId: string;
  toolName: string;
  args: string;
}

type RegularMode = Extract<LanguageModelV1CallOptions['mode'], { type: 'regular' }>;
type ToolChoice = RegularMode['toolChoice'];

export interface OpenAIToolCall {
  index?: number;
  id?: string;
  type?: 'function';
  function?: {
    name?: string;
    arguments?: string;
  };
}

export interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export interface OpenAIChatCompletionChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: OpenAIToolCall[];
    };
    message?: {
      content?: string | null;
      tool_calls?: OpenAIToolCall[];
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

export function resolveRouterUrl(apiUrl: string): string {
  const trimmed = apiUrl.replace(/\/+$/, '');

  return trimmed.endsWith('/v1') ? `${trimmed}/chat/completions` : trimmed;
}

export function mapFinishReason(reason?: string | null): FinishReason {
  switch (reason) {
    case 'stop': {
      return 'stop';
    }
    case 'length': {
      return 'length';
    }
    case 'content_filter': {
      return 'content-filter';
    }
    case 'tool_calls': {
      return 'tool-calls';
    }
    default: {
      return reason ? 'other' : 'unknown';
    }
  }
}

export function mapOpenAIToolCalls(toolCalls?: OpenAIToolCall[]): FunctionToolCall[] {
  if (!Array.isArray(toolCalls)) {
    return [];
  }

  return toolCalls
    .filter((tc) => Boolean(tc.id && tc.function?.name))
    .map((tc) => ({
      toolCallType: 'function' as const,
      toolCallId: tc.id as string,
      toolName: tc.function?.name as string,
      args: tc.function?.arguments || '{}',
    }));
}

export function mapToolChoice(toolChoice?: ToolChoice) {
  if (!toolChoice) {
    return undefined;
  }

  if (toolChoice.type === 'tool') {
    return { type: 'function' as const, function: { name: toolChoice.toolName } };
  }

  return toolChoice.type;
}

export function buildToolSettings(mode: LanguageModelV1CallOptions['mode']) {
  if (mode.type !== 'regular' || !mode.tools || mode.tools.length === 0) {
    return {};
  }

  const functionTools = mode.tools.filter(
    (item): item is Extract<NonNullable<RegularMode['tools']>[number], { type: 'function' }> =>
      item.type === 'function',
  );

  if (functionTools.length === 0) {
    return {};
  }

  return {
    tools: functionTools.map((item) => ({
      type: 'function' as const,
      function: {
        name: item.name,
        description: item.description,
        parameters: item.parameters,
      },
    })),
    ...(mode.toolChoice ? { tool_choice: mapToolChoice(mode.toolChoice) } : {}),
  };
}

export function convertPromptToOpenAIMessages(prompt: LanguageModelV1Prompt): OpenAIMessage[] {
  const messages: OpenAIMessage[] = [];

  for (const message of prompt) {
    if (message.role === 'system') {
      messages.push({ role: 'system', content: message.content });
      continue;
    }

    if (message.role === 'user') {
      const hasImages = message.content.some((part) => part.type === 'image');

      if (!hasImages) {
        const text = message.content
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('');
        messages.push({ role: 'user', content: text });
      } else {
        const parts = message.content
          .filter((part) => part.type === 'text' || part.type === 'image')
          .map((part) =>
            part.type === 'text'
              ? { type: 'text' as const, text: part.text }
              : {
                  type: 'image_url' as const,
                  image_url: { url: part.image instanceof URL ? part.image.toString() : '' },
                },
          );
        messages.push({ role: 'user', content: parts });
      }

      continue;
    }

    if (message.role === 'assistant') {
      const text = message.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('');
      const toolCalls = message.content.filter((part) => part.type === 'tool-call');

      messages.push({
        role: 'assistant',
        content: text || (toolCalls.length > 0 ? null : ''),
        ...(toolCalls.length > 0
          ? {
              tool_calls: toolCalls.map((tc) => ({
                id: tc.toolCallId,
                type: 'function' as const,
                function: {
                  name: tc.toolName,
                  arguments: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args ?? {}),
                },
              })),
            }
          : {}),
      });
      continue;
    }

    if (message.role === 'tool') {
      for (const part of message.content) {
        messages.push({
          role: 'tool',
          tool_call_id: part.toolCallId,
          content: typeof part.result === 'string' ? part.result : JSON.stringify(part.result ?? ''),
        });
      }
    }
  }

  return messages;
}
