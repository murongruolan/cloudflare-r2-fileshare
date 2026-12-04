# Recovery of the deployed file-share application

## Provenance (2026-12-02, Asia/Shanghai)

- Base repository: ravhirizaldi/cloudflare-r2-fileshare, commit `770c9596ccf7a348ba82f19aa3350b79f3775115`.
- The recovered Worker from 2026-12-01 matches the current deployed `r2-fileshare` Worker after CRLF/LF normalization.
- Original recovered file SHA-256: `722df3835e71f660295cf7eba6d22262b9311d3d8198972cc4af41eecf790164`.
- Live LF-normalized Worker SHA-256: `7a211e072d07a75e80a6e6e5de04cf8420df6afce074af3222238ffb2cce23b6`.
- The deployed bundle was split at its original source-module boundaries; imports/exports were reconstructed with lexical scope analysis. Build-only function-name annotations were removed.
- The recovery originals and deployment observations are kept outside Git, under the local recovery/work directories. No Cloudflare account token or deployed secret values are included in this repository.

## Restored API contract

| Endpoint                    | Access             | Behavior                                                                                             |
| --------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------- |
| `GET /public-config`        | Public             | Returns boolean `registrationEnabled`.                                                               |
| `GET /admin/settings`       | Admin JWT          | Returns string `registration_enabled`.                                                               |
| `POST /admin/settings`      | Admin JWT          | Accepts `{"registration_enabled":"true"}` or `"false"`.                                              |
| `GET /admin/private-token`  | Admin JWT          | Reports `configured`; never returns the key/hash.                                                    |
| `POST /admin/private-token` | Admin JWT          | Stores a SHA-256 hash of a 16-256 character key; empty string removes the managed key.               |
| `POST /upload/private`      | Upload key         | Accepts multipart `file`, or `file0`, `file1`, etc. with `bulk=true`. Returns link and `pickupCode`. |
| `POST /pickup`              | Public + Turnstile | Accepts `code` and `turnstileToken`; returns the download token after validity checks.               |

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
- The old workers.dev hostname remains enabled for backward compatibility. The new frontend no longer references it.
- Anonymous production checks passed: `/public-config` 200 with the frontend CORS origin, preflight 204, admin endpoints 403 without a session, private upload 401 without a key, pickup 400 without human verification. These checks do not establish authenticated upload/download end-to-end correctness.

The ignored local `.env.production.local` now uses `VITE_API_BASE_URL=https://api.pan.mup.ccwu.cc` and retains the existing public Turnstile site key. Lint, 12 component/state tests, environment validation, production build, and six production-preview browser flows passed again with that configuration. The build contains the new API hostname and no reference to the previous workers.dev API URL.

The user approved publishing the restored frontend. The initial upload attempt with the project-local Wrangler 4.39.0 failed with HTTP 403 / Cloudflare 10000 at the Pages upload-token endpoint. After the user added Pages Write permission, upload authorization succeeded and the restored frontend was published to the existing Pages production project. No account credential was written into source, command arguments, or tracked configuration.

### Completed production frontend release

- Pages project: `r2-fileshare`; environment: production; Pages branch: `main`. This deployment option did not change GitHub main; source remains on `recovery/rebuild-20261202`.
- Deployment: `24ff0e73-4c4b-46b2-9912-057690b8e0a0`, completed 2026-12-02 at 18:17:29 Asia/Shanghai.
- Built source commit: `f1d88485f952c762a2de592b22a9a3912f302ca9`, with the ignored production environment configuration documented above.
- Public frontend: `https://pan.mup.ccwu.cc`; API: `https://api.pan.mup.ccwu.cc`.
- Live entry asset: `/assets/index-CznmCQjD.js`; SHA-256 `6d986fe646d240f79906ed77bcf8023423e92713e162c8368d864fae56873a7a`. Its bytes match the local release artifact, contain the custom API URL, and do not contain the previous workers.dev API URL.
- Real production Chromium checks through the user's proxy passed six checks without API/challenge fixtures: homepage configuration/pickup form, login deep link, registration setting/route, unauthenticated dashboard redirect, 390px mobile layout, and custom-domain-only API traffic with no page exceptions. Only GET/OPTIONS application requests were made; no account was created and no credentials were submitted.
- The existing Worker deployment/version, bindings, and one-admin role count were verified unchanged after publication. No Worker code, migration, account/role change, registration-setting change, or upload-key change accompanied this Pages release.
- Authenticated login, upload, and download with the user's existing account were not exercised in production; the earlier isolated backend/component/browser regression remains separate evidence.

