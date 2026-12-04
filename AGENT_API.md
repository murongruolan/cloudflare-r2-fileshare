# Agent transfers

## One existing key, both directions

The managed key previously called the upload key now authorizes agent uploads and
downloads. There is no new key to provision or database migration to apply.
Existing `POST /upload/private` clients continue to work unchanged.

Configure the key once in the agent's secret/environment configuration. Use
`Authorization: Bearer <AGENT_KEY>` for every transfer. The existing
`X-Upload-Token` header is also supported for compatibility. Keys are not accepted
in URLs. Never put the key in a shared link, prompt, source file, or log.

Rotating the managed key revokes its old value for both uploads and downloads.
Removing the managed key disables both operations unless a separately configured
`PRIVATE_UPLOAD_TOKEN` environment key remains active. The legacy setting and
environment names are retained deliberately. This key does not grant account
administration, file listing, or file deletion permissions.

## Upload

Send `multipart/form-data` with a `file` field to `POST /upload/private`.
The response includes the normal frontend `link` and an eight-character
`pickupCode`. Existing expiry, dangerous-file, size, and upload limits still apply.

## Download by pickup code or existing share link

Use either:

- `GET /download/private?code=ABCD2345`
- `GET /download/private?link=<URL_ENCODED_SITE_SHARE_LINK>`

Supply exactly one selector. Codes are case-insensitive and tolerate surrounding
whitespace. Links must use the configured frontend origin (`FRONTEND_URL`) or the
API origin handling the request, with the existing `/r/<file-id>` path. Arbitrary
external hosts, credential-bearing URLs, non-HTTP schemes, and unrelated paths
are rejected. The Worker parses the file identifier; it never fetches the supplied
URL or follows redirects. A link or code is not sufficient without the agent key.

The successful response is the file stream itself, not an HTML page or redirect.
It does not require a Turnstile token. Public `/pickup` and `/r/<file-id>` routes
still require their original human verification; presenting an agent key to those
public routes does not disable it.

Example for an agent with `FILESHARE_API_URL` and `FILESHARE_AGENT_KEY` already set:

```sh
# A pickup code is all the user needs to send from another device.
curl --fail --show-error --get \
  --header "Authorization: Bearer ${FILESHARE_AGENT_KEY}" \
  --data-urlencode 'code=ABCD2345' \
  "${FILESHARE_API_URL}/download/private" --output attachment.bin

# A normal site share link also works; curl performs the URL encoding.
curl --fail --show-error --get \
  --header "Authorization: Bearer ${FILESHARE_AGENT_KEY}" \
  --data-urlencode "link=${FILESHARE_SHARE_LINK}" \
  "${FILESHARE_API_URL}/download/private" --output attachment.bin
```

Do not attach the key to arbitrary user-provided hosts or blindly follow redirects
with a custom authentication header. Call only the configured API endpoint.

## Metadata, ranges, quotas, and errors

- `HEAD` accepts the same selectors and key, returns file headers without a body,
  and does not consume a download. `GET` and `HEAD` are the only supported methods
  besides CORS `OPTIONS`.
- Single byte ranges (bounded, open-ended, or suffix) return `206`; invalid or
  multiple ranges return `416` without consuming a download. `If-Range` accepts a
  matching ETag; other values conservatively return the complete file instead.
- Every successful `GET`, including a partial/range GET or a retry, reserves one
  download. It is not a once-per-session allowance and a disconnected client is
  not refunded. `HEAD` can be used to probe safely before downloading.
- The agent and browser share the same D1 download counter. An atomic update
  enforces quota, expiry, and deletion before releasing the stream, including
  concurrent requests for the last available download. Expired/deleted/exhausted
  files and missing R2 objects are not served.
- `X-Remaining-Downloads` is a decimal count or the ASCII value `unlimited`.
  `Content-Disposition` includes a UTF-8 `filename*`; `X-File-Name` is URL encoded.
  File content is streamed from the existing private R2 binding, not buffered.
- The endpoint limits requests to 60 per minute per source IP before checking
  credentials. Download history and audit events are recorded without the key.
- Missing key: `401`; invalid key: `403`; invalid selector: `400`; missing/deleted
  file: `404`; expired/exhausted/raced file policy: `410`; changed object: `409`;
  malformed range: `416`; rate limited: `429` with `Retry-After`. Storage/protection
  failures return an error rather than serving a file without authorization.

## Cloudflare deployment boundary

This route replaces application-level Turnstile with key authentication only for
agent downloads. It cannot remove an edge Challenge Page that runs before the
Worker. Before deploying, reconcile existing Worker bindings/secrets and verify
that browser challenges are not applied to the exact agent API routes. Preserve
the site's other protections, application authentication, and rate limits. Some
Cloudflare bot features cannot be exempted by a normal WAF Skip rule; inspect the
actual zone configuration rather than assuming every protection is skippable.

No account token, R2 public bucket, extra Worker, or new database schema is needed
to run the isolated local tests. Production deployment and an authenticated test
from the real agent's network remain separate steps.
