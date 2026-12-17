import {
  appendTerminalHistory,
  dispatchRemotePrompt,
  getTerminalHistory,
  setTerminalChunkForwarder,
  workspaceBridgeStore,
} from '~/lib/stores/workspaceBridge';
import { workbenchStore } from '~/lib/stores/workbench';
import { webcontainer } from '~/lib/webcontainer';
import { createScopedLogger } from '~/utils/logger';
import {
  readWorkspaceFile,
  resolveConfinedPath,
  sendWorkspaceFiles,
  writeWorkspaceFile,
  type FileWritePayload,
} from './file-transfer.client';

const logger = createScopedLogger('WorkspaceBridge');

interface RpcRequest {
  type: 'rpc' | 'ping' | 'pong';
  requestId?: string;
  action?: string;
  payload?: Record<string, unknown>;
}

let activeWs: WebSocket | null = null;
let activeEventSource: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let pongTimer: ReturnType<typeof setTimeout> | null = null;
let isRunning = false;
let reconnectAttempts = 0;

async function executeRpcAction(action: string, payload: Record<string, unknown> = {}): Promise<unknown> {
  switch (action) {
    case 'files:list': {
      const filesMap = workbenchStore.files.get();
      const prefix = typeof payload.prefix === 'string' ? payload.prefix.trim() : '';
      const entries = Object.entries(filesMap)
        .filter(([, dirent]) => Boolean(dirent))
        .map(([path, dirent]) => ({
          path,
          type: dirent?.type ?? 'file',
        }))
        .filter((entry) => !prefix || entry.path.startsWith(prefix))
        .sort((a, b) => a.path.localeCompare(b.path));

      const wc = await webcontainer;

      return {
        workdir: wc.workdir,
        files: entries,
      };
    }

    case 'files:read': {
      const targetPath = typeof payload.path === 'string' ? payload.path : '';
      const encoding = typeof payload.encoding === 'string' ? payload.encoding : undefined;

      return readWorkspaceFile(targetPath, encoding);
    }

    case 'files:write': {
      const targetPath = typeof payload.path === 'string' ? payload.path : '';
      const content = typeof payload.content === 'string' ? payload.content : '';
      const encoding = payload.encoding === 'base64' ? 'base64' : 'utf-8';
      const open = payload.open !== false;

      return writeWorkspaceFile({ path: targetPath, content, encoding, open }, open);
    }

    case 'files:send': {
      const files = Array.isArray(payload.files) ? (payload.files as FileWritePayload[]) : [];

      if (files.length === 0) {
        throw new Error('files array cannot be empty.');
      }

      const open = payload.open !== false;

      return sendWorkspaceFiles(files, open);
    }

    case 'files:delete': {
      const targetPath = typeof payload.path === 'string' ? payload.path : '';
      const wc = await webcontainer;
      const { relativePath, fullPath } = resolveConfinedPath(wc.workdir, targetPath);

      if (relativePath === '.') {
        throw new Error('Cannot delete workspace root directory.');
      }

      await wc.fs.rm(relativePath, { recursive: true, force: true });
      workbenchStore.files.setKey(fullPath, undefined);

      return {
        ok: true,
        path: fullPath,
      };
    }

    case 'shell:exec': {
      const command = typeof payload.command === 'string' ? payload.command : '';

      if (!command.trim()) {
        throw new Error('Command cannot be empty.');
      }

      const wc = await webcontainer;
      const process = await wc.spawn('jsh', ['-c', command], {
        env: { npm_config_yes: true },
      });

      let output = '';

      process.output.pipeTo(
        new WritableStream({
          write(chunk) {
            output += chunk;
            appendTerminalHistory(chunk);
          },
        }),
      );

      const exitCode = await process.exit;

      return {
        exitCode,
        output,
      };
    }

    case 'terminal:read': {
      return {
        output: getTerminalHistory(),
      };
    }

    case 'chat:prompt': {
      const prompt = typeof payload.prompt === 'string' ? payload.prompt : '';

      if (!prompt.trim()) {
        throw new Error('Prompt cannot be empty.');
      }

      const dispatched = dispatchRemotePrompt(prompt);

      if (!dispatched) {
        throw new Error('Chat UI is not ready to receive remote prompts.');
      }

      return {
        accepted: true,
        prompt,
      };
    }

    case 'chat:action': {
      const title = typeof payload.title === 'string' ? payload.title : 'External AI Action';
      const artifactId =
        typeof payload.artifactId === 'string' && payload.artifactId.trim()
          ? payload.artifactId.trim()
          : `external-${Date.now()}`;
      const action = payload.action as { type?: 'file' | 'shell'; filePath?: string; content?: string } | undefined;

      if (!action || (action.type !== 'file' && action.type !== 'shell') || typeof action.content !== 'string') {
        throw new Error('Invalid workbench action payload.');
      }

      const messageId = artifactId;
      const actionId = `act-${Date.now()}`;

      if (!workbenchStore.artifacts.get()[messageId]) {
        workbenchStore.addArtifact({
          id: messageId,
          title,
          messageId,
        });
      }

      const boltAction =
        action.type === 'file'
          ? { type: 'file' as const, filePath: action.filePath || 'index.ts', content: action.content }
          : { type: 'shell' as const, content: action.content };

      workbenchStore.addAction({
        artifactId: messageId,
        messageId,
        actionId,
        action: boltAction,
      });

      workbenchStore.showWorkbench.set(true);

      await workbenchStore.runAction({
        artifactId: messageId,
        messageId,
        actionId,
        action: boltAction,
      });

      return {
        ok: true,
        artifactId: messageId,
        actionId,
      };
    }

    case 'previews:list': {
      return {
        previews: workbenchStore.previews.get(),
      };
    }

    default: {
      throw new Error(`Unsupported workspace action: ${action}`);
    }
  }
}