The previous Pages production deployment `dda409bc-e779-42fe-8035-0807fc3c8d56` is retained as the rollback reference. Future frontend releases should rebuild from the production environment above, deploy only `vue-file-share/dist`, and verify actual browser API requests. Keep D1/KV/R2 resources, users, roles, and secrets intact; do not deploy the example Worker configuration as part of a frontend-only release.

## Bilingual UI and dashboard tabs (2026-12-02, local-only)

- Replaced mixed English/Chinese labels with a complete switchable interface. Simplified Chinese is the default; `中文` / `EN` controls are available on the homepage, dashboard, login, registration, and public download pages. Only the language preference is persisted under `r2-fileshare-locale`; switching also updates the document language and localized dates.
- Lightweight Vue reactivity and an English-source/Chinese message catalog are used without a new dependency. Forms, empty/loading/error states, confirmation dialogs, upload results, file controls, activity labels, audit labels, accessibility names, and toast messages use the selected language. File names, account names, protocol examples, and raw audit details remain data rather than translated copy.
- The admin dashboard now has four tabs: File management, Site settings, Upload key, and Audit log. Settings/key/audit components load on first visit and stay mounted thereafter. Changing tabs preserves selected upload files and unsaved key input. Keys are still cleared after saving and never persisted to browser storage. Ordinary users have no admin tabs or admin component requests.
- Tabs support Left/Right wraparound, Home/End, one tab stop, selected-state semantics, linked panels, and visible keyboard focus. Mobile navigation uses a two-column layout. Existing blue/purple styling and file management layout are retained.
- Turnstile uses the active language. Switching languages resets the widget and clears its single-use token; existing verification requirements and fail-closed production configuration remain in place. No test key was introduced into production configuration.

### Local verification

- Frontend lint passes with `--max-warnings 0`; the production environment validation and production build pass.
- Frontend unit/component tests: 20/20, including language persistence/fallback, interpolation consistency, catalog coverage, storage denial, localized errors, verification reset, and keyboard tab navigation.
- Browser regression: 12/12 in Vite development mode (22.269 seconds) and 12/12 against the production build preview (13.040 seconds), with zero skips/flaky tests and no page exceptions. Coverage includes registration gating, pickup/download verification isolation, rejected-login retry, upload result retention, both languages, mobile overflow, lazy admin loading, and preserved input across tabs/language changes.
- Backend regression: 17/17 isolated workerd tests pass. Windows temporary-directory EBUSY cleanup warnings remain non-fatal. Backend source and resource configuration were not changed.
- Total: 61 local tests. Browser API and Turnstile responses are fixtures, not evidence of a new authenticated production test. Backend tests use isolated D1/KV/R2, not production data.
- Browser reports/screenshots remain under `work/playwright*-report.json` and `work/playwright*-results`. Lint, catalog tests, `git diff --check`, and a credential-prefix/private-key scan pass.

This UI revision has not been deployed to Cloudflare. The previously published Pages deployment above remains the production baseline. Changes stay on `recovery/rebuild-20261202`; GitHub main, Worker code, users/roles, registration state, upload keys, and production storage are untouched.

## Shared agent transfer key and code/link downloads (2026-12-04, local-only)

- Reuse the existing managed upload key for both directions; no key replacement, schema migration, or existing-client change is needed. The admin tab and Chinese/English labels now say Transfer key. Existing setting/environment names, `POST /upload/private`, and the legacy `X-Upload-Token` header remain compatible. Rotating or removing a managed key affects both directions; an independently configured environment key retains the existing fallback behavior.
- Added `GET`/`HEAD /download/private` with exactly one `code` or `link` query parameter and the existing bearer key. Eight-character pickup codes are case-insensitive. Share links must have the configured frontend or current API origin and `/r/<file-id>` path; they are parsed locally, never fetched. The key is not accepted in a URL. See `AGENT_API.md` for client examples and response semantics.
- D1 authoritatively checks deletion, expiry, and remaining downloads; atomic quota reservation prevents simultaneous agent requests from exceeding the last allowance. Browser and agent downloads share that counter. R2 objects are streamed, with ETag-conditional reads protecting ranges from object replacement. HEAD does not consume quota; every successful GET, including a range or retry, does. A client disconnect is not refunded.
- The new route has a fail-closed per-IP limit, authenticated metadata/Range support, download history, and key-free audit events. Public pickup/download routes retain their existing human verification. Fixed the shared daily-statistics first-insert defect with an atomic UPSERT and regression tests.

