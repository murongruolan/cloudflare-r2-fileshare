# Dual-provider human verification

## Current acceptance status (2026-12-05)

The user now reports a successful production Captcha.la verification, followed
by non-interactive passes. This supersedes the earlier observation that no real
human had succeeded; it is not a captured business-redemption/replay trace.
The previous localhost first-init `server_token_invalid` / `reason=used` still
has no proven cause. No supplier policy was weakened or SDK retry added to
manufacture a successful result. Historical local-only/pending statements below
describe their dated experiments, not the current deployment status.

The final focused security review and tested hardening are documented in
[SECURITY-RELEASE.md](SECURITY-RELEASE.md), including distributed quota limits,
preview bypass fixes, D1-authoritative downloads, real supplier requirement
checking, deployment/rollback evidence, and explicit residual risks.

## Administrator controls

Dashboard -> Site settings -> Human verification offers exactly three modes:

| Stored `captcha_mode` | Behavior |
| --- | --- |
| `turnstile` (default) | Cloudflare Turnstile everywhere |
| `captchala` | Captcha.la everywhere |
| `auto` | `request.cf.country === 'CN'`: Captcha.la; every other/unknown country: Turnstile |

The region rule is fixed in server code, not configurable by visitors. Hong Kong,
Macao, and Taiwan do not match `CN`. Header/query country overrides and visitor
provider selection are rejected or ignored. A changed mode takes effect on new
validation requests; an old widget may need a manual refresh. This is deterministic
selection, not outage failover: an error never silently switches providers or skips
verification. The entire-page Cloudflare/WAF challenge remains a separate layer.

Registration and verification settings save independently. Only authenticated
administrators can update them; invalid multi-field updates write nothing. Selecting
an unconfigured provider is rejected. Automatic requires both providers. Existing
accounts, roles, file storage, quotas, and the shared Agent transfer key are unchanged.

## Configuration

Set these on the existing Worker, preserving all existing bindings:

| Binding | Purpose |
| --- | --- |
| `FRONTEND_URL` | Exact frontend origin; its hostname is required in validation results. HTTPS in production. |
| `ALLOWED_ORIGINS` | Existing exact CORS origin allowlist. |
| `TURNSTILE_SECRET_KEY` | Worker secret binding, falling back to the original `TOKENS` KV key of the same name. |
| `TURNSTILE_SITE_KEY` | Optional Worker public binding, then KV key of the same name. If absent the frontend uses its existing `VITE_TURNSTILE_SITE_KEY`. |
| `CAPTCHALA_APP_KEY` | Captcha.la public App Key, served only when selected. |
| `CAPTCHALA_APP_SECRET` | Captcha.la Worker secret binding; never a `VITE_` variable. |

Real secrets belong in the provider secret store or an ignored local `.dev.vars`,
not in Git, frontend source, generated bundles, command arguments, or logs. Admin
settings expose configuration booleans only, never secret values.

Allow the frontend hostname in both providers' dashboards. For Captcha.la, enable
**`server_token_required=true` in its application dashboard**. The backend always
issues a 300-second, `max_uses=1` server token after local rate limiting. Without
the dashboard requirement, third parties can still call the vendor directly with
the public App Key and consume challenge quota outside our issuance limit. Issuing
server tokens locally does not, by itself, prove that vendor-side setting is enabled.

The dashboard labels this switch **"要求服务端签发 challenge token"**. It should be
enabled, not disabled as a workaround for `server_token_invalid`. A single-use
server token is not reusable for the whole lifetime of a page: starting another
challenge can consume another use, even when the previous initialization failed.

The frontend uses a native, translated button and the public popup `verify()` API.
It deliberately does not call `appendTo()` or `bindTo()`: those mount paths preload
a challenge and can spend a single-use token before the user clicks. Initializing
the SDK alone does not start a challenge in the tested vendor build. Double starts
are disabled while loading/verifying/renewing, and a verified trigger cannot replay
its proof. Closing an unfinished popup clears proof and permits another click;
late success callbacks from the closed popup are ignored.

