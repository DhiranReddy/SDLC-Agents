import { describe, expect, it } from "vitest";
import { describeUserAgent } from "./activity-api";
import { actionLabel, roleLabel, roles } from "./team-api";

describe("roles", () => {
  it("offers exactly the three team roles in level order", () => {
    expect(roles.map((role) => [role.id, role.label, role.level])).toEqual([
      ["super_admin", "Super admin", 1],
      ["developer", "Solution developer", 2],
      ["contributor", "Contributor", 3],
    ]);
  });

  it("roleLabel maps role ids and keeps unknown values readable", () => {
    expect(roleLabel("developer")).toBe("Solution developer");
    expect(roleLabel("org_admin")).toBe("org admin");
  });

  it("labels the new team and run actions", () => {
    expect(actionLabel("run.push_prepared")).toBe("Pushed a prepared fix");
    expect(actionLabel("run.pull_request_close")).toBe("Closed a pull request");
    expect(actionLabel("team.member_remove")).toBe("Removed a member from the team");
  });
});

describe("describeUserAgent", () => {
  it("names common browsers and operating systems", () => {
    expect(describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toBe("Chrome on Windows");
    expect(describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0")).toBe("Edge on Windows");
    expect(describeUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15")).toBe("Safari on macOS");
    expect(describeUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1")).toBe("Safari on iOS");
    expect(describeUserAgent("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Firefox on Linux");
    expect(describeUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")).toBe("Chrome on Android");
  });

  it("falls back when the agent is missing or unrecognised", () => {
    expect(describeUserAgent(null)).toBe("Unknown browser");
    expect(describeUserAgent("curl/8.4.0")).toBe("curl");
    expect(describeUserAgent("SomethingElse/1.0")).toBe("Unknown browser");
  });
});