### Local verification

- Backend: 70/70 isolated workerd tests (17 existing + 53 agent-download checks), 5.04 seconds. Includes key reuse/rotation/revocation, both selectors, unauthorized/SSRF inputs, public verification isolation, expiry/deletion/quota, simultaneous last-download contention, range/ETag behavior, storage failures, statistics, and CORS. All outbound runtime fetches are blocked unless explicitly mocked. Windows EBUSY cleanup warnings and canceled-stream diagnostics remain non-fatal; exit status is zero.
- Frontend: 23/23 unit/component tests, zero-warning lint, production environment validation, and production build pass. Admin explanations, key changes, and new audit labels are bilingual.
- Browser: 13/13 dev flows (26.7 seconds) and 13/13 production-preview flows (13.9 seconds), zero skips/flaky tests/page exceptions. Includes shared-key instructions and both download selector examples at 390px in Chinese and English, without horizontal page overflow. API/challenge responses are fixtures; these are not production tests.
- Independent real-HTTP smoke: `F:\cloudflare-r2-fileshare\work\agent-smoke.mjs` passes nine checks against a fresh, non-persistent Miniflare/workerd D1/KV/R2 instance. Ordinary and private uploads download byte-identically by code and link (SHA-256 checked); HEAD, Range, shared quotas, missing-key rejection, public verification, and untrusted-link rejection pass. Report: `F:\cloudflare-r2-fileshare\work\agent-smoke-report.json`. The dummy verification secret exists only in that isolated test instance.
- Local preview uses `F:\cloudflare-r2-fileshare\work\local-preview.mjs`: frontend `http://127.0.0.1:5173`, API `http://127.0.0.1:8787`. Its existing local-only storage/account is separate from the smoke test and production; no existing preview key was overwritten for verification. Preview verification bypass remains local-only.

This revision has not been deployed to either Worker or Pages. No production users, roles, keys, settings, bindings, or storage were changed. Key authentication replaces application-level verification only on the exact agent route; any edge challenge and access from the real agent network must be checked separately before a production release. Keep the existing production bindings/secrets and do not deploy the upstream example configuration over the live Worker.

## Production release: shared agent key and bilingual UI (2026-12-04)

The user approved publication and completed scoped Wrangler OAuth authorization.
Both the Worker and Pages production release now use source commit
`142423f04efdfd25d8fd12455448fbd9930b2909` on `recovery/rebuild-20261202`.
This release supersedes the local-only status of the preceding UI/agent sections.

### Worker

- Target: existing `r2-fileshare` Worker and `https://api.pan.mup.ccwu.cc`; published at 20:06:50 Asia/Shanghai.
- Active deployment: `970bd48a-eb7b-4a29-817f-2c1714618847`; version `daf5e468-8572-4705-a296-c97d563ab593`, 100% traffic.
- The uploaded 104,666-byte main module was downloaded again and matches local SHA-256 `19ad38aa08d876e48e83a33575f6faa459ec664c5025ef5e17f3914a8909db85`.
- Before/after fingerprints match for all 11 existing bindings and runtime settings. The compatibility date remains `2025-09-23`; the hourly `0 * * * *` cleanup and subdomain/preview switches are unchanged. The native upload `keep_bindings` mechanism retained variable, D1, KV, R2, and secret bindings without retrieving or re-sending the JWT secret.
- No schema migration, resource creation, user/role update, registration-setting update, or transfer-key rotation/removal was performed. Existing managed keys continue to be checked through the original D1 setting. Anonymous verification requests produce normal rate-limit/audit entries; they do not create uploads or consume file downloads.
- Rollback reference: previous deployment `cc7ccf76-9f5f-41f1-a541-582ef0c31fd6`, version `8825d030-c0ac-4380-b3ee-29883e715ffe`. The original downloaded module response and sanitized before/after state are retained under `F:\cloudflare-r2-fileshare\work\release-20261204`.

### Pages

- Target: existing Pages project `r2-fileshare`, production branch label `main`, frontend `https://pan.mup.ccwu.cc`; release completed at 20:08:48 Asia/Shanghai.
- Deployment: `d777417a-818f-4f9a-9ec1-da7ec83581bb`. This Pages branch label does not change GitHub main; source remains on the independent recovery branch.
- Included changes: switchable Chinese/English, lazy admin tabs, homepage copy/spacing/card improvements, and shared Agent transfer-key explanations with both code/link download examples.
- Rebuilt with the existing ignored production environment; the API remains the custom hostname and the real public Turnstile site key is retained. No local verification bypass or test key was published.
- Live entry `/assets/index-D6-W9Qox.js` matches local SHA-256 `6a69c003c53d61c61ee3044af8d0fe0bcee39b1e32526dd5e846063159b11617`; the admin Dashboard chunk also matches the local build byte-for-byte.
- Rollback reference: previous production Pages deployment `24ff0e73-4c4b-46b2-9912-057690b8e0a0`.

