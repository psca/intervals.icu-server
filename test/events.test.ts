import { describe, it, expect, vi, afterEach } from "vitest";
import { createStdioServer } from "../src/stdio";
import { localTimestampSchema } from "../src/tools/events";

vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: vi.fn().mockImplementation(() => ({
    start: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    send: vi.fn().mockResolvedValue(undefined),
    onclose: undefined,
    onerror: undefined,
    onmessage: undefined,
  })),
}));

// Uses internal _registeredTools — may break on SDK updates.
// Acceptable tradeoff vs. full transport setup for unit tests.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function callTool(server: any, toolName: string, args: Record<string, unknown>) {
  const tool = server._registeredTools[toolName];
  if (!tool?.handler) throw new Error(`Tool ${toolName} not found`);
  return tool.handler(args, {});
}

function expectTextToMirrorStructuredContent(result: { content: { type: "text"; text: string }[]; structuredContent: unknown }) {
  expect(result.content[0]?.type).toBe("text");
  expect(JSON.parse(result.content[0]?.text ?? "")).toEqual(result.structuredContent);
}

function successfulEventFetch(capture: (body: Record<string, unknown>) => void) {
  return vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
    capture(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ id: 123, name: "Ride", type: "Ride", category: "WORKOUT" }),
      text: () => Promise.resolve(""),
    });
  });
}