The frontend supplies `serverTokenProvider` with `refreshExpired: 'auto'` so a
spent token can be replaced before a restart, or a rejected/expired token replaced
through the same rate-limited endpoint. This option alone did not repair the
observed preload-failure path; avoiding eager challenge startup is essential. An
SDK recovery already in progress is not destroyed by its intermediate error. Renewal is
limited to three extra tokens per widget, with a nine-second deadline, no parallel
renewal, and cancellation on unmount/reset/locale/action changes. A renewal clears
any existing proof and never counts as a successful human verification. Repeated
tokens and changed provider/app/action are rejected. Issuer `Retry-After` survives
widget teardown. Ordinary automatic network retries and offline passes stay off;
the backend continues to issue `max_uses=1` and enforce every validation check.

IP binding on Captcha.la server tokens is intentionally omitted: private relays,
mobile networks, and split-tunnel proxies can use different egress IPs for this site
and the vendor. Requests to validation still carry Cloudflare's connecting IP.

No schema migration is needed. `settings.captcha_mode` is inserted on first save;
atomic replay records reuse `rate_limits` and its existing 24-hour cleanup.

## Request contracts

1. `GET /captcha/config?action=login|register|pickup|download` returns the selected
   `{provider, siteKey, action, serverToken?}` with `Cache-Control: no-store`.
   Registration challenges are not issued when registration is closed.
2. Login, registration, and pickup JSON includes:
   ```json
   {"captcha":{"provider":"captchala","token":"pt_..."}}
   ```
3. Public `GET /r/<file-id>` uses `X-Captcha-Provider` and `X-Captcha-Token` headers.
   Proofs must not go in URLs. Pickup and downloading require separate tokens.
4. Old `turnstileToken` JSON and `X-Turnstile-Token` headers remain accepted only
   when Turnstile is currently selected. Mixing old/new contracts is rejected.
5. Agent `/upload/private` and `/download/private` retain their existing key-based
   authentication. No public endpoint gains an Agent-key verification bypass.

## Enforced security controls

- Verification is required on all four public actions, independent of whether the
  UI is present. Missing configuration, storage faults, upstream errors/timeouts,
  invalid JSON, HTTP errors, and redirects fail closed. Secrets/hosts are fixed
  server-side; no visitor-supplied upstream URL is fetched.
- Accept only boolean success/valid, the exact expected action and frontend
  hostname, and a timestamp no older than 300 seconds (at most 30 seconds future skew).
  Normal Captcha.la accepts only `pt_` pass tokens; `dg_`, `offline_`, `co_`, `sct_`,
  production test tokens, and degraded/test validation responses are rejected.
- Before upstream validation, atomically claim the SHA-256 token digest in D1.
  Only one concurrent request succeeds; a failed validation or network error also
  consumes the proof. Digests are shared across actions/providers/IPs. Raw proofs
  are not persisted. This closes races even if a provider has delayed replay detection.
- Atomic IP limits precede expensive work. Forwarded-for/real-IP/client-IP headers
  cannot create alternative identities: only `CF-Connecting-IP` is used, otherwise
  all unknown clients share one bucket. Country selection uses `request.cf`, never
  country headers. On any protection-store error, requests are rejected.
- Limits: configuration issuance 30/IP/5min; shared verification 60/IP/min;
  login 30/IP/5min plus 10/account/15min; registration 10/IP/hour; pickup 30/IP/min;
  public download 120/IP/min plus the shared verification limit. Switching mode or
  scene does not reset shared buckets. Distributed abuse still needs edge/provider
  rate controls; no application CAPTCHA eliminates all abuse.
- Security-release global ceilings additionally bound Captcha.la issuance to
  300/hour and 1,000/24h across all IPs/actions/modes, and both providers'
  validation attempts to 120/minute and 3,000/24h. Limits reject with 429 and
  `Retry-After`; failures count. These cost caps can be exhausted deliberately
  and are not a substitute for edge protection. See `SECURITY-RELEASE.md`.
- Inbound JSON objects are bounded to 8KiB, provider JSON to 16KiB. Provider requests
  time out at 8 seconds, do not follow redirects, and never run on the browser with
  an App Secret. Strict media types reject `application/jsonp`.
