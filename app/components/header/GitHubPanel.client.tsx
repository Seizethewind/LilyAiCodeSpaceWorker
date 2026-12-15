import { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { classNames } from '~/utils/classNames';
import { GitHubImportView, type GithubRepoOption } from './GitHubImportView.client';
import { GitHubPrView } from './GitHubPrView.client';

interface GithubAuthState {
  connected: boolean;
  source: 'session' | 'env' | 'none';
  username: string | null;
  envFallbackAvailable?: boolean;
  error?: string;
}

export function GitHubPanel() {
  const [auth, setAuth] = useState<GithubAuthState>({
    connected: false,
    source: 'none',
    username: null,
  });
  const [patInput, setPatInput] = useState('');
  const [savingPat, setSavingPat] = useState(false);
  const [repos, setRepos] = useState<GithubRepoOption[]>([]);
  const [mode, setMode] = useState<'import' | 'pr'>('import');

  const loadState = useCallback(async () => {
    try {
      const res = await fetch('/api/github/auth', { credentials: 'include' });
      const data = (await res.json()) as GithubAuthState;
      setAuth(data);

      if (data.connected) {
        const repoRes = await fetch('/api/github/repos', { credentials: 'include' });
        const repoJson = (await repoRes.json()) as { repos?: GithubRepoOption[] };
        setRepos(Array.isArray(repoJson.repos) ? repoJson.repos : []);
      } else {
        setRepos([]);
      }
    } catch {
      setRepos([]);
    }
  }, []);

  useEffect(() => {
    loadState();
  }, [loadState]);

  const handleSavePat = async () => {
    const trimmed = patInput.trim();

    if (!trimmed || savingPat) {
      return;
    }

    setSavingPat(true);

    try {
      const res = await fetch('/api/github/auth', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ token: trimmed }),
      });
      const data = (await res.json()) as GithubAuthState & { error?: string };

      if (!res.ok) {
        throw new Error(data.error || 'Invalid GitHub PAT.');
      }

      setPatInput('');
      toast.success(`Connected GitHub as @${data.username}`);
      await loadState();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to validate PAT.');
    } finally {
      setSavingPat(false);
    }
  };

  const handleClearPat = async () => {
    try {
      await fetch('/api/github/auth', {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
      toast.success('Cleared session GitHub PAT');
      await loadState();
    } catch {
      toast.error('Failed to clear session PAT');
    }
  };

  const sourceLabel = auth.source === 'session' ? 'Session PAT' : auth.source === 'env' ? 'Server Env' : 'MCP Backup';

  return (
    <div className="space-y-3 text-xs text-bolt-elements-textPrimary">
      <div className="space-y-2 pb-2.5 border-b border-bolt-elements-borderColor">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-medium">
            <span className={classNames('w-2 h-2 rounded-full', auth.connected ? 'bg-emerald-500' : 'bg-amber-400')} />
            <span>{auth.connected ? `@${auth.username} · ${sourceLabel}` : `No PAT · ${sourceLabel} active`}</span>
          </div>
          {auth.source === 'session' && (
            <button
              type="button"
              onClick={handleClearPat}
              className="text-bolt-elements-textSecondary hover:text-rose-400"
            >
              Clear PAT
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <input
            type="password"
            value={patInput}
            onChange={(e) => setPatInput(e.target.value)}
            placeholder="ghp_... or github_pat_..."
            className="flex-1 min-w-0 px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
          />
          <button
            type="button"
            disabled={!patInput.trim() || savingPat}
            onClick={handleSavePat}
            className="px-3 py-1.5 rounded border border-bolt-elements-borderColor bg-bolt-elements-background-depth-2 hover:bg-bolt-elements-background-depth-3 disabled:opacity-50 font-medium shrink-0"
          >
            {savingPat ? 'Saving...' : 'Save PAT'}
          </button>
        </div>

        {auth.error && <div className="text-rose-400 text-[11px]">{auth.error}</div>}
      </div>

      <div className="grid grid-cols-2 gap-1 p-0.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor">
        <button
          type="button"
          onClick={() => setMode('import')}
          className={classNames(
            'py-1 rounded text-xs transition-theme',
            mode === 'import'
              ? 'bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary font-medium'
              : 'text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
          )}
        >
          Import
        </button>
        <button
          type="button"
          onClick={() => setMode('pr')}
          className={classNames(
            'py-1 rounded text-xs transition-theme',
            mode === 'pr'
              ? 'bg-bolt-elements-background-depth-3 text-bolt-elements-textPrimary font-medium'
              : 'text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary',
          )}
        >
          Pull Request
        </button>
      </div>

      {mode === 'import' ? (
        <GitHubImportView connected={auth.connected} repos={repos} />
      ) : (
        <GitHubPrView repos={repos} />
      )}
    </div>
  );
}
