import { useEffect, useState } from 'react';
import { Button, Field, Input, Select } from '@fluentui/react-components';
import { fetchProjectFiles } from '@/api/projectFiles';
import { useAuth } from '@/context/AuthContext';
import type { EquipmentItem } from '@/api/equipment';
import type { RevisionInput, Snapshot } from '../../../shared/equipmentRevisions';
import { Properties, errorMessage } from './fields';
import { describe, processLabel } from './History';
import { useStyles } from './styles';

export const newRevision = (): RevisionInput => ({
  code: '',
  date: new Date().toISOString().slice(0, 10),
});
export function RevisionFields({
  projectId,
  value,
  change,
}: {
  projectId: string;
  value: RevisionInput;
  change: (v: RevisionInput) => void;
}) {
  const { token } = useAuth();
  const [files, setFiles] = useState<{ id: string; fileName: string }[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    fetchProjectFiles(projectId, token, controller.signal)
      .then((r) => setFiles(r.files))
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      });
    return () => controller.abort();
  }, [projectId, token]);
  return (
    <>
      <Field label="Revision code" required>
        <Input
          value={value.code}
          maxLength={100}
          onChange={(_, d) => change({ ...value, code: d.value })}
        />
      </Field>
      <Field label="Revision date" required>
        <Input
          type="date"
          value={value.date}
          onChange={(_, d) => change({ ...value, date: d.value })}
        />
      </Field>
      <Field label="Source file" validationMessage={error || undefined}>
        <Select
          value={value.fileId ?? ''}
          onChange={(_, d) => change({ ...value, fileId: d.value || undefined })}
        >
          <option value="">None</option>
          {files.map((f) => (
            <option key={f.id} value={f.id}>
              {f.fileName}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Comment">
        <Input
          maxLength={2000}
          value={value.comment ?? ''}
          onChange={(_, d) => change({ ...value, comment: d.value })}
        />
      </Field>
    </>
  );
}
function FrozenRow({ item, config }: { item: EquipmentItem; config: Snapshot['config'] }) {
  return (
    <section>
      <strong>
        #{item.number} · {item.tag} · v{item.version}
      </strong>
      <div>Equipment ID · {item.id}</div>
      <Properties item={item} />
      <div>
        Mounted on · {item.mountedOnTag ?? '—'} {item.mountedOnId}
      </div>
      {item.category === 'instruments' && (
        <div>Process connections · {processLabel(item.process)}</div>
      )}
      {config.fields
        .filter((f) => f.active)
        .map((f) => (
          <div key={f.id}>
            {f.name} · {item.clientValues?.[f.id] ?? '—'}
          </div>
        ))}
    </section>
  );
}
export function RevisionReview({
  current,
  previous,
  viewOnly = false,
}: {
  current: Snapshot;
  previous?: Snapshot;
  viewOnly?: boolean;
}) {
  const styles = useStyles();
  const [expanded, setExpanded] = useState('');
  const [selected, setSelected] = useState('');
  const before = new Map(previous?.items.map((i) => [i.id, i]));
  const after = new Map(current.items.map((i) => [i.id, i]));
  const archived = new Set(current.archived);
  const fields = new Map(previous?.config.fields.filter((f) => f.active).map((f) => [f.id, f]));
  const changes: string[] = [];
  for (const f of current.config.fields.filter((f) => f.active)) {
    const old = fields.get(f.id);
    if (!old) changes.push('Added column · ' + f.name);
    else if (old.name !== f.name) changes.push('Renamed column · ' + old.name + ' → ' + f.name);
    fields.delete(f.id);
  }
  for (const f of fields.values()) changes.push('Archived column · ' + f.name);
  const rows = Array.from(new Set([...after.keys(), ...before.keys()]), (id) => {
    const a = before.get(id),
      b = after.get(id);
    const status = !a
      ? 'Added'
      : !b
        ? archived.has(id)
          ? 'Archived'
          : 'Missing'
        : a.version !== b.version ||
            a.mountedOnTag !== b.mountedOnTag ||
            a.supplierName !== b.supplierName
          ? 'Changed'
          : 'Unchanged';
    return { id, a, b, status, item: (b ?? a)! };
  });
  const statuses = ['Changed', 'Added', 'Archived', 'Missing', 'Unchanged'];
  return (
    <div className={styles.stack}>
      <strong>
        {current.items.length} positions
        {!viewOnly &&
          ' · ' +
            statuses.map((s) => s + ' ' + rows.filter((r) => r.status === s).length).join(' · ')}
      </strong>
      <div>
        Client columns ·{' '}
        {current.config.fields
          .filter((f) => f.active)
          .map((f) => f.name)
          .join(' · ') || 'None'}
      </div>
      {!viewOnly && (
        <>
          {changes.map((text, n) => (
            <div key={n}>{text}</div>
          ))}
          <Select
            aria-label="Show positions"
            value={selected}
            onChange={(_, d) => setSelected(d.value)}
          >
            <option value="">All positions</option>
            {statuses.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </>
      )}
      {rows
        .filter((r) => !selected || r.status === selected)
        .map(({ id, a, b, item, status }) => (
          <div key={id} className={styles.notice}>
            <Button
              appearance="subtle"
              aria-expanded={expanded === id}
              onClick={() => setExpanded(expanded === id ? '' : id)}
            >
              {!viewOnly && status + ' · '}#{item.number} · {item.tag} · {item.orderNo} ·{' '}
              {a && b ? 'v' + a.version + ' → ' : ''}v{item.version}
            </Button>
            {expanded === id && (
              <>
                {a &&
                  b &&
                  status === 'Changed' &&
                  describe({ before: a, after: b }, current.config).map((text, n) => (
                    <div key={n}>{text}</div>
                  ))}
                {a && previous && <FrozenRow item={a} config={previous.config} />}
                {b && <FrozenRow item={b} config={current.config} />}
              </>
            )}
          </div>
        ))}
    </div>
  );
}
