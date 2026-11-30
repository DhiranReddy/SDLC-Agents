import assert from "node:assert/strict";
import test from "node:test";
import { validateSpec } from "../../src/sandbox/base.js";

test("sandbox defaults to no network and fixed resource bounds; open network must be explicit", () => {
  const spec = validateSpec({ image: "node:22-bookworm" });
  assert.equal(spec.workdir, "/workspace");
  assert.equal(spec.network, "none");
  assert.equal(spec.cpu_limit, 2);
  assert.equal(validateSpec({ image: "x", network: "open" }).network, "open");
});

test("sandbox refuses relative workdirs and unknown network modes", () => {
  assert.throws(() => validateSpec({ image: "x", workdir: "workspace" }), /absolute POSIX path/);
  assert.throws(() => validateSpec({ image: "x", network: "bridge" as "open" }), /network mode/);
});
