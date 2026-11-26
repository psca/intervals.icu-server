# Optional athlete targeting for calendar tools

**Goal** — Use the same MCP tool to manage your calendar or a coached athlete’s calendar. Omitting `athlete_id` uses the configured athlete ID. Supplying it selects the destination for that call alone.

**Scope** — All five event tools and scheduling from the configured athlete’s library. This covers the calendar workflow discussed. Activity editing, analysis, private library management, roster discovery and name lookup are separate capabilities. Callers can use a known athlete ID directly.

### Task 1. Resolve the target once per call

- [ ] In `src/utils.ts`, share the optional athlete ID schema and resolution rule across the six handlers. After validation, use `const targetId = athlete_id ?? client.athleteId`. Treat IDs as strings and accept both numeric IDs and IDs with an i prefix. Reject null, empty or whitespace-only values and unsafe path segments before any upstream request. Preserve valid IDs exactly.
- [ ] Keep the resolved ID local to the handler. Use the existing authenticated client and leave its configured ID intact. Intervals.icu authorizes each request using that credential. Propagate denied or missing targets without retrying against the configured athlete. No roster lookup or new credential is required.

### Task 2. Route every calendar operation to that target

- [ ] In `src/tools/events.ts`, add the optional input to `get_events`, `get_event_by_id`, `add_or_update_event`, `delete_event` and `delete_events_by_date_range`. Use the resolved ID in GET, POST, PUT and DELETE paths. Range deletion must list and delete under the same ID, including partial-failure handling. Keep routing fields out of event payloads.
- [ ] In `src/tools/library.ts`, add the same input to `schedule_library` in WORKOUTS and PLAN modes. Read folders and workouts and check source ownership using the configured ID. Send the single bulk events request to the destination ID. Treat explicit calendar IDs and local workout timestamps as belonging to the destination. Preserve plan offsets, preflight validation and reporting when a bulk write has an unknown outcome.
- [ ] For explicitly targeted calls, include the destination ID in results and error context so a caller can identify the affected calendar, even for an empty list or partial deletion. Update MCP output schemas to match. Preserve existing response contracts for omitted-ID calls and existing deletion confirmation guidance.

### Task 3. Verify through the existing tools

- [ ] Extend `test/events.test.ts` with default and explicit IDs for every operation, covering create and update independently. Assert the exact upstream method and athlete path, including each delete after a range lookup. Exercise empty results, partial deletion, invalid input before fetch, and 403/404 responses with zero fallback requests.
- [ ] Interleave calls for two athletes on one client, then call again without an ID. Assert that all three calls use their intended targets and the original credential. Include an explicitly supplied ID equal to the configured one.
- [ ] Extend `test/library.test.ts` for both scheduling modes with different source and destination IDs. Assert every source read uses the configured ID, exactly one bulk write uses the destination, failed preflight sends zero writes, and a failed bulk request never schedules on the default calendar.
- [ ] Update tool descriptions, `README.md` and the calendar/library notes in `AGENTS.md`. Show the same tool called twice, once without an ID and once with one. Verify the six optional inputs appear through the Worker and stdio tool listings and that the existing tool names and count are preserved.
- [ ] From `intervals.icu-server`, run `npm test`, `npx tsc --noEmit -p tsconfig.json` and `npx tsc --noEmit -p tsconfig.stdio.json`. For a live read-only smoke check, call `get_events` for the same week first with the ID omitted and then with a known coached athlete ID. Verify write routing with mocks until there is an intended real edit to make.
