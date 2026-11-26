# AGENTS.md

## Source of truth

`AGENTS.md` is the canonical agent instruction file for this repository. `CLAUDE.md` must remain a symlink to `AGENTS.md` and should not be edited independently.

## Project overview

TypeScript Cloudflare Worker implementing an MCP server for intervals.icu training data. Provides 35 tools for activities, athlete profiles and curves, wellness, events, workout library discovery and scheduling, split-workout reconciliation, weather analysis, and compact athlete-analysis workflows. Access is controlled by GitHub or Google OAuth. Each provider identity maps to a separate account ID of the form `<provider>:<stable-subject>`. Users provide their own intervals.icu athlete ID and API key, collected during first-time OAuth via `/configure` and stored AES-256-GCM encrypted in OAUTH_KV.

## Tech stack

- **Runtime:** Cloudflare Workers
- **Language:** TypeScript (strict mode)
- **MCP SDK:** `@modelcontextprotocol/sdk` using `WebStandardStreamableHTTPServerTransport` (web-standard, not Node.js)
- **Auth:** `@cloudflare/workers-oauth-provider@0.3.0` -- handles token endpoint, dynamic client registration, RFC 8414 + RFC 9728 discovery, PKCE, KV token storage
- **Build/Deploy:** Wrangler
- **Testing:** Vitest
- **External APIs:** intervals.icu REST API, Open-Meteo weather API

## Project structure

```
src/index.ts          -- CF Worker entry point; OAuthProvider as default export
                         defaultHandler: handles /, /help, /authorize, /login, /callback, /configure (GET+POST),
                           /settings, /settings/save, /settings/disconnect,
                           /settings/disconnected
                         apiHandler: handles /mcp (only reached after Bearer token validation)
src/stdio.ts          -- Node.js stdio entry point; spawned by local MCP clients via npm run stdio
                         exports createStdioServer(apiKey, athleteId)
src/auth.ts           -- OAuth helpers: provider URL construction, code exchange,
                         identity lookup, account ID/key derivation, credential validation
src/crypto.ts         -- HKDF+AES-GCM utilities: hexToBytes, encryptApiKey, decryptApiKey
                         (per-user credential encryption using CREDENTIALS_MASTER_KEY)
src/client.ts         -- IntervalsClient: HTTP client with Basic auth for intervals.icu API
                         (supports GET, POST and PUT with URL query params, and typed DELETE with fallback)
src/analysis.ts       -- Pure shared analysis helpers: discipline/zone normalization, load labels and spikes,
                         context comparability, evidence sufficiency, and date/statistical utilities
src/formatting.ts     -- 5 pure functions that format API responses into human-readable text
src/weather.ts        -- Pure weather utilities + computeActivityWeather pipeline (Open-Meteo)
src/utils.ts          -- Shared utilities: defaultDateRange() and toolHandler() wrapper
                         (toolHandler wraps tool logic in try/catch, returns MCP text content)
src/tools/            -- Tool registration files (one per domain)
  activities.ts       -- 8 tools: create/update completed, list, details, intervals, streams, route, weather
  activity-intervals.ts -- 2 tools: preview and confirmed replacement of an activity's intervals
  athlete.ts          -- 7 tools: accessible-athlete list, profile, search, power/pace/HR curves, gear
  events.ts           -- 5 tools: list, get, create/update, delete, delete by range
  library.ts          -- 6 tools: search, get workout, save container, save workout, confirmed delete, schedule
  wellness.ts         -- 1 tool: wellness data (HRV, CTL/ATL/TSB, sleep)
  weekly-snapshot.ts  -- 1 tool: athlete-local weekly activity/event progress, safe pairing statuses, aggregates
  split-reconciliation.ts -- 2 tools: preview and confirmed post-activity split-workout reconciliation
  analysis.ts         -- 3 tools: similar-session comparison, readiness, and discipline trends
openapi-spec.json     -- OpenAPI reference for intervals.icu endpoints
scripts/              -- Helper scripts for manual endpoint checks
  test-new-endpoints.sh
tsconfig.stdio.json   -- Node.js tsconfig ("types": ["node"]), excludes CF types; used by npm run stdio
vitest.config.ts      -- cloudflare:workers module stub config (at project root, not inside test/)
test/                 -- Unit tests (vitest)
  activities.test.ts  -- Completed-activity creation/validation contracts and activity sampling/route unit tests
  update-activity.test.ts -- Partial activity updates, feedback/pairing edits, duration validation, and failure contracts
  activity-intervals.test.ts -- Elapsed-second to sample-index mapping, preview, stale fingerprint, replacement, lock, and failure contracts
  index.test.ts       -- defaultHandler + apiHandler integration tests
  auth.test.ts        -- OAuth helper unit tests
  client.test.ts      -- IntervalsClient unit tests
  crypto.test.ts      -- HKDF+AES-GCM encryption unit tests
  athlete.test.ts     -- Athlete tool formatter + endpoint contract unit tests
  analysis.test.ts    -- Analysis-tool semantic safeguards and evidence/context unit tests
  events.test.ts      -- Event tool contracts and safety behavior unit tests
  formatting.test.ts  -- Response formatting unit tests
  library.test.ts     -- Search projections, container/workout validation, event copy, deletion guards, date arithmetic, and scheduling tests
  stdio.test.ts       -- 4 tests: tool count (35), tool names, missing credential errors
  weather.test.ts     -- Weather pipeline unit tests
  weekly-snapshot.test.ts -- Weekly progress, pairing, aggregate, and description-cap unit tests
  split-reconciliation.test.ts -- Detection, proportional allocation, structure splitting, stale preview, and pairing tests
  __mocks__/cloudflare-workers.ts -- WorkerEntrypoint stub for vitest
```

