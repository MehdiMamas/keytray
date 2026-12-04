/**
 * Token proxy for Keytray's built-in Google OAuth client. The client secret lives here as a
 * Worker secret instead of in the extension bundle. See docs/plans/oauth-secret-worker.md.
 */
export interface Env {
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  ALLOWED_ORIGIN: string;
  REDIRECT_URI: string;
  /** Per-IP limit; a Keytray user refreshes about once an hour, so this only stops loops burning the free quota. */
  RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const MAX_BODY = 8192;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'POST',
      'Access-Control-Allow-Headers': 'Content-Type',
      Vary: 'Origin',
    };
    const reply = (status: number, error: string) =>
      Response.json({ error }, { status, headers: { ...cors, 'Cache-Control': 'no-store' } });

    // Browsers always send Origin; other web pages are refused. Non-browser callers send none.
    const origin = request.headers.get('Origin');
    if (origin && origin !== env.ALLOWED_ORIGIN) return reply(403, 'forbidden_origin');
    if (new URL(request.url).pathname !== '/token') return reply(404, 'not_found');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'POST') return reply(405, 'method_not_allowed');
    if (!env.GOOGLE_CLIENT_SECRET) return reply(500, 'server_misconfigured');
    if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY) return reply(413, 'too_large');
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    if (env.RATE_LIMITER && !(await env.RATE_LIMITER.limit({ key: ip })).success) return reply(429, 'rate_limited');

    const text = await request.text();
    if (text.length > MAX_BODY) return reply(413, 'too_large');
    const input = new URLSearchParams(text);
    const out = new URLSearchParams();
    const grant = input.get('grant_type');
    if (grant === 'authorization_code') {
      const code = input.get('code');
      const verifier = input.get('code_verifier');
      if (!code || !verifier) return reply(400, 'invalid_request');
      if (input.get('redirect_uri') !== env.REDIRECT_URI) return reply(400, 'invalid_redirect_uri');
      out.set('code', code);
      out.set('code_verifier', verifier);
      out.set('redirect_uri', env.REDIRECT_URI);
    } else if (grant === 'refresh_token') {
      const refreshToken = input.get('refresh_token');
      if (!refreshToken) return reply(400, 'invalid_request');
      out.set('refresh_token', refreshToken);
    } else {
      return reply(400, 'unsupported_grant_type');
    }
    out.set('grant_type', grant);
    out.set('client_id', env.GOOGLE_CLIENT_ID);
    out.set('client_secret', env.GOOGLE_CLIENT_SECRET);

    let google: Response;
    try {
      google = await fetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: out,
      });
    } catch {
      return reply(502, 'upstream_unreachable');
    }
    return new Response(google.body, {
      status: google.status,
      headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  },
};
