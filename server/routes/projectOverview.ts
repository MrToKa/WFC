import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { pool } from '../db.js';
import { readCableRoutingViews } from '../pathfinder/cableRoutingControlRepository.js';
import { trayCounts } from '../services/trayOverview.js';
import {
  classifyCable,
  type OverviewCable,
  type OverviewData,
} from '../../shared/projectOverview.js';

const summarySql = `SELECT transaction_timestamp() AS "updatedAt",
    (SELECT count(*)::int FROM trays WHERE project_id=p.id) AS trays,
    st.catalog_revision::text AS "catalogRevision", st.drawing_input_revision::text AS "drawingInputRevision",
    st.drawing_policy_revision::text AS "drawingPolicyRevision",
    CASE WHEN s.active_model_version_id IS NULL THEN 'No model selected'
         WHEN v.id IS NULL OR v.state <> 'ready' OR v.health <> 'healthy' THEN 'Model unavailable'
         WHEN h.current_aggregate_id IS NULL THEN 'Not prepared'
         WHEN a.id IS NULL THEN 'Out of date'
         ELSE 'Prepared' END AS status, a.geometry_revision::text AS version
  FROM projects p
  LEFT JOIN pf_purpose_project_state st ON st.project_id=p.id
  LEFT JOIN project_model_selections s ON s.project_id=p.id
  LEFT JOIN model_versions v ON v.project_id=p.id AND v.id=s.active_model_version_id
  LEFT JOIN pf_project_preparations h ON h.project_id=p.id
  LEFT JOIN pf_preparation_aggregates a ON a.project_id=p.id AND a.id=h.current_aggregate_id
    AND a.artifact_id=h.current_artifact_id AND a.geometry_revision=h.geometry_revision AND a.model_version_id=v.id
    AND a.manifest->>'selectionRevision'=s.selection_revision::text
    AND a.manifest->>'contentFingerprint'=v.content_fingerprint
    AND a.manifest->>'resolutionRevision'=h.resolution_revision::text
    AND a.manifest->>'catalogRevision'=st.catalog_revision::text
    AND a.manifest->>'routingPolicyRevision'=st.routing_policy_revision::text
  WHERE p.id=$1`;

const recentSql = `(SELECT 'cable' AS kind,c.id,COALESCE(NULLIF(trim(c.tag),''),c.cable_id::text) AS label,c.updated_at AS "updatedAt"
  FROM cables c JOIN cable_types ct ON ct.id=c.cable_type_id WHERE c.project_id=$1
  ORDER BY c.updated_at DESC,c.id LIMIT 5)
  UNION ALL
  (SELECT 'tray',id,name,updated_at FROM trays WHERE project_id=$1 ORDER BY updated_at DESC,id LIMIT 5)
  ORDER BY "updatedAt" DESC,id LIMIT 5`;

// Use the same verified routing projection as the cable grid. Keyset paging
// bounds memory even when a project has many sealed calculation results.
async function cableCounts(client: PoolClient, projectId: string, res: Response) {
  const counts = { all: 0, routed: 0, unrouted: 0, review: 0, missing: 0, protected: 0 };
  const keys = Object.keys(counts) as (keyof typeof counts)[];
  let cursor: string | null = null;
  while (!res.destroyed) {
    const rows: (OverviewCable & { id: string })[] = (
      await client.query(
        `SELECT c.id,c.routing,c.from_location AS "fromLocation",c.to_location AS "toLocation"
       FROM cables c JOIN cable_types ct ON ct.id=c.cable_type_id
       WHERE c.project_id=$1 AND ($2::uuid IS NULL OR c.id>$2) ORDER BY c.id LIMIT 500`,
        [projectId, cursor],
      )
    ).rows;
    if (!rows.length) break;
    const views = await readCableRoutingViews(
      client,
      projectId,
      rows.map((row) => row.id),
    );
    for (const row of rows) {
      const flags = classifyCable({ ...row, ...views.get(row.id) });
      for (const key of keys) if (flags[key]) counts[key]++;
    }
    if (rows.length < 500) break;
    cursor = rows[rows.length - 1].id;
  }
  return counts;
}

export async function projectOverview(req: Request, res: Response): Promise<void> {
  const { projectId } = req.params;
  res.setHeader('Cache-Control', 'private, no-store');
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const summary = (await client.query(summarySql, [projectId])).rows[0];
    if (!summary) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const trays = trayCounts(projectId, summary.trays, summary);
    const recent = (await client.query(recentSql, [projectId])).rows;
    const cables = await cableCounts(client, projectId, res);
    await client.query('COMMIT');
    if (!res.destroyed)
      res.json({
        projectId,
        updatedAt: summary.updatedAt,
        trays,
        cables,
        recent,
        network: { status: summary.status, version: summary.version },
      } satisfies OverviewData);
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => undefined);
    console.error('Failed to read project overview', error);
    if (!res.destroyed) res.status(500).json({ error: 'Unable to load project overview.' });
  } finally {
    client?.release();
  }
}