### Real production verification and remaining boundary

- `F:\cloudflare-r2-fileshare\work\production-smoke-20261204.mjs` passes eight live checks with no API or challenge fixtures: unchanged closed registration/CORS, agent code/link/HEAD authentication rejection, HEAD/Range preflight, preserved public human verification, matching deployed assets, bilingual switching/persistence, deep-link guards, and 390px bilingual layout without horizontal overflow or page exceptions. No requests use the former workers.dev API hostname.
- Missing agent keys return `401`, an intentionally invalid test key returns `403`, public downloads without verification return `400`, and the new preflight returns `204`. Our workstation requests received application responses rather than edge challenge pages.
- The previously recorded 119 isolated/local browser tests and nine local HTTP checks remain the authenticated functional evidence for the unchanged application source. This production smoke is anonymous: it does not prove a successful transfer with the user's real key or from the actual agent's network. No production key was requested, extracted, replaced, or logged for testing; no zone/WAF protection was changed.
- Release artifacts, rollback metadata, hash checks, and live screenshots/reports remain in `F:\cloudflare-r2-fileshare\work`. Use the existing key for a real agent pickup after publication; keep it in the agent's secret configuration and out of chat/URLs.

## Dual-provider verification (2026-12-04, local-only)

### Implemented

- Added the administrator's three verification modes in the existing Site settings
  tab: Cloudflare Turnstile, Captcha.la, and Automatic by region. Automatic is fixed:
  platform country `CN` uses Captcha.la, all other/unknown countries use Turnstile.
  Registration and verification settings save independently and atomically.
- Unified login, registration, pickup, and public download verification. The backend
  selects the provider and requires an exact scene/hostname, fresh success result,
  and atomic single-use token digest. Failed validations consume proofs too; five
  concurrent redemptions permit only one. Old Turnstile proof fields are compatible
  only when Turnstile is selected. No query-token, debug-flag, missing-secret,
  alternative-provider, degraded/offline/client-only, or production-test-key bypass.
- Issuance, verification, and the existing business routes are rate-limited before
  expensive operations. Fixed the shared limiter's concurrent update/read race;
  untrusted forwarding headers no longer split IP buckets. Bounded JSON, strict
  media types, fixed upstream URLs, redirect rejection, and an eight-second vendor
  timeout fail closed. Proofs and secrets do not enter audit logs.
- The bilingual frontend loads only the selected SDK. Replaced the old Turnstile
  wrapper/composable and removed its unused dependency. Locale/action changes,
  unmount, failed submissions, errors, expiration, and manual retry invalidate the
  proof; stale async work is discarded. No automatic retry storm or offline pass;
  Retry-After and vendor rate-limit cooldowns are preserved.
- See `CAPTCHA.md` for deployment configuration, request compatibility, security
  boundaries, rate limits, and the real-human acceptance step still outstanding.
  Updated stale Turnstile setup instructions that previously described unsafe bypasses.

### Verification evidence

- Backend: **169/169** isolated workerd tests pass, including a real eight-second
  abort of a stalled mock provider. Existing Agent transfers and all previous tests
  remain covered. Windows EBUSY temporary cleanup and canceled-stream diagnostics
  are non-fatal; test exit status is zero.
- Frontend: **57/57** unit/component tests; zero-warning ESLint; changed-file Prettier
  checks; production frontend environment validation and optimized build pass.
  Repository-wide Prettier checking separately exposed pre-existing formatting
  differences and a JavaScript file named `scripts/.eslintrc.json`; those unrelated
  baseline files were not rewritten or reported as passing.
- Browser: **21/21 dev + 21/21 production-preview** flows pass, with no skips/flaky
  results or page exceptions. Includes both providers across all four entrypoints,
  administrator saves of each mode, country-selection fixtures, SDK faults,
  expiry/cooldown, existing features, bilingual layouts, and 390px overflow checks.
  API/challenge results are fixtures, not a real human acceptance claim.
