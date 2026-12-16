export const WORKSPACE_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, Accept, Mcp-Session-Id, Last-Event-ID, X-Requested-With',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate',
  'Access-Control-Max-Age': '86400',
};

export function createCorsPreflightResponse(): Response {
  return new Response(null, {
    status: 204,
    headers: WORKSPACE_CORS_HEADERS,
  });
}

export function withWorkspaceCors(response: Response): Response {
  const headers = new Headers(response.headers);

  for (const [key, value] of Object.entries(WORKSPACE_CORS_HEADERS)) {
    if (!headers.has(key)) {
      headers.set(key, value);
    }
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
