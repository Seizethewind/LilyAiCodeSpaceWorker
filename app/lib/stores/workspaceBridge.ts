import { map } from 'nanostores';

export interface WorkspaceBridgeState {
  authenticated: boolean;
  connected: boolean;
  supportsWebSocket: boolean;
  bridgeMode: 'websocket' | 'sse' | 'disconnected';
  workspaceId: string | null;
  wsTicket: string | null;
  callbackUrl: string;
  apiBaseUrl: string;
  lastError: string | null;
}

const MAX_TERMINAL_HISTORY = 65536;

export const workspaceBridgeStore = map<WorkspaceBridgeState>({
  authenticated: false,
  connected: false,
  supportsWebSocket: false,
  bridgeMode: 'disconnected',
  workspaceId: null,
  wsTicket: null,
  callbackUrl: '',
  apiBaseUrl: '',
  lastError: null,
});

let terminalHistory = '';
let promptDispatcher: ((prompt: string) => void) | null = null;
let terminalChunkForwarder: ((chunk: string) => void) | null = null;

export function appendTerminalHistory(chunk: string) {
  terminalHistory = (terminalHistory + chunk).slice(-MAX_TERMINAL_HISTORY);

  if (terminalChunkForwarder) {
    terminalChunkForwarder(chunk);
  }
}

export function getTerminalHistory(): string {
  return terminalHistory;
}

export function setTerminalChunkForwarder(fn: ((chunk: string) => void) | null) {
  terminalChunkForwarder = fn;
}

export function setPromptDispatcher(fn: ((prompt: string) => void) | null) {
  promptDispatcher = fn;
}

export function dispatchRemotePrompt(prompt: string): boolean {
  if (!promptDispatcher) {
    return false;
  }

  promptDispatcher(prompt);

  return true;
}
