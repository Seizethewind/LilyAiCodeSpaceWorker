import { useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { sendWorkspaceFiles, type FileWritePayload } from '~/lib/workspace/file-transfer.client';

export interface GithubRepoOption {
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

interface GitHubImportViewProps {
  connected: boolean;
  repos: GithubRepoOption[];
}

export function GitHubImportView({ connected, repos }: GitHubImportViewProps) {
  const [repoSlug, setRepoSlug] = useState('');
  const [ref, setRef] = useState('');
  const [branches, setBranches] = useState<string[]>([]);
  const [pathPrefix, setPathPrefix] = useState('');
  const [targetDir, setTargetDir] = useState('');
  const [importing, setImporting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = repoSlug.trim();

    if (!connected || !/^[^/\s]+\/[^/\s]+$/.test(trimmed)) {
      setBranches([]);
      return undefined;
    }

    let cancelled = false;

    fetch(`/api/github/repos?repo=${encodeURIComponent(trimmed)}`, { credentials: 'include' })
      .then((res) => res.json() as Promise<{ branches?: string[] }>)
      .then((data) => {
        if (!cancelled && Array.isArray(data.branches)) {
          setBranches(data.branches);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBranches([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [connected, repoSlug]);

  const handleSelectRepo = (fullName: string) => {
    setRepoSlug(fullName);

    const match = repos.find((item) => item.fullName === fullName);
    setRef(match?.defaultBranch || '');
  };

  const handleImport = async () => {
    const trimmedRepo = repoSlug.trim();

    if (!trimmedRepo || importing) {
      return;
    }

    setImporting(true);
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const response = await fetch('/api/github/import', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({
          repo: trimmedRepo,
          ref: ref.trim() || undefined,
          pathPrefix: pathPrefix.trim() || undefined,
          targetDir: targetDir.trim() || undefined,
          sync: false,
        }),
      });

      const data = (await response.json()) as {
        ok?: boolean;
        source?: string;
        ref?: string;
        count?: number;
        skipped?: number;
        files?: FileWritePayload[];
        error?: string;
      };

      if (!response.ok || !data.files) {
        throw new Error(data.error || 'Import failed.');
      }

      if (data.files.length === 0) {
        setStatusMessage('No matching files found in repository.');
        return;
      }

      const written = await sendWorkspaceFiles(data.files, true);
      const sourceLabel = data.source === 'mcp' ? 'MCP backup' : 'PAT';
      const skippedText = data.skipped ? ` (${data.skipped} skipped)` : '';
      const summary = `Imported ${written.count} files from ${data.ref || 'default'} via ${sourceLabel}${skippedText}.`;

      setStatusMessage(summary);
      toast.success(summary);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'GitHub import failed.';
      setErrorMessage(message);
      toast.error(message);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-2.5 text-xs">
      {repos.length > 0 && (
        <div className="space-y-1">
          <div className="text-bolt-elements-textSecondary font-medium">Your repositories</div>
          <select
            value={repos.some((r) => r.fullName === repoSlug) ? repoSlug : ''}
            onChange={(e) => handleSelectRepo(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs text-bolt-elements-textPrimary"
          >
            <option value="">Select repository...</option>
            {repos.map((item) => (
              <option key={item.fullName} value={item.fullName}>
                {item.fullName} ({item.defaultBranch}){item.private ? ' · private' : ''}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="space-y-1">
          <div className="text-bolt-elements-textSecondary font-medium">Repository (owner/repo)</div>
          <input
            type="text"
            value={repoSlug}
            onChange={(e) => setRepoSlug(e.target.value)}
            placeholder="owner/repository"
            className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
          />
        </div>

        <div className="space-y-1">
          <div className="text-bolt-elements-textSecondary font-medium">Branch / Ref</div>
          <input
            type="text"
            list="github-import-branches"
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            placeholder="main"
            className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
          />
          {branches.length > 0 && (
            <datalist id="github-import-branches">
              {branches.map((branch) => (
                <option key={branch} value={branch} />
              ))}
            </datalist>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="space-y-1">
          <div className="text-bolt-elements-textSecondary font-medium">Subfolder (optional)</div>
          <input
            type="text"
            value={pathPrefix}
            onChange={(e) => setPathPrefix(e.target.value)}
            placeholder="src"
            className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
          />
        </div>

        <div className="space-y-1">
          <div className="text-bolt-elements-textSecondary font-medium">Target dir (optional)</div>
          <input
            type="text"
            value={targetDir}
            onChange={(e) => setTargetDir(e.target.value)}
            placeholder="workspace root"
            className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
          />
        </div>
      </div>

      <div className="flex items-center justify-end pt-1">
        <button
          type="button"
          disabled={!repoSlug.trim() || importing}
          onClick={handleImport}
          className="px-3 py-1.5 rounded bg-bolt-elements-button-primary-background text-bolt-elements-button-primary-text hover:bg-bolt-elements-button-primary-backgroundHover disabled:opacity-50 font-medium"
        >
          {importing ? 'Importing...' : 'Import to Workspace'}
        </button>
      </div>

      {errorMessage && <div className="text-rose-400 font-mono text-[11px] break-words">{errorMessage}</div>}
      {statusMessage && <div className="text-emerald-400 text-[11px]">{statusMessage}</div>}
    </div>
  );
}
