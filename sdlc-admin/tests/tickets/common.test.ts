import assert from "node:assert/strict";
import test from "node:test";
import { createUserRequestDetails } from "../../src/tickets/common.js";
import { ticketBrief } from "../../src/tickets/service.js";

test("direct user requests become complete work-item snapshots without a ticket integration", () => {
  const details = createUserRequestDetails(
    {
      title: "Add account recovery",
      description: "Let users request a password reset by email.",
      kind: "feature",
      acceptance_criteria: ["A reset link is sent", "The token expires"],
    },
    "TASK-AB12CD34",
  );

  assert.equal(details.provider, "user_request");
  assert.equal(details.ticket_id, "TASK-AB12CD34");
  assert.equal(details.title, "Add account recovery");
  assert.equal(details.type, "feature");
  assert.equal(details.url, null);
  assert.equal(details.acceptance_criteria, "A reset link is sent\nThe token expires");
  assert.deepEqual(details.attachments, []);
  assert.match(ticketBrief(details), /User request: Add account recovery/);
  assert.match(ticketBrief(details), /Let users request a password reset by email/);
});