describe("event tools", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(([
    ["get_events", {}, "GET", "/events", [], { events: [], count: 0 }],
    ["get_event_by_id", { event_id: "e1" }, "GET", "/events/e1", { id: "e1" }, { event: { id: "e1" } }],
    ["delete_event", { event_id: "e1" }, "DELETE", "/events/e1", undefined, { event_id: "e1", deleted: true }],
    ["add_or_update_event", { name: "Ride", type: "Ride" }, "POST", "/events", { id: "e1" }, { action: "created", event: { id: "e1" } }],
    ["add_or_update_event", { event_id: "e1", name: "Ride", type: "Ride" }, "PUT", "/events/e1", { id: "e1" }, { action: "updated", event: { id: "e1" } }],
  ] as const).flatMap(([tool, input, method, path, response, output]) => {
    return [undefined, "456"].map(athleteId => ({ tool, input, method, path, response, output, athleteId }));
  }))("routes $tool ($method) with athlete_id $athleteId", async ({ tool, input, method, path, response, output, athleteId }) => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(
      response === undefined ? new Response(null, { status: 204 }) : Response.json(response),
    ));
    vi.stubGlobal("fetch", fetchMock);
    const server = await createStdioServer("test-key", "i123");

    const result = await callTool(server, tool, athleteId === undefined ? input : { ...input, athlete_id: athleteId });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(new URL(url).pathname).toBe(`/api/v1/athlete/${athleteId ?? "i123"}${path}`);
    expect(request.method ?? "GET").toBe(method);
    if (request.body) expect(JSON.parse(String(request.body))).not.toHaveProperty("athlete_id");
    expect(result.structuredContent).toEqual(athleteId === undefined ? output : { ...output, athlete_id: athleteId });
    expectTextToMirrorStructuredContent(result as never);
  });

  it("reports malformed and undeletable IDs within the selected calendar", async () => {
    const fetchMock = vi.fn((_url: string, init: RequestInit) => Promise.resolve(
      init.method === "DELETE"
        ? new Response("Cannot delete event", { status: 403 })
        : Response.json([{ id: 101 }, { id: "../events/102" }]),
    ));
    vi.stubGlobal("fetch", fetchMock);
    const server = await createStdioServer("test-key", "i123");

    const result = await callTool(server, "delete_events_by_date_range", {
      athlete_id: "i456", start_date: "2026-06-01", end_date: "2026-06-07",
    });

    expect(fetchMock.mock.calls.map(([url, request]) => [request.method ?? "GET", new URL(url).pathname])).toEqual([
      ["GET", "/api/v1/athlete/i456/events"],
      ["DELETE", "/api/v1/athlete/i456/events/101"],
    ]);
    expect(result.structuredContent).toEqual({
      athlete_id: "i456",
      deleted_count: 0,
      failed_event_ids: expect.arrayContaining(["101", "../events/102"]),
      truncation_warning: null,
    });
  });

  it.each(["..", "bulk-delete"])("rejects reserved event ID %s before sending an update", async (eventId) => {
    const fetchMock = vi.fn(() => Promise.resolve(Response.json({ id: 123 })));
    vi.stubGlobal("fetch", fetchMock);
    const server = await createStdioServer("test-key", "i123");

    const result = await callTool(server, "add_or_update_event", {
      athlete_id: "i456", event_id: eventId, name: "Ride", type: "Ride",
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("i456");
  });

  it("creates events with extended optional fields and returns structured output", async () => {
    let requestBody = "";
    vi.stubGlobal("fetch", vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      requestBody = String(init?.body ?? "");
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({
          id: 123,
          name: "Threshold Ride",
          type: "VirtualRide",
          category: "WORKOUT",
          target: "POWER",
          tags: ["build"],
          load_target: 72,
        }),
        text: () => Promise.resolve(""),
      });
    }));

    const server = await createStdioServer("test-key", "i123");
    const result = await callTool(server, "add_or_update_event", {
      name: "Threshold Ride",
      type: "VirtualRide",
      start_date: "2026-06-01",
      moving_time: 3600,
      description: "Main\n- 3x\n- 10m 95% FTP\n- 5m easy",
      target: "POWER",
      tags: ["build"],
      load_target: 72,
      indoor: true,
      athlete_cannot_edit: true,
    });

    expect(requestBody).toContain("\"type\":\"VirtualRide\"");
    expect(requestBody).toContain("\"target\":\"POWER\"");
    expect(requestBody).toContain("\"tags\":[\"build\"]");
    expect(requestBody).toContain("\"load_target\":72");
    expect(requestBody).toContain("\"indoor\":true");
    expect(requestBody).toContain("\"athlete_cannot_edit\":true");
    expect(JSON.parse(requestBody).start_date_local).toBe("2026-06-01T00:00:00");
    expectTextToMirrorStructuredContent(result as never);
    expect(result.structuredContent.action).toBe("created");
    expect(result.structuredContent.event.type).toBe("VirtualRide");
  });

  it("creates an event at an athlete-local start time", async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal("fetch", successfulEventFetch(value => { body = value; }));
    const server = await createStdioServer("test-key", "i123");

    await callTool(server, "add_or_update_event", {
      name: "Evening Ride", type: "Ride", start_date_local: "2026-08-04T19:00:00",
    });

    expect(body.start_date_local).toBe("2026-08-04T19:00:00");
  });

  it("updates an event at an athlete-local start time", async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal("fetch", successfulEventFetch(value => { body = value; }));
    const server = await createStdioServer("test-key", "i123");

    await callTool(server, "add_or_update_event", {
      event_id: "123", name: "Evening Ride", type: "Ride", start_date_local: "2026-08-04T19:40:00",
    });

    expect(body.start_date_local).toBe("2026-08-04T19:40:00");
  });

  it("prefers start_date_local when both date inputs are supplied", async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal("fetch", successfulEventFetch(value => { body = value; }));
    const server = await createStdioServer("test-key", "i123");

    await callTool(server, "add_or_update_event", {
      name: "Ride", type: "Ride", start_date: "2026-08-05", start_date_local: "2026-08-04T20:15:00",
    });

    expect(body.start_date_local).toBe("2026-08-04T20:15:00");
  });

  it("omits start_date_local when an update supplies neither date field", async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal("fetch", successfulEventFetch(value => { body = value; }));
    const server = await createStdioServer("test-key", "i123");

    await callTool(server, "add_or_update_event", {
      event_id: "123", name: "Renamed Ride", type: "Ride",
    });

    expect(body).not.toHaveProperty("start_date_local");
  });

  it("maps a date-only update to athlete-local midnight", async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal("fetch", successfulEventFetch(value => { body = value; }));
    const server = await createStdioServer("test-key", "i123");

    await callTool(server, "add_or_update_event", {
      event_id: "123", name: "Ride", type: "Ride", start_date: "2026-06-02",
    });

    expect(body.start_date_local).toBe("2026-06-02T00:00:00");
  });

  it.each([
    "2026-08-04",
    "2026-08-04T19:00",
    "2026-08-04T19:00:00Z",
    "2026-08-04T19:00:00+01:00",
    "2026-02-30T19:00:00",
    "2026-08-04T24:00:00",
  ])("rejects invalid athlete-local timestamp %s", value => {
    expect(() => localTimestampSchema.parse(value)).toThrow();
  });

  it("supports legacy workout_type input for backwards compatibility", async () => {
    let requestBody = "";
    vi.stubGlobal("fetch", vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      requestBody = String(init?.body ?? "");
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ id: 124, name: "Easy Run", type: "Run", category: "WORKOUT" }),
        text: () => Promise.resolve(""),
      });
    }));

    const server = await createStdioServer("test-key", "i123");
    const result = await callTool(server, "add_or_update_event", {
      name: "Easy Run",
      workout_type: "Run",
      start_date: "2026-06-02",
    });

    expect(requestBody).toContain("\"type\":\"Run\"");
    expect(result.structuredContent.action).toBe("created");
    expect(result.structuredContent.event.type).toBe("Run");
  });

  it("returns structured output for get_events", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: "e1", name: "Easy Run", start_date_local: "2026-06-01T00:00:00", category: "WORKOUT", type: "Run" },
      ]),
      text: () => Promise.resolve(""),
    }));

    const server = await createStdioServer("test-key", "i123");
    const result = await callTool(server, "get_events", { start_date: "2026-06-01", end_date: "2026-06-07" });

    expectTextToMirrorStructuredContent(result as never);
    expect(result.structuredContent.events).toHaveLength(1);
    expect(result.structuredContent.events[0].id).toBe("e1");
  });

  const range = { start_date: "2025-01-01", end_date: "2025-01-31" };

  it.each([undefined, "i456"])("reports an empty calendar without issuing a delete (athlete_id %s)", async (athleteId) => {
    const fetchMock = vi.fn((_url: string, _init: RequestInit) => Promise.resolve(Response.json([])));
    vi.stubGlobal("fetch", fetchMock);
    const server = await createStdioServer("test-key", "i123");

    const result = await callTool(server, "delete_events_by_date_range", {
      ...range,
      ...(athleteId === undefined ? {} : { athlete_id: athleteId }),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(request.method ?? "GET").toBe("GET");
    expect(new URL(url).pathname).toBe(`/api/v1/athlete/${athleteId ?? "i123"}/events`);
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ oldest: range.start_date, newest: range.end_date });
    expect(result.structuredContent).toEqual({
      ...(athleteId === undefined ? {} : { athlete_id: athleteId }),
      deleted_count: 0,
      failed_event_ids: [],
      truncation_warning: null,
    });
    expectTextToMirrorStructuredContent(result as never);
  });

  it.each([undefined, "i456"])("reports partial failure for deletes on the same calendar (athlete_id %s)", async (athleteId) => {
    const fetchMock = vi.fn((url: string, request: RequestInit) => {
      if (request.method !== "DELETE") return Promise.resolve(Response.json([{ id: 101 }, { id: 102 }, { id: 103 }]));
      return Promise.resolve(new URL(url).pathname.endsWith("/102")
        ? new Response("Cannot delete event", { status: 403 })
        : new Response(null, { status: 204 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const server = await createStdioServer("test-key", "i123");

    const result = await callTool(server, "delete_events_by_date_range", {
      ...range,
      ...(athleteId === undefined ? {} : { athlete_id: athleteId }),
    });

    const calendar = `/api/v1/athlete/${athleteId ?? "i123"}/events`;
    expect(fetchMock.mock.calls.map(([url, request]) => [request.method ?? "GET", new URL(url).pathname])).toEqual([
      ["GET", calendar],
      ["DELETE", `${calendar}/101`],
      ["DELETE", `${calendar}/102`],
      ["DELETE", `${calendar}/103`],
    ]);
    expect(result.structuredContent).toEqual({
      ...(athleteId === undefined ? {} : { athlete_id: athleteId }),
      deleted_count: 2,
      failed_event_ids: ["102"],
      truncation_warning: null,
    });
    expectTextToMirrorStructuredContent(result as never);
  });

  it.each(([
    ["get_events", range, "GET", "/events"],
    ["get_event_by_id", { event_id: "101" }, "GET", "/events/101"],
    ["add_or_update_event", { name: "Ride", type: "Ride" }, "POST", "/events"],
    ["add_or_update_event", { event_id: "101", name: "Ride", type: "Ride" }, "PUT", "/events/101"],
    ["delete_event", { event_id: "101" }, "DELETE", "/events/101"],
    ["delete_events_by_date_range", range, "GET", "/events"],
  ] as const).flatMap(([tool, input, method, path]) => {
    return [403, 404].map(status => ({ tool, input, method, path, status }));
  }))("returns $status for $tool ($method) without falling back", async ({ tool, input, method, path, status }) => {
    const fetchMock = vi.fn((_url: string, _request: RequestInit) => Promise.resolve(new Response("Upstream error", { status })));
    vi.stubGlobal("fetch", fetchMock);
    const server = await createStdioServer("test-key", "i123");

    const result = await callTool(server, tool, { ...input, athlete_id: "i456" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, request] = fetchMock.mock.calls[0];
    expect(request.method ?? "GET").toBe(method);
    expect(new URL(url).pathname).toBe(`/api/v1/athlete/i456${path}`);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain(String(status));
    expect(result.content[0].text).toContain("i456");
  });

  it("reports all failures when every delete fails", async () => {
    let callCount = 0;
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => {
      callCount++;
      // First call: GET events list
      if (callCount === 1) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([{ id: "e1" }, { id: "e2" }]),
          text: () => Promise.resolve(""),
        });
      }
      // All DELETEs fail
      return Promise.resolve({
        ok: false,
        status: 500,
        text: () => Promise.resolve("Server error"),
      });
    }));

    const server = await createStdioServer("test-key", "i123");
    const result = await callTool(server, "delete_events_by_date_range", { start_date: "2025-01-01", end_date: "2025-01-31" });

    expectTextToMirrorStructuredContent(result as never);
    expect(result.structuredContent.deleted_count).toBe(0);
    expect(result.structuredContent.failed_event_ids).toEqual(expect.arrayContaining(["e1", "e2"]));
  });
});
