import { useMemo, useState } from 'react';
import { Button, Field, Input, Select } from '@fluentui/react-components';
import type { TrayDrawingResponse } from '@/api/trayDrawing';
import { makeTrayDrawingInput } from '../../../shared/trayDrawingInputs';
import './TrayCablePicker.css';

type Props = {
  drawing: TrayDrawingResponse;
  selected: string[];
  onChange: (ids: string[]) => void;
  issues: Map<string, string[]>;
};

const initial = {
  search: '',
  endpoint: '',
  direction: 'Either',
  category: '',
  bundle: '',
  purpose: '',
  eligible: false,
};
const normalize = (value: string) => value.normalize('NFC').trim().toUpperCase();
const distinct = (items: string[]) =>
  [...new Set(items.filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );

function sourceRows({ data, snapshot, override }: TrayDrawingResponse) {
  const groups = makeTrayDrawingInput(
    data,
    override.value,
    snapshot.categoryModes,
    snapshot.purposeModes,
  ).cableBundles;
  const byId = new Map<string, { category: string; bundle: string }>();
  for (const [key, ranges] of Object.entries(groups)) {
    const category = key.toUpperCase();
    for (const [range, cables] of Object.entries(ranges)) {
      const bundle = category + ' · ' + range + ' mm';
      for (const cable of cables) byId.set(cable.id, { category, bundle });
    }
  }
  return data.trayCables.map((cable) => {
    const tag = typeof cable.tag === 'string' ? cable.tag.trim() : '';
    const group = byId.get(cable.id);
    return {
      id: cable.id,
      label: tag ? tag + ' · #' + cable.cableId : '#' + cable.cableId,
      type: cable.typeName,
      from: cable.fromLocation ?? '',
      to: cable.toLocation ?? '',
      purpose: cable.purpose?.trim() ?? '',
      category: group?.category ?? '',
      bundle: group?.bundle ?? '',
    };
  });
}

export function TrayCablePicker({ drawing, selected, onChange, issues }: Props) {
  const [filters, setFilters] = useState(initial);
  const [limit, setLimit] = useState(100);
  function update(patch: Partial<typeof filters>) {
    setFilters({ ...filters, ...patch });
    setLimit(100);
  }
  const rows = useMemo(() => sourceRows(drawing), [drawing]);
  const choices = useMemo(
    () => ({
      category: distinct(rows.map((row) => row.category)),
      purpose: distinct(rows.map((row) => row.purpose)),
      bundle: distinct(rows.map((row) => row.bundle)),
    }),
    [rows],
  );
  const picked = new Set(selected);
  const search = normalize(filters.search);
  const endpoint = normalize(filters.endpoint);
  const matches = rows.filter(
    (row) =>
      (!filters.eligible || !issues.get(row.id)?.length) &&
      (!filters.category || row.category === filters.category) &&
      (!filters.purpose || row.purpose === filters.purpose) &&
      (!filters.bundle || row.bundle === filters.bundle) &&
      (!search || normalize(row.label).includes(search) || normalize(row.type).includes(search)) &&
      (!endpoint ||
        (filters.direction !== 'To' && normalize(row.from).includes(endpoint)) ||
        (filters.direction !== 'From' && normalize(row.to).includes(endpoint))),
  );
  const filtered = new Set(matches.map((row) => row.id));
  const eligible = matches.filter((row) => !issues.get(row.id)?.length);
  const hidden = selected.filter((id) => !filtered.has(id));
  function choose(ids: string[], checked: boolean) {
    const next = new Set(selected);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    onChange([...next]);
  }
  return (
    <section className="tcp-picker" aria-label="Source cables">
      <div className="tcp-filters">
        <Field label="Cable">
          <Input
            placeholder="Tag, ID or type"
            value={filters.search}
            onChange={(_, d) => update({ search: d.value })}
          />
        </Field>
        <Field label="Location end">
          <Select value={filters.direction} onChange={(_, d) => update({ direction: d.value })}>
            <option value="Either">From or To</option>
            <option>From</option>
            <option>To</option>
          </Select>
        </Field>
        <Field label="Location">
          <Input
            placeholder="e.g. LS"
            value={filters.endpoint}
            onChange={(_, d) => update({ endpoint: d.value })}
          />
        </Field>
        {(['category', 'purpose', 'bundle'] as const).map((key) => (
          <Field
            key={key}
            label={
              { category: 'Category', purpose: 'Cable purpose', bundle: 'Drawing bundle' }[key]
            }
          >
            <Select value={filters[key]} onChange={(_, d) => update({ [key]: d.value })}>
              <option value="">All</option>
              {choices[key].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </Select>
          </Field>
        ))}
      </div>
      <div className="tcp-actions">
        <label>
          <input
            type="checkbox"
            checked={filters.eligible}
            onChange={(e) => update({ eligible: e.target.checked })}
          />{' '}
          Eligible only
        </label>
        <Button size="small" onClick={() => update(initial)}>
          Reset filters
        </Button>
        <Button
          size="small"
          disabled={!eligible.some((row) => !picked.has(row.id))}
          onClick={() =>
            choose(
              eligible.map((row) => row.id),
              true,
            )
          }
        >
          Select eligible ({eligible.length})
        </Button>
        <Button
          size="small"
          disabled={selected.length === hidden.length}
          onClick={() => choose([...filtered], false)}
        >
          Clear filtered
        </Button>
        <Button size="small" disabled={!selected.length} onClick={() => onChange([])}>
          Clear all
        </Button>
        <span role="status">
          {matches.length} of {rows.length} matching · {selected.length} selected
          {hidden.length > 0 ? ' · ' + hidden.length + ' selected outside filters' : ''}
        </span>
      </div>
      {matches.length === 0 ? (
        <p>{rows.length ? 'No cables match these filters.' : 'No cables on this tray.'}</p>
      ) : (
        <div className="tcp-scroll">
          <table aria-label="Cables for simulation">
            <thead>
              <tr>
                <th>Cable</th>
                <th>From</th>
                <th>To</th>
                <th>Drawing bundle</th>
                <th>Purpose</th>
                <th>Eligibility</th>
              </tr>
            </thead>
            <tbody>
              {matches.slice(0, limit).map((row) => {
                const reasons = issues.get(row.id) ?? [];
                const checked = picked.has(row.id);
                return (
                  <tr key={row.id} data-picked={checked}>
                    <td>
                      <label>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && reasons.length > 0}
                          onChange={(e) => choose([row.id], e.target.checked)}
                        />{' '}
                        {row.label}
                      </label>
                      <div>{row.type}</div>
                    </td>
                    <td>{row.from || '—'}</td>
                    <td>{row.to || '—'}</td>
                    <td>{row.bundle || '—'}</td>
                    <td>{row.purpose || '—'}</td>
                    <td>{reasons.length ? <strong>{reasons.join(' ')}</strong> : 'Eligible'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {matches.length > limit && (
            <Button size="small" onClick={() => setLimit(limit + 100)}>
              Show more ({matches.length - limit} remaining)
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
