import { type LoaderFunctionArgs } from '@remix-run/cloudflare';
import { getAppOrigin } from '~/lib/.server/workspace/auth';
import { createCorsPreflightResponse, withWorkspaceCors } from '~/lib/.server/workspace/cors';
import { buildProtectedResourceMetadata } from '~/lib/.server/workspace/oauth';

export async function loader({ context, params, request }: LoaderFunctionArgs) {
  if (request.method === 'OPTIONS') {
    return createCorsPreflightResponse();
  }

  const env = context?.cloudflare?.env ?? ({} as Env);
  const appOrigin = getAppOrigin(request, env);
  const splat = params['*'] ? `/${params['*']}` : '/api/workspace/mcp';

  return withWorkspaceCors(
    new Response(JSON.stringify(buildProtectedResourceMetadata(appOrigin, splat), null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    }),
  );
}
