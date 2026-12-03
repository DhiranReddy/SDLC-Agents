ALTER TABLE agent_runs ADD COLUMN merged_at timestamptz;
ALTER TABLE delivery_actions ADD COLUMN completed_at timestamptz;
UPDATE agent_runs r SET merged_at = e.observed_at
FROM (
  SELECT run_id, min(created_at) AS observed_at FROM run_events
  WHERE step='pull_request' AND message='Pull request merged.' GROUP BY run_id
) e WHERE r.id=e.run_id AND r.status='merged';
