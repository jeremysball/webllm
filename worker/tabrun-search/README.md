# tabrun-search Worker

Keyless You search endpoint for the Pages app. It preserves the local
Node server contract from `search.mjs` and `server.mjs`:

- Request: `GET /api/search?provider=you&query=<trimmed, max 400 chars>`
- Success: `200` JSON `{ content, link }`, or `{ error, link }` when the
  upstream fails.
- Validation failure: `400` JSON `{ error }`.
- Every response carries `Cache-Control: no-store`.

Behavior notes:

- Only `provider=you` is supported (the keyless You MCP call). Other
  providers get the same validation error as the local server.
- Upstream calls time out after 10 seconds.
- When You returns structured content without text entries, `content`
  holds title, URL, and snippet lines per result, capped at 6000
  characters at entry boundaries instead of a truncated JSON dump.
- CORS: only the exact origin `https://jeremysball.github.io` receives
  `Access-Control-Allow-Origin`. Requests without an Origin header are
  served without CORS headers; other origins get none either.
- Rate limiting: native Cloudflare rate limiting binding, 10 requests
  per 60 seconds per IP (`cf-connecting-ip`), checked before the
  upstream call. Limits are approximate and per Cloudflare location.
  No secrets are used and nothing is logged by the Worker code.

## Checks

From the repository root:

    npm run check:ui
    node test/tabrun-search.test.mjs

(The focused file is also registered in the root `test:unit` script.)

## Deploy (manual, after review)

Requires an authenticated `cf` session (`cf auth login`) or a
`CLOUDFLARE_API_TOKEN` in the environment. No Wrangler login is needed.
The `cf` devDependency pins the CLI version used to load the config.

From this directory, install the pinned CLI deps from the committed
lockfile with `npm ci`. Validate without uploading by running
`mise exec cf deploy` with the dry run flag appended: it must report
the RATE_LIMITER binding (10 requests per 60s) and exit without
deploying. Deploy for real with `mise exec cf deploy`.

The Worker name is `tabrun-search`; it serves on its `workers.dev`
URL. It is a separate Worker: deploying it does not change any
existing Worker in the account.
