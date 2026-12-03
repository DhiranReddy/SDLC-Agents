ALTER TABLE agent_runs ADD COLUMN review_diff jsonb;

CREATE TABLE job_events (
  id bigserial PRIMARY KEY,
  job_id bigint NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  event varchar(40) NOT NULL,
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_events_job_id_id_idx ON job_events(job_id, id);