- SDKs load only on demand, with a 15-second script timeout and deduplicated loads.
  Unmount/locale/action changes cancel or discard stale work. Expiration, errors,
  submissions, and retries clear proofs. No offline pass or automatic retry loop;
  manual retries respect local and vendor rate-limit cooldowns. Both languages work.
- `TURNSTILE_ENFORCE=false` and `TURNSTILE_SECRET_KEY_DEV` no longer disable protection.
  `CAPTCHA_ALLOW_TEST_KEYS=true` is considered only when both the request hostname
  and configured frontend hostname are loopback. It does not waive action/hostname/
  freshness checks; public vendor test keys with synthetic context are not a
  successful real-app end-to-end test. Never enable this flag on a public deployment.
- Audit events store provider, scene, and generic errors, not proofs or secrets.

## Local verification (2026-12-04, Asia/Shanghai)

No production Worker, Pages, WAF, user, role, key, or setting was changed in this revision.

- Backend workerd tests cover both providers, three settings, fixed geographic rules,
  client spoofing, wrong/missing context, all four routes, concurrent replay, atomic
  throttling, provider errors, and failed storage. They use isolated D1/KV/R2.
- Frontend unit tests and dev/production-preview Playwright flows cover widget and
  loader lifecycles, both languages/mobile layouts, retries, expiry, all four forms,
  and independent admin saves. API/SDK responses in Playwright are controlled fixtures.
- `F:\cloudflare-r2-fileshare\work\captcha-http-smoke.mjs` runs real HTTP through a
  fresh Miniflare instance, including both providers' registration/login/upload/
  pickup/download, exact bytes, quota accounting, 1-of-5 concurrent redemption,
  rejected replays/wrong scenes/providers, and CORS. Provider responses are fixtures.
- The existing `work\agent-smoke.mjs` separately rechecks shared-key code/link/Range/
  HEAD downloads and public verification isolation. Both use no production data.
- `work\captcha-live-check-report.json` records genuine vendor API issuance and
  rejection of a fabricated pass token using the ignored real application configuration.
- The final source passes **85 frontend unit tests**, **25 dev + 25 optimized-
  production-preview browser tests**, and the unchanged **169 workerd tests**.
  An earlier repeated full dev run was interrupted after three fixture-flow
  timeouts; it is not counted as a passing run. Those failure artifacts are retained
  in `work\playwright-results-interrupted-20261204`. Focused 5-case dev/production
  reruns and subsequent complete 25-case dev/production reruns pass without source
  changes or increased timeouts. No specific cause of that interruption is asserted.
  ESLint, changed-file Prettier, frontend environment validation, production build,
  both HTTP smoke scripts, and exact-secret/generated-bundle scanning pass.
  Browser API/SDK success responses remain explicit fixtures.
- `work\captcha-token-trace.json` correlates genuine issue/init requests by short
  SHA-256 token fingerprints, never raw tokens. Actual request order was: initial
  init -> `verify_failed`; another init using the same token -> `reason: used`;
  fresh local issuance -> init using the different fingerprint -> `verify_failed`.
  The missing renewal hook was a real integration bug fixed in the earlier repair.
  That repair recovered after `used` but did not prevent preload from spending the
  initial token. The subsequent click-driven repair below supersedes its manual
  refresh/mount strategy.
- The remaining upstream refusal is **not resolved**: the actual SDK reports
  `{code: 'verify_failed', class: 'blocked', retryable: false, willRetry: false}`.
  It is displayed as verification failure, not a script-loading failure. The
  vendor response provides no more specific rejection reason. Do not claim this
  proves automation, bad credentials, or a hostname problem without provider logs.
  `work\captcha-browser-live-report.json` also records a non-instrumented genuine
  browser run: no application login was attempted and the submit button stayed
  disabled. A successful real-app human solve/redeem/replay check is **not yet
  verified**, in either the headless or visible-browser checks. No validation was
  weakened to disguise this outstanding acceptance step.

Independent preview: `http://127.0.0.1:5175` (API `127.0.0.1:8788`), started by
`F:\cloudflare-r2-fileshare\work\captcha-preview.mjs`. It uses separate local state
and the real test application configuration. Local demo account: `demo-admin` /
`LocalPreview2026!`. No production Turnstile secret is copied into this preview;
Turnstile/Automatic are correctly unavailable until both providers are configured.

