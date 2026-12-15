import type { JSONSchema7 } from 'json-schema';

export interface MCPContentBlock {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  resource?: {
    uri?: string;
    text?: string;
  };
}

export interface MCPToolCallResult {
  content?: MCPContentBlock[];
  structuredContent?: unknown;
  isError?: boolean;
}

const MAX_TOOL_TEXT_LENGTH = 24000;

function sanitizeSchemaNode(node: unknown): unknown {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return node;
  }

  const record = node as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (key === '$schema' || key === 'annotations') {
      continue;
    }

    if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
      const props: Record<string, unknown> = {};

      for (const [propName, propValue] of Object.entries(value as Record<string, unknown>)) {
        props[propName] = sanitizeSchemaNode(propValue);
      }

      cleaned.properties = props;
      continue;
    }

    if (key === 'items') {
      cleaned.items = Array.isArray(value) ? value.map(sanitizeSchemaNode) : sanitizeSchemaNode(value);
      continue;
    }

    cleaned[key] = value;
  }

  return cleaned;
}

export function normalizeToolInputSchema(inputSchema?: Record<string, unknown>): JSONSchema7 {
  const sanitized = sanitizeSchemaNode(inputSchema) as Record<string, unknown> | undefined;
  const properties =
    sanitized && typeof sanitized.properties === 'object' && sanitized.properties !== null ? sanitized.properties : {};
  const required = Array.isArray(sanitized?.required)
    ? sanitized.required.filter((item): item is string => typeof item === 'string')
    : [];

  return {
    type: 'object',
    properties: properties as JSONSchema7['properties'],
    ...(required.length > 0 ? { required } : {}),
  };
}

export function formatMCPToolOutput(result: MCPToolCallResult): string {
  const parts: string[] = [];

  if (Array.isArray(result.content)) {
    for (const block of result.content) {
      if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      } else if (block.type === 'resource' && block.resource?.text) {
        parts.push(block.resource.text);
      } else if (block.type === 'image') {
        parts.push(`[Image content: ${block.mimeType || 'unknown'}]`);
      } else {
        parts.push(JSON.stringify(block));
      }
    }
  }

  if (parts.length === 0 && result.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent, null, 2));
  }

  const combined = parts.join('\n').trim() || 'Tool executed with empty response.';
  const prefixed = result.isError ? `Tool error: ${combined}` : combined;

  if (prefixed.length > MAX_TOOL_TEXT_LENGTH) {
    return `${prefixed.slice(0, MAX_TOOL_TEXT_LENGTH)}\n...[truncated]`;
  }

  return prefixed;
}
