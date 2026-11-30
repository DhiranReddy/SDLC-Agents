import { describe, expect, it } from "vitest";
import { safeRedirectPath } from "./redirect";

describe("safeRedirectPath", () => {
  it("keeps same-origin relative paths with their query and hash", () => {
    expect(safeRedirectPath("/runs/abc?tab=logs#end")).toBe("/runs/abc?tab=logs#end");
    expect(safeRedirectPath("/invite?token=x")).toBe("/invite?token=x");
  });

  it.each([
    null,
    "",
    "chat",
    "https://evil.example/chat",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "javascript:alert(1)",
    "/login?redirect_to=/chat",
    "/auth/callback",
  ])("rejects %j", (value) => {
    expect(safeRedirectPath(value)).toBeNull();
  });
});
