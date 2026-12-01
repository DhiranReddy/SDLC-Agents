import { describe, expect, it } from "vitest";
import { formatStatus, relativeTime, shortAge } from "./format";

const now = Date.parse("2026-06-15T12:00:00Z");
const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

describe("format helpers", () => {
  it("formatStatus replaces every underscore", () => {
    expect(formatStatus("ready_to_test_now")).toBe("ready to test now");
  });

  it("relativeTime picks the largest whole unit and pluralises", () => {
    expect(relativeTime(null, now)).toBe("");
    expect(relativeTime("not a date", now)).toBe("");
    expect(relativeTime(ago(30), now)).toBe("just now");
    expect(relativeTime(ago(60), now)).toBe("1 minute ago");
    expect(relativeTime(ago(2 * 3600 + 59), now)).toBe("2 hours ago");
    expect(relativeTime(ago(8 * 86_400), now)).toBe("1 week ago");
    expect(relativeTime(ago(400 * 86_400), now)).toBe("1 year ago");
  });

  it("shortAge gives a compact age and clamps future times to now", () => {
    expect(shortAge(null, now)).toBe("");
    expect(shortAge(ago(-120), now)).toBe("now");
    expect(shortAge(ago(5 * 60), now)).toBe("5m ago");
    expect(shortAge(ago(3 * 3600), now)).toBe("3h ago");
    expect(shortAge(ago(4 * 86_400), now)).toBe("4d ago");
    expect(shortAge(ago(15 * 86_400), now)).toBe("2w ago");
  });
});
