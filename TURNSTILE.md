# Human verification

The application now supports **Cloudflare Turnstile**, **Captcha.la**, and
**Automatic by region**. See [CAPTCHA.md](CAPTCHA.md) for the current configuration,
request contract, security controls, verification evidence, and release checklist.

Turnstile continues to use the existing public `VITE_TURNSTILE_SITE_KEY` and
`TOKENS` KV `TURNSTILE_SECRET_KEY` when Worker bindings are not provided.
Existing widgets and production secrets do not need to be replaced.

Missing configuration, provider errors, dummy tokens, and the former
`TURNSTILE_ENFORCE=false` or `TURNSTILE_SECRET_KEY_DEV` settings never bypass
production verification. Every accepted proof is verified server-side, restricted
to the expected scene and frontend hostname, fresh, and atomically single-use.