## Click-driven single-use repair

- Reproduced two complete attempts (click, refusal, manual retry, click again) with
  the actual vendor SDK and APIs. Both float/manual and float/auto sent an eager
  init, another init with the same token (`server_token_invalid`, `reason: used`),
  then an init with a freshly issued token (`verify_failed`). Simply changing
  `manual` to `auto` did not prevent that sequence.
- Focused inspection of the public CDN build explains the difference: its
  `initChallenge()` increments `serverTokenUses` only after successful init, whereas
  the observed upstream refusal has already spent the token. Its proactive refresh
  therefore misses this failed-preload case. This is an observation about the
  inspected SDK build, not a guarantee about future CDN versions. No vendor SDK,
  request payload, detection signal, or verification response was patched in the
  application.
- Replaced eager float mounting with an application-owned native button calling
  the public popup API. The uninstrumented real-browser repeat is recorded in
  `work\captcha-browser-click-live-report.json`: two config requests return distinct
  token fingerprints, no challenge init occurs before either click, and precisely
  one init occurs per attempt. Neither returns `used`. The second attempt is
  keyboard-triggered. No backend validation or issuance limit changed.
- **Real-provider acceptance is still outstanding:** those fresh requests return
  `verify_failed`, not a pass token. Login stays disabled and no protected app
  request is sent. This run does not establish the cause of the vendor refusal or
  prove that a human can complete solve/redeem/replay. Provider-side verification
  logs are needed to diagnose that separate refusal; do not label it merely a
  browser/IP/domain problem without evidence.
- New regression coverage exercises no eager startup, a refused first attempt
  followed by a fresh second instance, keyboard startup, double-click suppression,
  close/reopen renewal, ignored late callbacks, and post-success replay suppression.
  Fixtures remain explicit simulations, not substitutes for real-provider acceptance.
- Final checks for this follow-up: **88 frontend unit tests**, **169 workerd
  tests**, and **27 dev + 27 optimized-production-preview browser tests** pass.
  ESLint, changed-file formatting, environment validation, build/optimization, and
  a 140-file source/generated-bundle secret scan pass. No test timeout was increased.
  The initial native trigger needed an explicit accessible name because its live
  status text was excluded from the button name; this is fixed. Its interrupted
  failing run is retained in `work\playwright-results-trigger-label-20261205`.
  A subsequent focused dev run timed out during the download-route transition;
  artifacts are retained in `work\playwright-results-popup-timeout-20261205`.
  The complete 27-case dev rerun then passed with unchanged source and timeouts;
  no unsupported cause for that isolated timeout is asserted. Windows workerd
  cleanup emitted non-fatal EBUSY warnings; the test command exited zero.

## Official-demo comparison (2026-12-05, Asia/Shanghai)

The user still observes several `init`/config requests ending in `used` on the
local homepage. The exact screenshot session was not accessible to browser tools;
do not claim the following clean-session reproduction explains all its requests.
No application runtime code or production configuration was changed in this check.

Downloaded the actual official `server-token.html` and `issue-token.php.txt`,
rather than relying on the documentation snippet. The PHP example uses JSON and
`max_uses: 10`; our backend follows the API reference's form encoding and uses 1.
The official Vue wrapper also does not expose core retry/offline-fallback options,
so replacing the adapter with that wrapper is not automatically equivalent.

`F:\cloudflare-r2-fileshare\work\captcha-official-compare.mjs` records eight real
SDK/API scenarios in separate browser contexts, without changing vendor responses:

- Current homepage/pickup: zero init responses before the click, one after it,
  returning `verify_failed`. An independent Chrome-tool run sees the same one-init
  failure. The protected pickup button stays disabled.
- Official HTML with only the application token endpoint and action substituted:
  eager preload returns `verify_failed`; clicking then returns `used`.
- Changing only issuer encoding to JSON still returns `verify_failed` then `used`.
- Changing only that diagnostic JSON issuance from 1 use to 10 returns
  `verify_failed` twice. This removes the secondary symptom, not the first refusal.
  The application's actual issuance limit remains 1.
