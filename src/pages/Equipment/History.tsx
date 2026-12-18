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

function describe({ before, after }: EquipmentChange) {
  if (!before) return ['Created ' + after.tag + ' · ' + after.orderNo];
  const changes: string[] = [];
  if (before.archived !== after.archived) changes.push(after.archived ? 'Archived' : 'Restored');
  for (const key of Object.keys(fieldLabels) as FieldName[]) {
    if (before[key] !== after[key])
      changes.push(
        labelFor(key, after.category) + ': ' + (before[key] ?? '—') + ' → ' + (after[key] ?? '—'),
      );
  }
  return changes.length ? changes : ['Element confirmed'];
}

export function History({
  projectId,
  category,
  id,
}: {
  projectId: string;
  category: EquipmentCategory;
  id?: string;
}) {
  const styles = useStyles();
  const { user } = useAuth();
  const [rows, setRows] = useState<EquipmentChange[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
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
  const snapshot = rows.find((row) => String(row.version) === version);
  return (
    <section className={styles.stack}>
      <Subtitle2 as="h2">Change log</Subtitle2>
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
          changes: describe(row),
        }))}
      />
      {id && versions && rows.length > 0 && (
        <>
          <Field label="Versions">
            <Select value={version} onChange={(_, d) => setVersion(d.value)}>
              <option value="">Select a saved version</option>
              {rows.map((row) => (
                <option key={row.version} value={row.version}>
                  Version {row.version} · {new Date(row.changedAt).toLocaleString()} ·{' '}
                  {row.changedBy}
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
              <Properties item={snapshot.after} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
