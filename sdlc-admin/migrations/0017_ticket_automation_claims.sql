ALTER TABLE ticket_automation_proposals
  ADD COLUMN approval_claim_id uuid;

UPDATE ticket_automation_proposals
SET approval_claim_id = gen_random_uuid()
WHERE status = 'approving' AND approval_claim_id IS NULL;

CREATE INDEX ix_ticket_automation_proposals_active_claim
  ON ticket_automation_proposals (id, approval_claim_id)
  WHERE status = 'approving';
