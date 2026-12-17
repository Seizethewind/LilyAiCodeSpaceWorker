export type WorkspaceAction =
  | 'files:list'
  | 'files:read'
  | 'files:write'
  | 'files:send'
  | 'files:delete'
  | 'shell:exec'
  | 'terminal:read'
  | 'chat:prompt'
  | 'chat:action'
  | 'previews:list';

export interface BridgeCommandResult<T = unknown> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

export interface BridgeStatus {
  connected: boolean;
  revokedEpoch: number;
  lastSeen: number | null;
  error?: string;
}

export interface BridgeRpcMessage {
  type: 'rpc' | 'ping';
  requestId?: string;
  action?: WorkspaceAction;
  payload?: unknown;
}

interface PendingRequest {
  resolve: (value: BridgeCommandResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface DevWorkspaceEntry {
  epoch: number;
  lastSeen: number | null;
  terminalBuffer: string;
  subscribers: Set<(msg: BridgeRpcMessage) => void>;
  pending: Map<string, PendingRequest>;
}

const MAX_TERMINAL_BUFFER = 65536;

const globalBridgeStore = globalThis as unknown as {
  __boltDevWorkspaces?: Map<string, DevWorkspaceEntry>;
};

function getDevWorkspaces(): Map<string, DevWorkspaceEntry> {
  if (!globalBridgeStore.__boltDevWorkspaces) {
    globalBridgeStore.__boltDevWorkspaces = new Map();
  }

  return globalBridgeStore.__boltDevWorkspaces;
}

function getOrCreateDevWorkspace(workspaceId: string): DevWorkspaceEntry {
  const map = getDevWorkspaces();
  let entry = map.get(workspaceId);

  if (!entry) {
    entry = {
      epoch: 0,
      lastSeen: null,
      terminalBuffer: '',
      subscribers: new Set(),
      pending: new Map(),
    };
    map.set(workspaceId, entry);
  }

  return entry;
}

export function isDurableObjectBridgeActive(
  env?: Partial<Env>,
): env is Partial<Env> & { WORKSPACE_BRIDGE: DurableObjectNamespace } {
  return Boolean(
    typeof WebSocketPair !== 'undefined' &&
    env?.WORKSPACE_BRIDGE &&
    typeof env.WORKSPACE_BRIDGE.idFromName === 'function',
  );
}

function getDurableObjectStub(env: Partial<Env> & { WORKSPACE_BRIDGE: DurableObjectNamespace }, workspaceId: string) {
  const id = env.WORKSPACE_BRIDGE.idFromName(workspaceId);

  return env.WORKSPACE_BRIDGE.get(id);
}

export async function getWorkspaceEpoch(env: Partial<Env>, workspaceId: string): Promise<number> {
  if (isDurableObjectBridgeActive(env)) {
    try {
      const stub = getDurableObjectStub(env, workspaceId);
      const res = await stub.fetch('https://bridge.internal/status');

      if (!res.ok) {
        return 0;
      }

      const data = (await res.json()) as BridgeStatus;

      return data.revokedEpoch ?? 0;
    } catch {
      return 0;
    }
  }

  return getOrCreateDevWorkspace(workspaceId).epoch;
}

export async function getWorkspaceStatus(env: Partial<Env>, workspaceId: string): Promise<BridgeStatus> {
  if (isDurableObjectBridgeActive(env)) {
    try {
      const stub = getDurableObjectStub(env, workspaceId);
      const res = await stub.fetch('https://bridge.internal/status');

      if (!res.ok) {
        return {
          connected: false,
          revokedEpoch: 0,
          lastSeen: null,
          error: `Workspace bridge returned HTTP ${res.status}`,
        };
      }

      return (await res.json()) as BridgeStatus;
    } catch (error) {
      return {
        connected: false,
        revokedEpoch: 0,
        lastSeen: null,
        error: error instanceof Error ? error.message : 'Workspace Durable Object unavailable.',
      };
    }
  }

  const entry = getOrCreateDevWorkspace(workspaceId);

  return {
    connected: entry.subscribers.size > 0,
    revokedEpoch: entry.epoch,
    lastSeen: entry.lastSeen,
  };
}

export async function revokeWorkspaceTokens(
  env: Partial<Env>,
  workspaceId: string,
  closeSession = false,
): Promise<{ revokedEpoch: number }> {
  if (isDurableObjectBridgeActive(env)) {
    try {
      const stub = getDurableObjectStub(env, workspaceId);
      const res = await stub.fetch('https://bridge.internal/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ closeSession }),
      });

      if (res.ok) {
        return (await res.json()) as { revokedEpoch: number };
      }
    } catch {
      // fall through
    }

    return { revokedEpoch: 0 };
  }

  const entry = getOrCreateDevWorkspace(workspaceId);
  entry.epoch += 1;

  if (closeSession) {
    for (const [reqId, pending] of entry.pending.entries()) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, status: 401, error: 'Workspace session revoked' });
      entry.pending.delete(reqId);
    }

    entry.subscribers.clear();
  }

  return { revokedEpoch: entry.epoch };
}

