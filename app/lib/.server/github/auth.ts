import { env as processEnv } from 'node:process';
import { buildCookie, isSecureRequest, parseCookies } from '~/lib/.server/workspace/auth';
import { resolvePersistentSecret } from '~/lib/.server/workspace/secret-vault';

export interface GithubAuthResolution {
  token: string;
  source: 'session' | 'env' | 'none';
}

const GITHUB_PAT_COOKIE_NAME = 'bolt_github_pat';
const GITHUB_PAT_TTL_SECONDS = 60 * 60 * 24 * 30;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';

  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

async function deriveAesKey(secret: string, usage: KeyUsage[]): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`github-pat:${secret}`));

  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, usage);
}

export async function sealGithubPatCookie(request: Request, env: Partial<Env>, pat: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = await resolvePersistentSecret(env, 'WORKSPACE_SIGNING_SECRET');
  const key = await deriveAesKey(secret, ['encrypt']);
  const payload = JSON.stringify({
    pat: pat.trim(),
    exp: Math.floor(Date.now() / 1000) + GITHUB_PAT_TTL_SECONDS,
  });

  const cipherBuffer = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(payload));

  const sealed = `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipherBuffer))}`;

  return buildCookie(GITHUB_PAT_COOKIE_NAME, sealed, {
    path: '/',
    maxAge: GITHUB_PAT_TTL_SECONDS,
    secure: isSecureRequest(request, env),
  });
}

export function clearGithubPatCookie(request: Request, env?: Partial<Env>): string {
  return buildCookie(GITHUB_PAT_COOKIE_NAME, '', {
    path: '/',
    maxAge: 0,
    secure: isSecureRequest(request, env),
  });
}

async function readSessionGithubPat(request: Request, env?: Partial<Env>): Promise<string> {
  const cookies = parseCookies(request);
  const raw = cookies[GITHUB_PAT_COOKIE_NAME];

  if (!raw) {
    return '';
  }

  const parts = raw.split('.');

  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return '';
  }

  try {
    const iv = fromBase64Url(parts[0]);
    const cipherBytes = fromBase64Url(parts[1]);
    const secret = await resolvePersistentSecret(env, 'WORKSPACE_SIGNING_SECRET');
    const key = await deriveAesKey(secret, ['decrypt']);
    const plainBuffer = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipherBytes);
    const parsed = JSON.parse(new TextDecoder().decode(plainBuffer)) as { pat?: string; exp?: number };

    if (typeof parsed.exp === 'number' && parsed.exp < Math.floor(Date.now() / 1000)) {
      return '';
    }

    return typeof parsed.pat === 'string' ? parsed.pat.trim() : '';
  } catch {
    return '';
  }
}

export async function resolveGithubAuth(request?: Request | null, env?: Partial<Env>): Promise<GithubAuthResolution> {
  if (request) {
    const sessionPat = await readSessionGithubPat(request, env);

    if (sessionPat) {
      return { token: sessionPat, source: 'session' };
    }
  }

  const envToken = (env?.GITHUB_TOKEN || processEnv?.GITHUB_TOKEN || '').trim();

  if (envToken) {
    return { token: envToken, source: 'env' };
  }

  return { token: '', source: 'none' };
}