- Independent HTTP: `work\captcha-http-smoke.mjs` passes seven grouped scenarios
  through a fresh Miniflare runtime for both providers, real registration/login/
  uploads/pickup/download, SHA-256 byte comparison, one-of-five concurrent proof
  redemption, quota, scene/provider rejection, and CORS. Upstream responses are
  explicitly fixtures. The existing Agent HTTP smoke also passes all nine checks.
- Genuine Captcha.la API checks with the ignored real application configuration:
  issuance succeeds, and a fabricated pass token is rejected. A real Chromium
  session loads the vendor CDN SDK and reaches challenge initialization with no
  page exceptions, but the automated browser receives `verify_failed` /
  `server_token_invalid`. The login button remains disabled. A real-app successful
  human solve plus successful redemption/replay rejection is not yet verified.
- Secret scanning covers current tracked/untracked source and generated production
  files. No provided App Secret, CF API token, or private-key material is found.
  The real application configuration remains only in Git-ignored `.dev.vars` with
  owner-only ACL; no production credentials were retrieved or changed.

### Preview and release boundary

- New independent preview: `http://127.0.0.1:5175`, API `127.0.0.1:8788`, using
  `F:\cloudflare-r2-fileshare\work\captcha-preview.mjs` and separate local state.
  Demo-only account `demo-admin` / `LocalPreview2026!`; default Captcha.la mode.
  No Turnstile production secret is copied into this preview, so enabling
  Turnstile/Automatic is correctly refused until it is configured.
- Before production release, confirm the Captcha.la app allows the real frontend
  hostname and requires server tokens (`server_token_required=true`). The latter
  must be enabled at the vendor; local issuance cannot prevent direct App Key quota
  abuse unless the vendor enforces it. Do not silently relax validation for testing.
- This revision is committed/pushed only on `recovery/rebuild-20261202` at the user's
  request. **No Worker/Pages deployment, WAF change, user/role mutation, production
  setting change, key rotation, resource replacement, or migration was performed.**

## Captcha.la single-use renewal repair (2026-12-04, Asia/Shanghai)

- Confirmed that `server_token_required` is the provider console's
  "要求服务端签发 challenge token" switch. It must not be disabled to hide a token
  reuse error. The Worker still issues 300-second `max_uses=1` tokens with the same
  IP issuance limit, and no backend acceptance condition changed.
- Traced real initialization order using token SHA-256 fingerprints only. The SDK
  started a second initialization with the initial token after `verify_failed`,
  received `server_token_invalid` / `reason: used`, and originally had no renewal
  callback. Added the official `serverTokenProvider` hook with manual refresh;
  real traffic now shows fresh issuance and a different token on its retry.
- Renewal is capped at three additional tokens per mounted widget, has a nine-second
  deadline, rejects overlap/repeated tokens/context changes, cancels pending work
  at teardown, and clears any proof before restarting. An SDK server-token recovery
  is no longer treated as a terminal error. Issuer 429 cooldowns survive failure,
  and no renewal result can enable a business action by itself.
- Verification refusals (`business`/`blocked`) are distinguished from script/network
  loading errors in both languages. Expiry, provider mismatch, test/offline/degraded
  tokens, replay prevention, quotas, and Agent-key isolation remain unchanged.
- Regression: final **85 frontend unit + 169 isolated workerd tests**, **25 dev +
  25 production-preview Playwright tests**, seven human-verification HTTP smoke
  scenarios and nine Agent HTTP checks pass. An earlier dev repetition was
  interrupted after three fixture-flow timeouts. Its artifacts remain in
  `work\playwright-results-interrupted-20261204`; focused 5-case reruns and final
  complete 25-case dev/production reruns pass without source changes or increased
  timeouts. No cause for the interruption is claimed without evidence. ESLint,
  changed-file formatting, frontend environment/build and secret scanning pass.
  Browser success paths use explicit fixtures; Windows workerd EBUSY cleanup
  warnings are non-fatal (exit zero).
- **Outstanding real-provider acceptance:** a fresh valid server token still gets
  upstream `verify_failed`. Diagnostic-only callback tracing shows SDK error class
  `blocked`, `retryable: false`, without a more specific reason in the response.
  This is independent of the repaired `used` recovery and is not proof that the
  problem is merely automation. The real submit button remains disabled; no
  successful human solve/redeem/replay check is claimed. Check the provider's own
  verification logs and hostname/security configuration before production release.
- Evidence and temporary diagnostic scripts stay under
  `F:\cloudflare-r2-fileshare\work`; no raw tokens or secrets were logged or added
  to Git. The independent preview remains `http://127.0.0.1:5175`. This repair is
  local/recovery-branch only: **no Worker/Pages deployment or production-state
  change**.