- Official HTML plus the documented renewal hook: the initial fingerprint
  `2ed2c9d467104be2` is rejected, reused, then replaced by `0538300107c49408`.
  Diagnostic-only hashing at serialization confirms the new fingerprint really
  enters the next init, which still returns `verify_failed`. This observation uses
  instrumentation; the other baseline runs do not patch page/SDK built-ins.
- The same official HTML with our register configuration also fails. The official
  remote demo loads a real challenge under its own configuration; its demo key on
  loopback instead reports `domain_not_allowed`. These are controls, not evidence
  that our application's refusal is a domain, network, or automation problem.

All runs use CDN SDK SHA-256
`8ec1af6f1e8859bccc7ce365c6385152990a6ab5a6f3f7cdede6a0e74d448f59`.
Reports, downloaded originals and screenshots remain in the sibling `work`
directory; only token fingerprints are recorded. The explicit remaining blocker
is the cause of the first real-app `verify_failed`; the SDK reports `blocked`
without a specific upstream reason. Provider verification/risk logs are requested.
There is still no successful real-app solve/redeem/replay acceptance. No new unit
or fixture suite run is claimed for this documentation-only revision.

## Human-test correction and minimal local control (2026-12-05)

The user reports that a fresh manual attempt creates **no new provider log**.
The earlier roughly 36 pre-challenge blocks cannot explain this new observation:
some timestamps match our automated checks, and those checks must not be treated
as evidence that the user's normal browser is blocked. The precise manual failure
is unresolved. No further real-provider browser automation was run in this step.

Re-read the official `web-sdk.md`, `index.md`, `quickstart.md` and
`concepts/handling-errors.md`. Added a work-only native HTML control at
`http://127.0.0.1:5175/__captcha-official/`, independent of Vue, its router,
`HumanVerification`, and `CaptchalaWidget`. It follows the documented
loader -> `init({ product: 'bind', ... })` -> callbacks -> `bindTo()` flow.
It retains our real, rate-limited one-use issuer and the documented renewal hook;
offline fallback and ordinary automatic retries are disabled. It does not patch
the SDK, browser APIs, detection signals, vendor requests, or responses.

Opening the page alone does not load the SDK or issue a token. Click **load
official component**, then **start verification**. The page shows issuer HTTP
status, loader/core readiness, binding, and the official error-detail fields.
If a human gets a pass token, it submits through the existing strict local
`/auth/login` handler using the independent preview account, then checks that
one replay receives the expected 403. No production login, credential, resource,
or configuration is used. A callback alone is not reported as end-to-end success.

Diagnostic records are displayed/copyable and also saved to
`F:\cloudflare-r2-fileshare\work\captcha-official-events.jsonl`. The loopback-only
sink enforces the exact Host and Origin, named fields, request-size/event-count
limits and token redaction. No app secret, raw server/pass token, password, or
login session is logged. Local implementation and reproducible checks remain in
the sibling `work` directory: `captcha-official.html`,
`captcha-official-page.js`, `captcha-official-middleware.mjs`,
`captcha-official-check.mjs`, and the updated `captcha-preview.mjs`.

Seven explicit-fixture checks pass: success plus replay rejection, SDK refusal,
issuer 503, issuer 429, loader failure, renewal, and middleware security checks.
All browser vendor/API traffic in these checks is intercepted; **zero real
vendor requests** were made. Syntax checks pass. These are diagnostic-tool tests,
not real-provider acceptance or a rerun of the application's previous full suites.
The application runtime is unchanged; real human solve/redeem/replay remains
outstanding. Nothing was deployed, and no verification protection was relaxed.

## First manual native-control trace and readiness correction (2026-12-05)

Manual run `524b1333-7f34-4193-be19-8bd0e8d45cae` is saved by the local sink.
Times below are Asia/Shanghai, 2026-12-05:

- 01:08:29.183: first issuance completed, fingerprint `837d7843e26258b6`.
- 01:08:29.197-198: `bindTo()` called/returned. The old `bind_ready` name was
  misleading: this was not the SDK's ready callback.
