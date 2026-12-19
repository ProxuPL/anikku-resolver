# anikku-resolver

External stream resolver for the Anikku PL extensions (Filman / Ekino).

Endpoint: `GET /api/resolve?url=<embed-url>`

Returns `{ url, embed, resolved }` where `url` is a direct `.m3u8`/`.mp4` when it could be
resolved, otherwise the original embed. The extensions call this from their "Resolver URL"
preference (template `https://<host>/api/resolve?url=%s`).

Strategy: plain fetch per known hoster first (bysezoxexe stream API), then a headless
Chromium (`@sparticuz/chromium` + `puppeteer-core`) fallback for Cloudflare/Turnstile-gated
embeds.

## Deploy

Vercel: import this repo (framework: Other) or `vercel deploy`. The function lives in
`api/resolve.js`.