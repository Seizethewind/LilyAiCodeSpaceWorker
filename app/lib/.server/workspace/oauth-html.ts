import { type WorkspaceScope } from './auth';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderOAuthConsentHtml(options: {
  clientId: string;
  redirectUri: string;
  workspaceId: string;
  scopes: WorkspaceScope[];
  state?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
}): string {
  let destinationOrigin = options.redirectUri;

  try {
    destinationOrigin = new URL(options.redirectUri).origin;
  } catch {
    // keep raw string
  }

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Authorize Workspace Access</title>
  </head>
  <body style="font-family: Inter, system-ui, sans-serif; background: #0f1117; color: #f3f4f6; margin: 0; padding: 24px;">
    <main style="max-width: 460px; margin: 48px auto; padding: 24px; background: #161922; border: 1px solid #262b36; border-radius: 10px;">
      <h1 style="margin: 0 0 8px; font-size: 18px; font-weight: 600;">Authorize External AI Client</h1>
      <p style="margin: 0 0 18px; color: #9ca3af; font-size: 13px; line-height: 1.5;">
        Allow <strong style="color: #f3f4f6;">${escapeHtml(options.clientId)}</strong> (${escapeHtml(destinationOrigin)}) to access your active Bolt workspace.
      </p>
      <div style="margin-bottom: 16px; padding: 12px; background: #0f1117; border: 1px solid #262b36; border-radius: 8px; font-size: 12px;">
        <div style="color: #9ca3af; margin-bottom: 4px;">Workspace ID</div>
        <div style="font-family: ui-monospace, monospace; color: #e5e7eb; word-break: break-all;">${escapeHtml(options.workspaceId)}</div>
      </div>
      <div style="margin-bottom: 20px; padding: 12px; background: #0f1117; border: 1px solid #262b36; border-radius: 8px; font-size: 12px;">
        <div style="color: #9ca3af; margin-bottom: 6px;">Requested Permissions</div>
        <ul style="margin: 0; padding-left: 18px; color: #d1d5db; line-height: 1.6;">
          ${options.scopes.map((scope) => `<li><code>${escapeHtml(scope)}</code></li>`).join('')}
        </ul>
      </div>
      <form method="POST" action="/oauth/authorize" style="display: flex; gap: 10px; justify-content: flex-end;">
        <input type="hidden" name="redirect_uri" value="${escapeHtml(options.redirectUri)}" />
        <input type="hidden" name="client_id" value="${escapeHtml(options.clientId)}" />
        <input type="hidden" name="scope" value="${escapeHtml(options.scopes.join(' '))}" />
        <input type="hidden" name="workspace_id" value="${escapeHtml(options.workspaceId)}" />
        ${options.state ? `<input type="hidden" name="state" value="${escapeHtml(options.state)}" />` : ''}
        ${options.codeChallenge ? `<input type="hidden" name="code_challenge" value="${escapeHtml(options.codeChallenge)}" />` : ''}
        ${options.codeChallengeMethod ? `<input type="hidden" name="code_challenge_method" value="${escapeHtml(options.codeChallengeMethod)}" />` : ''}
        <button type="submit" name="decision" value="deny" style="padding: 9px 14px; border-radius: 6px; border: 1px solid #374151; background: transparent; color: #d1d5db; font-size: 13px; cursor: pointer;">Cancel</button>
        <button type="submit" name="decision" value="approve" style="padding: 9px 16px; border-radius: 6px; border: 0; background: #10b981; color: #052e16; font-weight: 600; font-size: 13px; cursor: pointer;">Approve Connection</button>
      </form>
    </main>
  </body>
</html>`;
}

export function renderOAuthRedirectHtml(options: { redirectTarget: string; workspaceId: string }): string {
  const safeUrl = JSON.stringify(options.redirectTarget);
  const safeWorkspaceId = JSON.stringify(options.workspaceId);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Connecting Workspace...</title>
  </head>
  <body style="font-family: Inter, system-ui, sans-serif; background: #0f1117; color: #f3f4f6; padding: 32px;">
    <script>
      (function () {
        var workspaceId = ${safeWorkspaceId};
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            var ch = new BroadcastChannel('bolt_workspace_bridge');
            ch.postMessage({ type: 'WORKSPACE_AUTH_UPDATED', workspaceId: workspaceId });
            ch.close();
          }
        } catch (e) {}
        try {
          localStorage.setItem('bolt_workspace_sync_ts', String(Date.now()));
        } catch (e) {}
        window.location.replace(${safeUrl});
      })();
    </script>
    <p>Workspace authorized. <a href="${escapeHtml(options.redirectTarget)}" style="color: #10b981;">Continue to client</a></p>
  </body>
</html>`;
}

export function renderOAuthErrorHtml(message: string): string {
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Authorization Error</title></head>
  <body style="font-family: Inter, system-ui, sans-serif; background: #0f1117; color: #f3f4f6; padding: 32px;">
    <main style="max-width: 460px; margin: 48px auto; padding: 24px; background: #161922; border: 1px solid #7f1d1d; border-radius: 10px;">
      <h1 style="margin: 0 0 8px; font-size: 18px; color: #fca5a5;">Authorization Failed</h1>
      <p style="margin: 0; font-size: 13px; color: #d1d5db;">${escapeHtml(message)}</p>
    </main>
  </body>
</html>`;
}