export async function dispatchWorkspaceCommand<T = unknown>(
  env: Partial<Env>,
  workspaceId: string,
  tokenEpoch: number,
  action: WorkspaceAction,
  payload: unknown,
  timeoutMs = 30000,
): Promise<BridgeCommandResult<T>> {
  if (isDurableObjectBridgeActive(env)) {
    try {
      const stub = getDurableObjectStub(env, workspaceId);
      const res = await stub.fetch('https://bridge.internal/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ epoch: tokenEpoch, action, payload, timeoutMs }),
      });

      const data = (await res.json()) as BridgeCommandResult<T>;

      return {
        ...data,
        status: res.status,
      };
    } catch (error) {
      return {
        ok: false,
        status: 503,
        error: error instanceof Error ? error.message : 'Workspace bridge Durable Object failed.',
      };
    }
  }

  const entry = getOrCreateDevWorkspace(workspaceId);

  if (tokenEpoch < entry.epoch) {
    return { ok: false, status: 401, error: 'Token has been revoked.' };
  }

  if (entry.subscribers.size === 0) {
    return {
      ok: false,
      status: 503,
      error: 'Workspace browser session is offline. Keep the Bolt workspace tab open to receive commands.',
    };
  }

  const requestId = crypto.randomUUID();

  return new Promise<BridgeCommandResult<T>>((resolve) => {
    const timer = setTimeout(() => {
      entry.pending.delete(requestId);
      resolve({ ok: false, status: 504, error: `Workspace command '${action}' timed out.` });
    }, timeoutMs);

    entry.pending.set(requestId, {
      resolve: resolve as (val: BridgeCommandResult) => void,
      timer,
    });

    const message: BridgeRpcMessage = {
      type: 'rpc',
      requestId,
      action,
      payload,
    };

    for (const send of entry.subscribers) {
      send(message);
      break;
    }
  });
}

export function subscribeDevBridge(workspaceId: string, send: (msg: BridgeRpcMessage) => void): () => void {
  const entry = getOrCreateDevWorkspace(workspaceId);
  entry.subscribers.add(send);
  entry.lastSeen = Date.now();

  return () => {
    entry.subscribers.delete(send);
  };
}

export function touchDevBridge(workspaceId: string) {
  const entry = getOrCreateDevWorkspace(workspaceId);
  entry.lastSeen = Date.now();
}

export function resolveDevBridgeRpc(
  workspaceId: string,
  requestId: string,
  result: { ok: boolean; data?: unknown; error?: string },
) {
  const entry = getOrCreateDevWorkspace(workspaceId);
  const pending = entry.pending.get(requestId);
  entry.lastSeen = Date.now();

  if (!pending) {
    return false;
  }

  clearTimeout(pending.timer);
  entry.pending.delete(requestId);
  pending.resolve({
    ok: result.ok,
    status: result.ok ? 200 : 400,
    data: result.data,
    error: result.error,
  });

  return true;
}

export function appendDevTerminalBuffer(workspaceId: string, chunk: string) {
  const entry = getOrCreateDevWorkspace(workspaceId);
  entry.terminalBuffer = (entry.terminalBuffer + chunk).slice(-MAX_TERMINAL_BUFFER);
}

export async function readBufferedTerminalOutput(env: Partial<Env>, workspaceId: string): Promise<string> {
  if (isDurableObjectBridgeActive(env)) {
    try {
      const stub = getDurableObjectStub(env, workspaceId);
      const res = await stub.fetch('https://bridge.internal/terminal');

      if (!res.ok) {
        return '';
      }

      const data = (await res.json()) as { output?: string };

      return data.output ?? '';
    } catch {
      return '';
    }
  }

  return getOrCreateDevWorkspace(workspaceId).terminalBuffer;
}
