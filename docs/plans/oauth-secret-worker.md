# Plan: move the Google client secret out of the extension

## Why
Google Cloud compliance (2026-12-03, "Immediate Action Required on 1074606749126") found the OAuth client secret of the built-in client inside the Chrome Web Store build. `lib/auth.ts` builds `WXT_GOOGLE_CLIENT_SECRET` into the bundle and posts it to `oauth2.googleapis.com/token`. Anything shipped in an extension is public, so the secret must live on a server.

## Shape
```
extension ──POST /token (code+verifier | refresh_token)──▶ Worker ──+client_id+secret──▶ oauth2.googleapis.com/token
          ◀───────────────── Google's JSON, unchanged ──────────────────────────────────────┘
```
- `worker/index.ts`, a Cloudflare Worker (free tier: 100k requests a day; one per sign-in and one per hourly refresh per account).
  - Only `POST /token`. Only `grant_type=authorization_code` (needs `code`, `code_verifier`, `redirect_uri` equal to `https://kfkmcgkbicdmgdodjjindmnpofbcmoji.chromiumapp.org/`) or `grant_type=refresh_token` (needs `refresh_token`). Every other field is dropped; the Worker adds `client_id` and `client_secret`.
  - A request with a browser `Origin` other than `chrome-extension://kfkmcgkbicdmgdodjjindmnpofbcmoji` gets 403; CORS allows only that origin. This only stops other web pages: scripts send no Origin and get through. Bodies over 8 KB get 413 (Content-Length checked before reading). A per-IP rate limit (20 a minute, Workers rate-limit binding) keeps a looping script from using up the free daily quota for everyone.
  - Secret is a Worker secret (`wrangler secret put GOOGLE_CLIENT_SECRET`), set by Mehdi. Client id and the allowed origin are plain vars in `worker/wrangler.jsonc`.
- Extension: the built-in client posts to the Worker (`WXT_TOKEN_PROXY_URL`, a build var) with no secret. A client the user saves under Settings → Advanced keeps posting straight to Google with its own secret.
- `WXT_GOOGLE_CLIENT_SECRET` is removed from the build, `release.yml`, `ci.yml`, `.env.example`, `SETUP.md`, `AGENTS.md`. Release needs the repository variable `TOKEN_PROXY_URL`.

## Why this and not that
- **Desktop/"installed app" client with no secret:** Chrome extensions get a refresh token only through a Web client (chromiumapp.org redirect), and a Web client always needs its secret at the token endpoint.
- **`chrome.identity.getAuthToken`:** Chrome-only (not Edge or Brave) and one profile account, but Keytray reads several accounts.
- **Keep the secret, just rotate:** the new one would leak the same way on the next release.

## Risk accepted
Anyone holding a Keytray refresh token can mint access tokens through the Worker. That was already true with the public secret, and a refresh token alone is already full access. Codes need the PKCE verifier, which never leaves the extension. Someone who starts their own consent flow with Keytray's client id and verifier can still exchange their own code through the proxy, so the proxy does not stop impersonating the client in a consent screen; that was also true before, and Google's consent screen still names the account being granted.

## Existing users
Refresh tokens belong to the client id, not the secret, so connected accounts keep working after the update. Old installs keep using the old secret until they update, so the old secret is turned off only after the new version is live on the Web Store.

## Order
1. This plan and its issue. Mehdi already chose this approach (A: rotate + Worker).
2. Worker, extension change and tests on one PR; merge on green.
3. **Mehdi:** add a new secret to the client in Google Cloud and put it in the Worker with `wrangler secret put`. Claude never sees the value.
4. Deploy the Worker, set `TOKEN_PROXY_URL`, release, wait for the Web Store update.
5. Turn off the old secret in Google Cloud, delete the `WXT_GOOGLE_CLIENT_SECRET` repository secret.

## Done when
- No `client_secret` string in the built extension zip (`grep -r GOCSPX .output` empty).
- Signing in a new account and an hourly refresh work through the Worker on the released build.
- Old secret disabled in Google Cloud.
