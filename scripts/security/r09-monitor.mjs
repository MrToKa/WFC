// Run separately from the web service. Input is a trusted, filtered JSONL
// feed from the application and the infrastructure supervisor.
import { openSync, closeSync, writeFileSync, fdatasyncSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { journalRecord, scopeRecord } from '../../server/securityJournal.ts';

const infrastructure = z
  .object({
    event: z.enum(['backup.failed', 'tunnel.down']),
    utc: z.string().datetime(),
    requestId: z.string().uuid(),
  })
  .strict();
const schema = z.union([journalRecord, scopeRecord, infrastructure]);
export function detector() {
  const windows = new Map();
  const seen = new Map();
  return (record, now = performance.now()) => {
    const key = record.event + ':' + record.requestId + ':' + (record.decision ?? '');
    if (seen.has(key)) return [];
    seen.set(key, true);
    if (seen.size > 20000) seen.delete(seen.keys().next().value);
    const alerts = [];
    if (record.event === 'pilot.scope') alerts.push('accessChange');
    if (record.event === 'backup.failed') alerts.push('backupFailure');
    if (record.event === 'tunnel.down') alerts.push('tunnelDown');
    // A reference alone does not establish approval. Review every privilege change.
    if (
      ['role.change', 'projects.change'].includes(record.operation) &&
      record.decision === 'allow'
    )
      alerts.push('accessChange');
    if (record.event === 'pilot.access' && record.operation === 'export')
      alerts.push('pilotExport');
    if (record.decision === 'deny') {
      const bucket = [
        record.environment,
        record.event,
        record.access === 'deny' ? 'edge' : 'app',
        record.actor ?? 'unknown',
      ].join(':');
      const state = windows.get(bucket) ?? { times: [], last: -Infinity };
      state.times = state.times.filter((t) => now - t <= 60000).slice(-2);
      state.times.push(now);
      if (state.times.length === 3 && now - state.last >= 60000) {
        alerts.push('repeatedDenial');
        state.last = now;
      }
      windows.delete(bucket);
      windows.set(bucket, state);
      if (windows.size > 10000) windows.delete(windows.keys().next().value);
    }
    return alerts;
  };
}

export async function collect(input, path, emit) {
  // A new segment on each start. Refuse existing files, including symlinks.
  const fd = openSync(path, 'wx', 0o600);
  const detect = detector();
  let pending = '';
  function consume(line) {
    if (!line || line.length > 4096) throw Error('Invalid event');
    const record = schema.parse(JSON.parse(line));
    const received = new Date().toISOString();
    const alerts = detect(record);
    writeFileSync(fd, JSON.stringify({ received, record, alerts }) + '\n');
    fdatasyncSync(fd);
    for (const kind of alerts)
      emit({ kind, received, requestId: record.requestId, source: record.event });
  }
  try {
    for await (const chunk of input) {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) consume(line);
      if (pending.length > 4096) throw Error('Invalid event');
    }
    if (pending) consume(pending);
  } finally {
    closeSync(fd);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw Error();
    await collect(process.stdin, process.argv[2], (signal) => console.log(JSON.stringify(signal)));
  } catch {
    console.error('Security collector stopped. Check input, permissions and available storage.');
    process.exitCode = 1;
  }
}
