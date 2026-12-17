import { Fragment, useLayoutEffect, useState, type ReactNode } from 'react';
import { EngineeringGrid, useGridLayout } from './EngineeringGrid';
import { readStored, saveStored, stateSchema, orderBy, type GridView } from './engineeringView';
import { TablePagination } from './TablePagination';

type Column<T> = {
  id: keyof T & string;
  label: string;
  format?: (record: T) => ReactNode;
};

type Props<T extends { id: string }> = {
  accountId?: string;
  projectId?: string;
  section: string;
  label: string;
  rows: T[];
  columns: Column<T>[];
  actions?: (record: T) => ReactNode;
  panel?: (record: T) => ReactNode;
  query?: string;
  canCopy?: boolean;
  size?: number;
};

export function DeliveryGrid<T extends { id: string }>(props: Props<T>) {
  const { accountId, projectId, section, label, query } = props;
  const scope =
    accountId && projectId
      ? '2jcp.delivery.' + JSON.stringify([accountId, projectId, section])
      : '';
  return <RecordTable {...props} scope={scope} key={JSON.stringify([scope, label, query])} />;
}

function RecordTable<T extends { id: string }>({
  label,
  rows,
  columns,
  actions,
  panel,
  size = 25,
  canCopy = false,
  scope,
  query = '',
}: Props<T> & { scope: string }) {
  const storageKey = scope ? scope + '.state' : '';
  const [state, setState] = useState<Pick<GridView, 'page' | 'selection' | 'sort'>>(() => {
    const saved = readStored(
      storageKey,
      stateSchema.pick({ page: true, sort: true, query: true }),
      { page: 1, query: '', sort: [] },
    );
    return { page: saved.query === query ? saved.page : 1, selection: null, sort: saved.sort };
  });
  const layout = useGridLayout(
    scope,
    actions ? [...columns, { id: 'actions', label: 'Actions' }] : columns,
  );
  const ordered = orderBy(rows, state.sort);
  const totalPages = Math.max(1, Math.ceil(rows.length / size));
  const page = Math.min(state.page, totalPages);
  useLayoutEffect(
    () => saveStored(storageKey, { page, sort: state.sort, query }),
    [storageKey, page, state.sort, query],
  );
  const change: GridView['change'] = (patch) => setState((old) => ({ ...old, ...patch }));
  const content = (row: T, col: Column<T>) =>
    col.format ? col.format(row) : String(row[col.id] ?? '—');
  const go = (page: number) => change({ page, selection: null });
  return (
    <>
      <div className="eg-tools">
        {layout.tools}
        <span role="status">{rows.length} {rows.length === 1 ? 'result' : 'results'}</span>
      </div>
      <EngineeringGrid
        label={label}
        layout={layout}
        rows={ordered.slice((page - 1) * size, page * size)}
        allRows={ordered}
        view={{
          ...state,
          page,
          size,
          scope,
          query,
          criteria: 'all',
          quick: 'All',
          count: rows.length,
          selectedPage: page,
          change,
        }}
        readValue={(row, id) => row[id as keyof T]}
        canCopy={canCopy}
        cells={(row) => ({
          ...Object.fromEntries(
            columns.map((col) => [
              col.id,
              <td
                key={col.id}
                style={typeof row[col.id] === 'number' ? { textAlign: 'right' } : undefined}
              >
                {content(row, col)}
              </td>,
            ]),
          ),
          actions: actions && <td>{actions(row)}</td>,
        })}
        panel={(row) => (
          <>
            <h3>{content(row, columns[0])}</h3>
            <dl>
              {columns.slice(1).map((col) => (
                <Fragment key={col.id}>
                  <dt>{col.label}</dt>
                  <dd>{content(row, col)}</dd>
                </Fragment>
              ))}
            </dl>
            {panel?.(row)}
          </>
        )}
      />
      {totalPages > 1 && (
        <TablePagination
          styles={{ pagination: 'eg-tools', paginationDropdown: '' }}
          page={page}
          totalPages={totalPages}
          onPrevious={() => go(page - 1)}
          onNext={() => go(page + 1)}
          onPageSelect={go}
          dropdownAriaLabel={'Select ' + label + ' page'}
        />
      )}
    </>
  );
}
