# cbc-ebird-worker

Cloudflare Worker (TypeScript) that serves eBird hotspots, recent sightings, and recent notable sightings for one Christmas Bird Count circle on `GET /ebird`, with a daily copy in Workers KV. Any compiler deploys their own copy with their own eBird key. `README.md` owns the deploy steps, settings, and route contract.

## Commands

| Command              | Purpose / notes                                                                 |
| -------------------- | ------------------------------------------------------------------------------- |
| `npm ci`             | Install pinned dependencies (Node version in `.nvmrc`)                          |
| `npm run typecheck`  | `tsc` over `src/` and over `test/` (two projects)                               |
| `npx vitest run`     | Run the Worker tests once in workerd; `npm test` runs Vitest in watch mode      |
| `npm run dev`        | Local Wrangler dev server; needs `.dev.vars` with `EBIRD_API_KEY` and real vars |
| `npm run cf-typegen` | Regenerate `worker-configuration.d.ts` after editing `wrangler.jsonc`           |
| `npm run deploy`     | `wrangler deploy`; needs Cloudflare login and a real KV namespace id            |

## Layout

- `src/index.ts`: routing, CORS, and the daily KV copy. `src/config.ts`: reads and checks settings per request. `src/ebird.ts`: the three eBird calls and their errors.
- `test/worker.spec.ts`: tests. Test settings come from miniflare bindings in `vitest.config.mts`, not from `wrangler.jsonc`.
- `worker-configuration.d.ts`: generated. Do not hand-edit.

## Rules and invariants

- `EBIRD_API_KEY` never reaches a response, the stored copy, or a log line. Logs name a bad setting, never its value, and name an eBird failure by error type, endpoint, and status only.
- `wrangler.jsonc` ships placeholders only: empty required vars and `<your-kv-namespace-id>`. Never commit a real namespace id, origin, circle location, time zone, or deployment URL.
- Test fixtures use made-up coordinates and `example.org`-style origins.
- A setting added or changed in `wrangler.jsonc` changes `src/config.ts`, `vitest.config.mts`, the README settings table, and `worker-configuration.d.ts` together.
- Setting ranges follow eBird API limits: `back` 1 to 30 days, recent-observation `dist` at most 50 km.
- eBird failures answer `502` and store nothing. A failed KV write still serves the fetched copy. A failed KV read answers `503` without asking eBird.
- Only origins in `ALLOWED_ORIGINS` get CORS headers; every `/ebird` response sends `Vary: Origin`.
- The README links the eBird API Terms of Use and does not paraphrase them.
- Check current Cloudflare Workers and KV docs (`https://developers.cloudflare.com/workers/`) before changing Workers APIs or limits.

## CI

`.github/workflows/ci.yml` runs `npm ci`, `npm run typecheck`, and `npx vitest run` on pull requests and pushes to `main`. Actions are pinned to commit SHAs.
