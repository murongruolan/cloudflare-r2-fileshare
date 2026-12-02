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

No production database writes, key changes, registration changes, Worker deployment, or Pages deployment were performed during recovery.

## Backend verification

From `worker-gateway`, run `npm ci` then `npm test`. Tests run against local workerd D1/KV/R2 bindings with mocked Siteverify, never production resources. The test runtime is pinned to `@cloudflare/vitest-pool-workers` 0.9.4 and Wrangler 4.39.0 (from 4.38.0) so the deployed compatibility date `2025-09-23` is actually supported.

The recovery test suite passes 17 runtime tests, including registration closure, admin access, password migration, key hashing/rotation/revocation, private upload, pickup, separate download verification, expiry/quota/deletion rejection, rate limits, storage failures, and unlimited/non-ASCII file downloads.
