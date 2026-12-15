import { useStore } from '@nanostores/react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import { workbenchStore } from '~/lib/stores/workbench';
import { readWorkspaceFile } from '~/lib/workspace/file-transfer.client';
import { WORK_DIR } from '~/utils/constants';
import type { GithubRepoOption } from './GitHubImportView.client';

interface GitHubPrViewProps {
  repos: GithubRepoOption[];
}

interface WorkspaceFileEntry {
  fullPath: string;
  relativePath: string;
}

const EXCLUDED_SEGMENTS = ['/node_modules/', '/.git/'];

export function GitHubPrView({ repos }: GitHubPrViewProps) {
  const filesMap = useStore(workbenchStore.files);
  const [repoSlug, setRepoSlug] = useState('');
  const [baseBranch, setBaseBranch] = useState('main');
  const [headBranch, setHeadBranch] = useState('');
  const [title, setTitle] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [body, setBody] = useState('');
  const [fileQuery, setFileQuery] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [prResult, setPrResult] = useState<{ number: number; htmlUrl: string; source?: string } | null>(null);

  useEffect(() => {
    setHeadBranch((prev) => prev || `bolt/changes-${new Date().toISOString().slice(0, 10)}`);
  }, []);

  const workspaceFiles = useMemo<WorkspaceFileEntry[]>(() => {
    const prefix = `${WORK_DIR}/`;

    return Object.entries(filesMap)
      .filter(([path, dirent]) => {
        if (dirent?.type !== 'file') {
          return false;
        }

        return !EXCLUDED_SEGMENTS.some((seg) => path.includes(seg));
      })
      .map(([fullPath]) => ({
        fullPath,
        relativePath: fullPath.startsWith(prefix) ? fullPath.slice(prefix.length) : fullPath.replace(/^\/+/, ''),
      }))
      .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }, [filesMap]);

  useEffect(() => {
    setSelectedPaths((prev) => {
      const valid = new Set(workspaceFiles.map((f) => f.fullPath));
      const kept = prev.filter((p) => valid.has(p));

      if (kept.length > 0 || workspaceFiles.length === 0) {
        return kept;
      }

      return workspaceFiles.slice(0, 25).map((f) => f.fullPath);
    });
  }, [workspaceFiles]);

  const filteredFiles = useMemo(() => {
    const q = fileQuery.trim().toLowerCase();

    return q ? workspaceFiles.filter((f) => f.relativePath.toLowerCase().includes(q)) : workspaceFiles;
  }, [fileQuery, workspaceFiles]);

  const toggleFile = (fullPath: string) => {
    setSelectedPaths((prev) => (prev.includes(fullPath) ? prev.filter((p) => p !== fullPath) : [...prev, fullPath]));
  };

  const handleSelectRepo = (fullName: string) => {
    setRepoSlug(fullName);

    const match = repos.find((r) => r.fullName === fullName);

    if (match?.defaultBranch) {
      setBaseBranch(match.defaultBranch);
    }
  };

  const handleCreatePr = async () => {
    if (!repoSlug.trim() || !headBranch.trim() || !title.trim() || selectedPaths.length === 0 || submitting) {
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    setPrResult(null);

    try {
      const entryByFull = new Map(workspaceFiles.map((f) => [f.fullPath, f.relativePath]));
      const payloadFiles = await Promise.all(
        selectedPaths.slice(0, 100).map(async (fullPath) => {
          const read = await readWorkspaceFile(fullPath);

          return {
            path: entryByFull.get(fullPath) || fullPath.replace(/^\/+/, ''),
            content: read.content,
            encoding: read.encoding,
          };
        }),
      );

      const response = await fetch('/api/github/pr', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({
          repo: repoSlug.trim(),
          base: baseBranch.trim() || undefined,
          head: headBranch.trim(),
          title: title.trim(),
          commitMessage: commitMessage.trim() || undefined,
          body: body.trim() || undefined,
          files: payloadFiles,
        }),
      });

      const data = (await response.json()) as {
        pr?: { number: number; htmlUrl: string; source?: string };
        error?: string;
      };

      if (!response.ok || !data.pr) {
        throw new Error(data.error || 'Failed to create Pull Request.');
      }

      setPrResult(data.pr);
      toast.success(`Opened Pull Request #${data.pr.number}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create Pull Request.';
      setErrorMessage(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-2.5 text-xs">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="space-y-1">
          <div className="text-bolt-elements-textSecondary font-medium">Repository</div>
          <input
            type="text"
            list="github-pr-repos"
            value={repoSlug}
            onChange={(e) => handleSelectRepo(e.target.value)}
            placeholder="owner/repository"
            className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
          />
          {repos.length > 0 && (
            <datalist id="github-pr-repos">
              {repos.map((r) => (
                <option key={r.fullName} value={r.fullName} />
              ))}
            </datalist>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <div className="space-y-1">
            <div className="text-bolt-elements-textSecondary font-medium">Base</div>
            <input
              type="text"
              value={baseBranch}
              onChange={(e) => setBaseBranch(e.target.value)}
              placeholder="main"
              className="w-full px-2 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary"
            />
          </div>
          <div className="space-y-1">
            <div className="text-bolt-elements-textSecondary font-medium">New branch</div>
            <input
              type="text"
              value={headBranch}
              onChange={(e) => setHeadBranch(e.target.value)}
              placeholder="bolt/feature"
              className="w-full px-2 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs font-mono text-bolt-elements-textPrimary"
            />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Pull request title"
          className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
        />
        <input
          type="text"
          value={commitMessage}
          onChange={(e) => setCommitMessage(e.target.value)}
          placeholder="Commit message (optional)"
          className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
        />
      </div>

      <textarea
        rows={2}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="Description (optional)"
        className="w-full px-2.5 py-1.5 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
      />

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-bolt-elements-textSecondary font-medium tabular-nums">
            Files ({selectedPaths.length}/{workspaceFiles.length})
          </span>
          <div className="flex items-center gap-2 text-[11px]">
            <button
              type="button"
              onClick={() => setSelectedPaths(filteredFiles.slice(0, 100).map((f) => f.fullPath))}
              className="text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
            >
              Select all
            </button>
            <button
              type="button"
              onClick={() => setSelectedPaths([])}
              className="text-bolt-elements-textSecondary hover:text-bolt-elements-textPrimary"
            >
              None
            </button>
          </div>
        </div>

        <input
          type="text"
          value={fileQuery}
          onChange={(e) => setFileQuery(e.target.value)}
          placeholder="Filter workspace files..."
          className="w-full px-2.5 py-1 rounded bg-bolt-elements-background-depth-1 border border-bolt-elements-borderColor text-xs text-bolt-elements-textPrimary placeholder:text-bolt-elements-textTertiary"
        />

        <div className="max-h-32 overflow-y-auto rounded border border-bolt-elements-borderColor bg-bolt-elements-background-depth-1 divide-y divide-bolt-elements-borderColor">
          {filteredFiles.length === 0 ? (
            <div className="p-2 text-center text-bolt-elements-textTertiary">No workspace files available.</div>
          ) : (
            filteredFiles.map((file) => (
              <label
                key={file.fullPath}
                className="flex items-center gap-2 px-2.5 py-1 cursor-pointer hover:bg-bolt-elements-background-depth-2"
              >
                <input
                  type="checkbox"
                  checked={selectedPaths.includes(file.fullPath)}
                  onChange={() => toggleFile(file.fullPath)}
                />
                <span className="font-mono truncate">{file.relativePath}</span>
              </label>
            ))
          )}
        </div>
      </div>

      <div className="flex items-center justify-end pt-1">
        <button
          type="button"
          disabled={!repoSlug.trim() || !headBranch.trim() || !title.trim() || selectedPaths.length === 0 || submitting}
          onClick={handleCreatePr}
          className="px-3 py-1.5 rounded bg-bolt-elements-button-primary-background text-bolt-elements-button-primary-text hover:bg-bolt-elements-button-primary-backgroundHover disabled:opacity-50 font-medium"
        >
          {submitting ? 'Creating PR...' : 'Push & Open PR'}
        </button>
      </div>

      {errorMessage && <div className="text-rose-400 font-mono text-[11px] break-words">{errorMessage}</div>}
      {prResult && (
        <div className="p-2 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-[11px] flex items-center justify-between gap-2">
          <span>
            PR #{prResult.number || 'created'} opened via {prResult.source === 'mcp' ? 'MCP backup' : 'PAT'}
          </span>
          {prResult.htmlUrl && (
            <a
              href={prResult.htmlUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-medium shrink-0"
            >
              View PR
            </a>
          )}
        </div>
      )}
    </div>
  );
}
