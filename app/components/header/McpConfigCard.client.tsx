import { useState } from 'react';
import { toast } from 'react-toastify';
import { DialogButton } from '~/components/ui/Dialog';

interface McpConfigCardProps {
  apiBaseUrl: string;
  workspaceId?: string | null;
  issuedToken: string | null;
  onEnsureToken: () => Promise<string | null>;
}

type CopyField = 'config' | 'mcpUrl' | 'token' | 'oauthUrl' | 'workspaceId';

export function McpConfigCard({ apiBaseUrl, workspaceId, issuedToken, onEnsureToken }: McpConfigCardProps) {
  const [copiedField, setCopiedField] = useState<CopyField | null>(null);
  const [preparing, setPreparing] = useState(false);

  const origin =
    typeof window !== 'undefined' ? window.location.origin : apiBaseUrl.replace(/\/api\/workspace\/?$/, '') || '';
  const mcpUrl = `${apiBaseUrl.replace(/\/+$/, '')}/mcp`;
  const oauthAuthorizeUrl = `${origin}/oauth/authorize`;
  const displayToken = issuedToken || '<click-copy-to-generate-token>';

  const configObject = {
    mcpServers: {
      'bolt-workspace': {
        url: mcpUrl,
        headers: {
          Authorization: `Bearer ${displayToken}`,
        },
      },
    },
  };
  const configJson = JSON.stringify(configObject, null, 2);

  const markCopied = (field: CopyField) => {
    setCopiedField(field);
    setTimeout(() => {
      setCopiedField((current) => (current === field ? null : current));
    }, 2000);
  };

  const copyPlain = async (value: string, field: CopyField) => {
    try {
      await navigator.clipboard.writeText(value);
      markCopied(field);
    } catch {
      toast.error('Clipboard copy failed');
    }
  };

  const handleCopyConfig = async () => {
    setPreparing(true);

    try {
      const token = issuedToken || (await onEnsureToken());

      if (!token) {
        return;
      }

      const readyJson = JSON.stringify(
        {
          mcpServers: {
            'bolt-workspace': {
              url: mcpUrl,
              headers: {
                Authorization: `Bearer ${token}`,
              },
            },
          },
        },
        null,
        2,
      );

      await navigator.clipboard.writeText(readyJson);
      markCopied('config');
      toast.success('Copied MCP JSON config');
    } catch {
      toast.error('Clipboard copy failed');
    } finally {
      setPreparing(false);
    }
  };

  const handleCopyToken = async () => {
    setPreparing(true);

    try {
      const token = issuedToken || (await onEnsureToken());

      if (!token) {
        return;
      }

      await navigator.clipboard.writeText(token);
      markCopied('token');
    } catch {
      toast.error('Clipboard copy failed');
    } finally {
      setPreparing(false);
    }
  };

  return (
    <div className="p-3 rounded-md bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium text-bolt-elements-textPrimary">MCP Client Config</div>
        <DialogButton type="primary" disabled={preparing} onClick={handleCopyConfig}>
          {preparing ? 'Preparing...' : copiedField === 'config' ? 'Copied Config' : 'Copy MCP Config'}
        </DialogButton>
      </div>

      <pre className="p-2.5 rounded bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor font-mono text-[11px] leading-relaxed text-bolt-elements-textPrimary overflow-x-auto select-all">
        {configJson}
      </pre>

      <div className="grid grid-cols-1 gap-2 pt-0.5">
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-bolt-elements-textSecondary w-16 shrink-0">MCP URL</span>
          <input
            type="text"
            readOnly
            value={mcpUrl}
            className="flex-1 min-w-0 px-2 py-1 rounded bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor text-[11px] font-mono text-bolt-elements-textPrimary"
          />
          <DialogButton type="secondary" onClick={() => copyPlain(mcpUrl, 'mcpUrl')}>
            {copiedField === 'mcpUrl' ? 'Copied' : 'Copy'}
          </DialogButton>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[11px] text-bolt-elements-textSecondary w-16 shrink-0">OAuth URL</span>
          <input
            type="text"
            readOnly
            value={oauthAuthorizeUrl}
            className="flex-1 min-w-0 px-2 py-1 rounded bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor text-[11px] font-mono text-bolt-elements-textPrimary"
          />
          <DialogButton type="secondary" onClick={() => copyPlain(oauthAuthorizeUrl, 'oauthUrl')}>
            {copiedField === 'oauthUrl' ? 'Copied' : 'Copy'}
          </DialogButton>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[11px] text-bolt-elements-textSecondary w-16 shrink-0">Token</span>
          <input
            type="text"
            readOnly
            value={issuedToken || 'Click Copy to generate a fresh token'}
            className="flex-1 min-w-0 px-2 py-1 rounded bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor text-[11px] font-mono text-bolt-elements-textPrimary"
          />
          <DialogButton type="secondary" disabled={preparing} onClick={handleCopyToken}>
            {copiedField === 'token' ? 'Copied' : 'Copy'}
          </DialogButton>
        </div>

        {workspaceId && (
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-bolt-elements-textSecondary w-16 shrink-0">Space ID</span>
            <input
              type="text"
              readOnly
              value={workspaceId}
              className="flex-1 min-w-0 px-2 py-1 rounded bg-bolt-elements-background-depth-2 border border-bolt-elements-borderColor text-[11px] font-mono text-bolt-elements-textPrimary"
            />
            <DialogButton type="secondary" onClick={() => copyPlain(workspaceId, 'workspaceId')}>
              {copiedField === 'workspaceId' ? 'Copied' : 'Copy'}
            </DialogButton>
          </div>
        )}
      </div>
    </div>
  );
}