## Key patterns

- **Stateless per-request:** Each request creates a new `McpServer` + `IntervalsClient`. No session state, no Durable Objects. `sessionIdGenerator: undefined` disables MCP sessions.
- **Auth gating:** `OAuthProvider` validates the Bearer token and calls `apiHandler` only on success. Unauthenticated requests to `/mcp` get a 401 before any MCP work is done.
- **MCP method handling:** `apiHandler` only accepts POST. Other methods return 405 with `Allow: POST`, which prevents stateless SSE/GET probes from hanging the Worker.
- **Open access:** Any GitHub or Google user can authenticate. Access is gated by valid intervals.icu credentials, not an allowlist.
- **Unified callback:** Both MCP OAuth and settings OAuth redirect to `/callback`. The handler checks `oauth_state:<id>` first; if not found, tries `settings_state:<id>` to determine the flow.
- **OAuth state:** During `/authorize`, a UUID state ID is stored in KV (`oauth_state:<id>`) with a 10-minute TTL, carrying the `oauthReqInfo` through the provider round-trip.
- **KV key patterns:** `oauth_state:<uuid>` (10min TTL, {oauthReqInfo, provider?}), `settings_state:<uuid>` (10min TTL, {flow, provider?}), `configure_state:<uuid>` (10min TTL, {oauthReqInfo, identity, accountId}), `credentials:<accountId>` (no TTL, {athleteId, encryptedApiKey, iv}), `settings_session:<uuid>` (7-day TTL, {accountId, identity}).
- **Per-user credentials:** `apiHandler` reads `credentials:<accountId>` from KV using the provider-scoped account ID in OAuth props, decrypts the API key with an HKDF-derived per-user key, then creates `IntervalsClient`. Returns 401 with a `/settings` link if credentials are missing.
- **Credential collection flow:** First-time OAuth redirects to `/configure` (form) after provider auth. Returning users with stored credentials complete authorization directly. `/settings` provides a separate provider-login mini-loop to update credentials without re-authorizing MCP clients.
- **Settings session expiry:** If the `settings_session` cookie exists but the KV entry has expired (7-day TTL), `GET /settings` restarts provider OAuth rather than returning a 401 so users can recover cleanly.
- **Shared page CSS:** All HTML responses use a `PAGE_CSS` constant exported from `src/styles.ts`. Edit it there to restyle all pages at once.
- **Error handling:** Every tool wraps logic in try/catch and returns error text to the MCP client (never crashes the Worker).
- **Completed activities:** `create_completed_activity` writes JSON to `/athlete/{id}/activities/manual`. Require nonempty name/type, a valid athlete-local timestamp, and positive integer `moving_time` seconds. Optional `elapsed_time` defaults to `moving_time` and cannot be shorter; `distance` is nonnegative metres. Strength sessions use `WeightTraining` and preserve exercises/sets in `description`; do not infer RPE, calories, training load, or active lifting time. Optional athlete-reported `icu_rpe` is an integer 1–10; `feel` is an integer 1–5 (1=strong, 3=normal, 5=weak). Optional `paired_event_id` is a positive integer calendar event ID, not a library workout ID. Optional `icu_training_load` is a supplied nonnegative integer. Do not convert `session_rpe` to training load or copy planned load when pairing; return the upstream activity as authoritative. Only supported fields are submitted. A write failure or response without a usable activity ID has an unknown outcome; inspect activities before retrying. `external_id` is not a guarantee of idempotency.
- **Sampling logic:** `computeSampleIndices()` in `activities.ts` handles time-based downsampling for GPS streams. Auto-injects `time` stream type when not requested.
- **Completed activity updates:** `update_completed_activity` requires `activity_id` and at least one supported change, reads the target first, and sends only supplied fields plus `id` to `PUT /activity/{id}`. Reject a missing/mismatched target, or any target whose `icu_athlete_id` does not match the client athlete (including when absent). Omitted fields are preserved; no creation defaults apply. `paired_event_id: null` unpairs and an empty description clears notes. Duration edits validate effective moving/elapsed values against the existing counterpart; require both if the counterpart is unusable. Never infer feedback or load. A failed write or response ID mismatch is an unknown outcome requiring inspection before retrying. Both activity write tools return upstream state rather than promising requested fields were accepted.
- **Activity intervals:** `preview_activity_intervals` and `update_activity_intervals` take elapsed seconds and convert them with the activity's `time` stream, because paused seconds have no samples and index diverges from elapsed time. Upstream `end_index` is exclusive: `time[start_index]` is the start, `time[end_index]` is the end, and end of stream is `end_index = time.length` with an end one second past the last sample. An end at the last sample also runs to end of stream, since activity `elapsed_time` reports that second. A boundary inside a pause moves forward with a warning. Observed upstream: every submitted interval is stored as `WORK` even if sent as `RECOVERY`, and uncovered time is filled as unlabelled `RECOVERY`; the input therefore rejects `RECOVERY` and preview reports the fill as `server_recovery`. Writes always send `all=true`, replacing every existing interval, with only boundaries, type, and label. Verification checks each submitted interval and ignores server-added recovery. Apply only after explicit athlete approval with the exact preview fingerprint, which covers current intervals, `analyzed`, lock state, sample count, requested boundaries, and lock choice. A failed interval write is an unknown outcome; a failed lock after a successful write is reported as a partial result, not an error.
- **Weather pipeline:** `get_activity_weather` does everything server-side: fetches GPS streams, calls Open-Meteo (forecast or archive based on age), computes per-waypoint headwind/tailwind using circular bearing math.
- **Circular math:** Wind direction averaging uses trigonometric circular mean (atan2 of sin/cos sums). Headwind detection uses `(... + 360) % 360` to handle JS negative modulo.
- **Athlete tools:** `src/tools/athlete.ts` adds read-only profile/search/curve/gear endpoints used by the coach skill for zone resolution and benchmark lookup. `sportSettings` entries use `types[]` arrays, not a single `type` field, and swim threshold pace should be interpreted as `/100m` pace when `pace_units === "SECS_100M"`.
- **Analysis semantics:** `src/analysis.ts` centralizes zone normalization, context comparability, evidence sufficiency, load labels, and load-spike calculations. Bike speed is informational outside `SAME_ROUTE` comparisons with a shared non-null route ID. Load `INCREASED`/`DECREASED` is volume direction, never a fitness verdict. Server-estimated discipline CTL/ATL/TSB must not turn `LOW_RECENT_TRAINING` into a positive readiness signal. Discipline trend summaries use the shortest requested window, expose that choice as `summary_window_weeks`, and require both periods to meet the minimum session count before returning a directional or stable summary. Sparse curve periods remain visible but their aggregate threshold status is `INSUFFICIENT_DATA`.
- **Calendar targeting.** `get_events`, `get_event_by_id`, `add_or_update_event`, `delete_event`, `delete_events_by_date_range`, and `schedule_library` accept an optional `athlete_id`. Omission uses the configured athlete. An explicit ID is a string of digits with an optional `i` prefix and applies to that call alone. Keep the configured client and credential for every request. Report 403 and 404 errors for the selected athlete without retrying against the configured athlete. Range deletion lists and deletes on the selected calendar. Explicit calls include `athlete_id` in successful results and identify the target in upstream error messages. Interpret event IDs, local timestamps, and calendar IDs in the destination calendar. `list_athletes` (`GET /athletes`, API-key only) is how agents discover IDs: it returns only `id`, `name`, `timezone`, `is_self`, raw `permission` (`icu_permission`), and `tags`, because upstream records include API keys and contact details. `is_self` uses an exact ID match (resolving the `0` alias), never bare/`i`-prefix equivalence.
- **Workout library semantics:** Uses the authenticated athlete's private library endpoints. Records with an explicit mismatched `athlete_id` are excluded; records with an omitted `athlete_id` are accepted as owned results; shared/community library discovery is out of scope. Containers are flat `FOLDER` (reusable standalone workouts, no `day` offset) or progressive `PLAN` (requires integer `day >= 0`). Compact workout search results omit workout descriptions, `workout_doc`, and attachments (container metadata may include container description); `get_library_workout` returns the workout description while omitting raw `workout_doc` and attachments; `save_library_workout` rejects raw `workout_doc`. `delete_library_item` requires `confirm: true`; deleting a container permanently cascades to contained workouts. `schedule_library` reads and verifies source library records using the configured athlete and keeps that owner in plan metadata. When the configured ID is the self alias `0`, it looks up the concrete owner for ownership checks and plan metadata. The single bulk write (max 100 items) uses the destination calendar after complete preflight and full-workout retrieval. Scheduling enforces integer `calendar_id`, rejects exact duplicate timestamps for the same workout, adds plan day offsets with leap-safe date arithmetic, and reports bulk failures with explicit unknown-outcome messaging.
- **Split reconciliation:** Treat `Ride` and `VirtualRide` as one cycling family; planned indoor metadata is not a gate and completed intensity above 80% or missing is advisory only. Never invent an override. Apply only after explicit athlete approval with the exact preview fingerprint. The handler rebuilds the candidate from detailed current records before the first write; failed applies report rollback complete only after read-back verification, and an event create without a usable ID remains an incomplete rollback.

