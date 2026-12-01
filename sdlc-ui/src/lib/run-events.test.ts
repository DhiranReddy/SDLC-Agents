import { afterEach, expect, it, vi } from "vitest";
import { allRunEvents, api, type ChatProgress } from "./api";

afterEach(() => vi.restoreAllMocks());

it("loads activity beyond the first 500 events", async () => {
  const event = (id: number): ChatProgress => ({ id, run_id: "run", step: "work", level: "info", message: `${id}`, created_at: "2026-01-01T00:00:00Z" });
  const runEvents = vi.spyOn(api, "runEvents")
    .mockResolvedValueOnce({ items: Array.from({ length: 500 }, (_, index) => event(index + 1)) })
    .mockResolvedValueOnce({ items: [event(501)] });
  const events = await allRunEvents("run");
  expect(events).toHaveLength(501);
  expect(events[500].id).toBe(501);
  expect(runEvents).toHaveBeenNthCalledWith(2, "run", 500);
});

it("surfaces failures loading a later activity page", async () => {
  const firstPage = Array.from({ length: 500 }, (_, index): ChatProgress => ({
    id: index + 1, run_id: "run", step: "work", level: "info", message: "", created_at: "2026-01-01T00:00:00Z",
  }));
  vi.spyOn(api, "runEvents").mockResolvedValueOnce({ items: firstPage }).mockRejectedValueOnce(new Error("Connection lost"));
  await expect(allRunEvents("run")).rejects.toThrow("Connection lost");
});
