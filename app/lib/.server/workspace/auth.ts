import { env as processEnv } from 'node:process';
import { resolvePersistentSecret } from './secret-vault';

export const ALL_WORKSPACE_SCOPES = [
  'files:read',
  'files:write',
  'shell:exec',
  'chat:trigger',
  'preview:read',
] as const;

export type WorkspaceScope = (typeof ALL_WORKSPACE_SCOPES)[number];

export interface SessionTokenPayload {
  type: 'session';
  workspaceId: string;
  epoch: number;
  iat: number;
  exp: number;
}

export interface ApiTokenPayload {
  type: 'api';
  workspaceId: string;
  scopes: WorkspaceScope[];
  epoch: number;
  iat: number;
  exp: number;
}

export interface WsTicketPayload {
  type: 'ws_ticket';
  workspaceId: string;
  epoch: number;
  iat: number;
  exp: number;
}

export interface CallbackStatePayload {
  type: 'state';
  id: string;
  nonceHash?: string;
  workspaceId: string;
  scopes: WorkspaceScope[];
  callbackUrl?: string;
  clientState?: string;
  iat: number;
  exp: number;
}

interface HandoffEntry {
  token: string;
  scopes: WorkspaceScope[];
  expiresAt: number;
}

const SESSION_COOKIE_NAME = 'bolt_workspace_session';
const NONCE_COOKIE_NAME = 'oauth_state_nonce';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;
const API_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;
const STATE_TTL_SECONDS = 60 * 10;
const HANDOFF_TTL_MS = 1000 * 60 * 5;
const MAX_CONSUMED_STATES = 2000;
const MAX_HANDOFF_ENTRIES = 500;

const globalAuthStore = globalThis as unknown as {
  __boltConsumedStates?: Map<string, number>;
  __boltTokenHandoffs?: Map<string, HandoffEntry>;
};

function getConsumedStatesMap(): Map<string, number> {
  if (!globalAuthStore.__boltConsumedStates) {
    globalAuthStore.__boltConsumedStates = new Map();
  }

  return globalAuthStore.__boltConsumedStates;
}

function getHandoffMap(): Map<string, HandoffEntry> {
  if (!globalAuthStore.__boltTokenHandoffs) {
    globalAuthStore.__boltTokenHandoffs = new Map();
  }

  return globalAuthStore.__boltTokenHandoffs;
}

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

export async function getSigningSecret(env?: Partial<Env>): Promise<string> {
  return resolvePersistentSecret(env, 'WORKSPACE_SIGNING_SECRET');
}

export async function getCallbackSecret(env?: Partial<Env>): Promise<string> {
  return resolvePersistentSecret(env, 'WORKSPACE_CALLBACK_SECRET', 'WORKSPACE_SIGNING_SECRET');
}

async function importHmacKey(secret: string, usage: KeyUsage[]): Promise<CryptoKey> {
  const encoder = new TextEncoder();

  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, usage);
}

export async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));

  return toBase64Url(new Uint8Array(digest));
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bytesA = new TextEncoder().encode(a);
  const bytesB = new TextEncoder().encode(b);

  if (bytesA.length !== bytesB.length) {
    return false;
  }

  let diff = 0;

  for (let i = 0; i < bytesA.length; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }

  return diff === 0;
}

