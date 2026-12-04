import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { type Env } from '~/worker/index';

const env: Env = {
  GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'server-secret',
  ALLOWED_ORIGIN: 'chrome-extension://kfkmcgkbicdmgdodjjindmnpofbcmoji',
  REDIRECT_URI: 'https://kfkmcgkbicdmgdodjjindmnpofbcmoji.chromiumapp.org/',
};

// happy-dom drops Origin as a forbidden header, so hand the worker the few Request members it reads.
function req(method: string, path: string, origin: string | null, body = ''): Request {
  return {
    method,
    url: `https://proxy.example${path}`,
    headers: new Map(origin ? [['Origin', origin]] : []) as unknown as Headers,
    text: async () => body,
  } as unknown as Request;
}

function post(fields: Record<string, string>, origin: string | null = env.ALLOWED_ORIGIN, path = '/token') {
  return req('POST', path, origin, new URLSearchParams(fields).toString());
}

function captureGoogle() {
  const sent: { url?: string; body?: URLSearchParams } = {};
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.url = url;
    sent.body = new URLSearchParams(String(init.body));
    return Response.json({ access_token: 'at', expires_in: 3599 });
  });
  return sent;
}

describe('token proxy worker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('adds the client id and secret to a refresh and returns Google\'s JSON', async () => {
    const sent = captureGoogle();
    const response = await worker.fetch(post({ grant_type: 'refresh_token', refresh_token: 'rt', client_secret: 'x' }), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ access_token: 'at', expires_in: 3599 });
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(env.ALLOWED_ORIGIN);
    expect(sent.url).toBe('https://oauth2.googleapis.com/token');
    expect(Object.fromEntries(sent.body!)).toEqual({
      refresh_token: 'rt',
      grant_type: 'refresh_token',
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: 'server-secret',
    });
  });

  it('forwards a code exchange with only the allowed fields', async () => {
    const sent = captureGoogle();
    const response = await worker.fetch(
      post({ grant_type: 'authorization_code', code: 'c', code_verifier: 'v', redirect_uri: env.REDIRECT_URI, scope: 'x' }),
      env,
    );
    expect(response.status).toBe(200);
    expect(sent.body!.get('code')).toBe('c');
    expect(sent.body!.get('code_verifier')).toBe('v');
    expect(sent.body!.has('scope')).toBe(false);
  });

  it('refuses a code exchange without a verifier or with another redirect', async () => {
    const sent = captureGoogle();
    expect((await worker.fetch(post({ grant_type: 'authorization_code', code: 'c', redirect_uri: env.REDIRECT_URI }), env)).status).toBe(400);
    expect(
      (await worker.fetch(post({ grant_type: 'authorization_code', code: 'c', code_verifier: 'v', redirect_uri: 'https://evil.example/' }), env)).status,
    ).toBe(400);
    expect(sent.url).toBeUndefined();
  });

  it('refuses other grants, other origins, other paths and large bodies', async () => {
    const sent = captureGoogle();
    expect((await worker.fetch(post({ grant_type: 'client_credentials' }), env)).status).toBe(400);
    expect((await worker.fetch(post({ grant_type: 'refresh_token', refresh_token: 'rt' }, 'https://evil.example'), env)).status).toBe(403);
    expect((await worker.fetch(post({ grant_type: 'refresh_token', refresh_token: 'rt' }, null, '/other'), env)).status).toBe(404);
    expect((await worker.fetch(post({ grant_type: 'refresh_token', refresh_token: 'r'.repeat(9000) }), env)).status).toBe(413);
    expect((await worker.fetch(req('GET', '/token', env.ALLOWED_ORIGIN), env)).status).toBe(405);
    expect(sent.url).toBeUndefined();
  });

  it('answers the CORS preflight', async () => {
    const response = await worker.fetch(
      req('OPTIONS', '/token', env.ALLOWED_ORIGIN),
      env,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('POST');
  });

  it('refuses a large Content-Length before reading the body and rate limits per IP', async () => {
    const sent = captureGoogle();
    const big = post({ grant_type: 'refresh_token', refresh_token: 'rt' });
    (big.headers as unknown as Map<string, string>).set('Content-Length', '100000');
    big.text = () => Promise.reject(new Error('body read'));
    expect((await worker.fetch(big, env)).status).toBe(413);

    const keys: string[] = [];
    const limited = { ...env, RATE_LIMITER: { limit: async ({ key }: { key: string }) => (keys.push(key), { success: false }) } };
    const request = post({ grant_type: 'refresh_token', refresh_token: 'rt' });
    (request.headers as unknown as Map<string, string>).set('CF-Connecting-IP', '203.0.113.9');
    expect((await worker.fetch(request, limited)).status).toBe(429);
    expect(keys).toEqual(['203.0.113.9']);
    expect(sent.url).toBeUndefined();
  });

  it('fails closed when the secret is not set', async () => {
    const response = await worker.fetch(post({ grant_type: 'refresh_token', refresh_token: 'rt' }), { ...env, GOOGLE_CLIENT_SECRET: '' });
    expect(response.status).toBe(500);
  });
});
