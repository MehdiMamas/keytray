# Setup

The extension id is fixed to the Chrome Web Store item, so every unpacked install uses the same Google sign-in redirect:

`https://kfkmcgkbicdmgdodjjindmnpofbcmoji.chromiumapp.org/`

You need a free Google Cloud project. No billing account. The OAuth app is published (In production) but not verified, so up to 100 people can connect and each sees an "unverified app" screen once and clicks Continue. Do not leave it in Testing: Google expires Testing-mode refresh tokens after 7 days, which forces a reconnect every week.

## Use your own client without building

Already have the extension installed and want to sign in with your own Google client? Follow step 1 below (Google Cloud) and skip the build. Then open Keytray's Settings, expand **Advanced: use your own Google sign-in client**, and paste the client id and secret there instead of `.env`. No rebuild is needed. The page shows the redirect URI to add to your client. Your own client falls under Google's personal-use exception, so it needs no verification or assessment. Saving or clearing it signs your connected accounts out (their codes are kept); reconnect them afterwards.

## 1. Google Cloud

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project.
2. Enable the **Gmail API** (APIs & Services → Library → Gmail API → Enable).
3. APIs & Services → OAuth consent screen:
   - User type: **External**
   - App name: Keytray
   - Your email as support and developer contact
   - Scopes: add `https://www.googleapis.com/auth/gmail.readonly` and `https://www.googleapis.com/auth/userinfo.email`
   - Publishing status: **In production** (Audience → Publish app). Verification is not needed for up to 100 users.
4. APIs & Services → Credentials → Create credentials → **OAuth client ID**
   - Application type: **Web application**
   - Authorized redirect URIs: `https://kfkmcgkbicdmgdodjjindmnpofbcmoji.chromiumapp.org/`
5. Copy the client id (it ends in `.apps.googleusercontent.com`).
6. Deploy the token proxy, which holds the client secret so it never ships in the extension. It needs a free Cloudflare account; set `GOOGLE_CLIENT_ID` in `worker/wrangler.jsonc` to your client id first:
   ```bash
   cd worker
   npx wrangler deploy
   ```
   Then in the same Google client, **Add secret**, copy it (Google shows it once) and paste it into the prompt of:
   ```bash
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   ```
   Your token proxy URL is the `workers.dev` address `deploy` printed, plus `/token`.

## 2. Build

```bash
cp .env.example .env
```

Put the client id and the token proxy URL in `.env`. The client secret never goes in the extension; it lives in the Worker in `worker/` (see below):

```
WXT_GOOGLE_CLIENT_ID=your-id.apps.googleusercontent.com
WXT_TOKEN_PROXY_URL=https://keytray-token.<your-subdomain>.workers.dev/token
```

```bash
pnpm install
pnpm test
pnpm build
```

Load `.output/chrome-mv3` unpacked. That folder includes the extension `key`, so the install id stays `kfkmcgkbicdmgdodjjindmnpofbcmoji`, the same id as the Chrome Web Store item.

To send that same unpacked build to friends:

```bash
pnpm zip:sideload
```

The Chrome Web Store rejects a package that contains `key`. Use this zip for the store upload:

```bash
pnpm zip
```

Zips are written under `.output`. The store package omits `key`; Chrome still assigns `kfkmcgkbicdmgdodjjindmnpofbcmoji` because that id belongs to this public key. The authorized redirect URI is `https://kfkmcgkbicdmgdodjjindmnpofbcmoji.chromiumapp.org/`.

## 3. Install (you and friends)

1. Unzip the build if you received a zip.
2. Open `chrome://extensions` (Edge: `edge://extensions`).
3. Turn on **Developer mode**.
4. **Load unpacked** and choose the folder that contains `manifest.json` (`.output/chrome-mv3` after a local build).
5. Open the extension's options (the Settings button in the popup, or "Extension options" on the extensions page).
6. **Add account**, pick the Gmail account, and on the unverified-app screen click **Continue**.
7. Repeat Add account for each mailbox.

