import { pilotProtocol } from './pilotProtocol.js';
import { readFile } from 'node:fs/promises';
import { json } from 'node:stream/consumers';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { z } from 'zod';
import { dashboardMetrics } from '../../shared/equipmentDashboard.js';
import { cableStages, siteDay } from '../../shared/progressReport.js';
import { rulesVersion } from '../../shared/progressPreview.js';
import { equipmentDashboard } from '../services/equipmentDashboard.js';
import { cableProgress, readProgressCables } from '../services/progress/cables.js';
import { loadPreview, type Preview } from '../services/progress/preview.js';
import { reportRegisterSql } from '../services/progress/reportData.js';
import { equipmentHistorySql } from '../services/progress/equipmentHistory.js';
import { writeWorkbook } from '../services/progress/workbook.js';
import {
  manualRegister,
  pilotPeriods,
  physicalOperations,
  compareOperations,
} from '../services/progress/pilot.js';

const elapsed = (start: number) => Math.round(performance.now() - start);
async function explain(db: PoolClient, sql: string, params: string[]) {
  const { rows } = await db.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + sql, params);
  const plan = rows[0]['QUERY PLAN'][0];
  const root = plan.Plan;
  return {
    executionMs: plan['Execution Time'],
    rows: root['Actual Rows'],
    blocksHit: root['Shared Hit Blocks'],
    blocksRead: root['Shared Read Blocks'],
    tempBlocksWritten: root['Temp Written Blocks'],
  };
}
async function checkClosing(db: PoolClient, result: Preview) {
  const { projectId, period, timeZone } = result.preview;
  const asOf = period.to;
  const register = await readProgressCables(db, projectId, asOf);
  if (!register || !result.cables || !result.equipment) throw Error('INCOMPLETE_REPORT');
  const cable = cableProgress(
    projectId,
    register.cables,
    { asOf, page: 1 },
    timeZone,
    period.today,
    register.verifiedFrom,
  );
  const dashboard = await equipmentDashboard(db, projectId, { asOf, page: 1 });
  const differences = [];
  for (const k of ['cables', ...cableStages] as const) {
    const closing = result.cables.totals.closing[k];
    if (closing !== cable.total[k])
      differences.push({ metric: k, closing, overview: cable.total[k] });
  }
  for (const k of dashboardMetrics) {
    const closing = result.equipment.totals.closing[k],
      overview = dashboard.total[k];
    if (closing.done !== overview.done || closing.total !== overview.total)
      differences.push({ metric: k, closing, overview });
  }
  return differences;
}
async function measureWorkbook(result: Preview, signal: AbortSignal) {
  let bytes = 0;
  const sink = new Writable({
    write(chunk, _encoding, done) {
      bytes += chunk.length;
      done();
    },
  });
  const start = performance.now();
  try {
    await writeWorkbook(result, sink, signal);
    return { period: result.preview.query.period, bytes, ms: elapsed(start) };
  } finally {
    sink.destroy();
  }
}

// All four previews, the existing dashboards and the optional plans use one
// read-only snapshot. Keep only the monthly export for the streaming benchmark.
export async function progressPilot(pool: Pool, input: unknown, withPlans = false) {
  const manual = manualRegister.parse(input);
  const { projectId, timeZone, source, kind } = manual;
  const generatedAt = new Date();
  const today = siteDay(timeZone, generatedAt);
  const queries = pilotPeriods(manual, today);
  const signal = AbortSignal.timeout(10 * 60_000);
  const db = await pool.connect();
  const periods = [];
  let month: Preview | undefined;
  let plans;
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query("SET LOCAL statement_timeout='120s'");
    for (const query of queries) {
      const start = performance.now();
      const result = await loadPreview(db, projectId, query, true, signal, timeZone, today);
      const readAndComputeMs = elapsed(start);
      if (!result?.cables || !result.equipment || !result.preview.dataVersion)
        throw Error('INCOMPLETE_REPORT');
      const {
        period: { from, to },
        dataVersion,
      } = result.preview;
      const expected = manual.operations.filter((op) => op.day >= from && op.day <= to);
      const actual = physicalOperations(result);
      const differences = compareOperations(expected, actual);
      const { cables, equipment } = result;
      const closingDifferences = await checkClosing(db, result);
      const reconciled = cables.reconciled && equipment.reconciled;
      const physicalCount =
        cables.totals.work.pulled +
        cables.totals.work.terminatedEnds +
        cables.totals.work.tested +
        equipment.totals.work.members +
        equipment.totals.work.physical;
      const matched =
        !differences.length &&
        !closingDifferences.length &&
        reconciled &&
        physicalCount === actual.length;
      periods.push({
        period: query.period,
        from,
        to,
        dataVersion,
        matched,
        reconciled,
        readAndComputeMs,
        manualCount: expected.length,
        actualCount: actual.length,
        physicalCount,
        differences,
        closingDifferences,
        weekDays:
          query.period === 'weekly'
            ? cables.breakdown.map((b) => ({
                day: b.from,
                manual: expected.filter((op) => op.day === b.from).length,
                wfc: actual.filter((op) => op.day === b.from).length,
              }))
            : undefined,
        cables: { totals: cables.totals, coverage: cables.coverage, warnings: cables.warnings },
        equipment: {
          totals: equipment.totals,
          coverage: equipment.coverage,
          warnings: equipment.warnings,
        },
      });
      if (query.period === 'monthly') month = result;
    }
    if (!month) throw Error('INCOMPLETE_REPORT');
    if (withPlans) {
      const { from, to } = month.preview.period;
      plans = {
        cables: await explain(db, reportRegisterSql, [projectId, from, to]),
        equipment: await explain(db, equipmentHistorySql, [projectId]),
      };
    }
  } finally {
    try {
      await db.query('ROLLBACK');
    } finally {
      db.release();
    }
  }
  const workbook = await measureWorkbook(month, signal);
  return {
    projectId,
    timeZone,
    source,
    kind,
    rulesVersion,
    generatedAt: generatedAt.toISOString(),
    status: periods.every((p) => p.matched) ? 'MATCH' : 'REVIEW',
    periods,
    plans,
    workbook,
    peakProcessRssKiB: process.resourceUsage().maxRSS,
    siteReview: { reviewer: null, date: null, signature: null },
  };
}

async function main(args: string[]) {
  const [file, ...flags] = args;
  if (
    !file ||
    new Set(flags).size !== flags.length ||
    flags.some((flag) => !['--explain', '--markdown'].includes(flag)) ||
    !process.env.DATABASE_URL
  )
    throw Error('INVALID_ARGUMENTS');
  const data = file === '-' ? await json(process.stdin) : JSON.parse(await readFile(file, 'utf8'));
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 10000,
  });
  try {
    const result = await progressPilot(pool, data, flags.includes('--explain'));
    process.stdout.write(
      flags.includes('--markdown') ? pilotProtocol(result) : JSON.stringify(result, null, 2) + '\n',
    );
    if (result.status !== 'MATCH') process.exitCode = 2;
  } finally {
    await pool.end();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    const codes = [
      'CUSTOM_MUST_CROSS_MONTH',
      'INCOMPLETE_PERIOD',
      'OPERATION_OUTSIDE_PILOT',
      'INCOMPLETE_REPORT',
    ];
    console.error(
      error instanceof z.ZodError
        ? error.issues.slice(0, 5).map((i) => i.path.join('.') + ' ' + i.code)
        : codes.includes(error.message)
          ? error.message
          : 'Check DATABASE_URL, the project, schema and manual register. Use progress:pilot -- <register.json> [--explain] [--markdown].',
    );
    process.exitCode = 1;
  });
}
