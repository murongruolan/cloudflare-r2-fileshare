# Recovery of the deployed file-share application

## Provenance (2026-12-02, Asia/Shanghai)

- Base repository: ravhirizaldi/cloudflare-r2-fileshare, commit `770c9596ccf7a348ba82f19aa3350b79f3775115`.
- The recovered Worker from 2026-12-01 matches the current deployed `r2-fileshare` Worker after CRLF/LF normalization.
- Original recovered file SHA-256: `722df3835e71f660295cf7eba6d22262b9311d3d8198972cc4af41eecf790164`.
- Live LF-normalized Worker SHA-256: `7a211e072d07a75e80a6e6e5de04cf8420df6afce074af3222238ffb2cce23b6`.
- The deployed bundle was split at its original source-module boundaries; imports/exports were reconstructed with lexical scope analysis. Build-only function-name annotations were removed.
- The recovery originals and deployment observations are kept outside Git, under the local recovery/work directories. No Cloudflare account token or deployed secret values are included in this repository.

## Restored API contract

| Endpoint | Access | Behavior |
| --- | --- | --- |
| `GET /public-config` | Public | Returns boolean `registrationEnabled`. |
| `GET /admin/settings` | Admin JWT | Returns string `registration_enabled`. |
| `POST /admin/settings` | Admin JWT | Accepts `{"registration_enabled":"true"}` or `"false"`. |
| `GET /admin/private-token` | Admin JWT | Reports `configured`; never returns the key/hash. |
| `POST /admin/private-token` | Admin JWT | Stores a SHA-256 hash of a 16-256 character key; empty string removes the managed key. |
| `POST /upload/private` | Upload key | Accepts multipart `file`, or `file0`, `file1`, etc. with `bulk=true`. Returns link and `pickupCode`. |
| `POST /pickup` | Public + Turnstile | Accepts `code` and `turnstileToken`; returns the download token after validity checks. |

An agent uses `Authorization: Bearer <UPLOAD_KEY>` (or `X-Upload-Token`). This key grants upload access only, not administration. Do not give agents the Cloudflare account API token.

```sh
curl --fail-with-body -X POST "$API_BASE_URL/upload/private?expiry=1h" \
  -H "Authorization: Bearer $UPLOAD_KEY" \
  -F "file=@./report.txt"
```

The managed key and an optional `PRIVATE_UPLOAD_TOKEN` Worker secret are independent valid keys. Removing the managed key does not remove an environment key; the status response reflects this.

## Recovery hardening

- Preserve PBKDF2 password hashing and legacy hash upgrade on successful login.
- Preserve server-side Turnstile enforcement, atomic download-limit claims, and admin authorization for cleanup.
- Fail closed if settings/rate-limit storage is unavailable.
- Limit private-key attempts and uploads; enforce file count, configured size, and original-name extension checks.
- Return owner pickup codes from `/myfiles`; do not expose them in public status responses.
- Use `Cache-Control: no-store` for JSON responses and explicit CORS origins/headers.

## Database safety

`worker-gateway/schema.sql` is the complete schema for a new local database.

`worker-gateway/migrations/0001_pickup_settings.sql` upgrades an original pre-recovery database. It is not blindly rerunnable: inspect `PRAGMA table_info(files)` first and skip `ALTER TABLE` if `pickup_code` already exists. The current deployed database already contains `pickup_code`, `settings`, and `rate_limits`; do not apply that ALTER to it.

No production database writes, key changes, registration changes, Worker deployment, or Pages deployment were performed during the initial source-recovery stage. The subsequent authorized domain change is recorded below.

## Backend verification

From `worker-gateway`, run `npm ci` then `npm test`. Tests run against local workerd D1/KV/R2 bindings with mocked Siteverify, never production resources. The test runtime is pinned to `@cloudflare/vitest-pool-workers` 0.9.4 and Wrangler 4.39.0 (from 4.38.0) so the deployed compatibility date `2025-09-23` is actually supported.

The recovery test suite passes 17 runtime tests, including registration closure, admin access, password migration, key hashing/rotation/revocation, private upload, pickup, separate download verification, expiry/quota/deletion rejection, rate limits, storage failures, and unlimited/non-ASCII file downloads.

## Frontend recovery

- Homepage: an inline 8-character pickup form, human verification, normalized codes, useful expiry/rate-limit errors, and navigation to the existing download page.
- Registration: hide homepage/login signup links while registration is closed; guard direct `/register` navigation; enforce the restored 8-128 character password policy. Configuration errors do not expose a signup form.
- Administration: load/save the registration switch; report key status; generate, copy, rotate, and remove a managed agent key. New keys are never written to browser storage.
- Sharing: retain upload results until explicitly cleared; display/copy pickup codes and links for both single and multiple uploads; display codes in the owner's file list.
- Verification: no implicit production test-key fallback; expired/error/consumed tokens are reset before retries; pickup and download require separate verification tokens. Download verification travels in a header rather than a URL.
- Deployment compatibility: use the same Axios API base for audit/settings and all other APIs; production preview on localhost still uses the configured production API address.
- Preserve the existing visual design; make the dashboard columns responsive.

