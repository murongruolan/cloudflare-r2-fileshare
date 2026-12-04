# Dual-provider security release (2026-12-05, Asia/Shanghai)

## Decision and scope

The three supported modes and the security patch below are now deployed for
normal production use. The user reports one successful production Captcha.la
verification and subsequent non-interactive passes. This is human feedback, not
a captured vendor-success/business-redemption/replay trace. The old localhost
first-init `used` error has no proven cause and is not claimed repaired by a
speculative SDK change.

This is a focused review of provider switching, region selection, protected
routes, resource limits and related file-access bypasses, not a certification
that the entire application or either external provider has no vulnerabilities.

## Provider and geography threat model

- The Worker chooses the provider independently for configuration and redemption.
  `auto` uses only platform `request.cf.country`: `CN` selects Captcha.la; other
  or unknown countries select Turnstile. HK/MO/TW are not CN. A client country
  query or header cannot override this. Only an authenticated administrator can
  save the mode, and unavailable providers cannot be enabled.
- Geography is an availability/UX preference, NOT an access-control boundary.
  A VPN or proxy can change a visitor's real network exit and thus the selected
  provider. That visitor still needs a fresh valid proof from the selected
  provider. Dual-provider security necessarily also depends on each provider's
  detection quality; a weakness in either selected provider is not repaired by
  having another provider available elsewhere.
- Login, registration, pickup and public download always enforce backend
  verification. Provider/action/hostname/freshness must match. Failure, quota
  exhaustion, configuration/storage faults and upstream outages reject; there
  is no permissive fallback or region-based exemption. A stale widget after an
  admin mode change or network change must be refreshed.
- Both providers share an atomic D1 SHA-256 consume-before-validate ledger.
  Closely spaced or concurrent replay cannot exploit Turnstile's eventual
  replay detection. Failed checks also burn the proof. Test/degraded/offline
  tokens are not accepted in production. Frontend success alone grants nothing.
- Captcha.la's REAL application was probed once with the unmodified official SDK
  and no server token. The actual upstream returned `server_token_required`,
  with no challenge issued. This confirms the setting at the time checked;
  there was no issuance, solve or policy change. Evidence:
  `F:\cloudflare-r2-fileshare\work\release-20261205-security\required-control.json`.
- Server tokens remain 300 seconds, one use; no IP binding was added that would
  break split proxies/mobile networks. They are bearer credentials, not proof
  that the holder is human. The App Secret remains server-side; the public App
  Key alone cannot initialize this app without a server token.
- Agent transfer routes intentionally use the existing shared secret instead of
  CAPTCHA. That key is a privileged capability: keep it out of URLs/public
  agents/logs and rotate it if disclosed. It never bypasses public verification.

## Fixes completed and tested

1. **Distributed supplier quota abuse:** retained the IP issuer limit and added
   shared Captcha.la issuance attempt ceilings of 300 per hour and 1,000 per
   24-hour window. All IPs/actions/modes use the same counters. Both validation
   providers share 120 attempts/minute and 3,000/24-hour ceilings before replay
   insertion/upstream validation. Failures count; toggling modes does not reset
   counters. Missing/malformed proofs do not consume the global vendor budget.
   A limit responds 429 with `Retry-After`, never bypasses verification.
2. **Preview authorization bypass:** removed the empty ownership condition.
   Only the owner or an administrator can issue a preview capability; the
   authoritative D1 file must exist and be neither deleted nor expired. Public
   recipients cannot use a registered account to avoid public download CAPTCHA.
3. **Predictable/replayable previews:** replaced the timestamp-derived token
   with `crypto.randomUUID()`. Capabilities expire after five minutes and an
   atomic D1 claim allows one retrieval even with concurrent requests/stale KV.
   Retrieval rechecks D1 revocation/expiry. IP/account issuance and retrieval
   limits precede storage work. Only GET can retrieve a preview.
4. **Inline preview safety:** exact CORS allowlist, no-referrer and sandbox CSP;
   actual Chromium still renders a normal PNG and does not execute SVG onload
   script. Filename headers are encoded, including non-ASCII names.
5. **Stale public-download authorization:** D1, not cached unlimited/expiry/
   deletion metadata, authorizes public downloads. A shared atomic update
   reserves the allowance for browser and Agent paths, including unlimited
   download statistics. Downloads no longer destructively delete files based
   on stale cached metadata. Anonymous public status is IP-throttled before R2.
   Public Range input is bounded, and unused full-object streams are canceled.
6. **Agent-key rotation:** a non-empty managed hash now overrides the old
   environment fallback. Clearing the managed hash intentionally falls back to
   the deployment key if one exists, and the dashboard reports that accurately.
   This release does not change any actual user's key.

## Verification evidence

- Backend: **198/198** isolated workerd tests, including **29 new security
  regression cases** and all 169 previous cases.
- Frontend: **88/88** unit tests; optimized production-preview browser suite
  **27/27**, zero skipped/flaky tests. The application frontend was not changed.
- Independent HTTP: existing dual-provider suite **7 grouped checks**, Agent
  suite **9 checks**, and the new security suite **7 grouped checks**, including
  real Chromium rendering/script isolation. All storage is fresh local
  Miniflare D1/KV/R2; successful provider responses here are explicit fixtures.
