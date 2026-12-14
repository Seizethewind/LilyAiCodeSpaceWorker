import { createAnthropic } from '@ai-sdk/anthropic';
import {
  APICallError,
  type LanguageModelV1,
  type LanguageModelV1CallOptions,
  type LanguageModelV1Prompt,
  type LanguageModelV1StreamPart,
} from 'ai';

type FinishReason = 'stop' | 'length' | 'content-filter' | 'tool-calls' | 'error' | 'other' | 'unknown';
import type { LLMConfig } from './api-key';

interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
}

interface OpenAIChatCompletionChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
    };
    message?: {
      content?: string | null;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

function resolveRouterUrl(apiUrl: string): string {
  const trimmed = apiUrl.replace(/\/+$/, '');

  if (trimmed.endsWith('/v1')) {
    return `${trimmed}/chat/completions`;
  }

  return trimmed;
}

function mapFinishReason(reason?: string | null): FinishReason {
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

function convertPromptToOpenAIMessages(prompt: LanguageModelV1Prompt): OpenAIMessage[] {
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
          .map((part) => {
            if (part.type === 'text') {
              return { type: 'text' as const, text: part.text };
            }

            const url = part.image instanceof URL ? part.image.toString() : '';

            return { type: 'image_url' as const, image_url: { url } };
          });
        messages.push({ role: 'user', content: parts });
      }

      continue;
    }

    if (message.role === 'assistant') {
      const text = message.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('');
      messages.push({ role: 'assistant', content: text });
    }
  }

  return messages;
}

function createOpenAIRouterModel(config: LLMConfig): LanguageModelV1 {
  const endpoint = resolveRouterUrl(config.apiUrl);

  const buildHeaders = (extraHeaders?: Record<string, string | undefined>) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (config.apiKey) {
      headers.Authorization = `Bearer ${config.apiKey}`;
    }

    if (extraHeaders) {
      for (const [key, value] of Object.entries(extraHeaders)) {
        if (value !== undefined) {
          headers[key] = value;
        }
      }
    }

    return headers;
  };

  return {
    specificationVersion: 'v1',
    provider: 'custom-router',
    modelId: config.model,
    defaultObjectGenerationMode: undefined,

    async doGenerate(options: LanguageModelV1CallOptions) {
      const messages = convertPromptToOpenAIMessages(options.prompt);
      const body = {
        model: config.model,
        messages,
        max_tokens: options.maxTokens,
        temperature: options.temperature,
        stream: false,
      };

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: buildHeaders(options.headers),
        body: JSON.stringify(body),
        signal: options.abortSignal,
      });

      const responseText = await response.text();

      if (!response.ok) {
        throw new APICallError({
          message: `Router request failed with status ${response.status}`,
          url: endpoint,
          requestBodyValues: body,
          statusCode: response.status,
          responseBody: responseText,
        });
      }

      const data = JSON.parse(responseText) as OpenAIChatCompletionChunk;
      const choice = data.choices?.[0];

      return {
        text: choice?.message?.content ?? '',
        finishReason: mapFinishReason(choice?.finish_reason),
        usage: {
          promptTokens: data.usage?.prompt_tokens ?? 0,
          completionTokens: data.usage?.completion_tokens ?? 0,
        },
        rawCall: {
          rawPrompt: messages,
          rawSettings: body,
        },
      };
    },

    async doStream(options: LanguageModelV1CallOptions) {
      const messages = convertPromptToOpenAIMessages(options.prompt);
      const body = {
        model: config.model,
        messages,
        max_tokens: options.maxTokens,
        temperature: options.temperature,
        stream: true,
      };

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: buildHeaders(options.headers),
        body: JSON.stringify(body),
        signal: options.abortSignal,
      });

      if (!response.ok || !response.body) {
        const errorText = await response.text().catch(() => '');

        throw new APICallError({
          message: `Router stream request failed with status ${response.status}`,
          url: endpoint,
          requestBodyValues: body,
          statusCode: response.status,
          responseBody: errorText,
        });
      }

      const contentType = response.headers.get('content-type') || '';

      if (contentType.includes('application/json')) {
        const data = (await response.json()) as OpenAIChatCompletionChunk;
        const choice = data.choices?.[0];
        const text = choice?.message?.content ?? '';
        const finishReason = mapFinishReason(choice?.finish_reason ?? 'stop');

        const stream = new ReadableStream<LanguageModelV1StreamPart>({
          start(controller) {
            if (text) {
              controller.enqueue({ type: 'text-delta', textDelta: text });
            }

            controller.enqueue({
              type: 'finish',
              finishReason,
              usage: {
                promptTokens: data.usage?.prompt_tokens ?? 0,
                completionTokens: data.usage?.completion_tokens ?? 0,
              },
            });
            controller.close();
          },
        });

        return {
          stream,
          rawCall: {
            rawPrompt: messages,
            rawSettings: body,
          },
        };
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finishReason: FinishReason = 'unknown';
      let promptTokens = 0;
      let completionTokens = 0;

      const stream = new ReadableStream<LanguageModelV1StreamPart>({
        async pull(controller) {
          while (true) {
            const { done, value } = await reader.read();

            if (done) {
              controller.enqueue({
                type: 'finish',
                finishReason: finishReason === 'unknown' ? 'stop' : finishReason,
                usage: { promptTokens, completionTokens },
              });
              controller.close();

              return;
            }

            buffer += decoder.decode(value, { stream: true });

            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';

            for (const rawLine of lines) {
              const line = rawLine.trim();

              if (!line || !line.startsWith('data:')) {
                continue;
              }

              const payload = line.slice(5).trim();

              if (payload === '[DONE]') {
                controller.enqueue({
                  type: 'finish',
                  finishReason: finishReason === 'unknown' ? 'stop' : finishReason,
                  usage: { promptTokens, completionTokens },
                });
                controller.close();
                await reader.cancel();

                return;
              }

              try {
                const parsed = JSON.parse(payload) as OpenAIChatCompletionChunk;
                const choice = parsed.choices?.[0];
                const textDelta = choice?.delta?.content ?? choice?.message?.content;

                if (textDelta) {
                  controller.enqueue({ type: 'text-delta', textDelta });
                }

                if (choice?.finish_reason) {
                  finishReason = mapFinishReason(choice.finish_reason);
                }

                if (parsed.usage) {
                  promptTokens = parsed.usage.prompt_tokens ?? promptTokens;
                  completionTokens = parsed.usage.completion_tokens ?? completionTokens;
                }
              } catch {
                // ignore partial/non-JSON keepalive lines
              }
            }
          }
        },
        async cancel() {
          await reader.cancel();
        },
      });

      return {
        stream,
        rawCall: {
          rawPrompt: messages,
          rawSettings: body,
        },
      };
    },
  };
}

export function getModel(config: LLMConfig): LanguageModelV1 {
  if (!config.apiUrl && !config.apiKey) {
    throw new Error('Missing LLM_API_URL or LLM_API_KEY configuration.');
  }

  if (config.format === 'anthropic') {
    const anthropic = createAnthropic({
      apiKey: config.apiKey,
      ...(config.apiUrl ? { baseURL: config.apiUrl.replace(/\/+$/, '') } : {}),
    });

    return anthropic(config.model) as unknown as LanguageModelV1;
  }

  if (!config.apiUrl) {
    throw new Error('Missing LLM_API_URL for router configuration.');
  }

  return createOpenAIRouterModel(config);
}

export function getAnthropicModel(apiKey: string) {
  const anthropic = createAnthropic({
    apiKey,
  });

  return anthropic('claude-3-5-sonnet-20240620');
}
