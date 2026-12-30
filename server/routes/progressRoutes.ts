import { previewSchema, detailSchema } from '../../shared/progressPreview.js';
import { PeriodError, detailFields } from '../../shared/reportPeriod.js';
import { loadPreview } from '../services/progress/preview.js';
import { reportPdf } from '../services/progress/reportPdf.js';
import { writeWorkbook } from '../services/progress/workbook.js';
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

export function progressReport(view: 'report' | 'details' | 'export' | 'pdf') {
  return async (req: Request, res: Response): Promise<void> => {
    const { projectId } = req.params;
    const exporting = view === 'export' || view === 'pdf';
    const { dataVersion, ...filters } = req.query;
    const parsed =
      view === 'details'
        ? detailSchema.safeParse(req.query)
        : previewSchema.safeParse(exporting ? filters : req.query);
    res.setHeader('Cache-Control', 'private, no-store');
    if (
      !parsed.success ||
      (exporting && !detailFields.dataVersion.unwrap().safeParse(dataVersion).success)
    ) {
      res.status(400).json({ error: 'Select a valid report period, filters and preview version.' });
      return;
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once('close', cancel);
    try {
      const result = await withTransaction(async (db) => {
        await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        return loadPreview(db, projectId, parsed.data, exporting, controller.signal);
      });
      if (res.destroyed) return;
      if (!result) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
      const { preview, details } = result;
      if (dataVersion && dataVersion !== preview.dataVersion) {
        res.status(409).json({ error: 'The register changed. Refresh the report.' });
        return;
      }
      if (!exporting) {
        res.json(details ?? preview);
        return;
      }
      const { from, to } = preview.period;
      const name =
        result.cables?.weeklyMto || result.equipment?.weekly
          ? 'detailed-weekly'
          : preview.query.scope;
      if (view === 'pdf') {
        const pdf = await reportPdf(result, controller.signal);
        res.attachment(`WFC-${name}-${from}-${to}.pdf`).send(pdf);
        return;
      }
      res.attachment(`WFC-${name}-${from}-${to}.xlsx`);
      await writeWorkbook(result, res, controller.signal);
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.removeHeader('Content-Disposition');
      res.removeHeader('Content-Type');
      if (error instanceof PeriodError) res.status(400).json({ error: error.message });
      else res.status(500).json({ error: 'Could not load the progress report.' });
    } finally {
      res.off('close', cancel);
    }
  };
}