- 01:08:31.102: the SDK requested renewal, **before** the manual click.
- 01:08:31.421: manual click, while that issuance was pending.
- 01:08:31.866: renewed fingerprint `6d2518defef7f8b8` received.
- 01:08:32.629: final SDK error `server_token_invalid`, class `server_token`,
  reason `used`, attempt 1, `willRetry=false`. No success callback or protected
  login/validation request was reached.

This reproduces a token error outside Vue, but it does not reveal the first
init response or which token entered each encrypted init. Distinct issuance
fingerprints alone do not establish the cause of the first upstream refusal.
Do not infer a risk block, a user double-click, or an SDK race from this trace.

Downloaded the current public core again; SHA-256 still matches the inspected
`8ec1af6f1e8859bccc7ce365c6385152990a6ab5a6f3f7cdede6a0e74d448f59` build.
In this build `bindTo` installs its click listener only after config preload
settles. An unmodified-SDK, **closed-fixture** check injects explicit `used`
responses and confirms: clicking during renewal and not clicking at all both
produce the same two-preload-request/final-error sequence. The former click
does not start a third request. A single popup `verify()` control sends nothing
before its click and one fixture init after it. These are lifecycle tests, not
evidence that real fresh tokens are invalid. Script/report:
`F:\cloudflare-r2-fileshare\work\captcha-sdk-first-start-check.mjs` and
`captcha-sdk-first-start-report.json`.

Corrected the native control: keep its button disabled until the actual SDK
`onReady`, record `bind_returned` separately from `widget_ready`, and disable the
button on error. Nine diagnostic checks now pass, including pending preload and
preload refusal, plus the three unmodified-SDK controls. Zero real captcha or
issuer requests were made by these automated checks. Application runtime and
backend/provider protections remain unchanged; nothing was deployed.

The callback trace alone did not identify the earliest init response. The user
subsequently confirmed that it too returned `server_token_invalid`, `reason=used`.
This supersedes the earlier request to identify that response; do not ask the user
to repeat the same test. The real-provider fault and human acceptance remain
unresolved.

## Fresh-token issuer contract follow-up (2026-12-05)

Re-read the current official API reference. It explicitly requires
`verify.captcha.la` for server-side endpoints and lets the client SDK choose its
own host. Our issuer follows this contract; the older PHP demo's
`apiv1.captcha.la` is not a reason to change production URLs or pin the browser
host. The reference also says a server token is consumed once per successful pass
flow. That documented behavior does not explain the user's first-init `used`.
It does not, by itself, prove a supplier implementation defect either. The later
cross-check below also finds a conflicting consumption description in the
official error-handling guide; do not treat the API reference alone as a
definitive account of runtime consumption.

Performed exactly **two issuance-only** calls at 01:24:29-30 Asia/Shanghai:
form-urlencoded and JSON, both `action=login`, `ttl=300`, `max_uses=1`, through
the configured proxy. Both returned HTTP 200 / `code=0`, distinct valid-format
52-character tokens, `expires_in=300`, current `issued_at`, and
`cf-cache-status=DYNAMIC` with no Age header. The response contains no use count
or remaining-use metadata. There were **zero challenge-init or validate calls**
in this check. These later tokens are not those used in the earlier manual run;
successful issuance does not demonstrate successful initialization.

Sanitized artifacts, outside Git:

- `F:\cloudflare-r2-fileshare\work\captcha-issuer-contract-check.mjs`
- `F:\cloudflare-r2-fileshare\work\captcha-issuer-contract-report.json`
- `F:\cloudflare-r2-fileshare\work\CAPTCHALA-UPSTREAM-REPRO.md`

Next diagnostic boundary is supplier-side correlation of issuance and the first
init: token state/usage transitions, duplicate internal requests, and lookup
consistency between the documented issuer and SDK-selected host. No documented
non-consuming server-token inspection endpoint was found. Do not invent one,
increase `max_uses`, disable `server_token_required`, or add more frontend retry
machinery as a substitute. No new automated real-captcha attempt was made.
Application source, existing validation/replay/rate limits and production state
are unchanged. Human solve/redeem/replay acceptance remains outstanding.

## Public-key live controls and transport boundary (2026-12-05)

