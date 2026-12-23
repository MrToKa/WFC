import { useGridSelection, type SelectionProps } from './gridSelection';
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Button,
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  tokens,
} from '@fluentui/react-components';
import { z } from 'zod';
import { readStored, saveStored, type GridView } from './engineeringView';
import './EngineeringGrid.css';

type Column = { id: string; label: string };
export const layoutSchema = z.object({
  order: z.array(z.string()),
  hidden: z.array(z.string()),
  widths: z.record(z.string(), z.number().min(80).max(900)),
  density: z.enum(['Compact', 'Standard', 'Comfortable']),
});
type Preferences = z.infer<typeof layoutSchema>;
const defaults: Preferences = { order: [], hidden: [], widths: {}, density: 'Standard' };
const defaultWidth = (id: string) =>
  (
    ({
      actions: 325,
      remarks: 300,
      routing: 300,
      autoCalculatedLength: 250,
      purpose: 205,
      cableId: 90,
      revision: 90,
      status: 200,
    }) as Record<string, number>
  )[id] ?? 158;

export function useGridLayout<T extends Column>(
  key: string,
  columns: readonly T[],
  allowHide = false,
) {
  const [settings, set] = useState(() =>
    readStored<Preferences>(key, layoutSchema, defaults, true),
  );
  const [open, setOpen] = useState(false);
  const save = (patch: Partial<Preferences>) => {
    const next = { ...settings, ...patch };
    set(next);
    saveStored(key, next, true);
  };
  const identifier =
    columns.find((c) => c.id === 'name' || c.id === 'cableId') ??
    columns.find((c) => c.id === 'tag');
  const ids = new Set([
    ...(identifier ? [identifier.id] : []),
    ...settings.order,
    ...columns.map((c) => c.id),
  ]);
  const ordered = Array.from(ids)
    .map((id) => columns.find((c) => c.id === id))
    .filter((c): c is T => !!c);
  const visible = ordered.filter(
    (c) => !allowHide || c.id === 'name' || !settings.hidden.includes(c.id),
  );
  const width = (id: string) =>
    Math.min(identifier?.id === id ? 260 : 900, settings.widths[id] ?? defaultWidth(id));
  function move(index: number, offset: number) {
    const order = ordered.map((c) => c.id);
    order.splice(index + offset, 0, ...order.splice(index, 1));
    save({ order });
  }
  const tools = (
    <>
      <Button onClick={() => setOpen(true)}>Table layout</Button>
      <Dialog open={open} onOpenChange={(_, data) => setOpen(data.open)}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Table layout</DialogTitle>
            <DialogContent>
              <label>
                Row density{' '}
                <select
                  value={settings.density}
                  onChange={(e) => save({ density: e.target.value as Preferences['density'] })}
                >
                  {['Compact', 'Standard', 'Comfortable'].map((d) => (
                    <option key={d}>{d}</option>
                  ))}
                </select>
              </label>
              <p>
                Choose widths in pixels and move columns. Hold Shift while sorting to add another
                column.
              </p>
              {ordered.map(({ id, label }, i) => (
                <div className="eg-config" key={id}>
                  <label>
                    {allowHide && (
                      <input
                        type="checkbox"
                        checked={visible.some((c) => c.id === id)}
                        disabled={id === 'name'}
                        onChange={(e) =>
                          save({
                            hidden: e.target.checked
                              ? settings.hidden.filter((h) => h !== id)
                              : [...settings.hidden, id],
                          })
                        }
                      />
                    )}
                    {label}
                  </label>
                  <input
                    aria-label={label + ' width'}
                    type="range"
                    min="80"
                    max={identifier?.id === id ? 260 : 900}
                    step="1"
                    value={width(id)}
                    onChange={(e) =>
                      save({ widths: { ...settings.widths, [id]: Number(e.target.value) } })
                    }
                  />
                  <output>{width(id)}</output>
                  <Button
                    size="small"
                    aria-label={'Move ' + label + ' left'}
                    disabled={!i || (!!identifier && i === 1)}
                    onClick={() => move(i, -1)}
                  >
                    ←
                  </Button>
                  <Button
                    size="small"
                    aria-label={'Move ' + label + ' right'}
                    disabled={i === ordered.length - 1 || (!!identifier && i === 0)}
                    onClick={() => move(i, 1)}
                  >
                    →
                  </Button>
                </div>
              ))}
            </DialogContent>
            <DialogActions>
              <Button onClick={() => save(defaults)}>Reset layout</Button>
              <Button appearance="primary" onClick={() => setOpen(false)}>
                Done
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
  return { visible, width, density: settings.density, tools, settings, restore: set };
}

export function GridTools({
  view,
  filters,
  tools,
  reset,
}: {
  view?: GridView;
  filters: readonly string[];
  tools: ReactNode;
  reset: () => void;
}) {
  return (
    <div className="eg-tools">
      {view && (
        <>
          {filters.map((f) => (
            <Button
              size="small"
              key={f}
              aria-pressed={view.quick === f}
              appearance={view.quick === f ? 'primary' : 'subtle'}
              onClick={() => view.change({ quick: f, page: 1, selection: null })}
            >
              {f}
            </Button>
          ))}
          <span role="status">{view.count} results</span>
          {(view.query || view.endpointStatus || view.quick !== filters[0] || view.sort.length > 0) && (
            <Button size="small" onClick={reset}>
              Clear filters and sort
            </Button>
          )}
          {view.selection && view.selectedPage !== view.page && (
            <span role="status">
              {view.selectedPage ? (
                <Button size="small" onClick={() => view.change({ page: view.selectedPage })}>
                  Return to selection
                </Button>
              ) : (
                <>
                  The selected record was removed or no longer matches these filters.{' '}
                  <Button size="small" onClick={reset}>
                    Show all
                  </Button>
                </>
              )}
            </span>
          )}
        </>
      )}
      {tools}
    </div>
  );
}

type Identified = { id: string };
export function EngineeringGrid<T extends Identified>({
  layout,
  view,
  rows,
  cells,
  panel,
  label,
  ...selectionProps
}: SelectionProps<T> & {
  layout: ReturnType<typeof useGridLayout>;
  view?: GridView;
  rows: T[];
  cells: (row: T) => Record<string, ReactNode>;
  panel: (row: T) => ReactNode;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const selection = view?.selection;
  const selected = rows.find((row) => row.id === selection);
  const key = view?.scope ? view.scope + '.scroll' : '';
  const signature = JSON.stringify([
    view?.page,
    view?.size,
    view?.query,
    view?.criteria,
    view?.sort,
    view?.quick,
  ]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const saved = readStored(
      key,
      z.object({ signature: z.string(), x: z.number(), y: z.number() }),
      { signature: '', x: 0, y: 0 },
    );
    node.scrollTop = saved.signature === signature ? saved.y : 0;
    node.scrollLeft = saved.signature === signature ? saved.x : 0;
    const record = () => saveStored(key, { signature, x: node.scrollLeft, y: node.scrollTop });
    node.addEventListener('scroll', record);
    return () => node.removeEventListener('scroll', record);
  }, [key, signature]);
  const sort = view?.sort ?? [];
  function changeSort(id: string, add: boolean) {
    const existing = sort.find((c) => c.id === id);
    const next = add ? [...sort] : [];
    if (!existing) next.push({ id, desc: false });
    else if (existing.desc) {
      if (add) next.splice(sort.indexOf(existing), 1);
    } else next[add ? sort.indexOf(existing) : 0] = { id, desc: true };
    view?.change({ sort: next, page: 1, selection: null });
  }
  const toggle = (row: T) => view?.change({ selection: selection === row.id ? null : row.id });
  const columns = layout.visible.map((c) => c.id);
  const multi = useGridSelection({
    ...selectionProps,
    rows,
    columns,
    inspect: toggle,
    count: view?.count ?? rows.length,
    scope: JSON.stringify([
      view?.scope,
      view?.query,
      view?.criteria,
      view?.quick,
      view?.sort,
      view?.selectionEpoch,
      columns,
      selectionProps.canCopy,
    ]),
  });
  const close = () => {
    view?.change({ selection: null });
    ref.current?.querySelector<HTMLElement>('tr[aria-selected=true]')?.focus();
  };
  return (
    <>
      {view && multi.toolbar}
      <div
        className="eg-frame"
        onKeyDown={(e) => {
          if (
            e.key === 'Escape' &&
            selected &&
            !e.defaultPrevented &&
            e.currentTarget.contains(e.target as Node)
          ) {
            e.stopPropagation();
            close();
          }
        }}
      >
        <div
          ref={ref}
          className="eg-scroll"
          style={{
            scrollPaddingLeft: layout.visible.length ? layout.width(layout.visible[0].id) : 0,
          }}
        >
          <table
            aria-label={label}
            className={'eg-table eg-' + layout.density}
            style={{ width: layout.visible.reduce((sum, c) => sum + layout.width(c.id), 0) }}
          >
            <colgroup>
              {layout.visible.map((c) => (
                <col key={c.id} style={{ width: layout.width(c.id) }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {layout.visible.map(({ id, label }) => {
                  const index = sort.findIndex((c) => c.id === id);
                  return (
                    <th
                      key={id}
                      scope="col"
                      aria-sort={
                        index < 0 ? undefined : sort[index].desc ? 'descending' : 'ascending'
                      }
                    >
                      {id === 'actions' || !view ? (
                        label
                      ) : (
                        <button
                          type="button"
                          title="Sort. Shift-click to add a column."
                          onClick={(e) => changeSort(id, e.shiftKey)}
                        >
                          {label}
                          {index >= 0 && (
                            <span>
                              {sort[index].desc ? ' ↓' : ' ↑'}
                              {index + 1}
                            </span>
                          )}
                        </button>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => {
                const content = cells(row);
                return (
                  <tr
                    key={row.id}
                    tabIndex={view ? 0 : undefined}
                    aria-selected={selection === row.id}
                    onKeyDown={(e) => {
                      if (view) multi.keyDown(e, row);
                    }}
                    onClick={(e) => {
                      if (
                        !(e.target as Element).closest(
                          'button,input,textarea,select,a,[role=combobox],[role=button],label',
                        ) &&
                        !window.getSelection()?.toString()
                      )
                        toggle(row);
                    }}
                  >
                    {layout.visible.map(({ id }, i) =>
                      view ? (
                        multi.cell(
                          row,
                          id,
                          content[id],
                          i,
                          (view.page - 1) * view.size + rowIndex + 1,
                        )
                      ) : (
                        <Fragment key={id}>{content[id]}</Fragment>
                      ),
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {selected && (
          <aside
            key={selected.id}
            aria-label={label + ' preview'}
            className="eg-panel"
            style={{ borderColor: tokens.colorNeutralStroke1 }}
          >
            <Button size="small" style={{ float: 'right' }} onClick={close}>
              Close
            </Button>
            {panel(selected)}
          </aside>
        )}
      </div>
    </>
  );
}
