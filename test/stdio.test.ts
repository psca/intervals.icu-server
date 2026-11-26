import { afterEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { encryptApiKey } from "../src/crypto";
import { apiHandler } from "../src/index";
import { createStdioServer } from "../src/stdio";

const { makeStdioTransport } = vi.hoisted(() => ({ makeStdioTransport: vi.fn() }));
vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: makeStdioTransport,
}));

const apiKey = "test-api-key";
const configuredAthleteId = "i123";
const week = { start_date: "2026-06-01", end_date: "2026-06-07" };

const calendarInputs = {
  add_or_update_event: { name: "Ride", type: "Ride" },
  delete_event: { event_id: "101" },
  delete_events_by_date_range: week,
  get_event_by_id: { event_id: "101" },
  get_events: week,
  schedule_library: {
    mode: "WORKOUTS",
    workouts: [{ workout_id: 11, start_date_local: "2026-06-01T08:00:00" }],
  },
};

const expectedToolNames = [
  "add_or_update_event",
  "compare_similar_activities",
  "create_completed_activity",
  "delete_event",
  "delete_events_by_date_range",
  "delete_library_item",
  "get_activities",
  "get_activity_details",
  "get_activity_intervals",
  "get_activity_route",
  "get_activity_streams",
  "get_activity_weather",
  "get_athlete_profile",
  "get_discipline_trends",
  "get_event_by_id",
  "get_events",
  "get_gear",
  "get_hr_curves",
  "get_library_workout",
  "get_pace_curves",
  "get_power_curves",
  "get_training_readiness",
  "get_weekly_snapshot",
  "get_wellness_data",
  "list_athletes",
  "preview_activity_intervals",
  "preview_split_workout_reconciliation",
  "reconcile_split_workout",
  "save_library_container",
  "save_library_workout",
  "schedule_library",
  "search_activities",
  "search_workout_library",
  "update_activity_intervals",
  "update_completed_activity",
];

async function connectStdio(client: Client) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  makeStdioTransport.mockReturnValueOnce(serverTransport);
  await createStdioServer(apiKey, configuredAthleteId);
  await client.connect(clientTransport);
}

async function connectWorker(client: Client) {
  const accountId = "github:12345";
  const masterKey = "a".repeat(64);
  const encrypted = await encryptApiKey(apiKey, accountId, masterKey);
  const env = {
    CREDENTIALS_MASTER_KEY: masterKey,
    OAUTH_KV: { get: vi.fn().mockResolvedValue({ athleteId: configuredAthleteId, ...encrypted }) },
  } as unknown as Parameters<typeof apiHandler.fetch>[1];
  const transport = new StreamableHTTPClientTransport(new URL("https://mcp.example.com/mcp"), {
    fetch: (input, init) => apiHandler.fetch(new Request(input, init), env, { props: { accountId } }),
  });
  await client.connect(transport);
}

afterEach(() => vi.unstubAllGlobals());

describe.each([
  { entryPoint: "stdio", connect: connectStdio },
  { entryPoint: "Worker", connect: connectWorker },
])("$entryPoint MCP tools", ({ connect }) => {
  it("lists the 35 tools with exactly six optional calendar athlete inputs", async () => {
    const client = new Client({ name: "test", version: "1.0.0" });
    try {
      await connect(client);
      const { tools } = await client.listTools();

      expect(tools.map(tool => tool.name).sort()).toEqual(expectedToolNames);
      const withAthleteInput = tools.filter(tool => tool.inputSchema.properties?.athlete_id !== undefined);
      expect(withAthleteInput.map(tool => tool.name).sort()).toEqual(Object.keys(calendarInputs).sort());
      for (const tool of withAthleteInput) {
        expect(tool.inputSchema.properties?.athlete_id).toMatchObject({ type: "string" });
        expect(tool.inputSchema.required ?? []).not.toContain("athlete_id");
      }
    } finally {
      await client.close();
    }
  });

  it("reads the same week from the configured calendar and an explicit athlete calendar", async () => {
    const fetchMock = vi.fn((_url: string, _request: RequestInit) => Promise.resolve(Response.json([])));
    vi.stubGlobal("fetch", fetchMock);
    const client = new Client({ name: "test", version: "1.0.0" });
    try {
      await connect(client);
      const own = await client.callTool({ name: "get_events", arguments: week });
      const coached = await client.callTool({ name: "get_events", arguments: { ...week, athlete_id: "i456" } });

      expect(own.structuredContent).toEqual({ events: [], count: 0 });
      expect(coached.structuredContent).toEqual({ athlete_id: "i456", events: [], count: 0 });
      expect(fetchMock.mock.calls.map(([url, request]) => [
        request.method ?? "GET",
        new URL(url).pathname,
        Object.fromEntries(new URL(url).searchParams),
        new Headers(request.headers).get("Authorization"),
      ])).toEqual(["i123", "i456"].map(athleteId => [
        "GET",
        `/api/v1/athlete/${athleteId}/events`,
        { oldest: week.start_date, newest: week.end_date },
        `Basic ${btoa(`API_KEY:${apiKey}`)}`,
      ]));
    } finally {
      await client.close();
    }
  });
});