## Captcha.la click-driven popup follow-up (after c1dda8a)

- Reproduced two full verification lifecycles against the real SDK/API, rather
  than counting the controlled browser fixtures as vendor acceptance. Float mode
  eagerly initializes a challenge; after that request spends the token and fails,
  the user click reuses it and receives `server_token_invalid` / `used`. Testing
  manual versus auto refresh alone did not prevent this. The inspected CDN build
  counts successful inits, not the already-consumed failed preload, for its
  proactive token-renewal decision.
- Removed eager `appendTo`/`bindTo` mounting. A bilingual, keyboard-operable native
  trigger now calls the public popup `verify()` API only after a user gesture.
  Loading, active verification, renewal, and already-verified states suppress
  double starts. Closing without success clears proof, closed-popup callbacks
  are ignored, and reopening allows bounded SDK renewal. The existing three-extra-
  token cap, nine-second deadline, cancellation, config consistency checks, and
  issuer/vendor cooldown behavior remain in force. Ordinary network retries and
  offline fallback remain disabled.
- The uninstrumented real run in
  `F:\cloudflare-r2-fileshare\work\captcha-browser-click-live-report.json` shows
  zero init requests before the first click and one init per attempt across two
  distinct issued-token fingerprints. The second attempt uses Enter. No `used`
  error remains in that reproduction. **The fresh requests still return upstream
  `verify_failed`; real human solve/redeem/replay acceptance remains unverified.**
  The login button stays disabled, and no login request is sent. No claim is made
  that browser automation, IP, or the domain alone explains that separate refusal.
- Final regression: **88 frontend unit + 169 workerd tests**, **27 dev + 27
  optimized production-preview browser tests**, ESLint, changed-file Prettier,
  frontend env validation, production build/optimization, and a 140-file secret
  scan pass. Browser success paths remain explicit fixtures. No timeout increased.
  Initial accessible-name failure artifacts and an isolated focused dev
  download-route timeout are retained in the two `work\playwright-results-*-
  20261205` directories documented in `CAPTCHA.md`. After the accessible-name fix,
  the final complete dev rerun passes without further source changes. Non-fatal
  workerd EBUSY cleanup warnings did not change the zero exit status.
- Local preview stays `http://127.0.0.1:5175/login`. This is a local/recovery-branch
  change only: no Worker/Pages deployment, production setting, user/role, secret,
  WAF, database schema, or storage change was made. Vendor-side
  `server_token_required` was not disabled or changed, and `max_uses=1` plus all
  strict backend validation/replay/rate-limit protections remain unchanged.

## Official Captcha.la demo comparison (2026-12-05, Asia/Shanghai)

- Read and ran the actual official server-token HTML/PHP demo as a baseline.
  Eight real SDK/API scenarios are recorded by the work-only comparison script.
  Current clean homepage/pickup sends no pre-click init and one post-click init,
  but receives `verify_failed`; the user's exact multi-request screenshot session
  has not been captured and is not claimed resolved.
- The official HTML with our issued token also reproduces `verify_failed` followed
  by secondary `used`. Diagnostic JSON issuance with the official example's
  10-use allowance still gets the original refusal. Thus increasing the allowance
  is not a fix; no backend limit was changed.
- A documented-hook control confirms a different renewed token fingerprint enters
  the subsequent init and is still refused. The official remote demo loads a real
  challenge using its own app configuration. Neither control establishes the
  precise reason our application is refused; provider verification/risk logs are
  needed. No CAPTCHA answer, detection signal, SDK response or protected backend
  acceptance was bypassed or modified.
- No application-code edit, deployment, credential/configuration change or new
  fixture-test acceptance is claimed. Full details and report locations are in
  `CAPTCHA.md`. Real-app human solve/redeem/replay remains outstanding.

## Manual-test observation and native control (2026-12-05)

- The user's fresh manual attempt did not create a provider log. Earlier
  automated-risk blocks are not evidence about that attempt. Paused real-vendor
  browser automation instead of generating more ambiguous provider logs.
- Rechecked the user-supplied official Markdown documentation. Added an isolated
  work-only HTML page at `http://127.0.0.1:5175/__captcha-official/`, using the
  documented loader/init/bindTo flow, real one-use server tokens and the existing
  strict local login handler. It records each stage, official error details and
  sanitized diagnostics locally; a successful pass also tests replay rejection.
  No Vue or application widget/state layer runs on this page.
