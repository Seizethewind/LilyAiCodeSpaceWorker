import { type ActionFunctionArgs, type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { validateMutationOrigin, verifySessionFromRequest, verifyWsTicket } from '~/lib/.server/workspace/auth';
import {
  appendDevTerminalBuffer,
  getWorkspaceEpoch,
  resolveDevBridgeRpc,
  subscribeDevBridge,
  touchDevBridge,
} from '~/lib/.server/workspace/bridge';

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const url = new URL(request.url);
  const session =
    (await verifySessionFromRequest(request, env)) || (await verifyWsTicket(url.searchParams.get('ticket'), env));

  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const currentEpoch = await getWorkspaceEpoch(env, session.workspaceId);

  if (session.epoch < currentEpoch) {
    return new Response(JSON.stringify({ error: 'Session revoked' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(`event: ready\ndata: ${JSON.stringify({ workspaceId: session.workspaceId })}\n\n`),
      );

      unsubscribe = subscribeDevBridge(session.workspaceId, (message) => {
        try {
          controller.enqueue(encoder.encode(`event: rpc\ndata: ${JSON.stringify(message)}\n\n`));
        } catch {
          // stream already closed
        }
      });

      keepAliveTimer = setInterval(() => {
        try {
          touchDevBridge(session.workspaceId);
          controller.enqueue(encoder.encode(': keepalive\n\n'));
        } catch {
          if (keepAliveTimer) {
            clearInterval(keepAliveTimer);
          }
        }
      }, 20000);
    },
    cancel() {
      if (keepAliveTimer) {
        clearInterval(keepAliveTimer);
      }

      if (unsubscribe) {
        unsubscribe();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}

export async function action({ context, request }: ActionFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);

  if (!validateMutationOrigin(request, env)) {
    return new Response(JSON.stringify({ error: 'Invalid origin' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const url = new URL(request.url);
  const session =
    (await verifySessionFromRequest(request, env)) ||
    (await verifyWsTicket(url.searchParams.get('ticket') || request.headers.get('x-ws-ticket'), env));

  if (!session) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const body = await request
    .json<{
      type?: string;
      requestId?: string;
      ok?: boolean;
      data?: unknown;
      error?: string;
      chunk?: string;
    }>()
    .catch(() => null);

  if (!body) {
    return new Response(JSON.stringify({ error: 'Invalid payload' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (body.type === 'ping') {
    touchDevBridge(session.workspaceId);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (body.type === 'terminal_chunk' && typeof body.chunk === 'string') {
    appendDevTerminalBuffer(session.workspaceId, body.chunk);
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (body.type === 'rpc_result' && body.requestId) {
    resolveDevBridgeRpc(session.workspaceId, body.requestId, {
      ok: Boolean(body.ok),
      data: body.data,
      error: body.error,
    });

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify({ error: 'Unsupported bridge message type' }), {
    status: 400,
    headers: { 'Content-Type': 'application/json' },
  });
}
