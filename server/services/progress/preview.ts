import { createHash } from 'node:crypto';
import type { z } from 'zod';
import {
  bothQuery,
  rulesVersion,
  sectionQueries,
  type BothReport,
  type PreviewQuery,
  type detailSchema,
} from '../../../shared/progressPreview.js';
import { reportPeriod, PeriodError } from '../../../shared/reportPeriod.js';
import { siteDay } from '../../../shared/progressReport.js';
import { progressTimeZone } from './calendar.js';
import { withTransaction } from '../../utils/transaction.js';
import { readEquipmentHistory } from './equipmentHistory.js';
import { readReportRegister } from './reportData.js';
import { buildCableReport, type CableExport } from './report.js';
import { buildEquipmentReport, type EquipmentExport } from './equipment.js';

type Query = PreviewQuery | z.infer<typeof detailSchema>;
export async function loadPreview(
  projectId: string,
  query: Query,
  exporting: boolean,
  signal: AbortSignal,
) {
  const timeZone = progressTimeZone(projectId);
  const period = reportPeriod(query, siteDay(timeZone));
  const options = { projectId, timeZone, period };
  const generatedAt = new Date().toISOString();
  const inputs =
    query.scope === 'both'
      ? sectionQueries(query)
      : {
          cables: query.scope === 'cables' ? query : undefined,
          equipment: query.scope === 'equipment' ? query : undefined,
        };
  const cableRows: CableExport | undefined =
    exporting && inputs.cables
      ? { inventory: [], activity: [], issues: [], changes: [] }
      : undefined;
  const equipmentRows: EquipmentExport | undefined =
    exporting && inputs.equipment
      ? { inventory: new Map(), activity: [], changes: [], issues: [] }
      : undefined;
  return withTransaction(async (db) => {
    signal.throwIfAborted();
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    const {
      rows: [project],
    } = await db.query<{ name: string; number: string }>(
      'SELECT name,project_number AS number FROM projects WHERE id=$1',
      [projectId],
    );
    if (!project) return;

    // A failed section can be retried independently for display. Downloads
    // and versioned detail requests always require a complete snapshot.
    async function section<T>(read: () => Promise<T>) {
      if (query.scope !== 'both' || exporting || 'segment' in query) return read();
      await db.query('SAVEPOINT section');
      try {
        return await read();
      } catch (error) {
        if (signal.aborted || error instanceof PeriodError) throw error;
        await db.query('ROLLBACK TO SAVEPOINT section');
        console.error('Progress report section unavailable', { projectId });
        return undefined;
      } finally {
        if (!signal.aborted) await db.query('RELEASE SAVEPOINT section');
      }
    }
    function version(...inputs: string[]) {
      return createHash('sha256')
        .update(JSON.stringify([rulesVersion, project, ...inputs]))
        .digest('hex');
    }
    const cq = inputs.cables,
      eq = inputs.equipment;
    const c =
      cq &&
      (await section(async () => {
        const register = await readReportRegister(db, signal, projectId, period);
        if (!register) throw Error('Missing cable register');
        return buildCableReport(register, { ...options, query: cq, output: cableRows });
      }));
    const e =
      eq &&
      (await section(async () => {
        const history = await readEquipmentHistory(db, signal, projectId);
        if (!history) throw Error('Missing equipment history');
        return buildEquipmentReport(history, { ...options, query: eq, output: equipmentRows });
      }));
    const cables = c?.report,
      equipment = e?.report;
    if (!cables && !equipment) throw Error('No report sections');
    for (const report of [cables, equipment]) {
      if (!report) continue;
      report.generatedAt = generatedAt;
      report.dataVersion = version(report.dataVersion);
    }
    const preview =
      query.scope === 'both'
        ? ({
            ...options,
            generatedAt,
            cables,
            equipment,
            query: bothQuery.strip().parse(query),
            dataVersion:
              cables && equipment ? version(cables.dataVersion, equipment.dataVersion) : null,
          } satisfies BothReport)
        : (cables ?? equipment!);
    const details = c?.details ?? e?.details;
    return {
      project,
      preview,
      cables,
      equipment,
      cableRows,
      equipmentRows,
      details: details && { ...details, generatedAt, dataVersion: preview.dataVersion, query },
    };
  });
}
export type Preview = NonNullable<Awaited<ReturnType<typeof loadPreview>>>;