async function sendBridgeMessage(payload: Record<string, unknown>) {
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    activeWs.send(JSON.stringify(payload));
    return;
  }

  const ticket = workspaceBridgeStore.get().wsTicket;
  const endpoint = ticket ? `/api/workspace/bridge?ticket=${encodeURIComponent(ticket)}` : '/api/workspace/bridge';

  await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      ...(ticket ? { 'x-ws-ticket': ticket } : {}),
    },
    body: JSON.stringify(payload),
  }).catch(() => undefined);
}

async function handleIncomingRpc(msg: RpcRequest) {
  if (msg.type !== 'rpc' || !msg.requestId || !msg.action) {
    return;
  }

  try {
    const data = await executeRpcAction(msg.action, msg.payload || {});
    await sendBridgeMessage({
      type: 'rpc_result',
      requestId: msg.requestId,
      ok: true,
      data,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Workspace command failed';
    await sendBridgeMessage({
      type: 'rpc_result',
      requestId: msg.requestId,
      ok: false,
      error: message,
    });
  }
}

function scheduleReconnect() {
  if (!isRunning || reconnectTimer) {
    return;
  }

  const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), 10000);
  reconnectAttempts += 1;

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;

    if (isRunning) {
      connectTransport();
    }
  }, delay);
}

function cleanupTransport() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }

  if (pongTimer) {
    clearTimeout(pongTimer);
    pongTimer = null;
  }

  if (activeWs) {
    try {
      activeWs.close();
    } catch {
      // ignore
    }

    activeWs = null;
  }

  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }

  setTerminalChunkForwarder(null);
}

