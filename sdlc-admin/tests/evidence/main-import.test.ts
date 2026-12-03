import assert from "node:assert/strict";
import { test } from "node:test";

test("main initializes job registration when retention imports evidence", async () => {
  const { buildApp } = await import("../../src/main.js");
  const app = buildApp();
  try {
    await app.ready();
    assert.ok(app.hasRoute({ method: "GET", url: "/runs/:run_id/evidence" }));
  } finally {
    await app.close();
  }
});
