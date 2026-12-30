import type { Pool } from 'pg';

export async function initializeProgressIssues(db: Pool) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS progress_issues (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      number int NOT NULL CHECK(number>0),
      revision int NOT NULL CHECK(revision>0),
      series text NOT NULL,
      scope text NOT NULL CHECK(scope IN ('cables','equipment','both')),
      query jsonb NOT NULL,
      period_from date NOT NULL,
      period_to date NOT NULL,
      data_version text NOT NULL,
      rules text NOT NULL,
      author_id uuid NOT NULL,
      author text NOT NULL,
      issued_at timestamptz NOT NULL,
      schedule_id uuid,
      snapshot jsonb NOT NULL,
      pdf bytea NOT NULL,
      xlsx bytea NOT NULL,
      UNIQUE(project_id,number,revision),
      UNIQUE(project_id,series,revision)
    );
    CREATE INDEX IF NOT EXISTS progress_issues_history ON progress_issues(project_id,scope,issued_at DESC,id);
    CREATE OR REPLACE FUNCTION protect_progress_issue() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP='DELETE' AND NOT EXISTS (SELECT 1 FROM projects WHERE id=OLD.project_id) THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'Issued progress reports are immutable';
    END $$;
    DROP TRIGGER IF EXISTS immutable_progress_issue ON progress_issues;
    CREATE TRIGGER immutable_progress_issue BEFORE UPDATE OR DELETE ON progress_issues
      FOR EACH ROW EXECUTE FUNCTION protect_progress_issue();
    CREATE TABLE IF NOT EXISTS progress_schedules (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      author_id uuid NOT NULL,
      author text NOT NULL,
      scope text NOT NULL CHECK(scope IN ('cables','equipment','both')),
      query jsonb NOT NULL,
      next_on date NOT NULL,
      last_error text,
      retry_at timestamptz,
      UNIQUE(project_id,query)
    );
  `);
}
