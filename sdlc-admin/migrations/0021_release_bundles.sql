CREATE TABLE release_bundles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version varchar(200) NOT NULL,
  environment varchar(100) NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published')),
  content jsonb NOT NULL,
  content_hash varchar(64) NOT NULL,
  source_hash varchar(64) NOT NULL,
  created_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  published_by_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX release_bundles_project_created ON release_bundles(org_id,project_id,created_at DESC);
