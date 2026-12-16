import {
  cloneElement,
  isValidElement,
  useState,
  type ReactNode,
  type TdHTMLAttributes,
} from 'react';
import { Button, Menu, MenuItem, MenuList, MenuPopover } from '@fluentui/react-components';

type Row = { id: string };
type Point = { row: string; column: string };
type Selection = Map<string, Set<string> | 'row'>;
type Popup = { point: Point; target: HTMLElement; x?: number; y?: number };
export type SelectionProps<T> = {
  allRows?: T[];
  canCopy?: boolean;
  readValue?: (row: T, id: string) => unknown;
};

function excelValue(value: unknown, column: string) {
  if (value == null) return '';
  if (typeof value === 'number') return String(value) + (column === 'percent' ? '%' : '');
  const raw = String(value).replace(/[\r\n\t]+/g, ' ');
  const text = ['pullDate', 'connectedFrom', 'connectedTo', 'tested'].includes(column)
    ? raw.slice(0, 10)
    : raw;
  // Excel must not interpret user-supplied text as formulas or quoted TSV fields.
  return /^\s*[=+@"-]/.test(text) ? "'" + text : text;
}

function between(items: string[], start: string, end: string) {
  const a = items.indexOf(start),
    b = items.indexOf(end);
  return a < 0 || b < 0 ? [end] : items.slice(Math.min(a, b), Math.max(a, b) + 1);
}

const interactive =
  'button,input,textarea,select,a,[role=combobox],[role=button],label,[contenteditable=true]';

export function useGridSelection<T extends Row>({
  rows,
  allRows = rows,
  columns,
  canCopy,
  readValue,
  scope,
  inspect,
  count,
}: SelectionProps<T> & {
  rows: T[];
  columns: string[];
  scope: string;
  inspect: (row: T) => void;
  count: number;
}) {
  const data = columns.filter((id) => id !== 'actions');
  const [picked, setPicked] = useState<Selection>(new Map());
  const [anchor, setAnchor] = useState<Point>();
  const [menu, setMenu] = useState<Popup>();
  const [feedback, setFeedback] = useState('');
  const [mode, setMode] = useState(false);
  const [previous, setPrevious] = useState(scope);
  if (previous !== scope) {
    setPrevious(scope);
    setMenu(undefined);
    setMode(false);
    clear();
  }
  function change(next: Selection, start?: Point) {
    setPicked(next);
    setFeedback('');
    setAnchor(start);
  }
  function clear() {
    change(new Map());
  }
  const selected = picked.size ? allRows.filter((row) => picked.has(row.id)) : [];
  const isRow = (id: string) => picked.get(id) === 'row';
  const pageSelected = rows.every((row) => isRow(row.id));
  const cellCount = selected.reduce((n, row) => {
    const value = picked.get(row.id);
    return n + (value === 'row' ? 0 : (value?.size ?? 0));
  }, 0);
  function selectRows(list: T[]) {
    change(new Map(list.map((row) => [row.id, 'row'])));
  }
  function toggleRow(id: string) {
    const next: Selection = cellCount ? new Map() : new Map(picked);
    if (isRow(id)) next.delete(id);
    else next.set(id, 'row');
    change(next);
  }
  function selectCell(point: Point, extend = false, additive = false, origin = point) {
    const start = extend ? (anchor ?? origin) : point;
    const next: Selection = additive && cellCount ? new Map(picked) : new Map();
    const range = between(data, start.column, point.column);
    for (const id of between(
      allRows.map((r) => r.id),
      start.row,
      point.row,
    )) {
      const current = next.get(id);
      const values = new Set(current === 'row' ? [] : current);
      for (const field of range) {
        if (!extend && values.has(field)) values.delete(field);
        else values.add(field);
      }
      if (values.size) next.set(id, values);
      else next.delete(id);
    }
    change(next, start);
  }
  function includes(id: string, column: string) {
    const value = picked.get(id);
    return value === 'row' || !!value?.has(column);
  }
  async function copy(list: T[], fields: string[], selectionOnly = false) {
    if (!canCopy || !readValue || !fields.length || !list.length) return;
    try {
      const text = list
        .map((row) =>
          fields
            .map((field) =>
              selectionOnly && !includes(row.id, field)
                ? ''
                : excelValue(readValue(row, field), field),
            )
            .join('\t'),
        )
        .join('\r\n');
      await navigator.clipboard.writeText(text);
      setFeedback('Copied to clipboard.');
    } catch {
      setFeedback('Copy failed. Allow clipboard access and try again.');
    }
  }
  function copySelection() {
    return copy(
      selected,
      data.filter((field) => selected.some((row) => includes(row.id, field))),
      true,
    );
  }
  const available = canCopy && readValue && data.length > 0;
  const target = rows.find((row) => row.id === menu?.point.row);
  const toolbar = (
    <div className="eg-tools eg-selection">
      <Button size="small" onClick={() => selectRows(rows)}>
        Select page ({rows.length})
      </Button>
      {count === allRows.length && (
        <Button size="small" onClick={() => selectRows(allRows)}>
          Select all results ({count})
        </Button>
      )}
      <Button
        size="small"
        aria-pressed={mode}
        appearance={mode ? 'primary' : 'secondary'}
        onClick={() => setMode(!mode)}
      >
        Select cells
      </Button>
      {selected.length > 0 && (
        <>
          {available && (
            <Button size="small" onClick={copySelection}>
              Copy for Excel
            </Button>
          )}
          <Button size="small" onClick={clear}>
            Clear selection
          </Button>
        </>
      )}
      <span role="status">
        {cellCount
          ? cellCount + ' cells selected'
          : selected.length
            ? selected.length +
              ' rows selected' +
              (selected.length === count
                ? ' · All results'
                : pageSelected && selected.length === rows.length
                  ? ' · Current page'
                  : '')
            : 'Ctrl+click to select cells · Shift for range · Shift+F10 for menu'}{' '}
        {feedback}
      </span>
      {menu && target && (
        <Menu
          open
          positioning={{
            target:
              menu.x == null
                ? menu.target
                : { getBoundingClientRect: () => new DOMRect(menu.x, menu.y, 0, 0) },
          }}
          onOpenChange={(_, state) => {
            if (!state.open) {
              setMenu(undefined);
              if (state.keyboard) menu.target.focus();
            }
          }}
        >
          <MenuPopover>
            <MenuList aria-label="Grid actions">
              <MenuItem onClick={() => inspect(target)}>Toggle details</MenuItem>
              <MenuItem onClick={() => toggleRow(target.id)}>
                {isRow(target.id) ? 'Deselect row' : 'Select row'}
              </MenuItem>
              {data.includes(menu.point.column) && (
                <>
                  <MenuItem onClick={() => selectCell(menu.point, false, true)}>
                    Toggle cell selection
                  </MenuItem>
                  {available && (
                    <MenuItem onClick={() => copy([target], [menu.point.column])}>
                      Copy cell
                    </MenuItem>
                  )}
                </>
              )}
              {available && <MenuItem onClick={() => copy([target], data)}>Copy row</MenuItem>}
              {available && !!selected.length && (
                <MenuItem onClick={copySelection}>Copy selection</MenuItem>
              )}
            </MenuList>
          </MenuPopover>
        </Menu>
      )}
    </div>
  );

  function cell(row: T, column: string, content: ReactNode, index: number, rowNumber: number) {
    if (!isValidElement<TdHTMLAttributes<HTMLTableCellElement>>(content)) return content;
    const point = { row: row.id, column };
    return cloneElement(
      content,
      {
        key: column,
        tabIndex: -1,
        'aria-label':
          content.props['aria-label'] ??
          (index === 0 && ['number', 'string'].includes(typeof content.props.children)
            ? String(content.props.children)
            : undefined),
        'aria-selected': includes(row.id, column),
        onContextMenu: (e) => {
          if ((e.target as Element).closest(interactive)) return;
          e.preventDefault();
          setMenu({ point, target: e.currentTarget, x: e.clientX, y: e.clientY });
        },
        onClick: (e) => {
          if ((e.target as Element).closest(interactive) || !data.includes(column)) return;
          if (mode || e.ctrlKey || e.metaKey || e.shiftKey) {
            e.stopPropagation();
            selectCell(point, e.shiftKey, (mode && !e.shiftKey) || e.ctrlKey || e.metaKey);
            e.currentTarget.focus();
          }
        },
        onMouseDown: (e) => {
          if (e.shiftKey && !(e.target as Element).closest(interactive)) e.preventDefault();
        },
      },
      index === 0 ? (
        <>
          <input
            className="eg-mark"
            type="checkbox"
            checked={isRow(row.id)}
            aria-label={'Select row ' + rowNumber}
            onChange={() => toggleRow(row.id)}
          />
          {content.props.children}
        </>
      ) : (
        content.props.children
      ),
    );
  }
  function keyDown(e: React.KeyboardEvent<HTMLTableRowElement>, row: T) {
    const element = e.target as HTMLElement;
    if (element !== e.currentTarget && element.tagName !== 'TD') return;
    const index = element.tagName === 'TD' ? (element as HTMLTableCellElement).cellIndex : 0;
    const point = { row: row.id, column: columns[index] };
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      setMenu({ target: element, point });
    } else if (e.key === 'Enter') inspect(row);
    else if (e.key === ' ') {
      e.preventDefault();
      if (element.tagName === 'TD' && data.includes(point.column))
        selectCell(point, e.shiftKey, true);
      else toggleRow(row.id);
    } else if (
      (e.ctrlKey || e.metaKey) &&
      (e.code === 'KeyC' || e.key.toLowerCase() === 'c') &&
      available &&
      selected.length &&
      !window.getSelection()?.toString()
    ) {
      e.preventDefault();
      void copySelection();
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      const col = index + (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0);
      const delta = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      const next = e.currentTarget.sectionRowIndex + delta;
      if (rows[next] && columns[col]) {
        const parent = e.currentTarget.parentElement as HTMLTableSectionElement;
        parent.rows[next].cells[col].focus();
        if (e.shiftKey && data.includes(columns[col]))
          selectCell({ row: rows[next].id, column: columns[col] }, true, false, point);
      }
    }
  }
  return { toolbar, cell, keyDown };
}