export async function signToken<T extends object>(payload: T, secret: string): Promise<string> {
  const encodedPayload = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(encodedPayload));

  return `${encodedPayload}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function verifyToken<T extends { exp?: number }>(token: string, secret: string): Promise<T | null> {
  const parts = token.split('.');

  if (parts.length !== 2) {
    return null;
  }

  const [encodedPayload, encodedSig] = parts;

  if (!encodedPayload || !encodedSig) {
    return null;
  }

  try {
    const key = await importHmacKey(secret, ['verify']);
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      fromBase64Url(encodedSig),
      new TextEncoder().encode(encodedPayload),
    );

    if (!valid) {
      return null;
    }

    const decoded = new TextDecoder().decode(fromBase64Url(encodedPayload));
    const parsed = JSON.parse(decoded) as T;

    if (typeof parsed.exp === 'number' && parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

export function generateRandomToken(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);

  return toBase64Url(bytes);
}

export function parseScopes(input?: unknown): WorkspaceScope[] {
  if (!Array.isArray(input)) {
    return [...ALL_WORKSPACE_SCOPES];
  }

  const valid = input.filter(
    (item): item is WorkspaceScope =>
      typeof item === 'string' && (ALL_WORKSPACE_SCOPES as readonly string[]).includes(item),
  );

  return valid.length > 0 ? Array.from(new Set(valid)) : [...ALL_WORKSPACE_SCOPES];
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();

  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0';
}

function hasHttpsSignal(request: Request): boolean {
  const forwardedProto = (request.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();

  if (forwardedProto === 'https') {
    return true;
  }

  const cfVisitor = request.headers.get('cf-visitor') || '';

  if (cfVisitor.includes('"https"')) {
    return true;
  }

  const origin = request.headers.get('origin') || '';
  const referer = request.headers.get('referer') || '';

  return origin.startsWith('https://') || referer.startsWith('https://');
}

export function getAppOrigin(request: Request, env?: Partial<Env>): string {
  const httpsSignal = hasHttpsSignal(request);
  const forwardedHost = (request.headers.get('x-forwarded-host') || '').split(',')[0].trim();

  if (forwardedHost) {
    const proto = httpsSignal || !isLoopbackHost(forwardedHost.split(':')[0]) ? 'https' : 'http';

    try {
      return new URL(`${proto}://${forwardedHost}`).origin;
    } catch {
      // fall through
    }
  }

  const reqUrl = new URL(request.url);

  if (!isLoopbackHost(reqUrl.hostname)) {
    const proto = reqUrl.protocol === 'https:' || httpsSignal ? 'https:' : 'https:';

    return `${proto}//${reqUrl.host}`;
  }

  const configured = (env?.APP_URL || processEnv?.APP_URL || '').trim().replace(/\/+$/, '');

  if (configured && configured !== 'MY_APP_URL') {
    try {
      return new URL(configured).origin;
    } catch {
      // fall through to request origin
    }
  }

  return reqUrl.origin;
}

export function isSecureRequest(request: Request, env?: Partial<Env>): boolean {
  const origin = getAppOrigin(request, env);

  return origin.startsWith('https://') || hasHttpsSignal(request);
}

export function validateMutationOrigin(request: Request, env?: Partial<Env>): boolean {
  const origin = request.headers.get('origin');
  const expectedOrigin = getAppOrigin(request, env);
  const requestOrigin = new URL(request.url).origin;

  if (origin) {
    return origin === expectedOrigin || origin === requestOrigin;
  }

  const referer = request.headers.get('referer');

  if (referer) {
    try {
      const refOrigin = new URL(referer).origin;

      return refOrigin === expectedOrigin || refOrigin === requestOrigin;
    } catch {
      return false;
    }
  }

  return request.headers.get('x-requested-with') === 'XMLHttpRequest';
}

export function validateCallbackUrl(rawUrl: string | undefined, appOrigin: string): string | undefined {
  if (!rawUrl || !rawUrl.trim()) {
    return undefined;
  }

  let parsed: URL;

  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid callbackUrl format.');
  }

  if (parsed.origin === appOrigin) {
    return parsed.toString();
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('External callbackUrl must use https://.');
  }

  const host = parsed.hostname.toLowerCase();

  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error('Private or loopback callbackUrl addresses are not allowed.');
  }

  return parsed.toString();
}

export function parseCookies(request: Request): Record<string, string> {
  const cookieHeader = request.headers.get('cookie') || '';
  const cookies: Record<string, string> = {};

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');

    if (eqIndex === -1) {
      continue;
    }

    const name = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1).trim();

    if (name) {
      cookies[name] = decodeURIComponent(value);
    }
  }

  return cookies;
}

