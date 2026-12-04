import { describe, expect, it } from "vitest";
import { safeRedirectPath, signedInDestination } from "./redirect";

describe("safeRedirectPath", () => {
  it("keeps same-origin relative paths with their query and hash", () => {
    expect(safeRedirectPath("/runs/abc?tab=logs#end")).toBe("/runs/abc?tab=logs#end");
    expect(safeRedirectPath("/invite?token=x")).toBe("/invite?token=x");
  });

  describe("signedInDestination", () => {
    it("starts onboarding only for new accounts and preserves invitation acceptance", () => {
      expect(signedInDestination("/chat", true)).toBe("/onboarding");
      expect(signedInDestination("/projects", true)).toBe("/onboarding");
      expect(signedInDestination("/invite?token=x", true)).toBe("/invite?token=x");
      expect(signedInDestination("/chat", false)).toBe("/chat");
      expect(signedInDestination("/runs/abc?tab=logs", false)).toBe("/runs/abc?tab=logs");
      expect(signedInDestination("/onboarding?step=1", false)).toBe("/onboarding?step=1");
    });

    it("normalizes the home destination and rejects unsafe redirects", () => {
      expect(signedInDestination("/", false)).toBe("/chat");
      expect(signedInDestination("//evil.example", false)).toBe("/chat");
      expect(signedInDestination("//evil.example", true)).toBe("/onboarding");
    });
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
