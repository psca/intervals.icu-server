import { describe, expect, it } from "vitest";
import { IntervalsClient } from "../src/client";
import { calendarAthleteIdSchema, resolveCalendarAthleteId } from "../src/utils";

describe("calendar athlete ID", () => {
  it.each(["00123", "i00456"])("preserves the supplied ID %j", (id) => {
    expect(calendarAthleteIdSchema.parse(id)).toBe(id);
  });

  it("allows an omitted ID", () => {
    expect(calendarAthleteIdSchema.parse(undefined)).toBeUndefined();
  });

  it.each([
    null, 123, "", "  ", " i123", "i123\n", "i", "..",
    "i123/456", "i123\\456", "i123%2F456", "i123?query", "i123#fragment",
  ])("rejects invalid athlete ID %j", (id) => {
    expect(calendarAthleteIdSchema.safeParse(id).success).toBe(false);
  });

  it("resolves each call independently on the same client", () => {
    const client = new IntervalsClient("test-key", "i123");

    expect(resolveCalendarAthleteId(client, "00456")).toBe("00456");
    expect(resolveCalendarAthleteId(client, undefined)).toBe("i123");
  });
});
