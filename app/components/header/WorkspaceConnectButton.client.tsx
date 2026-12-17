import { useStore } from '@nanostores/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { Dialog, DialogButton, DialogDescription, DialogRoot, DialogTitle } from '~/components/ui/Dialog';
import { workspaceBridgeStore } from '~/lib/stores/workspaceBridge';
import {
  isWorkspaceBridgeConnected,
  probeWorkspaceBridge,
  startWorkspaceBridge,
  stopWorkspaceBridge,
} from '~/lib/workspace/bridge.client';
import { classNames } from '~/utils/classNames';
import { GitHubPanel } from './GitHubPanel.client';
import { McpConfigCard } from './McpConfigCard.client';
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
  supportsWebSocket?: boolean;
  bridgeWarning?: string;
  workspaceId: string | null;
  wsTicket?: string;
  callbackUrl: string;
  apiBaseUrl: string;
}

export function WorkspaceConnectButton() {
  const bridgeState = useStore(workspaceBridgeStore);
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'bridge' | 'mcp' | 'github'>('bridge');
  const [connecting, setConnecting] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [selectedScopes, setSelectedScopes] = useState<ScopeId[]>(WORKSPACE_SCOPES.map((s) => s.id));
  const [externalCallbackUrl, setExternalCallbackUrl] = useState('');
  const [customWorkspaceId, setCustomWorkspaceId] = useState('');
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const previousWorkspaceRef = useRef<string | null>(null);

  const refreshStatus = useCallback(async (consumeHandoff = false) => {
    try {
      const response = await fetch('/api/auth/status', { credentials: 'include' });

      if (!response.ok) {
        return;
      }

      const data = (await response.json()) as AuthStatusResponse;
      const workspaceChanged = previousWorkspaceRef.current !== data.workspaceId;
      previousWorkspaceRef.current = data.workspaceId;

      workspaceBridgeStore.setKey('authenticated', data.authenticated);
      workspaceBridgeStore.setKey('supportsWebSocket', Boolean(data.supportsWebSocket));
      workspaceBridgeStore.setKey('workspaceId', data.workspaceId);
      workspaceBridgeStore.setKey('wsTicket', data.wsTicket ?? null);
      workspaceBridgeStore.setKey('callbackUrl', data.callbackUrl);
      workspaceBridgeStore.setKey('apiBaseUrl', data.apiBaseUrl);

      if (data.bridgeWarning) {
        workspaceBridgeStore.setKey('lastError', data.bridgeWarning);
      }

      if (data.authenticated) {
        const needsRestart = workspaceChanged || !data.connected || !isWorkspaceBridgeConnected();
        startWorkspaceBridge(needsRestart);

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

    const handleFocus = () => {
      probeWorkspaceBridge();
      refreshStatus(false);
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        probeWorkspaceBridge();
        refreshStatus(false);
      }
    };

    const handleOnline = () => {
      refreshStatus(false);
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === 'bolt_workspace_sync_ts') {
        refreshStatus(true);
      }
    };

    let channel: BroadcastChannel | null = null;

    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel('bolt_workspace_bridge');

      channel.onmessage = (event) => {
        if (event.data?.type === 'WORKSPACE_AUTH_UPDATED') {
          refreshStatus(true);
        }
      };
    }

    window.addEventListener('focus', handleFocus);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('storage', handleStorage);

    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('online', handleOnline);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('storage', handleStorage);

      if (channel) {
        channel.close();
      }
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

  const handleConnect = async () => {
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
          workspaceId: customWorkspaceId.trim() || undefined,
        }),
      });

      const data = (await response.json()) as {
        supportsWebSocket?: boolean;
        workspaceId?: string;
        wsTicket?: string;
        token?: string;
        apiBaseUrl?: string;
        callbackDelivery?: { attempted: boolean; ok: boolean; error?: string };
        error?: string;
      };

      if (!response.ok || !data.token) {
        toast.error(data.error || 'Unable to connect workspace API');
        return;
      }

      previousWorkspaceRef.current = data.workspaceId ?? null;
      setIssuedToken(data.token);

      workspaceBridgeStore.setKey('authenticated', true);
      workspaceBridgeStore.setKey('supportsWebSocket', Boolean(data.supportsWebSocket));
      workspaceBridgeStore.setKey('workspaceId', data.workspaceId ?? null);
      workspaceBridgeStore.setKey('wsTicket', data.wsTicket ?? null);

      if (data.apiBaseUrl) {
        workspaceBridgeStore.setKey('apiBaseUrl', data.apiBaseUrl);
      }

      startWorkspaceBridge(true);

      if (data.callbackDelivery?.attempted && !data.callbackDelivery.ok) {
        toast.warning(`Workspace connected, but webhook failed: ${data.callbackDelivery.error}`);
      } else {
        toast.success('Workspace bridge connected');
      }
    } catch {
      toast.error('Failed to connect workspace API');
    } finally {
      setConnecting(false);
    }
  };

  const handleMintToken = async (): Promise<string | null> => {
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
        return null;
      }

      setIssuedToken(data.token);

      return data.token;
    } catch {
      toast.error('Failed to generate API token');
      return null;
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
      await refreshStatus(false);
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

      previousWorkspaceRef.current = null;
      stopWorkspaceBridge();
      setIssuedToken(null);
      workspaceBridgeStore.setKey('authenticated', false);
      workspaceBridgeStore.setKey('workspaceId', null);
      workspaceBridgeStore.setKey('wsTicket', null);
      toast.success('Workspace API disconnected');
    } catch {
      toast.error('Failed to disconnect workspace API');
    }
  };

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
          <Dialog className="w-[94vw] max-w-[520px]" onBackdrop={() => setOpen(false)} onClose={() => setOpen(false)}>
            <DialogTitle>Workspace API</DialogTitle>
            <DialogDescription asChild>
              <div className="px-5 py-4 space-y-3.5 overflow-y-auto max-h-[75vh] text-sm text-bolt-elements-textPrimary">
                <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor">
                  {(['bridge', 'mcp', 'github'] as const).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setActiveTab(tab)}
                      className={classNames(
                        'py-1.5 rounded text-xs font-medium transition-theme',
                        activeTab === tab
                          ? 'bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary'
                          : 'text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
                      )}
                    >
                      {tab === 'bridge' ? 'Bridge' : tab === 'mcp' ? 'Tools' : 'GitHub'}
                    </button>
                  ))}
                </div>

                {activeTab === 'mcp' ? (
                  <McpToolsPanel />
                ) : activeTab === 'github' ? (
                  <GitHubPanel />
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-3 p-3 rounded-md bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor">
                      <div className="font-medium flex items-center gap-2 text-xs">
                        <span
                          className={classNames('w-2 h-2 rounded-full shrink-0', {
                            'bg-emerald-500': bridgeState.connected,
                            'bg-amber-400': bridgeState.authenticated && !bridgeState.connected,
                            'bg-bolt-elements-textTertiary': !bridgeState.authenticated,
                          })}
                        />
                        <span>
                          {bridgeState.connected
                            ? 'Connected — Browser Bridge Live'
                            : bridgeState.authenticated
                              ? 'Connecting to Bridge...'
                              : 'Offline — Ready to Connect'}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        {bridgeState.workspaceId && (
                          <span className="text-[11px] text-bolt-elements-textSecondary font-mono tabular-nums truncate max-w-[140px]">
                            {bridgeState.workspaceId}
                          </span>
                        )}
                        {bridgeState.authenticated && !bridgeState.connected && (
                          <DialogButton type="secondary" onClick={() => startWorkspaceBridge(true)}>
                            Reconnect
                          </DialogButton>
                        )}
                      </div>
                    </div>

                    {bridgeState.lastError && !bridgeState.connected && (
                      <div className="p-2.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs">
                        {bridgeState.lastError}
                      </div>
                    )}

                    {bridgeState.authenticated ? (
                      <McpConfigCard
                        apiBaseUrl={displayApiBaseUrl}
                        workspaceId={bridgeState.workspaceId}
                        issuedToken={issuedToken}
                        onEnsureToken={handleMintToken}
                      />
                    ) : (
                      <div className="p-3 rounded-md bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor space-y-2">
                        <div className="text-xs font-medium text-bolt-elements-textPrimary">
                          1-Click LilyAI &amp; MCP Bridge
                        </div>
                        <p className="text-xs text-bolt-elements-textSecondary leading-relaxed">
                          Connect this browser workspace to start the live bridge and generate your copyable MCP config
                          and OAuth endpoints.
                        </p>
                      </div>
                    )}

                    <div className="rounded-md bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor">
                      <button
                        type="button"
                        onClick={() => setShowAdvanced((v) => !v)}
                        className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
                      >
                        <span>Scopes &amp; Webhook Options</span>
                        <span className="font-mono text-[11px]">{showAdvanced ? 'Hide' : 'Show'}</span>
                      </button>

                      {showAdvanced && (
                        <div className="px-3 pb-3 pt-1 space-y-3 border-t border-bolt-elements-borderColor">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            {WORKSPACE_SCOPES.map((scope) => (
                              <label
                                key={scope.id}
                                className="flex items-center gap-2 px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor cursor-pointer text-xs"
                              >
                                <input
                                  type="checkbox"
                                  checked={selectedScopes.includes(scope.id)}
                                  onChange={() => toggleScope(scope.id)}
                                />
                                <span className="truncate">{scope.label}</span>
                              </label>
                            ))}
                          </div>

                          <div className="space-y-1">
                            <div className="text-[11px] font-medium text-bolt-elements-textSecondary">
                              Optional Webhook URL
                            </div>
                            <input
                              type="url"
                              placeholder="https://..."
                              value={externalCallbackUrl}
                              onChange={(event) => setExternalCallbackUrl(event.target.value)}
                              className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor text-xs text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
                            />
                          </div>

                          {!bridgeState.authenticated && (
                            <div className="space-y-1">
                              <div className="text-[11px] font-medium text-bolt-elements-textSecondary">
                                Optional Workspace ID (match LilyAI)
                              </div>
                              <input
                                type="text"
                                placeholder="Leave blank to auto-generate"
                                value={customWorkspaceId}
                                onChange={(event) => setCustomWorkspaceId(event.target.value)}
                                className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-bolt-elements-borderColor">
                      {bridgeState.authenticated ? (
                        <>
                          <DialogButton
                            type="secondary"
                            onClick={async () => {
                              const token = await handleMintToken();

                              if (token) {
                                toast.success('Generated new scoped API token');
                              }
                            }}
                          >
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
                        <DialogButton type="primary" disabled={connecting} onClick={handleConnect}>
                          {connecting ? 'Connecting...' : 'Connect Workspace'}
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
