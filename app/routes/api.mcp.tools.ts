import { type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getMCPServerMetadata } from '~/lib/.server/mcp/client';

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context?.cloudflare?.env ?? ({} as Env);
  const url = new URL(request.url);
  const forceRefresh = url.searchParams.get('refresh') === '1';

  const metadata = await getMCPServerMetadata(env, forceRefresh);

  return new Response(
    JSON.stringify({
      configured: metadata.configured,
      protocolVersion: metadata.protocolVersion ?? null,
      serverInfo: metadata.serverInfo ?? null,
      instructions: metadata.instructions ?? null,
      tools: metadata.tools,
      ...(metadata.error ? { error: metadata.error } : {}),
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    },
  );
}