Two bounded runs with the official **public** always-pass credentials completed
the actual vendor flow: issue with `max_uses=1` -> unmodified SDK -> `pt_test_`
success -> vendor `/v1/validate` returns `valid=true`, `test=true` -> replay returns
`valid=false`, `token_invalid`. A new widget with that same server token returns
`server_token_exhausted`, `reason=used`. The current CDN SDK SHA-256 still matches
the inspected build. Each run sent two init requests, one issuance and two
validations; no real application credential was used or changed. This proves a
working public-test vendor transport/SDK control, **not** human verification or
acceptance by this application's protected login handler.

Two separately bounded negative-control runs used our real public app key and a
deliberately nonexistent server token. Each sent exactly one init, no issuance
or solve, and received `server_token_invalid`, `reason=expired`, with no challenge.
Do not equate `expired` with a known previously-issued token in this control, or
assume it explains the user's different `used` response.

Expanded closed-fixture tests of the unmodified SDK: five controls now pass.
The two new cases inject a first clock-skew error or a transport failure, then a
`used` response on the next host. Even with `retry='never'`, this SDK can fail
over from `apiv1-n5.captcha.la` to `apiv1-n5.captchala.com`, ending in `used`.
Both HTTP attempts lack `X-Captchala-Attempt`; its absence does not prove that
only one HTTP request occurred. An explicit value of 2 does show a later SDK
init attempt, but host failover can reuse the same attempt number. These are
synthetic transport controls, **not** a reproduction or diagnosis of the user's
manual first-init refusal. No SDK or browser detection signal was modified.

Official documentation is internally inconsistent on consumption: the API
reference describes successful-flow consumption; the error-handling guide says
each challenge start consumes one use. Record both rather than asserting a
supplier bug from only one description. Source/fixture behavior does not
overrule the user's observed first-init `used`.

Artifacts outside Git:

- `F:\cloudflare-r2-fileshare\work\captcha-public-control.mjs` and its `-report.json`
- `F:\cloudflare-r2-fileshare\work\captcha-invalid-token-control.mjs` and its `-report.json`
- `F:\cloudflare-r2-fileshare\work\captcha-sdk-first-start-check.mjs` / `captcha-sdk-first-start-report.json`

All nine existing native diagnostic checks pass again, with zero real vendor
requests in those fixture checks. No application source or provider security
setting changed, no test key entered application configuration, and nothing was
deployed. The earlier four-case fixture assertion initially assumed clock-skew
recovery would increment the HTTP header; the actual unmodified SDK disproved
that assumption. The corrected five-case suite verifies the observed host
failover explicitly. An initial diagnostic launch also lacked the configured
Playwright browser path; setting the existing work browser path fixed the
launcher, without downloading or changing dependencies.

## Public token-update boundary checked (2026-12-05)

Four additional closed-fixture cases of the same unmodified SDK now pass:

- `setServerToken()` before `verify()` changes the next init payload and does
  not start a request by itself.
- Calling it while an init is pending does not replace the already-built
  payload used by that init's next-host failover. A subsequent explicit
  `verify()` uses the replacement token.
- `serverTokenProvider` is called after an injected token rejection, and its
  returned token reaches the next SDK init.
- A transport failure switches hosts with the original payload, without calling
  the provider between hosts. The later injected token rejection invokes the
  provider, after which the next init uses its replacement.

All HTTP is intercepted and only synthetic tokens are used. A fixture-only
serialization observer preserves the original bytes and records token labels
before encryption; this is not a server-side echo or live consumption evidence.
The initial all-`used` fixture allowed three SDK renewals; the final fixture
uses a terminal `app_disabled` response after one renewal to isolate timing.
Script/report: `F:\cloudflare-r2-fileshare\work\captcha-sdk-token-update-check.mjs`
and `captcha-sdk-token-update-report.json`.

The documented hooks and inspected public facade expose no per-host transport
token-refresh hook. Neither changing `setServerToken()` timing nor adding more
application retry machinery is an evidence-backed fix for the user's first-init
`used`. Application code, issuer limits, production and provider settings remain
unchanged. Supplier correlation of the existing manual issuance/init records is
still needed; the real fault and human solve/redeem/replay remain unresolved.

## Reversible production trial (2026-12-05)

