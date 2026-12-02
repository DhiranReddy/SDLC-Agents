import { describe, expect, it } from "vitest";
import { matchCommands, parseInput } from "./slash-commands";

describe("parseInput", () => {
  it("passes plain text through trimmed", () => {
    expect(parseInput("  why is PAY-1 failing?  ")).toEqual({ kind: "text", text: "why is PAY-1 failing?" });
    expect(parseInput("path /fix is not a command")).toEqual({ kind: "text", text: "path /fix is not a command" });
  });

  it("rejects unknown commands", () => {
    const parsed = parseInput("/deploy prod");
    expect(parsed).toEqual({ kind: "error", message: "Unknown command /deploy. Type / to see what's available." });
  });

  it("allows ticket-optional work commands but still requires ticket-only commands", () => {
    expect(parseInput("/fix")).toMatchObject({ kind: "prompt", text: "What bug, feature or enhancement should I work on? A ticket is optional." });
    expect(parseInput("/plan")).toMatchObject({ kind: "prompt", text: "Propose a plan for my request: the files to change, approach, tests and risks. A ticket is optional. Don't start work until I confirm." });
    expect(parseInput("/ticket")).toMatchObject({ kind: "error" });
  });

  it("returns browser actions without building a prompt, ignoring any argument", () => {
    const parsed = parseInput("/model opus");
    expect(parsed.kind).toBe("action");
    expect(parsed.kind === "action" && parsed.command.action).toBe("model");
    expect(parseInput("/NEW")).toMatchObject({ kind: "action", command: { name: "new" } });
  });

  it("builds the agent prompt from the command and its argument", () => {
    expect(parseInput("/fix PAY-7325")).toMatchObject({ kind: "prompt", command: { name: "fix" }, text: "Implement this request or ticket: PAY-7325. If it is a ticket ID, read it first; otherwise treat it as my direct request. Use the focused project." });
    expect(parseInput("/status")).toMatchObject({ kind: "prompt", text: "What's the status of my latest fix run?" });
    expect(parseInput("/status PAY-9")).toMatchObject({ text: "What's the status of the fix for PAY-9?" });
    expect(parseInput("/runs")).toMatchObject({ kind: "prompt", text: "List my recent fix runs with their status." });
  });
});

describe("matchCommands", () => {
  it("lists every command for a bare slash", () => {
    expect(matchCommands("").length).toBeGreaterThan(10);
  });

  it("puts name prefix matches before name or description matches", () => {
    const names = matchCommands("pr").map((command) => command.name);
    expect(names.slice(0, 3)).toEqual(["pr", "projects", "project"]);
    expect(names.length).toBeGreaterThan(3);
    expect(new Set(names).size).toBe(names.length);
  });

  it("matches descriptions case-insensitively and returns nothing for no match", () => {
    expect(matchCommands("SLACK").map((command) => command.name)).toEqual(["notify"]);
    expect(matchCommands("zzz")).toEqual([]);
  });
});