The previous uploaded frontend was not entirely missing these features: its deployed JS already contained a pickup modal and registration configuration calls. The recovery implementation restores maintainable source rather than claiming to recover the exact lost Vue files.

## Frontend checks

From `vue-file-share`:

```sh
npm ci
npm run lint
npm test
npm run env:validate -- --frontend-only
npm run build
```

Configure `VITE_API_BASE_URL` and the real public `VITE_TURNSTILE_SITE_KEY` in an ignored `.env.production.local` (or the build environment). The existing production public values were recovered locally from the deployed assets. No Cloudflare account token is needed to build the frontend.

Browser checks use Playwright's pinned Chromium with API and challenge fixtures. All unrelated outbound browser requests are blocked. These tests never write to production. On this recovery workstation the browser files and reports are under the project's `work` directory:

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = 'F:\cloudflare-r2-fileshare\work\playwright-browsers'
npx playwright install chromium
npm run test:e2e
$env:E2E_PREVIEW = '1'
npm run test:e2e
```

The second run exercises the actual production build through `vite preview`, including cross-origin download filename headers. Clear `E2E_PREVIEW` to return to dev-server checks. `PLAYWRIGHT_CHANNEL` optionally selects another installed browser.

The local regression matrix is 17 backend runtime tests, 12 frontend component/state tests, and 6 browser flows each in development and production-preview mode (41 checks). Frontend lint and production build also pass. Worker `wrangler deploy --dry-run` succeeds; its output contains no production bindings and was not deployed.

The final 2026-12-02 local rerun passed all 41 checks with no skipped or flaky browser tests. Development browser checks took 14.438 seconds; production-preview checks took 9.478 seconds. Environment validation and `git diff --check` passed, and ignored local build configuration remains outside Git. A credential-prefix/private-key scan of all tracked and non-ignored new files found no matches. Windows workerd temporary-directory cleanup emitted non-fatal EBUSY warnings after the backend tests exited successfully.

## Initial production boundary

During initial source recovery, the Cloudflare API was used only to read the target Worker's code/settings, the target Pages project's metadata, and the target D1 table definitions. The existing Pages assets were also downloaded for recovery. Direct public-API access failed from this workstation. On 2026-12-02, the user's HTTP proxy at 127.0.0.1:10808 restored access; public production smoke checks are now recorded below. A real authenticated production-browser test with the user's existing account remains outstanding.

Reconcile all current Worker bindings, variables, secrets, and CORS origins before any Worker code deploy. Do not deploy the example Wrangler configuration over the existing production configuration, and do not rerun the already-applied pickup column migration.

## Custom API domain and frontend release checkpoint (2026-12-02)

- Existing frontend: `https://pan.mup.ccwu.cc` (Pages project `r2-fileshare`).
- New backend: `https://api.pan.mup.ccwu.cc`, bound to the existing `r2-fileshare` Worker in zone `mup.ccwu.cc`.
- Cloudflare issued the hostname certificate; its state is active and HTTPS works without bypassing certificate verification.
- No Worker code deployment, database migration, user/role update, registration-setting update, or upload-key update was performed. Existing role counts were checked before/after and remain one admin account.
- The old workers.dev hostname remains enabled while the previous frontend deployment still references it; do not disable it before switching the frontend.
- Anonymous production checks passed: `/public-config` 200 with the frontend CORS origin, preflight 204, admin endpoints 403 without a session, private upload 401 without a key, pickup 400 without human verification. These checks do not establish authenticated upload/download end-to-end correctness.

The ignored local `.env.production.local` now uses `VITE_API_BASE_URL=https://api.pan.mup.ccwu.cc` and retains the existing public Turnstile site key. Lint, 12 component/state tests, environment validation, production build, and six production-preview browser flows passed again with that configuration. The build contains the new API hostname and no reference to the previous workers.dev API URL.

The user approved publishing the restored frontend. Publication was attempted with the project-local Wrangler 4.39.0, but `GET /accounts/{account}/pages/projects/r2-fileshare/upload-token` returned HTTP 403 / Cloudflare 10000. A direct API request reproduced the same error. The supplied token is active, but it cannot perform this Pages upload operation, which requires Pages Write (dashboard: Account > Cloudflare Pages > Edit). No upload authorization token was issued and no new Pages deployment was created. The existing production deployment remains `dda409bc-e779-42fe-8035-0807fc3c8d56`.

After the account token has the required Pages permission, rebuild from the production environment configuration above and deploy `vue-file-share/dist` to Pages project `r2-fileshare` with its production branch `main`. This Pages branch option does not change the GitHub main branch. Use the user's proxy for Cloudflare access; keep the account token only in the deployment process environment. Verify the deployed frontend's actual API requests target the custom hostname, and leave the existing D1/KV/R2 resources, accounts, roles, and secrets intact.