- Zero-warning frontend ESLint, frontend-only environment validation, optimized
  build, Worker dry run, changed-file formatting and source/build secret scan
  pass. No production key, account, file, registration setting, user role,
  schema or CAPTCHA provider policy was changed by these tests.
- One initial full backend run had 197/198 passing: a future-timestamp fixture
  was computed at test collection and became current before its test ran.
  The case now computes its relative time when run; validation rules/timeouts
  were not loosened. Final full rerun passes all 198.
- The first browser run could not launch any of its 27 cases because inherited
  `PLAYWRIGHT_BROWSERS_PATH` pointed at an absent E: cache. Using the already
  installed project work-directory browser fixes the harness; no application
  code/timeout changed. The failed report/traces are retained, not counted as
  acceptance. A mistakenly invoked all-environment validator also correctly
  refused absent local production-backend configuration; deployment uses the
  guarded live-binding workflow, not an example Wrangler file.
- Reports and reversible deployment commands:
  `F:\cloudflare-r2-fileshare\work\release-20261205-security`.

## Actual production receipt

- Deployed source commit: `5bd3c2e0e8414f643228f1a65dfa27af824f5bbd`.
- Active Worker version: `824466f2-d7f1-44ee-8c6c-8ca9fab79030`.
- Worker deployment: `048184bf-d832-49f2-ae0e-4a6c7ef51539` (100% traffic).
- Module: 115,131 bytes; SHA-256
  `66f22f2310778fea2ff30f0ff760aa8148c42d87ecd53159a36c2366d794d5f0`.
- All 13 binding fingerprints, runtime settings and cleanup schedules match the
  pre-release snapshot. Worker workers.dev and preview URLs are now disabled;
  the custom API still passes real HTTP checks.
- Pages remains `4579c325-8045-46a3-8c09-fd07a41ca30e`, with the same entry SHA-256
  `7a3482ef0b122811cab81895ca7172cf3b011badd992d13928a16e8de07c5be9`.
- Both before/after live negative-check groups pass: protected routes reject
  missing/substituted/fabricated proofs and duplicate fabricated proofs. The
  final selected provider for our proxy exit is Turnstile; this does not tell
  whether the stored mode is forced CF or Automatic. No mode was changed.
- Registration remains disabled. No real account credentials or transfer key
  were retrieved, no user's file was touched, and no production data migration
  or positive real-human transaction was performed by this release.
- Immediate code rollback target: `9065511b-8702-4ad9-9aae-637f88fbcfdf`.
  `control.mjs rollback --execute` preserves the closed alternate hostnames;
  `control.mjs restore --execute` reactivates this security version. Both version
  binding contracts were checked. This new release did not repeat the prior
  live rollback rehearsal or claim that these local-only scripts are on GitHub.

## Residual risks and operating boundaries

- CAPTCHA does not stop all automation, paid human-solving, compromised trusted
  accounts/keys or botnets. Real region changes can choose either provider;
  this is expected, not an exemption. Keep provider risk controls enabled.
- Adding another provider also adds a trusted external service and browser SDK.
  Vendor compromise/outage and SDK supply-chain risk are not eliminated by
  strict token validation. Only the documented official loader/SDK is used;
  never add an arbitrary visitor-controlled script or validation endpoint.
- Shared quotas cap application-triggered supplier expenditure but can be
  deliberately exhausted, denying legitimate verification until their window
  resets. They prioritize cost containment over availability under attack;
  they are not proof of DDoS immunity. Local SQL/Worker invocations can still be
  consumed before application throttling. Edge WAF/rate rules and billing
  alerts remain necessary for substantial distributed abuse.
- Uploaded bytes from an authenticated account/Agent key still represent
  authorized resource use. Existing per-request/file/rate limits are not a
  cumulative per-user storage budget; CAPTCHA switching does not provide one.
  A stolen valid key/account or deliberately open registration can increase
  R2 usage. Retain the registration policy, short retention where appropriate,
  usage alerts and prompt key/account revocation.
- The Cloudflare whole-page/WAF challenge is independent of the selected
  widget. This release does not relax it. The live Worker still had its public
  `workers.dev` entry enabled; the release workflow closes that alternate
  entry and keeps preview URLs disabled while preserving the custom API host.
  Code rollback intentionally keeps these alternate entries closed.
- The current authorized OAuth scopes do not include zone/WAF/rate-rule read
  or write permissions. No claim is made that all existing edge rules, Agent
  exceptions or billing alerts were inspected/configured. Workers Logs is not
  enabled by this patch; existing redacted D1 audit events remain in use.
- R2 public-bucket/domain policy and account billing-alert configuration are
  outside these authorized read scopes and were not audited. Keep the bucket
  private and any Agent WAF exceptions limited to the exact private transfer
  paths/methods, not all requests carrying an Authorization/header placeholder.
- Real mainland/overseas client observations and a captured successful real-app
  business redemption/replay trace are not represented by synthetic geography
  fixtures, our supplier negative control or the user's first-success report.
  These are assurance/operational limitations, not a reason to weaken the
  strict release or keep adding speculative retries.

## Primary references

- https://docs.captcha.la/api-reference.md
- https://docs.captcha.la/concepts/how-verification-works
- https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
- https://developers.cloudflare.com/workers/configuration/routing/workers-dev/
- https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/
