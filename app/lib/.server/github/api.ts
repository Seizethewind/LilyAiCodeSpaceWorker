export interface GithubUserInfo {
  login: string;
  name?: string | null;
  avatarUrl?: string;
}

export interface GithubRepoSummary {
  fullName: string;
  owner: string;
  name: string;
  defaultBranch: string;
  private: boolean;
  description?: string | null;
  updatedAt?: string;
}

const GITHUB_API_BASE = 'https://api.github.com';
const VALID_SLUG_RE = /^[a-zA-Z0-9._-]+$/;

export function parseRepoRef(rawOwnerOrSlug: string, rawRepo?: string): { owner: string; repo: string } {
  const cleaned = rawOwnerOrSlug
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');

  const [ownerPart, repoPart] = rawRepo?.trim() ? [cleaned, rawRepo.trim()] : cleaned.split('/');

  if (!ownerPart || !repoPart || !VALID_SLUG_RE.test(ownerPart) || !VALID_SLUG_RE.test(repoPart)) {
    throw new Error('Provide a valid GitHub repository as owner/repo.');
  }

  return { owner: ownerPart, repo: repoPart };
}

export function sanitizeSafeRepoPath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();

  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    return null;
  }

  if (normalized === '.git' || normalized.startsWith('.git/') || normalized.startsWith('node_modules/')) {
    return null;
  }

  return normalized;
}

export async function githubFetch<T>(token: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${GITHUB_API_BASE}${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': 'bolt-workspace-github',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
    signal: AbortSignal.timeout(25_000),
  });

  const text = await response.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};

  if (!response.ok) {
    const detail = typeof data.message === 'string' ? data.message : `GitHub API error (${response.status})`;
    throw new Error(detail);
  }

  return data as unknown as T;
}

export async function fetchGithubUser(token: string): Promise<GithubUserInfo> {
  const data = await githubFetch<{ login: string; name?: string | null; avatar_url?: string }>(token, '/user');

  return { login: data.login, name: data.name, avatarUrl: data.avatar_url };
}

export async function listGithubRepos(token: string, query = ''): Promise<GithubRepoSummary[]> {
  const repos = await githubFetch<
    Array<{
      full_name: string;
      name: string;
      owner: { login: string };
      default_branch: string;
      private: boolean;
      description?: string | null;
      updated_at?: string;
    }>
  >(token, '/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member');

  const q = query.trim().toLowerCase();

  return repos
    .filter((r) => !q || r.full_name.toLowerCase().includes(q) || (r.description || '').toLowerCase().includes(q))
    .map((r) => ({
      fullName: r.full_name,
      owner: r.owner.login,
      name: r.name,
      defaultBranch: r.default_branch,
      private: r.private,
      description: r.description,
      updatedAt: r.updated_at,
    }));
}

export async function listGithubBranches(token: string, owner: string, repo: string): Promise<string[]> {
  const branches = await githubFetch<Array<{ name: string }>>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=50`,
  );

  return branches.map((b) => b.name);
}
