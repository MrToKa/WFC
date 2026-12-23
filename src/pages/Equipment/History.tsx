import { pointsOf, type Process } from '../../../shared/equipment';
import { useEffect, useState } from 'react';
import { Badge, Field, Select, Subtitle2 } from '@fluentui/react-components';
import {
  getEquipmentCategoryHistory,
  getEquipmentHistory,
  type EquipmentCategory,
  type EquipmentChange,
} from '@/api/equipment';
import { ChangeLogTable } from '@/components/ChangeLogTable';
import { useAuth } from '@/context/AuthContext';
import {
  errorMessage,
  fieldLabels,
  hasVersions,
  labelFor,
  Properties,
  type FieldName,
} from './fields';
import { useStyles } from './styles';

export function processLabel(process?: Process) {
  if (process?.status === 'na') return 'Not applicable · ' + process.reason;
  return (
    pointsOf(process)
      .map((p) =>
        [
          p.code,
          p.tag,
          p.description,
          p.installedBy,
          p.installedDate ?? 'Pending',
          p.pid,
          p.note,
          p.effectiveFrom,
        ]
          .filter(Boolean)
          .join(' · '),
      )
      .join(', ') || 'To clarify'
  );
}
type Config = import('../../../shared/equipmentExcel').ColumnConfig;
export function describe(
  { before, after }: Pick<EquipmentChange, 'before' | 'after'>,
  config?: Config,
) {
  if (!before) return ['Created ' + after.tag + ' · ' + after.orderNo];
  const changes: string[] = [];
  if (before.mountedOnId !== after.mountedOnId || before.mountedOnTag !== after.mountedOnTag) {
    const support = (i: EquipmentChange['after']) =>
      i.mountedOnId ? i.mountedOnTag + ' (' + i.mountedOnId + ')' : '—';
    changes.push('Mounted on: ' + support(before) + ' → ' + support(after));
  }
  if (before.archived !== after.archived) changes.push(after.archived ? 'Archived' : 'Restored');
  for (const key of Object.keys(fieldLabels) as FieldName[]) {
    if (key === 'mountedOnTag') continue;
    if (before[key] !== after[key])
      changes.push(
        labelFor(key, after.category) + ': ' + (before[key] ?? '—') + ' → ' + (after[key] ?? '—'),
      );
  }
  for (const field of config?.fields ?? []) {
    const a = before.clientValues?.[field.id],
      b = after.clientValues?.[field.id];
    if (a !== b) changes.push(field.name + ': ' + (a ?? '—') + ' → ' + (b ?? '—'));
  }
  if (processLabel(before.process) !== processLabel(after.process))
    changes.push(
      'Process connections: ' + processLabel(before.process) + ' → ' + processLabel(after.process),
    );
  return changes.length ? changes : ['Element confirmed'];
}

export function History({
  config,
  projectId,
  category,
  id,
}: {
  projectId: string;
  category: EquipmentCategory;
  id?: string;
  config?: Config;
}) {
  const styles = useStyles();
  const { user } = useAuth();
  const [rows, setRows] = useState<EquipmentChange[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [compare, setCompare] = useState('');
  const [version, setVersion] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const pending = id
      ? getEquipmentHistory(projectId, id)
      : getEquipmentCategoryHistory(projectId, category);
    pending
      .then((changes) => {
        if (active) setRows(changes);
      })
      .catch((reason) => {
        if (active) setError(errorMessage(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, category, id, retry]);
  const versions = hasVersions(category);
  const baseline = rows.find((row) => String(row.version) === compare);
  const snapshot = rows.find((row) => String(row.version) === version);
  return (
    <section className={styles.stack}>
      <Subtitle2 as="h2">Change log</Subtitle2>
      {!id && !!config?.history?.length && (
        <details>
          <summary>Client column history</summary>
          {config.history.map((h) => (
            <p key={h.version}>
              v{h.version} · {h.actor} · {new Date(h.at).toLocaleString()} ·{' '}
              {h.fields
                .map((f) => f.name + ' (' + f.type + (f.active ? '' : ', archived') + ')')
                .join(' · ')}
            </p>
          ))}
        </details>
      )}
      <ChangeLogTable
        label="Equipment change log"
        fileName={'equipment-' + (id ?? category)}
        showItem={!id}
        canExport={!!user?.isAdmin}
        loading={loading}
        error={error}
        onRetry={() => setRetry(retry + 1)}
        entries={rows.map((row) => ({
          id: row.after.id + ':' + row.version,
          itemId: row.after.id,
          name: '#' + row.after.number + ' · ' + row.after.tag,
          userName: row.changedBy,
          changedAt: row.changedAt,
          changes: describe(row, config),
        }))}
      />
      {id && versions && rows.length > 0 && (
        <>
          <Subtitle2 as="h3">Revisions</Subtitle2>
          <Field label="Versions">
            <Select
              value={version}
              onChange={(_, d) => {
                setVersion(d.value);
                setCompare('');
              }}
            >
              <option value="">Select a saved version</option>
              {rows.map((row) => (
                <option key={row.version} value={row.version}>
                  Version {row.version} · {new Date(row.changedAt).toLocaleString()} ·{' '}
                  {row.changedBy} {row.source && ' · ' + row.source}
                </option>
              ))}
            </Select>
          </Field>
          {snapshot && (
            <div className={styles.notice}>
              <Badge appearance="outline">
                Version {snapshot.version}
                {snapshot.after.archived ? ' · Archived' : ''}
              </Badge>
              <Field label="Compare with version">
                <Select value={compare} onChange={(_, d) => setCompare(d.value)}>
                  <option value="">No comparison</option>
                  {rows
                    .filter((r) => r.version !== snapshot.version)
                    .map((r) => (
                      <option key={r.version} value={r.version}>
                        v{r.version} · {r.after.orderNo}
                      </option>
                    ))}
                </Select>
              </Field>
              {baseline && baseline !== snapshot && (
                <div>
                  v{baseline.version} → v{snapshot.version}
                  {describe({ before: baseline.after, after: snapshot.after }, config).map(
                    (text, n) => (
                      <div key={n}>{text}</div>
                    ),
                  )}
                </div>
              )}
              <Properties item={snapshot.after} />
              {config?.fields.map(
                (f) =>
                  snapshot.after.clientValues?.[f.id] && (
                    <div key={f.id}>
                      {f.name} · {snapshot.after.clientValues[f.id]}
                    </div>
                  ),
              )}
              <div>Mounted on · {snapshot.after.mountedOnTag ?? '—'}</div>
              {snapshot.after.category === 'instruments' && (
                <div>Process connections · {processLabel(snapshot.after.process)}</div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
