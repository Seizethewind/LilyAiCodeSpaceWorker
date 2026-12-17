import {
  ALL_WORKSPACE_SCOPES,
  constantTimeEqual,
  generateRandomToken,
  getSigningSecret,
  parseScopes,
  sha256Base64Url,
  signToken,
  verifyToken,
  type WorkspaceScope,
} from './auth';

export interface OAuthAuthCodePayload {
  type: 'oauth_code';
  jti: string;
  workspaceId: string;
  scopes: WorkspaceScope[];
  redirectUri: string;
  clientId: string;
  codeChallenge?: string;
  codeChallengeMethod?: 'S256' | 'plain';
  iat: number;
  exp: number;
}

const AUTH_CODE_TTL_SECONDS = 120;
const globalOAuthStore = globalThis as unknown as { __boltConsumedOAuthCodes?: Map<string, number> };

function getDevConsumedCodes(): Map<string, number> {
  if (!globalOAuthStore.__boltConsumedOAuthCodes) {
    globalOAuthStore.__boltConsumedOAuthCodes = new Map();
  }

  return globalOAuthStore.__boltConsumedOAuthCodes;
}

export function validateOAuthRedirectUri(rawUri: string | null | undefined, appOrigin: string): string {
  if (!rawUri || !rawUri.trim()) {
    throw new Error('Missing required redirect_uri.');
  }

  const parsed = new URL(rawUri.trim());

  if (parsed.origin === appOrigin) {
    return parsed.toString();
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';

  if (isLoopback && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return parsed.toString();
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('redirect_uri must use https:// (or localhost for local development).');
  }

  if (
    host === '0.0.0.0' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error('Private network redirect_uri addresses are not allowed.');
  }

  return parsed.toString();
}

export function parseOAuthScopes(rawScope?: string | null): WorkspaceScope[] {
  if (!rawScope || !rawScope.trim()) {
    return [...ALL_WORKSPACE_SCOPES];
  }

  const parts = rawScope.split(/[\s,]+/).filter(Boolean);

  return parseScopes(parts);
}

export function buildAuthorizationServerMetadata(appOrigin: string) {
  return {
    issuer: appOrigin,
    authorization_endpoint: `${appOrigin}/oauth/authorize`,
    token_endpoint: `${appOrigin}/oauth/token`,
    registration_endpoint: `${appOrigin}/oauth/register`,
    scopes_supported: [...ALL_WORKSPACE_SCOPES],
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
  };
}

export function buildProtectedResourceMetadata(appOrigin: string, resourcePath = '/api/workspace/mcp') {
  const normalizedPath = resourcePath.startsWith('/') ? resourcePath : `/${resourcePath}`;

  return {
    resource: `${appOrigin}${normalizedPath}`,
    authorization_servers: [appOrigin],
    scopes_supported: [...ALL_WORKSPACE_SCOPES],
    bearer_methods_supported: ['header'],
  };
}

export async function issueAuthorizationCode(
  env: Partial<Env>,
  options: {
    workspaceId: string;
    scopes: WorkspaceScope[];
    redirectUri: string;
    clientId: string;
    codeChallenge?: string;
    codeChallengeMethod?: 'S256' | 'plain';
  },
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: OAuthAuthCodePayload = {
    type: 'oauth_code',
    jti: generateRandomToken(16),
    workspaceId: options.workspaceId,
    scopes: options.scopes,
    redirectUri: options.redirectUri,
    clientId: options.clientId,
    ...(options.codeChallenge ? { codeChallenge: options.codeChallenge } : {}),
    ...(options.codeChallengeMethod ? { codeChallengeMethod: options.codeChallengeMethod } : {}),
    iat: now,
    exp: now + AUTH_CODE_TTL_SECONDS,
  };

  return signToken(payload, await getSigningSecret(env));
}

async function markCodeConsumed(env: Partial<Env>, workspaceId: string, jti: string, exp: number): Promise<boolean> {
  if (
    typeof WebSocketPair !== 'undefined' &&
    env.WORKSPACE_BRIDGE &&
    typeof env.WORKSPACE_BRIDGE.idFromName === 'function'
  ) {
    try {
      const stub = env.WORKSPACE_BRIDGE.get(env.WORKSPACE_BRIDGE.idFromName(workspaceId));
      const res = await stub.fetch('https://bridge.internal/oauth/consume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jti, exp }),
      });

      if (res.status === 409) {
        return false;
      }

      if (res.ok) {
        return true;
      }
    } catch {
      // fall through to isolate memory replay map on transient DO error
    }
  }

  const store = getDevConsumedCodes();
  const now = Math.floor(Date.now() / 1000);

  for (const [key, keyExp] of store.entries()) {
    if (keyExp < now) {
      store.delete(key);
    }
  }

  if (store.has(jti)) {
    return false;
  }

  store.set(jti, exp);

  return true;
}

export async function verifyAndConsumeAuthorizationCode(
  env: Partial<Env>,
  code: string,
  redirectUri: string | undefined,
  codeVerifier: string | undefined,
): Promise<{ ok: true; payload: OAuthAuthCodePayload } | { ok: false; error: string }> {
  const parsed = await verifyToken<OAuthAuthCodePayload>(code.trim(), await getSigningSecret(env));

  if (!parsed || parsed.type !== 'oauth_code') {
    return { ok: false, error: 'Invalid or expired authorization code.' };
  }

  if (redirectUri && parsed.redirectUri !== redirectUri) {
    return { ok: false, error: 'redirect_uri mismatch.' };
  }

  if (parsed.codeChallenge) {
    if (!codeVerifier || codeVerifier.length < 43 || codeVerifier.length > 128) {
      return { ok: false, error: 'Missing or invalid PKCE code_verifier.' };
    }

    const method = parsed.codeChallengeMethod || 'S256';
    const computed = method === 'S256' ? await sha256Base64Url(codeVerifier) : codeVerifier;

    if (!constantTimeEqual(computed, parsed.codeChallenge)) {
      return { ok: false, error: 'PKCE verification failed.' };
    }
  }

  const fresh = await markCodeConsumed(env, parsed.workspaceId, parsed.jti, parsed.exp);

  if (!fresh) {
    return { ok: false, error: 'Authorization code has already been used.' };
  }

  return { ok: true, payload: parsed };
}
