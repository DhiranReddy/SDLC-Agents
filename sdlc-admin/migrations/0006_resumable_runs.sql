-- Resumable fix runs: once a fix passes its checks, its patch and the agent's submission are saved before pushing.
-- If the run then fails (push error, worker crash or restart), the next run for the same ticket re-applies the patch
-- instead of repeating the AI analysis. The patch is cleared when the run succeeds.
ALTER TABLE agent_runs ADD COLUMN fix_patch text;
ALTER TABLE agent_runs ADD COLUMN submitted_fix jsonb;
ALTER TABLE agent_runs ADD COLUMN resumed_from_run_id uuid REFERENCES agent_runs(id) ON DELETE SET NULL;
CREATE INDEX ix_agent_runs_resumable ON agent_runs(project_id, (ticket_snapshot->>'ticket_id'), created_at DESC)
  WHERE status = 'failed' AND fix_patch IS NOT NULL;
