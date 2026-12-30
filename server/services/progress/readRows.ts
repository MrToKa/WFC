import type { PoolClient, QueryResultRow } from 'pg';

// The surrounding read-only transaction owns the cursor. A rollback (including
// rollback to a section savepoint) closes it on cancellation or query failure.
export async function readRows<T extends QueryResultRow>(
  db: PoolClient,
  sql: string,
  values: string[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  await db.query('DECLARE progress_rows NO SCROLL CURSOR FOR ' + sql, values);
  const rows: T[] = [];
  for (;;) {
    signal.throwIfAborted();
    const batch = await db.query<T>('FETCH FORWARD 512 FROM progress_rows');
    rows.push(...batch.rows);
    if (batch.rows.length < 512) break;
  }
  await db.query('CLOSE progress_rows');
  signal.throwIfAborted();
  return rows;
}
