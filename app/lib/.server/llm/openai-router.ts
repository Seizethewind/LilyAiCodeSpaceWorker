import {
  APICallError,
  type LanguageModelV1,
  type LanguageModelV1CallOptions,
  type LanguageModelV1StreamPart,
} from 'ai';
import type { LLMConfig } from './api-key';
import {
  buildToolSettings,
  convertPromptToOpenAIMessages,
  mapFinishReason,
  mapOpenAIToolCalls,
  resolveRouterUrl,
  type FinishReason,
  type OpenAIChatCompletionChunk,
} from './openai-router-helpers';

function buildRouterHeaders(apiKey: string, extraHeaders?: Record<string, string | undefined>) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      if (value !== undefined) {
        headers[key] = value;
      }
    }
  }

  return headers;
}

export function createOpenAIRouterModel(config: LLMConfig): LanguageModelV1 {
  const endpoint = resolveRouterUrl(config.apiUrl);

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
        ...buildToolSettings(options.mode),
      };

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: buildRouterHeaders(config.apiKey, options.headers),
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
      const toolCalls = mapOpenAIToolCalls(choice?.message?.tool_calls);

      return {
        text: choice?.message?.content ?? undefined,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        finishReason: mapFinishReason(choice?.finish_reason),
        usage: {
          promptTokens: data.usage?.prompt_tokens ?? 0,
          completionTokens: data.usage?.completion_tokens ?? 0,
        },
        rawCall: { rawPrompt: messages, rawSettings: body },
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
        ...buildToolSettings(options.mode),
      };

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: buildRouterHeaders(config.apiKey, options.headers),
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
        const toolCalls = mapOpenAIToolCalls(choice?.message?.tool_calls);
        const finishReason = mapFinishReason(choice?.finish_reason ?? (toolCalls.length > 0 ? 'tool_calls' : 'stop'));

        const stream = new ReadableStream<LanguageModelV1StreamPart>({
          start(controller) {
            if (text) {
              controller.enqueue({ type: 'text-delta', textDelta: text });
            }

            for (const toolCall of toolCalls) {
              controller.enqueue({ type: 'tool-call', ...toolCall });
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

        return { stream, rawCall: { rawPrompt: messages, rawSettings: body } };
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const pendingToolCalls = new Map<number, { id: string; name: string; args: string }>();
      let buffer = '';
      let finishReason: FinishReason = 'unknown';
      let promptTokens = 0;
      let completionTokens = 0;
      let flushed = false;

      const flushToolCalls = (controller: ReadableStreamDefaultController<LanguageModelV1StreamPart>) => {
        if (flushed) {
          return;
        }

        flushed = true;

        const ordered = Array.from(pendingToolCalls.entries()).sort((a, b) => a[0] - b[0]);

        for (const [, entry] of ordered) {
          if (entry.id && entry.name) {
            controller.enqueue({
              type: 'tool-call',
              toolCallType: 'function',
              toolCallId: entry.id,
              toolName: entry.name,
              args: entry.args || '{}',
            });
          }
        }
      };

      const stream = new ReadableStream<LanguageModelV1StreamPart>({
        async pull(controller) {
          while (true) {
            const { done, value } = await reader.read();

            if (done) {
              flushToolCalls(controller);
              controller.enqueue({
                type: 'finish',
                finishReason:
                  finishReason === 'unknown' ? (pendingToolCalls.size > 0 ? 'tool-calls' : 'stop') : finishReason,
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
                flushToolCalls(controller);
                controller.enqueue({
                  type: 'finish',
                  finishReason:
                    finishReason === 'unknown' ? (pendingToolCalls.size > 0 ? 'tool-calls' : 'stop') : finishReason,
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

                const deltaToolCalls = choice?.delta?.tool_calls ?? choice?.message?.tool_calls;

                if (Array.isArray(deltaToolCalls)) {
                  for (const tc of deltaToolCalls) {
                    const index = tc.index ?? 0;
                    const existing = pendingToolCalls.get(index) ?? { id: '', name: '', args: '' };

                    if (tc.id) {
                      existing.id = tc.id;
                    }

                    if (tc.function?.name) {
                      existing.name = tc.function.name;
                    }

                    const argsDelta = tc.function?.arguments ?? '';

                    if (argsDelta) {
                      existing.args += argsDelta;
                    }

                    pendingToolCalls.set(index, existing);

                    if (existing.id && existing.name && argsDelta) {
                      controller.enqueue({
                        type: 'tool-call-delta',
                        toolCallType: 'function',
                        toolCallId: existing.id,
                        toolName: existing.name,
                        argsTextDelta: argsDelta,
                      });
                    }
                  }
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

      return { stream, rawCall: { rawPrompt: messages, rawSettings: body } };
    },
  };
}