export function buildCookie(
  name: string,
  value: string,
  options: { path: string; maxAge: number; secure: boolean },
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path}`,
    `Max-Age=${options.maxAge}`,
    'HttpOnly',
  ];

  if (options.secure) {
    parts.push('SameSite=None', 'Secure', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  return parts.join('; ');
}

export async function createCallbackHandshake(
  request: Request,
  env: Partial<Env>,
  options: { workspaceId?: string; scopes?: WorkspaceScope[]; callbackUrl?: string; clientState?: string },
) {
  const appOrigin = getAppOrigin(request, env);
  const workspaceId = options.workspaceId?.trim() || crypto.randomUUID();
  const scopes = parseScopes(options.scopes);
  const callbackUrl = validateCallbackUrl(options.callbackUrl, appOrigin);
  const clientState = options.clientState?.trim() || undefined;
  const nonce = generateRandomToken(24);
  const nonceHash = await sha256Base64Url(nonce);
  const now = Math.floor(Date.now() / 1000);

  const statePayload: CallbackStatePayload = {
    type: 'state',
    id: generateRandomToken(16),
    nonceHash,
    workspaceId,
    scopes,
    ...(callbackUrl ? { callbackUrl } : {}),
    ...(clientState ? { clientState } : {}),
    iat: now,
    exp: now + STATE_TTL_SECONDS,
  };

  const state = await signToken(statePayload, await getSigningSecret(env));
  const callbackSig = await sha256Base64Url(`${state}:${await getCallbackSecret(env)}`);
  const callbackEndpoint = `${appOrigin}/auth/callback?state=${encodeURIComponent(state)}&sig=${encodeURIComponent(callbackSig)}`;

  const secure = isSecureRequest(request, env);
  const nonceCookie = buildCookie(NONCE_COOKIE_NAME, nonce, {
    path: '/auth/callback',
    maxAge: STATE_TTL_SECONDS,
    secure,
  });

  return {
    workspaceId,
    scopes,
    state,
    authUrl: callbackEndpoint,
    redirectUri: `${appOrigin}/auth/callback`,
    nonceCookie,
  };
}

function markStateConsumed(stateId: string, expSeconds: number): boolean {
  const store = getConsumedStatesMap();
  const now = Math.floor(Date.now() / 1000);

  for (const [key, exp] of store.entries()) {
    if (exp < now) {
      store.delete(key);
    }
  }

  if (store.has(stateId)) {
    return false;
  }

  if (store.size >= MAX_CONSUMED_STATES) {
    const oldestKey = store.keys().next().value;

    if (oldestKey) {
      store.delete(oldestKey);
    }
  }

  store.set(stateId, expSeconds);

  return true;
}

export async function verifyCallbackState(
  request: Request,
  env: Partial<Env>,
  stateToken: string,
  sigParam?: string | null,
  options?: { allowMissingNonce?: boolean },
): Promise<{ ok: true; state: CallbackStatePayload; hasNonceCookie: boolean } | { ok: false; error: string }> {
  const state = await verifyToken<CallbackStatePayload>(stateToken, await getSigningSecret(env));

  if (!state || state.type !== 'state') {
    return { ok: false, error: 'Invalid or expired callback state.' };
  }

  if (sigParam) {
    const expectedSig = await sha256Base64Url(`${stateToken}:${await getCallbackSecret(env)}`);

    if (!constantTimeEqual(sigParam, expectedSig)) {
      return { ok: false, error: 'Invalid callback signature.' };
    }
  }

  const cookies = parseCookies(request);
  const nonce = cookies[NONCE_COOKIE_NAME];

  if (!nonce) {
    if (options?.allowMissingNonce && sigParam) {
      return { ok: true, state, hasNonceCookie: false };
    }

    return { ok: false, error: 'Missing browser state binding cookie.' };
  }

  if (state.nonceHash) {
    const nonceHash = await sha256Base64Url(nonce);

    if (!constantTimeEqual(nonceHash, state.nonceHash)) {
      return { ok: false, error: 'Callback nonce verification failed.' };
    }
  }

  if (!markStateConsumed(state.id, state.exp)) {
    return { ok: false, error: 'Callback state already consumed.' };
  }

  return { ok: true, state, hasNonceCookie: true };
}

export async function verifyExternalCallbackPayload(
  env: Partial<Env>,
  payload: { workspaceId: string; timestamp: number; scopes?: WorkspaceScope[]; signature: string },
): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);

  if (!Number.isFinite(payload.timestamp) || Math.abs(now - payload.timestamp) > 300) {
    return false;
  }

  const scopes = parseScopes(payload.scopes);
  const message = `${payload.workspaceId}:${payload.timestamp}:${scopes.join(',')}`;
  const key = await importHmacKey(await getCallbackSecret(env), ['sign']);
  const expectedMac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  const expectedHex = Array.from(new Uint8Array(expectedMac))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  return (
    constantTimeEqual(payload.signature.toLowerCase(), expectedHex) ||
    constantTimeEqual(payload.signature, toBase64Url(new Uint8Array(expectedMac)))
  );
}

export async function issueSessionAndApiToken(
  request: Request,
  env: Partial<Env>,
  options: { workspaceId: string; scopes: WorkspaceScope[]; epoch: number },
) {
  const now = Math.floor(Date.now() / 1000);
  const secret = await getSigningSecret(env);

  const sessionPayload: SessionTokenPayload = {
    type: 'session',
    workspaceId: options.workspaceId,
    epoch: options.epoch,
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };

  const apiPayload: ApiTokenPayload = {
    type: 'api',
    workspaceId: options.workspaceId,
    scopes: options.scopes,
    epoch: options.epoch,
    iat: now,
    exp: now + API_TOKEN_TTL_SECONDS,
  };

  const sessionToken = await signToken(sessionPayload, secret);
  const apiToken = `bolt_ws_${await signToken(apiPayload, secret)}`;
  const secure = isSecureRequest(request, env);

  const sessionCookie = buildCookie(SESSION_COOKIE_NAME, sessionToken, {
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
    secure,
  });

  const clearNonceCookie = buildCookie(NONCE_COOKIE_NAME, '', {
    path: '/auth/callback',
    maxAge: 0,
    secure,
  });

  return {
    sessionCookie,
    clearNonceCookie,
    apiToken,
    expiresAt: apiPayload.exp,
  };
}

export function storeOneTimeHandoff(workspaceId: string, token: string, scopes: WorkspaceScope[], expiresAt: number) {
  const map = getHandoffMap();
  const now = Date.now();

  for (const [key, entry] of map.entries()) {
    if (entry.expiresAt < now) {
      map.delete(key);
    }
  }

  if (map.size >= MAX_HANDOFF_ENTRIES) {
    const oldest = map.keys().next().value;

    if (oldest) {
      map.delete(oldest);
    }
  }

  map.set(workspaceId, {
    token,
    scopes,
    expiresAt: Math.min(now + HANDOFF_TTL_MS, expiresAt * 1000),
  });
}

export function consumeOneTimeHandoff(workspaceId: string): HandoffEntry | null {
  const map = getHandoffMap();
  const entry = map.get(workspaceId);

  if (!entry) {
    return null;
  }

  map.delete(workspaceId);

  if (entry.expiresAt < Date.now()) {
    return null;
  }

  return entry;
}

export async function verifySessionFromRequest(
  request: Request,
  env?: Partial<Env>,
): Promise<SessionTokenPayload | null> {
  const cookies = parseCookies(request);
  const raw = cookies[SESSION_COOKIE_NAME];

  if (!raw) {
    return null;
  }

  const parsed = await verifyToken<SessionTokenPayload>(raw, await getSigningSecret(env));

  if (!parsed || parsed.type !== 'session') {
    return null;
  }

  return parsed;
}

export async function verifyApiBearerToken(request: Request, env?: Partial<Env>): Promise<ApiTokenPayload | null> {
  const authHeader = request.headers.get('authorization') || '';

  if (!authHeader.startsWith('Bearer ')) {
    return null;
  }

  const raw = authHeader.slice(7).trim();

  if (!raw.startsWith('bolt_ws_')) {
    return null;
  }

  const parsed = await verifyToken<ApiTokenPayload>(raw.slice('bolt_ws_'.length), await getSigningSecret(env));

  if (!parsed || parsed.type !== 'api') {
    return null;
  }

  return parsed;
}

export async function issueWsTicket(
  env: Partial<Env>,
  options: { workspaceId: string; epoch: number },
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: WsTicketPayload = {
    type: 'ws_ticket',
    workspaceId: options.workspaceId,
    epoch: options.epoch,
    iat: now,
    exp: now + 600,
  };

  return signToken(payload, await getSigningSecret(env));
}

export async function verifyWsTicket(
  token: string | null | undefined,
  env?: Partial<Env>,
): Promise<WsTicketPayload | null> {
  if (!token || !token.trim()) {
    return null;
  }

  const parsed = await verifyToken<WsTicketPayload>(token.trim(), await getSigningSecret(env));

  if (!parsed || parsed.type !== 'ws_ticket') {
    return null;
  }

  return parsed;
}

export function clearSessionCookie(request: Request, env?: Partial<Env>): string {
  return buildCookie(SESSION_COOKIE_NAME, '', {
    path: '/',
    maxAge: 0,
    secure: isSecureRequest(request, env),
  });
}