The user authorized trying the actual production environment with a rollback
path. Source `af67413229446d6ed5bdd460ce2d1d5fdf23b8c4` was published to the
existing Worker and Pages project, without changing the administrator's mode.
The live `/captcha/config?action=login` selects `turnstile`.

- Active Worker version: `9065511b-8702-4ad9-9aae-637f88fbcfdf`.
- Final Worker deployment: `7f38759d-a5be-4f7f-b8ed-e6130e6571a2`.
- Production Pages deployment: `4579c325-8045-46a3-8c09-fd07a41ca30e`.
- Only `CAPTCHALA_APP_KEY` and the encrypted `CAPTCHALA_APP_SECRET` bindings were
  added. All 11 previous bindings, runtime settings, cleanup schedule and domain
  switches were fingerprint-checked. No existing secret value was retrieved.
- No migration, user/role mutation, file operation, transfer-key change,
  registration setting change, WAF change or provider-policy relaxation occurred.

Rollback was actually exercised, not merely planned. Pages returned to
`d777417a-818f-4f9a-9ec1-da7ec83581bb`, and Worker traffic returned to version
`daf5e468-8572-4705-a296-c97d563ab593`. Public responses showed the legacy API
and the original entry asset SHA-256. Both were then switched back to the new
release, whose entry/home/admin assets match the tested local build.

The initial rollback verifier incorrectly assumed the script download endpoint
returned the active version: it still downloaded the newest uploaded module
after traffic had rolled back. That assertion failed. Live endpoint behavior
confirmed successful rollback; the verifier was corrected to check the active
deployment's immutable version ID/ETag separately from latest-upload content.
The corrected rollback verification and restoration both pass. The first
transaction record is retained rather than erased.

Fresh pre-release checks pass: 169 isolated workerd tests, 88 frontend tests,
27 production-preview browser flows, zero-warning lint, frontend environment
validation, optimized build, Worker dry run and credential scan. Provider/browser
success paths in those tests use fixtures. Five groups of real anonymous HTTP
checks pass before release, with Worker only, after publishing, after rollback,
and after restoration. They verify access rejection, CORS, unchanged registration,
provider selection and assets, not a successful real human solve or Agent transfer.

Release scripts, backups and reports are under
`F:\cloudflare-r2-fileshare\work\release-20261205-captcha`. `switch.mjs rollback
--execute` restores both original code deployments; `switch.mjs restore --execute`
reactivates this release. Guards reject unknown later deployments/config changes.
Rollback changes code, not D1/KV/R2 contents; existing rate-limit/audit records and
an admin-saved `captcha_mode` are not reverted. The old Worker ignores that mode.

For the human test, first log in using CF and keep that admin tab open. Select
Captcha.la in Site settings, then test one new verification in a separate window.
If it fails, change back to CF in the retained admin tab. The Captcha.la app's
hostname allowlist must include `pan.mup.ccwu.cc`; its server-token requirement
must remain enabled. We have not changed either supplier-side setting.

If failure remains, capture the test time/timezone and the **earliest** init
request across all vendor hosts: URL, HTTP status, error response and CF-Ray /
request ID if present. Supplier event details for the same time are useful;
absence of an event is evidence too. Do not share raw config responses, tokens,
App Secret, cookies, Authorization headers or an unredacted HAR. The full
manual solve -> strict backend redemption -> replay rejection is still pending.

## Original release checklist (partially completed; human acceptance pending)

1. Confirm the real Captcha.la app hostname allowlist and `server_token_required=true`.
2. Store its secret on the existing Worker without replacing any other secret/binding.
3. Publish the Worker first with default Turnstile mode, then publish the frontend;
   keep the original frontend site key and custom API domain. Do not deploy the
   upstream example Wrangler configuration over the live project.
4. As admin, select Captcha.la or Automatic; exercise real browser solves on the
   production hostname and verify one successful redeem plus rejected replay.
5. Check actual mainland/overseas traffic, existing Agent transfers and edge/WAF behavior.
   Roll back mode to Turnstile if needed; no provider failure ever auto-bypasses verification.

## Primary references

- https://docs.captcha.la/api-reference
- https://docs.captcha.la/web-sdk
- https://docs.captcha.la/testing
- https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
