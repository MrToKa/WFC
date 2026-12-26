import { equipmentReportQuery, equipmentDetailsQuery } from '../../shared/equipmentReport.js';
import { readEquipmentHistory } from '../services/progress/equipmentHistory.js';
import { buildEquipmentReport } from '../services/progress/equipment.js';
import { reportQuery, detailsQuery } from '../../shared/cableReport.js';
import { PeriodError, reportPeriod } from '../../shared/reportPeriod.js';
import { buildCableReport } from '../services/progress/report.js';
import { readReportRegister } from '../services/progress/reportData.js';
import { z } from 'zod';
import { scopeChange } from '../../shared/cableScope.js';
import { changeScope, readScope } from '../services/progress/scope.js';
import { withTransaction } from '../utils/transaction.js';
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
    const result = await readProgressCables(pool, projectId, query.data.asOf);
    if (!result) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    if (!res.destroyed)
      res.json(
        cableProgress(projectId, result.cables, query.data, timeZone, today, result.verifiedFrom),
      );
  } catch {
    res.status(500).json({ error: 'Could not load cable progress.' });
  }
}

export async function cableScope(req: Request, res: Response): Promise<void> {
  const { projectId, cableId } = req.params;
  res.setHeader('Cache-Control', 'private, no-store');
  if (!z.string().uuid().safeParse(cableId).success) {
    res.status(400).json({ error: 'Invalid cable ID' });
    return;
  }
  try {
    if (req.method !== 'PATCH') {
      const scope = await readScope(pool, projectId, cableId);
      if (!scope) res.status(404).json({ error: 'Cable not found' });
      else res.json(scope);
      return;
    }
    const change = scopeChange.safeParse(req.body);
    if (!change.success) {
      res
        .status(400)
        .json({ error: 'A status, effective date, reason and current version are required.' });
      return;
    }
    const result = await withTransaction((db) =>
      changeScope(db, projectId, cableId, req.userId!, change.data),
    );
    res.status(result.status).json(result.body);
  } catch {
    res.status(500).json({ error: 'Cable scope unavailable.' });
  }
}

export function progressReport(view: 'report' | 'details') {
  return async (req: Request, res: Response): Promise<void> => {
    const { projectId } = req.params;
    const timeZone = progressTimeZone(projectId);
    const schema =
      req.query.scope === 'equipment'
        ? view === 'details'
          ? equipmentDetailsQuery
          : equipmentReportQuery
        : view === 'details'
          ? detailsQuery
          : reportQuery;
    const parsed = schema.safeParse(req.query);
    res.setHeader('Cache-Control', 'private, no-store');
    if (!parsed.success) {
      res.status(400).json({ error: 'Select a valid report period, filters and detail segment.' });
      return;
    }
    try {
      const query = parsed.data;
      const period = reportPeriod(query, siteDay(timeZone));
      const result = await loadPeriod();
      if (res.destroyed) return;
      if (!result) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      async function loadPeriod() {
        if (query.scope === 'equipment') {
          const items = await readEquipmentHistory(pool, projectId);
          if (items && !res.destroyed)
            return buildEquipmentReport(items, { projectId, timeZone, period, query });
        } else {
          const register = await readReportRegister(pool, projectId, period);
          if (register && !res.destroyed)
            return buildCableReport(register, { projectId, timeZone, period, query });
        }
      }
      const { report, details } = result;
      if (details?.query.dataVersion && details.query.dataVersion !== report.dataVersion) {
        res.status(409).json({ error: 'The register changed. Refresh the report.' });
        return;
      }
      res.json(details ?? report);
    } catch (error) {
      if (error instanceof PeriodError) res.status(400).json({ error: error.message });
      else res.status(500).json({ error: 'Could not load the progress report.' });
    }
  };
}