- Seven closed-fixture diagnostic checks pass, with no real issuer/verification
  traffic, plus syntax checks. No claim is made that the manual failure is fixed
  or that the real provider path passes. See `CAPTCHA.md` for artifact paths and
  exact acceptance boundaries.
- Application source, provider security settings, production resources and
  deployments are unchanged. The preview continues on the same 5175 origin with
  its separate 8788 API and persisted local state. Work-only diagnostic scripts
  remain outside the Git repository.

## Native manual trace follow-up (2026-12-05)

- Manual run `524b1333-7f34-4193-be19-8bd0e8d45cae` issued two different token
  fingerprints and entered renewal before the user clicked; it ended in `used`
  without reaching SDK success or backend login. This is not evidence that the
  user's environment is blocked, nor does the trace include the first init error.
- Corrected the work-only page's premature `bind_ready` label and enabled state:
  it now waits for official `onReady` and reports method return separately.
- Three closed-fixture tests of the unmodified current SDK show that a click
  during preload renewal does not initiate another request: the SDK has not yet
  attached its bound click handler. The same fixture error occurs without a
  click. Nine diagnostic-tool checks pass, including pending/refused preload.
  These tests do not contact a real captcha/issuer or prove live acceptance.
- No application code, online deployment, credential, setting or security limit
  changed. The callback trace did not contain the earliest init response; the
  following update records the user's subsequent confirmation.

## First-init refusal and issuer-contract check (2026-12-05)

- User confirms the earliest manual native-control init already returned
  `server_token_invalid`, `reason=used`. Treat this as first-init refusal, not a
  secondary retry error, Vue problem, or proof of an automation/risk block.
- Current official API documentation confirms our `verify.captcha.la` issuer
  host and form request contract. The old demo's alternative host is not a fix.
- Exactly two issuance-only form/JSON checks at 01:24:29-30 Asia/Shanghai returned
  HTTP 200 / `code=0`, fresh timestamps, 300-second lifetimes, distinct token
  fingerprints and dynamic, non-aged responses. No usage-state field is returned.
  These calls made zero captcha init/solve/validate requests and cannot establish
  that the earlier manual tokens were unused at the supplier.
- The official successful-flow consumption rule and observed first-init refusal
  remain unexplained. A sanitized supplier-correlation brief and issuance report
  are retained in `work`; see `CAPTCHA.md`. No extra user clicking, speculative
  application patch, provider weakening, or deployment was performed. The fault
  is **not claimed fixed** and real human solve/redeem/replay is still outstanding.

## Live public-key control and bounded negative control (2026-12-05)

- Actual official public test keys pass issue -> original SDK -> vendor validate;
  pass-token replay and one-use server-token reuse are both rejected. Repeated
  once after final diagnostic assertions; both runs pass. The CDN SDK hash is
  unchanged. This is not this application's protected login or human acceptance.
- Two single-request controls with the real public app key and a nonexistent
  token return `invalid/expired`, no challenge. No real-app token was issued or
  real captcha solved by these controls; they do not explain manual `used`.
- Five unmodified-SDK closed-fixture controls now pass. Host failover can occur
  under `retry=never` without incrementing `X-Captchala-Attempt`; do not infer
  request uniqueness from that header's absence. Nine native diagnostic checks
  also pass. Fixture runs make zero real vendor/issuer requests.
- Official API and error-handling docs disagree on consumption timing. Preserve
  that uncertainty; neither it nor synthetic failover proves the manual cause.
  Work scripts/reports and full boundaries are documented in `CAPTCHA.md`.
- No application-code, dependency, configuration, provider protection or deployed
  state changed. Public test keys remain confined to standalone work scripts.

## Official token-update hook boundary (2026-12-05)

- Four new closed-fixture controls pass: direct update before verification,
  update during pending host failover, provider renewal after token rejection,
  and no provider invocation between transport-failover hosts. The next explicit
  verification uses a replacement token; an already-built init payload does not.
- Only synthetic tokens and intercepted HTTP were used, with a read-only
  pre-encryption serialization observer. No live supplier request, real-app
  credential read, SDK change or application patch was needed. The script/report
  are in sibling `work`; see `CAPTCHA.md` for limitations and fixture refinement.
- The public hooks do not establish a fix for the manual first-init `used`.
  Supplier-side issuance/consumption correlation remains necessary. No extra
  user clicking was requested, no protection was weakened and nothing deployed.

## Reversible production trial and rollback rehearsal (2026-12-05)

