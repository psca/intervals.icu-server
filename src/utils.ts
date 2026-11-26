import { z } from "zod";
import type { IntervalsClient } from "./client.js";

export const calendarAthleteIdSchema = z.string()
  .regex(/^i?[0-9]+$/, "Expected an athlete ID with digits and an optional i prefix")
  .optional()
  .describe("Copy the exact destination Intervals.icu athlete ID, including any i prefix. Bare and prefixed IDs may refer to different athletes. Use list_athletes to find IDs. Defaults to the configured athlete.");

export function resolveCalendarAthleteId(client: IntervalsClient, athlete_id: string | undefined): string {
  return athlete_id ?? client.athleteId;
}

export function defaultDateRange(): { start: string; end: string } {
  const end = new Date();
  const start = new Date();
  start.setDate(start.getDate() - 30);
  return {
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
  };
}

type ToolResult = { content: { type: "text"; text: string }[] };

export async function toolHandler(
  fn: () => Promise<string>,
  errorLabel: string,
): Promise<ToolResult> {
  try {
    const text = await fn();
    return { content: [{ type: "text", text }] };
  } catch (e) {
    return { content: [{ type: "text", text: `Error ${errorLabel}: ${e}` }] };
  }
}