Sign-in gives the extension a Google refresh token, so access renews in the background with no Google page, even after you sign out of Gmail or restart. **Reconnect** only shows if you revoke access at [Google Account permissions](https://myaccount.google.com/permissions) or change the account password. Accounts added before 0.5.0 have no refresh token; click Reconnect once on each.

## How it behaves

- The popup lists the last 5 codes for the account you pick, or for all accounts. Each row has a Copy button. **Sync** fetches immediately.
- Background checks run about every minute. While a code field is on screen, or while the popup is open, it checks about every 3 seconds for two minutes (popup: the whole time it stays open). Turn that off in Settings if you only want the Sync button and the one minute check.
- Per account, or as the default: **Auto-fill**, **Auto-copy**, or **Do nothing**.
- Auto-fill types into the code box on the active tab, including one-digit boxes. If it cannot find a field, it copies the code and notifies you.
- "Submit the form after auto-fill" is off. A wrong code submitted on its own can lock an account. Turn it on only if you want that.
- A **Fill** chip appears on the code field when a code from the last 10 minutes is stored. It works even when the account mode is Do nothing.

Email bodies are not stored. The extension keeps the code, sender, subject, and time (up to 50 codes).

## Tests

`pnpm test` covers code extraction and the page fixtures in `test-pages/`. Open `test-pages/index.html` in a browser with the extension loaded to try detection by hand.

## Releasing

Add these under Settings > Secrets and variables > Actions:

- `WXT_GOOGLE_CLIENT_ID` (secret) and `TOKEN_PROXY_URL` (repository **variable**): the same OAuth client id and token proxy URL used for local builds. Required; the release fails without them, and also fails if a `GOCSPX-` secret ends up in the build.
- `GCP_WIF_PROVIDER`, `CWS_SERVICE_ACCOUNT`, `CWS_PUBLISHER_ID` (repository **variables**, not secrets): optional. When all three are set, the release also uploads to the Chrome Web Store. There is no stored token: GitHub Actions trades its own identity for a short-lived Google token through Workload Identity Federation.
  - `GCP_WIF_PROVIDER`: the full provider name, `projects/<number>/locations/global/workloadIdentityPools/github/providers/github`.
  - `CWS_SERVICE_ACCOUNT`: the service account email (no roles needed).
  - `CWS_PUBLISHER_ID`: your publisher ID, shown in the Chrome Web Store developer dashboard under Account.

One-time setup in Google Cloud: enable the Chrome Web Store, IAM Service Account Credentials and Security Token Service APIs; create the service account; create a Workload Identity pool `github` with an OIDC provider `github` (issuer `https://token.actions.githubusercontent.com`, mapping `google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref`, condition `assertion.repository=='MehdiMamas/keytray' && (assertion.ref=='refs/heads/main' || assertion.ref.startsWith('refs/tags/v'))`, so only main and release tags can get a token; a manual Release run from any other branch fails at the Google auth step; anyone with push access can push a `v*` tag, which is accepted because only the owner has push access); grant the service account the role `roles/iam.workloadIdentityUser` for `principalSet://iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/github/attribute.repository/MehdiMamas/keytray`. Then add the service account email in the developer dashboard under Account (one per publisher). See [Use a service account with the Chrome Web Store API](https://developer.chrome.com/docs/webstore/service-accounts).

Steps:

1. Run `scripts/release.sh 0.5.1`. It bumps `package.json`, commits "Release v0.5.1." and tags it. It does not push.
2. Push the commit and tag with the command it prints.
3. The Release workflow checks the tag matches `package.json`, runs compile and tests, builds both zips, and creates a draft GitHub release with both attached (the `-chrome.zip` sideload build and the `-chrome-store.zip` store build). The Web Store upload only uploads; it does not submit for review.
4. Review the draft release notes and publish it.
5. To submit the uploaded item for Web Store review, run the Release workflow by hand (Actions > Release > Run workflow) with `publish` ticked.

## License

You may use, copy, modify, and share this project, including a personal build with the purchase code removed. You may not sell it, charge for a copy, or profit from it. That stays with the author. See `LICENSE`.