function connectSse() {
  cleanupTransport();

  const ticket = workspaceBridgeStore.get().wsTicket;
  const sseUrl = ticket ? `/api/workspace/bridge?ticket=${encodeURIComponent(ticket)}` : '/api/workspace/bridge';
  const source = new EventSource(sseUrl, { withCredentials: true });
  activeEventSource = source;

  source.addEventListener('ready', () => {
    reconnectAttempts = 0;
    workspaceBridgeStore.setKey('connected', true);
    workspaceBridgeStore.setKey('bridgeMode', 'sse');
    workspaceBridgeStore.setKey('lastError', null);

    setTerminalChunkForwarder((chunk) => {
      sendBridgeMessage({ type: 'terminal_chunk', chunk });
    });
  });

  source.addEventListener('rpc', (event) => {
    try {
      const msg = JSON.parse((event as MessageEvent).data) as RpcRequest;
      handleIncomingRpc(msg);
    } catch (error) {
      logger.error('Failed to parse SSE RPC message', error);
    }
  });

  source.onerror = () => {
    workspaceBridgeStore.setKey('connected', false);
    workspaceBridgeStore.setKey('bridgeMode', 'disconnected');
    cleanupTransport();
    scheduleReconnect();
  };
}

function connectWebSocket() {
  cleanupTransport();

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ticket = workspaceBridgeStore.get().wsTicket;
  const ticketQuery = ticket ? `?ticket=${encodeURIComponent(ticket)}` : '';
  const wsUrl = `${protocol}//${window.location.host}/api/workspace/bridge${ticketQuery}`;
  const ws = new WebSocket(wsUrl);
  activeWs = ws;

  let opened = false;

  ws.addEventListener('open', () => {
    opened = true;
    reconnectAttempts = 0;
    workspaceBridgeStore.setKey('connected', true);
    workspaceBridgeStore.setKey('bridgeMode', 'websocket');
    workspaceBridgeStore.setKey('lastError', null);

    setTerminalChunkForwarder((chunk) => {
      sendBridgeMessage({ type: 'terminal_chunk', chunk });
    });

    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 25000);
  });

  ws.addEventListener('message', (event) => {
    if (typeof event.data !== 'string') {
      return;
    }

    try {
      const msg = JSON.parse(event.data) as RpcRequest;

      if (msg.type === 'pong') {
        if (pongTimer) {
          clearTimeout(pongTimer);
          pongTimer = null;
        }

        return;
      }

      handleIncomingRpc(msg);
    } catch {
      // ignore non-JSON pong/keepalive
    }
  });

  ws.addEventListener('close', (event) => {
    if (activeWs !== ws) {
      return;
    }

    workspaceBridgeStore.setKey('connected', false);
    workspaceBridgeStore.setKey('bridgeMode', 'disconnected');

    if (!opened && event.code !== 1000) {
      workspaceBridgeStore.setKey('lastError', `WebSocket closed (${event.code || 'network'}) — retrying connection.`);
    }

    cleanupTransport();
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    if (!opened) {
      workspaceBridgeStore.setKey('lastError', 'WebSocket handshake failed — retrying connection.');
    }
  });
}

function connectTransport() {
  if (!isRunning) {
    return;
  }

  if (!workspaceBridgeStore.get().supportsWebSocket) {
    connectSse();
    return;
  }

  connectWebSocket();
}

export function startWorkspaceBridge(forceRestart = false) {
  if (isRunning && !forceRestart) {
    return;
  }

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  isRunning = true;
  reconnectAttempts = 0;
  connectTransport();
}

export function isWorkspaceBridgeConnected(): boolean {
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    return true;
  }

  return Boolean(activeEventSource && activeEventSource.readyState === EventSource.OPEN);
}

export function probeWorkspaceBridge() {
  if (!isRunning) {
    return;
  }

  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    if (!pongTimer) {
      pongTimer = setTimeout(() => {
        pongTimer = null;
        startWorkspaceBridge(true);
      }, 3000);
    }

    try {
      activeWs.send(JSON.stringify({ type: 'ping' }));
    } catch {
      startWorkspaceBridge(true);
    }

    return;
  }

  if (!activeWs && !activeEventSource) {
    startWorkspaceBridge(true);
  }
}

export function stopWorkspaceBridge() {
  isRunning = false;

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  cleanupTransport();
  workspaceBridgeStore.setKey('connected', false);
  workspaceBridgeStore.setKey('bridgeMode', 'disconnected');
}
