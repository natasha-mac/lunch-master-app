// Cloudflare Worker entry. Static files in /public are served by the platform before this code runs,
// except /api/* and /auth/*, which always come here (wrangler.jsonc: assets.run_worker_first).

import { Env, HttpError, errorResponse, withHeaders } from './http';
import { handleAuth } from './auth';
import { handleApi } from './api';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/auth/')) return await handleAuth(env, req, url);
      if (url.pathname.startsWith('/api/')) return await handleApi(env, req, url);
      return withHeaders(await env.ASSETS.fetch(req));
    } catch (e) {
      if (e instanceof HttpError) return errorResponse(e);
      console.error('unhandled error', req.method, url.pathname, (e as Error)?.stack || e);
      return errorResponse(new HttpError(500, 'internal_error', 'Something went wrong on our side. Please try again.'));
    }
  },
} satisfies ExportedHandler<Env>;