- **stdio entry point:** `src/stdio.ts` exports `createStdioServer(apiKey, athleteId)` — validates credentials, registers all 35 tools, connects `StdioServerTransport`. When run directly (`npm run stdio`), reads `API_KEY` and `ATHLETE_ID` from `process.env`. The CF Worker entry point (`src/index.ts`) is not affected.

- **No auth in stdio mode:** Credentials are passed directly as env vars by the MCP client. OAuth is CF Worker only.

## Commands

```bash
npm test           # run all tests (vitest)
npm run test:watch # run tests in watch mode
npm run dev        # local dev server (wrangler dev)
npm run deploy     # deploy to Cloudflare (wrangler deploy)
npm run stdio      # run stdio MCP server locally (requires API_KEY + ATHLETE_ID env vars)
```

## Local OAuth Worker development

`npm run dev` runs the Worker locally at `http://localhost:8787` with local Wrangler KV state. Use separate development GitHub and Google OAuth clients with the redirect URI `http://localhost:8787/callback`; do not replace production OAuth callbacks. Put the local client IDs, provider secrets, and a generated `CREDENTIALS_MASTER_KEY` in ignored `.dev.vars`. Use `/settings` to complete local provider sign-in and credential setup; `/mcp` is the local MCP endpoint.

## Secrets

