import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { dispatchWorkspaceCommand } from '~/lib/.server/workspace/bridge';
import { requireWorkspaceApiAuth } from '~/lib/.server/workspace/guard';

interface IncomingFileEntry {
  path: string;
  content: string;
  encoding?: 'utf-8' | 'base64';
}

const MAX_FILES_PER_BATCH = 100;
const MAX_TOTAL_BYTES = 15 * 1024 * 1024;

function encodeArrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';

  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }

  return btoa(binary);
}

function parseJsonFilesPayload(body: unknown): {
  mode: 'single' | 'batch';
  files: IncomingFileEntry[];
  open?: boolean;
} | null {
  if (!body || typeof body !== 'object') {
    return null;
  }

  const record = body as Record<string, unknown>;
  const open = typeof record.open === 'boolean' ? record.open : undefined;

  if (Array.isArray(record.files)) {
    const files: IncomingFileEntry[] = [];

    for (const item of record.files) {
      if (!item || typeof item !== 'object') {
        return null;
      }

      const entry = item as Record<string, unknown>;

      if (typeof entry.path !== 'string' || typeof entry.content !== 'string') {
        return null;
      }

      files.push({
        path: entry.path,
        content: entry.content,
        encoding: entry.encoding === 'base64' ? 'base64' : 'utf-8',
      });
    }

    return files.length > 0 ? { mode: 'batch', files, open } : null;
  }

  if (typeof record.path === 'string' && typeof record.content === 'string') {
    return {
      mode: 'single',
      open,
      files: [
        {
          path: record.path,
          content: record.content,
          encoding: record.encoding === 'base64' ? 'base64' : 'utf-8',
        },
      ],
    };
  }

  return null;
}

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env, 'files:read');

  if (!auth.ok) {
    return auth.response;
  }

  const url = new URL(request.url);
  const path = url.searchParams.get('path');
  const encoding = url.searchParams.get('encoding') || undefined;

  const result = path
    ? await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'files:read', { path, encoding })
    : await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'files:list', {
        prefix: url.searchParams.get('prefix') || undefined,
      });

  return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
    status: result.status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const auth = await requireWorkspaceApiAuth(request, env, 'files:write');

  if (!auth.ok) {
    return auth.response;
  }

  if (request.method === 'DELETE') {
    const url = new URL(request.url);
    const body = await request.json<{ path?: string }>().catch(() => ({ path: undefined }));
    const path = url.searchParams.get('path') || body.path;

    if (!path || typeof path !== 'string') {
      return new Response(JSON.stringify({ error: 'Missing required file path.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const result = await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'files:delete', {
      path,
    });

    return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (request.method === 'POST' || request.method === 'PUT') {
    const contentType = request.headers.get('content-type') || '';

    if (contentType.includes('multipart/form-data')) {
      const formData = await request.formData().catch(() => null);

      if (!formData) {
        return new Response(JSON.stringify({ error: 'Invalid multipart/form-data payload.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const targetDir = String(formData.get('targetDir') || formData.get('basePath') || '').replace(/^\/+|\/+$/g, '');
      const uploaded: File[] = [];

      for (const value of formData.values()) {
        if (value instanceof File) {
          uploaded.push(value);
        }
      }

      if (uploaded.length === 0) {
        return new Response(JSON.stringify({ error: 'No files found in multipart/form-data request.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (uploaded.length > MAX_FILES_PER_BATCH) {
        return new Response(JSON.stringify({ error: `Maximum ${MAX_FILES_PER_BATCH} files per upload.` }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      let totalBytes = 0;
      const files: IncomingFileEntry[] = [];

      for (const file of uploaded) {
        totalBytes += file.size;

        if (totalBytes > MAX_TOTAL_BYTES) {
          return new Response(JSON.stringify({ error: 'Upload exceeds 15 MB batch limit.' }), {
            status: 413,
            headers: { 'Content-Type': 'application/json' },
          });
        }

        const buf = await file.arrayBuffer();
        const fileName = file.name.replace(/^\/+/, '') || `upload-${files.length + 1}`;
        const destPath = targetDir ? `${targetDir}/${fileName}` : fileName;

        files.push({
          path: destPath,
          content: encodeArrayBufferToBase64(buf),
          encoding: 'base64',
        });
      }

      const result = await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'files:send', {
        files,
        open: true,
      });

      return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
        status: result.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = parseJsonFilesPayload(rawBody);

    if (!parsed) {
      return new Response(
        JSON.stringify({ error: 'Provide { path, content } or { files: [{ path, content, encoding }] }.' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (parsed.files.length > MAX_FILES_PER_BATCH) {
      return new Response(JSON.stringify({ error: `Maximum ${MAX_FILES_PER_BATCH} files per batch.` }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const result =
      parsed.mode === 'batch'
        ? await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'files:send', {
            files: parsed.files,
            open: parsed.open,
          })
        : await dispatchWorkspaceCommand(env, auth.token.workspaceId, auth.token.epoch, 'files:write', {
            ...parsed.files[0],
            open: parsed.open,
          });

    return new Response(JSON.stringify(result.ok ? result.data : { error: result.error }), {
      status: result.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ error: 'Method not allowed' }), {
    status: 405,
    headers: { 'Content-Type': 'application/json' },
  });
}
