import type { Request, Response } from 'express';
import { progressQuery, siteDay } from '../../shared/progressReport.js';
import { pool } from '../db.js';
import { progressTimeZone } from '../services/progress/calendar.js';
import { cableProgress, readProgressCables } from '../services/progress/cables.js';

export async function progressOverview(req: Request, res: Response): Promise<void> {
  const { projectId } = req.params;
  const timeZone = progressTimeZone(projectId);
  const today = siteDay(timeZone);
  const query = progressQuery.safeParse(req.query);
  res.setHeader('Cache-Control', 'private, no-store');
  if (!query.success || query.data.asOf > today) {
    res
      .status(400)
      .json({ error: 'Select a valid progress date through today and valid filters.' });
    return;
  }
  try {
    const rows = await readProgressCables(pool, projectId);
    if (
      !rows.length &&
      !(await pool.query('SELECT 1 FROM projects WHERE id=$1', [projectId])).rowCount
    ) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    if (!res.destroyed) res.json(cableProgress(projectId, rows, query.data, timeZone, today));
  } catch {
    res.status(500).json({ error: 'Could not load cable progress.' });
  }
}