Set via `npx wrangler secret put <NAME>`:
- `CREDENTIALS_MASTER_KEY` -- 32-byte hex key for AES-256-GCM encryption (generate: `openssl rand -hex 32`)
- `GITHUB_CLIENT_SECRET` -- GitHub OAuth app client secret
- `GOOGLE_CLIENT_SECRET` -- Google OAuth web client secret

## Env vars (wrangler.toml)

- `GITHUB_CLIENT_ID` -- GitHub OAuth app client ID (not a secret, safe to commit)
- `GOOGLE_CLIENT_ID` -- Google OAuth web client ID (not a secret, safe to commit)

## KV namespaces (wrangler.toml)

- `OAUTH_KV` -- stores OAuth state, tokens, registered clients, and encrypted per-user credentials

## API base URL

`https://intervals.icu/api/v1` (not `api.intervals.icu` -- that subdomain doesn't exist).

## Testing patterns

- Mock KV with `{ get: vi.fn(), put: vi.fn(), delete: vi.fn() }` — use `mockResolvedValueOnce` chains for sequential calls
- KV `get(..., "json")` returns a parsed object; plain `get(...)` returns a string — mock return values match accordingly
- `vi.stubGlobal("fetch", ...)` + `afterEach(() => vi.unstubAllGlobals())` for fetch mocking
- Web APIs (crypto, fetch, KV) available natively in tests via `@cloudflare/vitest-pool-workers` — no polyfills needed
