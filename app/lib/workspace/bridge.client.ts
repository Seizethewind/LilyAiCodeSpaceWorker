import * as nodePath from 'node:path';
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

const logger = createScopedLogger('WorkspaceBridge');

interface RpcRequest {
  type: 'rpc' | 'ping';
  requestId?: string;
  action?: string;
  payload?: Record<string, unknown>;
}

let activeWs: WebSocket | null = null;
let activeEventSource: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let isRunning = false;
let reconnectAttempts = 0;

function resolveConfinedPath(workdir: string, inputPath: string): { relativePath: string; fullPath: string } {
  const cleaned = inputPath.replace(/\0/g, '').trim();

  if (!cleaned) {
    throw new Error('File path cannot be empty.');
  }

  const normalizedWorkdir = nodePath.posix.resolve(workdir);
  const candidate = cleaned.startsWith('/')
    ? nodePath.posix.resolve(cleaned)
    : nodePath.posix.resolve(normalizedWorkdir, cleaned);

  if (candidate !== normalizedWorkdir && !candidate.startsWith(`${normalizedWorkdir}/`)) {
    throw new Error('Path traversal outside workspace directory is not allowed.');
  }

  const relativePath = nodePath.posix.relative(normalizedWorkdir, candidate);

  return {
    relativePath: relativePath || '.',
    fullPath: candidate,
  };
}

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
      const wc = await webcontainer;
      const { relativePath, fullPath } = resolveConfinedPath(wc.workdir, targetPath);

      if (relativePath === '.') {
        throw new Error('Cannot read workspace root directory as a file.');
      }

      const cached = workbenchStore.files.get()[fullPath];

      if (cached?.type === 'file') {
        return {
          path: fullPath,
          content: cached.content,
          isBinary: cached.isBinary,
        };
      }

      const content = await wc.fs.readFile(relativePath, 'utf-8');

      return {
        path: fullPath,
        content,
        isBinary: false,
      };
    }

    case 'files:write': {
      const targetPath = typeof payload.path === 'string' ? payload.path : '';
      const content = typeof payload.content === 'string' ? payload.content : '';
      const wc = await webcontainer;
      const { relativePath, fullPath } = resolveConfinedPath(wc.workdir, targetPath);

      if (relativePath === '.') {
        throw new Error('Invalid file path.');
      }

      const folder = nodePath.posix.dirname(relativePath);

      if (folder && folder !== '.') {
        await wc.fs.mkdir(folder, { recursive: true });
      }

      await wc.fs.writeFile(relativePath, content);
      workbenchStore.files.setKey(fullPath, { type: 'file', content, isBinary: false });

      if (!workbenchStore.showWorkbench.get()) {
        workbenchStore.showWorkbench.set(true);
      }

      return {
        ok: true,
        path: fullPath,
      };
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

  await fetch('/api/workspace/bridge', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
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

  const source = new EventSource('/api/workspace/bridge', { withCredentials: true });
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
  const wsUrl = `${protocol}//${window.location.host}/api/workspace/bridge`;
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
      handleIncomingRpc(msg);
    } catch {
      // ignore non-JSON pong/keepalive
    }
  });

  ws.addEventListener('close', () => {
    if (activeWs !== ws) {
      return;
    }

    workspaceBridgeStore.setKey('connected', false);
    workspaceBridgeStore.setKey('bridgeMode', 'disconnected');
    cleanupTransport();

    if (!opened) {
      connectSse();
    } else {
      scheduleReconnect();
    }
  });

  ws.addEventListener('error', () => {
    if (!opened) {
      cleanupTransport();
      connectSse();
    }
  });
}

function connectTransport() {
  if (!isRunning) {
    return;
  }

  if (import.meta.env.DEV) {
    connectSse();
    return;
  }

  connectWebSocket();
}

export function startWorkspaceBridge() {
  if (isRunning) {
    return;
  }

  isRunning = true;
  reconnectAttempts = 0;
  connectTransport();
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
