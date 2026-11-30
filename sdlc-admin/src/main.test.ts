import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "./main.js";

test("Fastify API exposes the service root", async () => {
  const app = buildApp();
  try {
    const response = await app.inject({ method: "GET", url: "/" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      service: "agentic-sdlc-api",
      health: "/health",
    });
  } finally {
    await app.close();
  }
});
