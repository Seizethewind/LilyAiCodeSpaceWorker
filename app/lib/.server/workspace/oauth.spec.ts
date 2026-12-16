import { describe, expect, it } from 'vitest';
import { buildCookie, issueWsTicket, sha256Base64Url, verifyWsTicket } from './auth';
import {
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  issueAuthorizationCode,
  validateOAuthRedirectUri,
  verifyAndConsumeAuthorizationCode,
} from './oauth';

const TEST_ENV = {
  WORKSPACE_SIGNING_SECRET: 'test-signing-secret-0123456789abcdef',
} as Partial<Env>;

describe('workspace OAuth & bridge tickets', () => {
  it('builds RFC 8414 & RFC 9728 metadata with app origin', () => {
    const authMeta = buildAuthorizationServerMetadata('https://bolt.example.com');
    const resourceMeta = buildProtectedResourceMetadata('https://bolt.example.com');

    expect(authMeta.authorization_endpoint).toBe('https://bolt.example.com/oauth/authorize');
    expect(authMeta.token_endpoint).toBe('https://bolt.example.com/oauth/token');
    expect(authMeta.registration_endpoint).toBe('https://bolt.example.com/oauth/register');
    expect(authMeta.code_challenge_methods_supported).toEqual(['S256']);
    expect(resourceMeta.resource).toBe('https://bolt.example.com/api/workspace/mcp');
    expect(resourceMeta.authorization_servers).toEqual(['https://bolt.example.com']);
  });

  it('validates redirect URIs safely while allowing HTTPS and localhost', () => {
    expect(validateOAuthRedirectUri('https://lily.example.com/callback', 'https://bolt.example.com')).toBe(
      'https://lily.example.com/callback',
    );
    expect(validateOAuthRedirectUri('http://localhost:8787/cb', 'https://bolt.example.com')).toBe(
      'http://localhost:8787/cb',
    );
    expect(() => validateOAuthRedirectUri('http://10.0.0.5/cb', 'https://bolt.example.com')).toThrow();
    expect(() => validateOAuthRedirectUri('http://example.com/cb', 'https://bolt.example.com')).toThrow();
  });

  it('issues and enforces single-use PKCE authorization codes', async () => {
    const verifier = 'a'.repeat(48);
    const challenge = await sha256Base64Url(verifier);
    const redirectUri = 'https://lily.example.com/oauth/callback';

    const code = await issueAuthorizationCode(TEST_ENV, {
      workspaceId: 'ws-123',
      scopes: ['files:read', 'files:write'],
      redirectUri,
      clientId: 'lilyai',
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
    });

    const badVerifier = await verifyAndConsumeAuthorizationCode(TEST_ENV, code, redirectUri, 'b'.repeat(48));
    expect(badVerifier.ok).toBe(false);

    const firstUse = await verifyAndConsumeAuthorizationCode(TEST_ENV, code, redirectUri, verifier);
    expect(firstUse.ok).toBe(true);

    if (firstUse.ok) {
      expect(firstUse.payload.workspaceId).toBe('ws-123');
    }

    const replayUse = await verifyAndConsumeAuthorizationCode(TEST_ENV, code, redirectUri, verifier);
    expect(replayUse.ok).toBe(false);
  });

  it('issues Partitioned HTTPS cookies and verifies signed WS tickets', async () => {
    const cookie = buildCookie('bolt_workspace_session', 'abc', {
      path: '/',
      maxAge: 3600,
      secure: true,
    });
    expect(cookie).toContain('SameSite=None');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Partitioned');

    const ticket = await issueWsTicket(TEST_ENV, { workspaceId: 'ws-999', epoch: 2 });
    const verified = await verifyWsTicket(ticket, TEST_ENV);

    expect(verified?.workspaceId).toBe('ws-999');
    expect(verified?.epoch).toBe(2);
  });
});
