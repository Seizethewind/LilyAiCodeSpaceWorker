import { useStore } from '@nanostores/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { Dialog, DialogButton, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { workspaceBridgeStore } from '~/lib/stores/workspaceBridge';
import { startWorkspaceBridge, stopWorkspaceBridge } from '~/lib/workspace/bridge.client';
import { classNames } from '~/utils/classNames';
import { GitHubPanel } from './GitHubPanel.client';
import { McpToolsPanel } from './McpToolsPanel.client';

const WORKSPACE_SCOPES = [
  { id: 'files:read', label: 'Read & list files' },
  { id: 'files:write', label: 'Write & delete files' },
  { id: 'shell:exec', label: 'Run shell & read terminal' },
  { id: 'chat:trigger', label: 'Trigger AI prompts & actions' },
  { id: 'preview:read', label: 'Inspect preview URLs & ports' },
] as const;

type ScopeId = (typeof WORKSPACE_SCOPES)[number]['id'];

interface AuthStatusResponse {
  authenticated: boolean;
  connected: boolean;
  workspaceId: string | null;
  callbackUrl: string;
  apiBaseUrl: string;
}

export function WorkspaceConnectButton() {
  const bridgeState = useStore(workspaceBridgeStore);
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'bridge' | 'mcp' | 'github'>('bridge');
  const [connecting, setConnecting] = useState(false);
  const [selectedScopes, setSelectedScopes] = useState<ScopeId[]>(WORKSPACE_SCOPES.map((s) => s.id));
  const [externalCallbackUrl, setExternalCallbackUrl] = useState('');
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [callbackCopied, setCallbackCopied] = useState(false);
  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refreshStatus = useCallback(async (consumeHandoff = false) => {
    try {
      const response = await fetch('/api/auth/status', { credentials: 'include' });

      if (!response.ok) {
        return;
      }

      const data = (await response.json()) as AuthStatusResponse;

      workspaceBridgeStore.setKey('authenticated', data.authenticated);
      workspaceBridgeStore.setKey('workspaceId', data.workspaceId);
      workspaceBridgeStore.setKey('callbackUrl', data.callbackUrl);
      workspaceBridgeStore.setKey('apiBaseUrl', data.apiBaseUrl);

      if (data.authenticated) {
        startWorkspaceBridge();

        if (consumeHandoff) {
          const tokenRes = await fetch('/api/auth/token', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({ mode: 'handoff' }),
          });

          if (tokenRes.ok) {
            const tokenData = (await tokenRes.json()) as { token?: string };

            if (tokenData.token) {
              setIssuedToken(tokenData.token);
            }
          }
        }
      } else {
        stopWorkspaceBridge();
      }
    } catch {
      // ignore transient status errors
    }
  }, []);

  useEffect(() => {
    refreshStatus(false);

    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
      }
    };
  }, [refreshStatus]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) {
        return;
      }

      if (popupRef.current && event.source !== popupRef.current) {
        return;
      }

      const payload = event.data as { type?: string; error?: string } | null;

      if (!payload?.type) {
        return;
      }

      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }

      popupRef.current = null;
      setConnecting(false);

      if (payload.type === 'WORKSPACE_AUTH_SUCCESS') {
        toast.success('External AI workspace callback connected');
        refreshStatus(true);
      } else if (payload.type === 'WORKSPACE_AUTH_ERROR') {
        toast.error(payload.error || 'Workspace callback failed');
      }
    };

    window.addEventListener('message', handleMessage);

    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [refreshStatus]);

  const toggleScope = (scopeId: ScopeId) => {
    setSelectedScopes((prev) => {
      if (prev.includes(scopeId)) {
        return prev.length > 1 ? prev.filter((item) => item !== scopeId) : prev;
      }

      return [...prev, scopeId];
    });
  };

  const handleConnectCallback = async () => {
    setConnecting(true);

    try {
      const response = await fetch('/api/auth/connect', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({
          scopes: selectedScopes,
          callbackUrl: externalCallbackUrl.trim() || undefined,
        }),
      });

      const data = (await response.json()) as {
        workspaceId?: string;
        token?: string;
        callbackDelivery?: { attempted: boolean; ok: boolean; error?: string };
        error?: string;
      };

      if (!response.ok || !data.token) {
        toast.error(data.error || 'Unable to connect workspace API');
        return;
      }

      setIssuedToken(data.token);
      setTokenCopied(false);

      if (data.workspaceId) {
        workspaceBridgeStore.setKey('authenticated', true);
        workspaceBridgeStore.setKey('workspaceId', data.workspaceId);
      }

      startWorkspaceBridge();
      await refreshStatus(false);

      if (data.callbackDelivery?.attempted && !data.callbackDelivery.ok) {
        toast.warning(`Workspace connected, but webhook failed: ${data.callbackDelivery.error}`);
      } else {
        toast.success('Workspace API connected');
      }
    } catch {
      toast.error('Failed to connect workspace API');
    } finally {
      setConnecting(false);
    }
  };

  const handleMintToken = async () => {
    try {
      const response = await fetch('/api/auth/token', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({
          mode: 'mint',
          scopes: selectedScopes,
        }),
      });

      const data = (await response.json()) as { token?: string; error?: string };

      if (!response.ok || !data.token) {
        toast.error(data.error || 'Could not generate API token');
        return;
      }

      setIssuedToken(data.token);
      setTokenCopied(false);
      toast.success('Generated new scoped API token');
    } catch {
      toast.error('Failed to generate API token');
    }
  };

  const handleRevokeTokens = async () => {
    try {
      const response = await fetch('/api/auth/revoke', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });

      if (!response.ok) {
        toast.error('Failed to revoke tokens');
        return;
      }

      setIssuedToken(null);
      toast.success('All previous workspace API tokens revoked');
    } catch {
      toast.error('Failed to revoke tokens');
    }
  };

  const handleDisconnect = async () => {
    try {
      await fetch('/api/auth/disconnect', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });

      stopWorkspaceBridge();
      setIssuedToken(null);
      workspaceBridgeStore.setKey('authenticated', false);
      workspaceBridgeStore.setKey('workspaceId', null);
      toast.success('Workspace API disconnected');
    } catch {
      toast.error('Failed to disconnect workspace API');
    }
  };

  const handleCopy = async (value: string, type: 'token' | 'callback') => {
    try {
      await navigator.clipboard.writeText(value);

      if (type === 'token') {
        setTokenCopied(true);
        setTimeout(() => setTokenCopied(false), 2000);
      } else {
        setCallbackCopied(true);
        setTimeout(() => setCallbackCopied(false), 2000);
      }
    } catch {
      toast.error('Clipboard copy failed');
    }
  };

  const displayCallbackUrl =
    bridgeState.callbackUrl ||
    (typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : '/auth/callback');
  const displayApiBaseUrl =
    bridgeState.apiBaseUrl ||
    (typeof window !== 'undefined' ? `${window.location.origin}/api/workspace` : '/api/workspace');

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Workspace API"
        className={classNames(
          'relative flex items-center justify-center w-10 h-10 sm:w-9 sm:h-9 rounded-md border transition-theme shrink-0',
          'border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 hover:bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary',
        )}
        title="Workspace API"
      >
        <div className="i-ph:plugs-connected-duotone text-lg" />
        <span
          className={classNames('absolute top-1.5 right-1.5 w-2 h-2 rounded-full', {
            'bg-emerald-500': bridgeState.connected,
            'bg-amber-400': bridgeState.authenticated && !bridgeState.connected,
            'bg-bolt-elements-textTertiary': !bridgeState.authenticated,
          })}
        />
      </button>

      <DialogRoot open={open} onOpenChange={setOpen}>
        {open && (
          <Dialog className="w-[94vw] max-w-[500px]" onBackdrop={() => setOpen(false)} onClose={() => setOpen(false)}>
            <DialogTitle>Workspace API</DialogTitle>
            <DialogDescription asChild>
              <div className="px-5 py-4 space-y-3.5 overflow-y-auto max-h-[72vh] text-sm text-bolt-elements-textPrimary">
                <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor">
                  <button
                    type="button"
                    onClick={() => setActiveTab('bridge')}
                    className={classNames(
                      'py-1.5 rounded text-xs font-medium transition-theme',
                      activeTab === 'bridge'
                        ? 'bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary'
                        : 'text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
                    )}
                  >
                    Bridge
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('mcp')}
                    className={classNames(
                      'py-1.5 rounded text-xs font-medium transition-theme',
                      activeTab === 'mcp'
                        ? 'bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary'
                        : 'text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
                    )}
                  >
                    Tools
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('github')}
                    className={classNames(
                      'py-1.5 rounded text-xs font-medium transition-theme',
                      activeTab === 'github'
                        ? 'bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary'
                        : 'text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
                    )}
                  >
                    GitHub
                  </button>
                </div>

                {activeTab === 'mcp' ? (
                  <McpToolsPanel />
                ) : activeTab === 'github' ? (
                  <GitHubPanel />
                ) : (
                  <>
                    <div className="flex items-center justify-between p-2.5 rounded-md bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor">
                      <div className="font-medium flex items-center gap-2 text-xs">
                        <span
                          className={classNames('w-2 h-2 rounded-full', {
                            'bg-emerald-500': bridgeState.connected,
                            'bg-amber-400': bridgeState.authenticated && !bridgeState.connected,
                            'bg-bolt-elements-textTertiary': !bridgeState.authenticated,
                          })}
                        />
                        <span>
                          {bridgeState.connected
                            ? 'Connected'
                            : bridgeState.authenticated
                              ? 'Connecting...'
                              : 'Disconnected'}
                        </span>
                      </div>
                      {bridgeState.workspaceId && (
                        <span className="text-xs text-bolt-elements-textSecondary font-mono truncate max-w-[180px]">
                          {bridgeState.workspaceId}
                        </span>
                      )}
                    </div>

                    <div className="space-y-1">
                      <div className="text-xs font-medium text-bolt-elements-textSecondary">Callback URL</div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          readOnly
                          value={displayCallbackUrl}
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary"
                        />
                        <DialogButton type="secondary" onClick={() => handleCopy(displayCallbackUrl, 'callback')}>
                          {callbackCopied ? 'Copied' : 'Copy'}
                        </DialogButton>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="text-xs font-medium text-bolt-elements-textSecondary">Webhook URL</div>
                      <input
                        type="url"
                        placeholder="https://..."
                        value={externalCallbackUrl}
                        onChange={(event) => setExternalCallbackUrl(event.target.value)}
                        className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-bolt-elements-textSecondary">Scopes</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {WORKSPACE_SCOPES.map((scope) => {
                          const checked = selectedScopes.includes(scope.id);

                          return (
                            <label
                              key={scope.id}
                              className="flex items-center gap-2 px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor cursor-pointer text-xs"
                            >
                              <input type="checkbox" checked={checked} onChange={() => toggleScope(scope.id)} />
                              <span className="truncate">{scope.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    {issuedToken && (
                      <div className="space-y-1">
                        <div className="text-xs font-medium text-emerald-500">Token</div>
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            readOnly
                            value={issuedToken}
                            className="flex-1 min-w-0 px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary"
                          />
                          <DialogButton type="primary" onClick={() => handleCopy(issuedToken, 'token')}>
                            {tokenCopied ? 'Copied' : 'Copy'}
                          </DialogButton>
                        </div>
                      </div>
                    )}

                    {bridgeState.lastError && !bridgeState.connected && (
                      <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-amber-400 text-[11px]">
                        {bridgeState.lastError}
                      </div>
                    )}

                    <div className="p-2.5 rounded-md bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor space-y-1 text-xs font-mono text-bolt-elements-textSecondary">
                      <div className="break-all">MCP: {displayApiBaseUrl}/mcp</div>
                      <div className="break-all">REST: {displayApiBaseUrl}/tools</div>
                      <div>/files · /shell · /terminal · /chat · /previews · /status</div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-bolt-elements-borderColor">
                      {bridgeState.authenticated ? (
                        <>
                          <DialogButton type="secondary" onClick={handleMintToken}>
                            New Token
                          </DialogButton>
                          <DialogButton type="danger" onClick={handleRevokeTokens}>
                            Revoke
                          </DialogButton>
                          <DialogButton type="secondary" onClick={handleDisconnect}>
                            Disconnect
                          </DialogButton>
                        </>
                      ) : (
                        <DialogButton type="primary" onClick={handleConnectCallback}>
                          {connecting ? 'Connecting...' : 'Connect'}
                        </DialogButton>
                      )}
                    </div>
                  </>
                )}
              </div>
            </DialogDescription>
          </Dialog>
        )}
      </DialogRoot>
    </>
  );
}