describe("createStdioServer", () => {
  it("rejects invalid athlete IDs through SDK validation without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const client = new Client({ name: "test", version: "1.0.0" });
    try {
      await connectStdio(client);
      for (const [name, input] of Object.entries(calendarInputs)) {
        const result = await client.callTool({ name, arguments: { ...input, athlete_id: "../i456" } });
        expect(result).toMatchObject({
          isError: true,
          content: [{ type: "text", text: expect.stringMatching(/athlete_id/) }],
        });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  });

  it("keeps overlapping calendar calls and an omitted ID on their intended targets with one credential", async () => {
    let finishFirstRead!: (response: Response) => void;
    let noteFirstRead!: () => void;
    const firstRead = new Promise<Response>(resolve => { finishFirstRead = resolve; });
    const firstReadStarted = new Promise<void>(resolve => { noteFirstRead = resolve; });
    const firstResponse = Response.json([]);
    const fetchMock = vi.fn((_url: string, _request: RequestInit) => Promise.resolve(Response.json([])))
      .mockImplementationOnce(() => {
        noteFirstRead();
        return firstRead;
      });
    vi.stubGlobal("fetch", fetchMock);
    const client = new Client({ name: "test", version: "1.0.0" });
    try {
      await connectStdio(client);
      const first = client.callTool({ name: "get_events", arguments: { ...week, athlete_id: "456" } });
      await Promise.race([
        firstReadStarted,
        first.then(result => {
          throw new Error(`The first calendar call completed before fetching: ${JSON.stringify(result)}`);
        }),
      ]);
      const second = await client.callTool({ name: "get_events", arguments: { ...week, athlete_id: "i789" } });
      finishFirstRead(firstResponse);
      expect((await first).structuredContent).toMatchObject({ athlete_id: "456" });
      expect(second.structuredContent).toMatchObject({ athlete_id: "i789" });

      const defaultResult = await client.callTool({ name: "get_events", arguments: week });
      expect(defaultResult.structuredContent).toEqual({ events: [], count: 0 });
      const explicitDefault = await client.callTool({
        name: "get_events",
        arguments: { ...week, athlete_id: configuredAthleteId },
      });
      expect(explicitDefault.structuredContent).toEqual({ athlete_id: configuredAthleteId, events: [], count: 0 });
      expect(fetchMock.mock.calls.map(([url, request]) => [
        new URL(url).pathname, new Headers(request.headers).get("Authorization"),
      ])).toEqual(["456", "i789", configuredAthleteId, configuredAthleteId].map(athleteId => [
        `/api/v1/athlete/${athleteId}/events`,
        `Basic ${btoa(`API_KEY:${apiKey}`)}`,
      ]));
    } finally {
      finishFirstRead(firstResponse);
      await client.close();
    }
  });

  it("throws when API_KEY is missing", async () => {
    await expect(createStdioServer("", "i123")).rejects.toThrow("API_KEY");
  });

  it("throws when ATHLETE_ID is missing", async () => {
    await expect(createStdioServer("test-api-key", "")).rejects.toThrow("ATHLETE_ID");
  });
});
