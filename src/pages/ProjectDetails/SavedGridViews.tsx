import { useState } from 'react';
import {
  Button,
  Dialog,
  DialogSurface,
  DialogTitle,
  DialogBody,
  DialogContent,
  DialogActions,
  Input,
  Field,
  Checkbox,
} from '@fluentui/react-components';
import { z } from 'zod';
import { CABLE_LIST_COLUMNS, type CableListColumnId } from '@/api/cableListPreferences';
import { layoutSchema } from './EngineeringGrid';
import { cableFilters, trayFilters, stateSchema, type GridView } from './engineeringView';

const filters = stateSchema.pick({
  query: true,
  criteria: true,
  quick: true,
  endpointSide: true,
  endpointStatus: true,
});
const full = stateSchema.pick({ size: true, sort: true }).extend({
  layout: layoutSchema,
  columns: z.array(z.string()).optional(),
});
const entry = z.object({
  name: z.string().trim().min(1).max(64),
  filters,
  full: full.optional(),
});
type Entry = z.infer<typeof entry>;
type Layout = z.infer<typeof layoutSchema>;
type Props = {
  grid: GridView;
  layout: { settings: Layout; restore: (value: Layout) => void };
  cable?: { columns: CableListColumnId[]; apply: (columns: CableListColumnId[]) => void };
};

function readViews(key: string) {
  const raw = JSON.parse(localStorage.getItem(key) ?? '[]');
  return z.array(entry).parse(raw);
}

export function SavedGridViews({ grid, layout, cable }: Props) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [filterOnly, setFilterOnly] = useState(false);
  const [views, setViews] = useState<Entry[]>([]);
  const [removing, setRemoving] = useState('');
  const [error, setError] = useState('');
  const key = grid.scope + '.named.v1';
  const title = name.trim();
  const matches = (item: Entry) => item.name.toLowerCase() === title.toLowerCase();
  if (!grid.scope || !grid.restoreView) return null;
  function show() {
    setName('');
    setRemoving('');
    setFilterOnly(false);
    setError('');
    setViews([]);
    try {
      setViews(readViews(key));
    } catch {
      setError('My views could not be read. Check browser storage.');
    }
    setOpen(true);
  }
  function update(next: Entry[]) {
    try {
      if (JSON.stringify(readViews(key)) !== JSON.stringify(views)) {
        setError('Views changed in another window. Close and reopen My views.');
        return;
      }
      localStorage.setItem(key, JSON.stringify(next));
      setViews(next);
      setName('');
      setRemoving('');
      setError('');
    } catch {
      setError('Could not save your changes. Check browser storage.');
    }
  }
  function save() {
    const next = entry.safeParse({
      name: title,
      filters: filters.parse(grid),
      full: filterOnly
        ? undefined
        : {
            size: grid.size,
            sort: grid.sort,
            layout: layout.settings,
            columns: cable?.columns,
          },
    });
    if (!next.success) {
      setError('Check the view name and table settings.');
      return;
    }
    update([...views.filter((v) => !matches(v)), next.data]);
  }
  function apply(item: Entry) {
    const allowed: readonly string[] = cable ? cableFilters : trayFilters;
    const criteria = cable
      ? ['all', 'tag', 'typeName', 'fromLocation', 'toLocation', 'routing', 'delivery']
      : ['all', 'name', 'type', 'purpose', 'width', 'height'];
    if (!allowed.includes(item.filters.quick) || !criteria.includes(item.filters.criteria)) {
      setError('This filter is no longer available.');
      return;
    }
    const saved = item.full;
    if (saved) {
      if (cable) {
        const ids = CABLE_LIST_COLUMNS.map((c) => c.id).filter((id) => saved.columns?.includes(id));
        if (!ids.some((id) => id !== 'actions')) {
          setError('The saved columns are no longer available.');
          return;
        }
        cable.apply(ids);
      }
      layout.restore(saved.layout);
    }
    grid.restoreView?.({
      endpointStatus: '',
      endpointSide: 'Either',
      ...item.filters,
      ...(saved && { size: saved.size, sort: saved.sort }),
    });
    setOpen(false);
  }
  return (
    <>
      <Button onClick={show}>My views</Button>
      <Dialog open={open} onOpenChange={(_, data) => setOpen(data.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>My views</DialogTitle>
            <DialogContent>
              <p>
                Only for your account, this project and this table in this browser. Views include
                filters, sorting, page size and layout. Applying a view clears the selection.
              </p>
              <Field label="View name">
                <Input value={name} maxLength={64} onChange={(_, data) => setName(data.value)} />
              </Field>
              <div className="eg-buttons" style={{ marginBlock: 12 }}>
                <Checkbox
                  checked={filterOnly}
                  onChange={(_, data) => setFilterOnly(!!data.checked)}
                  label="Save filters only"
                />
                <Button appearance="primary" disabled={!title} onClick={save}>
                  {views.some(matches)
                    ? 'Replace saved view'
                    : filterOnly
                      ? 'Save filter'
                      : 'Save view'}
                </Button>
              </div>
              {error && <p role="alert">{error}</p>}
              {views.length === 0 && !error && <p>No saved views yet.</p>}
              {views.map((item) => (
                <div
                  key={item.name}
                  className="eg-buttons"
                  style={{ paddingBlock: 8, borderTop: '1px solid var(--colorNeutralStroke2)' }}
                >
                  <div style={{ flex: '1 1 12rem', overflowWrap: 'anywhere' }}>
                    <strong>{item.name}</strong>
                    <div>
                      {item.full ? 'View' : 'Filter'} · {item.filters.quick}
                      {item.filters.query && ' · ' + item.filters.query}
                    </div>
                  </div>
                  {removing === item.name ? (
                    <>
                      <Button onClick={() => setRemoving('')}>Cancel</Button>
                      <Button onClick={() => update(views.filter((v) => v.name !== item.name))}>
                        Confirm removal
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button aria-label={'Apply ' + item.name} onClick={() => apply(item)}>
                        Apply
                      </Button>
                      <Button
                        aria-label={'Remove ' + item.name}
                        onClick={() => setRemoving(item.name)}
                      >
                        Remove
                      </Button>
                    </>
                  )}
                </div>
              ))}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setOpen(false)}>Close</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}
