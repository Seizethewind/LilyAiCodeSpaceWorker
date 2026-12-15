import { githubFetch, sanitizeSafeRepoPath } from './api';

export interface ImportedRepoFile {
  path: string;
  content: string;
  encoding: 'utf-8' | 'base64';
}

export interface GithubImportResult {
  owner: string;
  repo: string;
  ref: string;
  files: ImportedRepoFile[];
  skipped: number;
  source?: 'pat' | 'mcp';
}

export interface GithubPrFileInput {
  path: string;
  content: string;
  encoding?: 'utf-8' | 'base64';
}

export interface GithubCreatePrInput {
  owner: string;
  repo: string;
  base?: string;
  head: string;
  title: string;
  body?: string;
  commitMessage?: string;
  files: GithubPrFileInput[];
}

export interface GithubPullRequestResult {
  number: number;
  htmlUrl: string;
  title: string;
  head: string;
  base: string;
  state: string;
  commitSha?: string;
  source?: 'pat' | 'mcp';
}

const MAX_IMPORT_FILES = 120;
const MAX_BLOB_BYTES = 1_500_000;
const MAX_IMPORT_TOTAL_BYTES = 10_000_000;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function decodeBase64Blob(base64Raw: string): { content: string; encoding: 'utf-8' | 'base64' } {
  const clean = base64Raw.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  try {
    return { content: utf8Decoder.decode(bytes), encoding: 'utf-8' };
  } catch {
    return { content: clean, encoding: 'base64' };
  }
}

export async function importGithubRepoTree(
  token: string,
  options: { owner: string; repo: string; ref?: string; pathPrefix?: string; targetDir?: string },
): Promise<GithubImportResult> {
  const repoInfo = await githubFetch<{ default_branch: string }>(
    token,
    `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}`,
  );
  const ref = options.ref?.trim() || repoInfo.default_branch || 'main';
  const treeResp = await githubFetch<{
    tree: Array<{ path: string; type: string; sha: string; size?: number }>;
  }>(
    token,
    `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
  );

  const prefix = (options.pathPrefix || '').replace(/^\/+|\/+$/g, '');
  const targetDir = (options.targetDir || '').replace(/^\/+|\/+$/g, '');

  const candidates = (treeResp.tree || []).filter((item) => {
    if (item.type !== 'blob') {
      return false;
    }

    const safe = sanitizeSafeRepoPath(item.path);

    if (!safe) {
      return false;
    }

    if (prefix && safe !== prefix && !safe.startsWith(`${prefix}/`)) {
      return false;
    }

    return (item.size ?? 0) <= MAX_BLOB_BYTES;
  });

  const selected = candidates.slice(0, MAX_IMPORT_FILES);
  const files: ImportedRepoFile[] = [];
  let totalBytes = 0;
  let skipped = Math.max(0, candidates.length - selected.length);

  for (let i = 0; i < selected.length; i += 8) {
    const batch = selected.slice(i, i + 8);
    const blobs = await Promise.all(
      batch.map(async (item) => {
        if (totalBytes + (item.size ?? 0) > MAX_IMPORT_TOTAL_BYTES) {
          skipped += 1;
          return null;
        }

        const blob = await githubFetch<{ content?: string; size?: number }>(
          token,
          `/repos/${encodeURIComponent(options.owner)}/${encodeURIComponent(options.repo)}/git/blobs/${item.sha}`,
        );

        totalBytes += blob.size ?? item.size ?? 0;

        const decoded = decodeBase64Blob(blob.content || '');
        const rel = prefix && item.path.startsWith(`${prefix}/`) ? item.path.slice(prefix.length + 1) : item.path;

        return { path: targetDir ? `${targetDir}/${rel}` : rel, content: decoded.content, encoding: decoded.encoding };
      }),
    );

    for (const file of blobs) {
      if (file) {
        files.push(file);
      }
    }
  }

  return { owner: options.owner, repo: options.repo, ref, files, skipped, source: 'pat' };
}

export async function createGithubAtomicPullRequest(
  token: string,
  input: GithubCreatePrInput,
): Promise<GithubPullRequestResult> {
  if (!input.head.trim() || !input.title.trim() || input.files.length === 0) {
    throw new Error('Branch name, PR title, and at least one file are required.');
  }

  const repoMeta = await githubFetch<{ default_branch: string }>(
    token,
    `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}`,
  );
  const base = input.base?.trim() || repoMeta.default_branch || 'main';
  const head = input.head.trim().replace(/^refs\/heads\//, '');

  const baseRef = await githubFetch<{ object: { sha: string } }>(
    token,
    `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/ref/heads/${encodeURIComponent(base)}`,
  );
  const baseCommitSha = baseRef.object.sha;

  const baseCommit = await githubFetch<{ tree: { sha: string } }>(
    token,
    `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/commits/${baseCommitSha}`,
  );

  const treeEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];

  for (let i = 0; i < input.files.length; i += 6) {
    const chunk = input.files.slice(i, i + 6);
    const created = await Promise.all(
      chunk.map(async (file) => {
        const safePath = sanitizeSafeRepoPath(file.path);

        if (!safePath) {
          throw new Error(`Invalid file path for commit: ${file.path}`);
        }

        const blob = await githubFetch<{ sha: string }>(
          token,
          `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/blobs`,
          {
            method: 'POST',
            body: JSON.stringify({
              content: file.content,
              encoding: file.encoding === 'base64' ? 'base64' : 'utf-8',
            }),
          },
        );

        return { path: safePath, mode: '100644' as const, type: 'blob' as const, sha: blob.sha };
      }),
    );
    treeEntries.push(...created);
  }

  const newTree = await githubFetch<{ sha: string }>(
    token,
    `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/trees`,
    { method: 'POST', body: JSON.stringify({ base_tree: baseCommit.tree.sha, tree: treeEntries }) },
  );

  const newCommit = await githubFetch<{ sha: string }>(
    token,
    `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/commits`,
    {
      method: 'POST',
      body: JSON.stringify({
        message: input.commitMessage?.trim() || input.title.trim(),
        tree: newTree.sha,
        parents: [baseCommitSha],
      }),
    },
  );

  await githubFetch(token, `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/git/refs`, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${head}`, sha: newCommit.sha }),
  });

  const pr = await githubFetch<{ number: number; html_url: string; title: string; state: string }>(
    token,
    `/repos/${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}/pulls`,
    {
      method: 'POST',
      body: JSON.stringify({ title: input.title.trim(), head, base, body: input.body?.trim() || '' }),
    },
  );

  return {
    number: pr.number,
    htmlUrl: pr.html_url,
    title: pr.title,
    head,
    base,
    state: pr.state,
    commitSha: newCommit.sha,
    source: 'pat',
  };
}