At the user's request, published dual-provider source `af67413` to the existing
Worker/Pages production targets. This supersedes the earlier local-only status;
it does **not** supersede the unresolved real Captcha.la acceptance result.

- Final Worker version/deployment: `9065511b-8702-4ad9-9aae-637f88fbcfdf` /
  `7f38759d-a5be-4f7f-b8ed-e6130e6571a2`.
- Production Pages: `4579c325-8045-46a3-8c09-fd07a41ca30e`, frontend
  `https://pan.mup.ccwu.cc`, existing API `https://api.pan.mup.ccwu.cc`.
- Added the public Captcha.la App Key and its encrypted Worker secret without
  logging either credential value. All previous 11 bindings/runtime settings,
  schedules and domain switches are retained. No data migration, user/role/file
  operation, key rotation, registration/mode change or WAF relaxation was done.
  Anonymous production configuration confirms Turnstile is still selected.
- Real rollback restored the old Pages deployment `d777417a-818f-4f9a-9ec1-da7ec83581bb`
  and Worker version `daf5e468-8572-4705-a296-c97d563ab593`. Legacy API behavior and
  the original entry hash returned. Restoration of the new release then passed.
- A first verification assertion incorrectly treated latest-upload script content
  as active rollback content. It failed after the rollback succeeded; runtime
  checks confirmed that distinction. The corrected verifier uses active version
  ID/ETag and preserves latest-upload hashing separately. Original transaction
  evidence is retained in `work/release-20261205-captcha`.
- Fresh local checks: 169 backend + 88 frontend + 27 production-preview browser
  tests, lint, build/environment validation, Worker dry run and secret scan pass.
  Browser/provider success tests are fixtures. Anonymous live checks pass at all
  five release/rollback checkpoints, but no real Captcha.la solve was automated,
  no real user's password/key was extracted and no successful live login/transfer
  is claimed. Windows workerd temporary cleanup warnings remain non-fatal.
- Backups, guarded switch/rollback commands and safe record-collection instructions
  are in `F:\cloudflare-r2-fileshare\work\release-20261205-captcha\OPERATIONS.md`.
  The user can retain an authenticated admin tab, select Captcha.la and test in a
  separate window, then switch back to CF if it fails. Real human redemption and
  replay rejection remain outstanding. See `CAPTCHA.md` for full boundaries.

## Production security closeout (2026-12-05, Asia/Shanghai)

- Task: complete dual-provider/automatic-region release review after the user
  reports a successful production Captcha.la verification.
- Goal: rule out provider/geography exemptions, bound supplier expenditure and
  fix related preview/download/key-rotation bypasses before normal release.
- Result: 29 added isolated security cases pass with all previous cases
  (198/198 backend); 88/88 frontend and 27/27 production-preview browser flows
  pass. Three independent HTTP suites pass (7 + 9 + 7 grouped checks), including
  actual Chromium PNG rendering and sandboxed SVG script rejection. One real
  no-server-token SDK request is rejected by the supplier as
  `server_token_required`, without issuance or solving. Build/lint/secret scan
  and Worker dry run pass. Source fixes and test-harness failures/rechecks are
  detailed in `SECURITY-RELEASE.md`.
- Notes: neither CAPTCHA mode nor provider risk settings, production accounts,
  secrets, registration state, files or schema are changed. The release is
  Worker-only, with guarded original bindings/runtime and a reversible code
  deployment; the alternate workers.dev entry is to be closed while keeping
  the custom API hostname. Geography is a UX rule, not authorization. Shared
  caps contain cost but can deny service when exhausted; no DDoS-immunity or
  complete WAF/billing audit is claimed. The old localhost `used` cause and a
  captured real-app redemption/replay trace remain unproven, not silently
  reported as passing. See the subsequent deployment receipt for live IDs.

### Final security deployment receipt

Source `5bd3c2e` is now at Worker version
`824466f2-d7f1-44ee-8c6c-8ca9fab79030`, deployment
`048184bf-d832-49f2-ae0e-4a6c7ef51539` (100%). All 13 original binding
fingerprints/runtime settings/schedules are retained. workers.dev and preview
URLs are disabled; the existing custom API still passes live checks. Pages and
its tested entry hash are unchanged. Registration remains closed, and no
CAPTCHA mode/provider policy/credential/data/schema change occurred. Before/after
live negative checks pass. New guarded rollback/restore commands and detailed
operating caveats are under `work\release-20261205-security\OPERATIONS.md`;
the prior captcha release script deliberately refuses this later deployment.
See `SECURITY-RELEASE.md` for full evidence and residual-risk assessment.
