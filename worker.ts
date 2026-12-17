import { DurableObject } from 'cloudflare:workers';
import { createRequestHandler, type ServerBuild } from '@remix-run/cloudflare';
import { verifySessionFromRequest, verifyWsTicket } from './app/lib/.server/workspace/auth';
import { createCorsPreflightResponse, withWorkspaceCors } from './app/lib/.server/workspace/cors';
import { handleDoSecretEnsure } from './app/lib/.server/workspace/secret-vault';

// @ts-ignore - generated during `npm run build`
import * as serverBuild from './build/server';

const handleRequest = createRequestHandler(serverBuild as unknown as ServerBuild);

interface PendingRpc {
  resolve: (value: { ok: boolean; data?: unknown; error?: string; status?: number }) => void;
  timer: ReturnType<typeof setTimeout>;
}

function isBearerCorsPath(pathname: string): boolean {
  if (pathname === '/api/workspace/bridge') {
    return false;
  }

  return (
    pathname.startsWith('/api/workspace/') ||
    pathname.startsWith('/.well-known/') ||
    pathname.startsWith('/oauth/') ||
    pathname === '/api/github/repos' ||
    pathname === '/api/github/import' ||
    pathname === '/api/github/pr'
  );
}

export class WorkspaceBridgeDO extends DurableObject<Env> {
  #state: DurableObjectState;
  #pending = new Map<string, PendingRpc>();
  #revokedEpoch: number | null = null;
  #lastSeen: number | null = null;
  #terminalBuffer = '';
  #secretsCache = new Map<string, string>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#state = ctx;
  }

  async #getEpoch(): Promise<number> {
    if (this.#revokedEpoch === null) {
      this.#revokedEpoch = (await this.#state.storage.get<number>('revokedEpoch')) ?? 0;
    }

    return this.#revokedEpoch;
  }

  #getActiveSocket(): WebSocket | null {
    const sockets = this.#state.getWebSockets();

    if (sockets.length === 0) {
      return null;
    }

    return sockets.find((ws) => ws.readyState === 1) ?? sockets[0] ?? null;
  }

  #failPendingIfDisconnected() {
    if (this.#getActiveSocket()) {
      return;
    }

    for (const [reqId, pending] of this.#pending.entries()) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, status: 503, error: 'Workspace browser disconnected.' });
      this.#pending.delete(reqId);
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.#lastSeen = Date.now();

    if (typeof message !== 'string') {
      return;
    }

    try {
      const msg = JSON.parse(message) as {
        type?: string;
        requestId?: string;
        ok?: boolean;
        data?: unknown;
        error?: string;
        chunk?: string;
      };

      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
        return;
      }

      if (msg.type === 'terminal_chunk' && typeof msg.chunk === 'string') {
        this.#terminalBuffer = (this.#terminalBuffer + msg.chunk).slice(-65536);
        return;
      }

      if (msg.type === 'rpc_result' && msg.requestId) {
        const pending = this.#pending.get(msg.requestId);

        if (pending) {
          clearTimeout(pending.timer);
          this.#pending.delete(msg.requestId);
          pending.resolve({
            ok: Boolean(msg.ok),
            data: msg.data,
            error: msg.error,
            status: msg.ok ? 200 : 400,
          });
        }
      }
    } catch {
      // ignore malformed messages
    }
  }

  async webSocketClose(): Promise<void> {
    try {
      this.#failPendingIfDisconnected();
    } catch {
      // ignore cleanup errors on socket close
    }
  }

  async webSocketError(): Promise<void> {
    try {
      this.#failPendingIfDisconnected();
    } catch {
      // ignore cleanup errors on socket error
    }
  }

  async fetch(request: Request): Promise<Response> {
    try {
      return await this.#handleFetch(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Durable Object error';

      return new Response(JSON.stringify({ ok: false, error: message }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  async #handleFetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      for (const existing of this.#state.getWebSockets()) {
        try {
          existing.close(1000, 'Replaced by new browser session');
        } catch {
          // ignore close errors on stale sockets
        }
      }

      this.#state.acceptWebSocket(server);
      this.#lastSeen = Date.now();

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === '/status' && request.method === 'GET') {
      const revokedEpoch = await this.#getEpoch();
      const activeSocket = this.#getActiveSocket();

      return new Response(
        JSON.stringify({
          connected: Boolean(activeSocket),
          revokedEpoch,
          lastSeen: this.#lastSeen,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.pathname === '/terminal' && request.method === 'GET') {
      return new Response(JSON.stringify({ output: this.#terminalBuffer }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === '/secret/ensure' && request.method === 'POST') {
      return handleDoSecretEnsure(this.#state.storage, this.#secretsCache, request);
    }

    if (url.pathname === '/oauth/consume' && request.method === 'POST') {
      const body = await request.json<{ jti?: string; exp?: number }>().catch(() => null);

      if (!body?.jti) {
        return new Response(JSON.stringify({ ok: false }), { status: 400 });
      }

      const key = `oauth_code:${body.jti}`;
      const existing = await this.#state.storage.get<number>(key);

      if (existing) {
        return new Response(JSON.stringify({ ok: false }), { status: 409 });
      }

      const exp = typeof body.exp === 'number' ? body.exp : Math.floor(Date.now() / 1000) + 120;
      await this.#state.storage.put(key, exp);

      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    if (url.pathname === '/revoke' && request.method === 'POST') {
      const body = await request.json<{ closeSession?: boolean }>().catch(() => ({ closeSession: false }));
      const nextEpoch = (await this.#getEpoch()) + 1;
      this.#revokedEpoch = nextEpoch;
      await this.#state.storage.put('revokedEpoch', nextEpoch);

      if (body.closeSession) {
        for (const ws of this.#state.getWebSockets()) {
          try {
            ws.close(4001, 'Workspace session revoked');
          } catch {
            // ignore
          }
        }

        this.#failPendingIfDisconnected();
      }

      return new Response(JSON.stringify({ revokedEpoch: nextEpoch }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url.pathname === '/command' && request.method === 'POST') {
      const body = await request.json<{
        epoch?: number;
        action?: string;
        payload?: unknown;
        timeoutMs?: number;
      }>();

      const revokedEpoch = await this.#getEpoch();

      if (typeof body.epoch === 'number' && body.epoch < revokedEpoch) {
        return new Response(JSON.stringify({ ok: false, error: 'Token has been revoked.' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const activeSocket = this.#getActiveSocket();

      if (!activeSocket) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: 'Workspace browser session is offline. Keep the Bolt workspace tab open to receive commands.',
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        );
      }

      const requestId = crypto.randomUUID();
      const timeoutMs = Math.min(Math.max(body.timeoutMs ?? 30000, 1000), 120000);

      const result = await new Promise<{ ok: boolean; data?: unknown; error?: string; status?: number }>((resolve) => {
        const timer = setTimeout(() => {
          this.#pending.delete(requestId);
          resolve({ ok: false, status: 504, error: `Workspace command '${body.action}' timed out.` });
        }, timeoutMs);

        this.#pending.set(requestId, { resolve, timer });
        activeSocket.send(
          JSON.stringify({
            type: 'rpc',
            requestId,
            action: body.action,
            payload: body.payload,
          }),
        );
      });

      return new Response(JSON.stringify({ ok: result.ok, data: result.data, error: result.error }), {
        status: result.status ?? (result.ok ? 200 : 400),
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('Not found', { status: 404 });
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);

      if (request.method === 'OPTIONS' && isBearerCorsPath(url.pathname)) {
        return createCorsPreflightResponse();
      }

      if (
        url.pathname === '/api/workspace/bridge' &&
        request.headers.get('Upgrade')?.toLowerCase() === 'websocket' &&
        env.WORKSPACE_BRIDGE
      ) {
        const session =
          (await verifySessionFromRequest(request, env)) || (await verifyWsTicket(url.searchParams.get('ticket'), env));

        if (!session) {
          return new Response('Unauthorized', { status: 401 });
        }

        try {
          const stub = env.WORKSPACE_BRIDGE.get(env.WORKSPACE_BRIDGE.idFromName(session.workspaceId));
          const statusRes = await stub.fetch('https://bridge.internal/status');

          if (statusRes.ok) {
            const statusData = (await statusRes.json()) as { revokedEpoch?: number };

            if (session.epoch < (statusData.revokedEpoch ?? 0)) {
              return new Response('Session revoked', { status: 401 });
            }
          }

          return await stub.fetch(request);
        } catch (error) {
          console.error('WebSocket DO upgrade failed:', error);

          return new Response('Workspace bridge temporarily unavailable', { status: 503 });
        }
      }

      const loadContext = {
        cloudflare: {
          env,
          ctx,
          cf: request.cf,
          caches,
        },
      };

      const response = await handleRequest(request, loadContext as unknown as Parameters<typeof handleRequest>[1]);

      if (isBearerCorsPath(url.pathname)) {
        return withWorkspaceCors(response);
      }

      return response;
    } catch (error) {
      console.error('Worker request error:', error);

      return new Response('An unexpected error occurred', { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
