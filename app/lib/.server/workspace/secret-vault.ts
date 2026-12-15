import { env as processEnv } from 'node:process';

export type PersistentSecretName = 'WORKSPACE_SIGNING_SECRET' | 'WORKSPACE_CALLBACK_SECRET';

const ALLOWED_SECRET_NAMES = new Set<string>(['WORKSPACE_SIGNING_SECRET', 'WORKSPACE_CALLBACK_SECRET']);
const SYSTEM_VAULT_ID = '__bolt_system_secrets__';

const globalVaultStore = globalThis as unknown as {
  __boltPersistentSecrets?: Map<string, string>;
};

function getIsolateSecretCache(): Map<string, string> {
  if (!globalVaultStore.__boltPersistentSecrets) {
    globalVaultStore.__boltPersistentSecrets = new Map();
  }

  return globalVaultStore.__boltPersistentSecrets;
}

function generateSecretToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);

  let binary = '';

  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function isDevRuntime(): boolean {
  return Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
}

function hasDurableObjectVault(env?: Partial<Env>): env is Partial<Env> & { WORKSPACE_BRIDGE: DurableObjectNamespace } {
  return Boolean(!isDevRuntime() && env?.WORKSPACE_BRIDGE && typeof env.WORKSPACE_BRIDGE.idFromName === 'function');
}

export async function resolvePersistentSecret(
  env: Partial<Env> | undefined,
  name: PersistentSecretName,
  fallbackName?: PersistentSecretName,
): Promise<string> {
  const direct = (env?.[name] || processEnv?.[name] || '').trim();

  if (direct) {
    return direct;
  }

  if (fallbackName) {
    const fallbackDirect = (env?.[fallbackName] || processEnv?.[fallbackName] || '').trim();

    if (fallbackDirect) {
      return fallbackDirect;
    }
  }

  const targetName = fallbackName || name;
  const cache = getIsolateSecretCache();
  const cached = cache.get(targetName);

  if (cached) {
    return cached;
  }

  if (hasDurableObjectVault(env)) {
    try {
      const stub = env.WORKSPACE_BRIDGE.get(env.WORKSPACE_BRIDGE.idFromName(SYSTEM_VAULT_ID));
      const res = await stub.fetch('https://bridge.internal/secret/ensure', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: targetName }),
      });

      if (res.ok) {
        const data = (await res.json()) as { value?: unknown };

        if (typeof data.value === 'string' && data.value.trim()) {
          cache.set(targetName, data.value.trim());
          return data.value.trim();
        }
      }
    } catch {
      // fall through to isolate-level CSPRNG fallback
    }
  }

  const generated = generateSecretToken();
  cache.set(targetName, generated);

  return generated;
}

export async function handleDoSecretEnsure(
  storage: DurableObjectStorage,
  cache: Map<string, string>,
  request: Request,
): Promise<Response> {
  const body = await request.json<{ name?: unknown }>().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';

  if (!ALLOWED_SECRET_NAMES.has(name)) {
    return new Response(JSON.stringify({ error: 'Unsupported secret key.' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let value = cache.get(name);

  if (!value) {
    const storageKey = `secret:${name}`;
    value = await storage.get<string>(storageKey);

    if (!value) {
      value = generateSecretToken();
      await storage.put(storageKey, value);
    }

    cache.set(name, value);
  }

  return new Response(JSON.stringify({ value }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}
