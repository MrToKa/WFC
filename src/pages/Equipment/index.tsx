import { useEffect, useRef, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  Caption1,
  Input,
  Select,
  Spinner,
  Tab,
  TabList,
  Title2,
  Title3,
} from '@fluentui/react-components';
import { Add20Regular, Dismiss20Regular, Search20Regular } from '@fluentui/react-icons';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import {
  equipmentCategories,
  getEquipment,
  listEquipment,
  type EquipmentItem,
  type EquipmentCategory,
  type EquipmentList,
  type EquipmentSupplier,
} from '@/api/equipment';
import { useToast } from '@/context/ToastContext';
import { TablePagination } from '@/pages/ProjectDetails/TablePagination';
import {
  categoryLabels,
  errorMessage,
  fieldsFor,
  hasVersions,
  labelFor,
  Properties,
  technicalFields,
  type FieldName,
} from './fields';
import { Editor, type Action } from './Editor';
import { History } from './History';
import { useStyles } from './styles';

export function Equipment() {
  const { projectId = '', equipmentId } = useParams();
  const [params] = useSearchParams();
  const category = equipmentCategories.find((c) => c === params.get('category')) ?? 'panels';
  const archived = params.get(category + '.archived') === '1';
  return (
    <Registry
      key={JSON.stringify([projectId, equipmentId, category, archived])}
      projectId={projectId}
      id={equipmentId}
      category={category}
      archived={archived}
    />
  );
}

type RegistryProps = {
  projectId: string;
  id?: string;
  category: EquipmentCategory;
  archived: boolean;
};
function Registry({ projectId, id, category, archived }: RegistryProps) {
  const styles = useStyles();
  const { showToast } = useToast();
  const [data, setData] = useState<EquipmentList>();
  const [item, setItem] = useState<EquipmentItem>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [action, setAction] = useState<Action>();
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setError('');
    const load = async () => {
      const detail = id ? await getEquipment(projectId, id) : undefined;
      const result = await listEquipment(
        projectId,
        detail ? { search: detail.tag } : { category, archived },
        { signal: controller.signal },
      );
      if (active) {
        setItem(detail);
        setData(result);
      }
    };
    load().catch((reason) => {
      if (active) setError(errorMessage(reason));
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [projectId, id, category, archived, reload]);
  const refresh = () => setReload((n) => n + 1);
  if (error)
    return (
      <div className={styles.row}>
        <span role="alert" className={styles.error}>
          {error}
        </span>
        <Button onClick={refresh}>Retry</Button>
        {id && <Link to={'/projects/' + projectId + '?tab=equipment'}>Back to Equipment</Link>}
      </div>
    );
  if (!data) return <Spinner label="Loading equipment…" />;
  const onSupplierSaved = (supplier: EquipmentSupplier) => {
    setData({
      ...data,
      suppliers: [...data.suppliers.filter((s) => s.id !== supplier.id), supplier].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
      items: data.items.map((row) =>
        row.supplierId === supplier.id ? { ...row, supplierName: supplier.name } : row,
      ),
    });
    showToast({ title: 'Supplier saved', intent: 'success' });
  };
  const onSaved = (saved: EquipmentItem) => {
    setAction(undefined);
    showToast({
      title:
        saved.tag +
        ' · ' +
        categoryLabels[saved.category] +
        ' #' +
        saved.number +
        (saved.archived ? ' archived' : ' saved'),
      intent: 'success',
    });
    refresh();
  };
  const props = {
    ...data,
    projectId,
    category: item?.category ?? category,
    archived,
    open: setAction,
    refresh,
    reload,
  };
  return (
    <>
      {item ? <Details {...props} item={item} /> : <RegisterTable {...props} />}
      {action && data.canEdit && (
        <Editor
          action={action}
          category={props.category}
          suppliers={data.suppliers}
          projectId={projectId}
          onCancel={() => setAction(undefined)}
          onSaved={onSaved}
          onSupplierSaved={onSupplierSaved}
        />
      )}
    </>
  );
}

type PageProps = RegistryProps &
  EquipmentList & { open: (action: Action) => void; refresh: () => void; reload: number };
function ItemActions({ item, open }: { item: EquipmentItem; open: PageProps['open'] }) {
  return item.archived ? (
    <Button appearance="primary" onClick={() => open({ mode: 'restore', item })}>
      Restore
    </Button>
  ) : (
    <>
      <Button onClick={() => open({ mode: 'edit', item })}>Edit</Button>
      <Button onClick={() => open({ mode: 'archive', item })}>Archive</Button>
    </>
  );
}
function Details({
  projectId,
  category,
  item,
  items,
  open,
  canEdit,
  refresh,
  reload,
}: PageProps & { item: EquipmentItem }) {
  const styles = useStyles();
  const { state } = useLocation();
  const backParams = new URLSearchParams(
    typeof state?.equipmentSearch === 'string' ? state.equipmentSearch : '',
  );
  backParams.set('tab', 'equipment');
  if (!backParams.has('category')) {
    backParams.set('category', category);
    if (item.archived) backParams.set(category + '.archived', '1');
  }
  const path = '/projects/' + projectId;
  const siblings = items.filter(
    (peer) =>
      peer.id !== item.id &&
      peer.tag.normalize('NFC').trim().toUpperCase() ===
        item.tag.normalize('NFC').trim().toUpperCase(),
  );
  return (
    <section className={styles.page}>
      <div className={styles.between}>
        <Link className={styles.link} to={path + '?' + backParams}>
          ← Back to Equipment
        </Link>
        <div className={styles.row}>
          {canEdit && <ItemActions item={item} open={open} />}
          <Button onClick={refresh}>Refresh</Button>
        </div>
      </div>
      <header className={styles.stack}>
        <div className={styles.row}>
          <Caption1>
            {categoryLabels[category]} · No. {item.number}
          </Caption1>
          {item.archived && <Badge appearance="outline">Archived</Badge>}
          {hasVersions(category) && <Badge appearance="tint">Version {item.version}</Badge>}
        </div>
        <Title2 as="h1" className={styles.value}>
          {item.tag} · {item.orderNo}
          {item.element ? ' · ' + item.element : ''}
        </Title2>
        {item.description && <div>{item.description}</div>}
        {siblings.length > 0 && (
          <div className={styles.row}>
            Other elements
            {siblings.map((peer) => (
              <Link
                className={styles.link}
                key={peer.id}
                state={state}
                to={path + '/equipment/' + peer.id}
              >
                {categoryLabels[peer.category]} #{peer.number} · {peer.orderNo} {peer.element}
              </Link>
            ))}
          </div>
        )}
      </header>
      <Card>
        <Title3 as="h2">General</Title3>
        <Properties item={item} />
      </Card>
      <Card>
        <History key={reload} projectId={projectId} id={item.id} category={category} />
      </Card>
    </section>
  );
}

function RegisterTable({
  projectId,
  category,
  archived,
  items,
  canEdit,
  suppliers,
  open,
  refresh,
  reload,
}: PageProps) {
  const styles = useStyles();
  const [params, setParams] = useSearchParams();
  const [history, setHistory] = useState(false);
  const prefix = category + '.';
  const read = (key: string) => params.get(prefix + key) ?? '';
  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    next.set('tab', 'equipment');
    next.set('category', category);
    Object.entries(changes).forEach(([key, value]) =>
      value ? next.set(prefix + key, value) : next.delete(prefix + key),
    );
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const filter = (updates: Record<string, string>) => update({ page: '', preview: '', ...updates });
  const choose = (value: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', 'equipment');
    next.set('category', value);
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const search = read('q').trim().normalize('NFC').toLowerCase();
  const supplier = read('supplier');
  const columns: FieldName[] = [
    'number',
    'tag',
    'orderNo',
    'element',
    'description',
    'supplierName',
    'location',
    ...technicalFields[category],
  ];
  const sort = columns.find((key) => key === read('sort')) ?? 'number';
  const desc = read('desc') === '1';
  const fields: FieldName[] = ['number', 'supplierName', ...fieldsFor(category)];
  const filtered = items.filter(
    (item) =>
      (!supplier || item.supplierId === supplier) &&
      (!search ||
        fields.some((field) =>
          String(item[field] ?? '')
            .normalize('NFC')
            .toLowerCase()
            .includes(search),
        )),
  );
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  filtered.sort(
    (a, b) => (desc ? -1 : 1) * collator.compare(String(a[sort] ?? ''), String(b[sort] ?? '')),
  );
  const size = [10, 25, 50, 100].find((n) => n === Number(read('size'))) ?? 25;
  const pages = Math.max(1, Math.ceil(filtered.length / size));
  const page = Math.min(pages, Math.max(1, parseInt(read('page'), 10) || 1));
  const showPage = (n: number) => update({ page: String(n), preview: '' });
  const rows = filtered.slice((page - 1) * size, page * size);
  const preview = rows.find((item) => item.id === read('preview'));
  const selected = useRef<HTMLTableRowElement>(null);
  const showPreview = (item: EquipmentItem) => update({ preview: item.id });
  const close = () => {
    selected.current?.focus();
    update({ preview: '' });
  };
  useEffect(() => {
    if (!preview) return;
    selected.current?.scrollIntoView?.({ block: 'nearest' });
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[role="dialog"]')) close();
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [params, preview]);
  const details = (row: EquipmentItem, label: string) => (
    <Link
      onClick={(event) => event.stopPropagation()}
      className={styles.link}
      to={'/projects/' + projectId + '/equipment/' + row.id}
      state={{ equipmentSearch: params.toString() }}
    >
      {label}
    </Link>
  );
  return (
    <section className={styles.page} aria-label="Equipment">
      <div className={styles.between}>
        <div className={styles.scroll}>
          <TabList
            aria-label="Equipment categories"
            selectedValue={category}
            onTabSelect={(_, d) => choose(String(d.value))}
          >
            {equipmentCategories.map((key) => (
              <Tab key={key} value={key}>
                {categoryLabels[key]}
              </Tab>
            ))}
          </TabList>
        </div>
        <div className={styles.row}>
          <Button onClick={refresh}>Refresh</Button>
          <Button aria-expanded={history} onClick={() => setHistory(!history)}>
            Change log
          </Button>
          {canEdit && (
            <>
              <Button onClick={() => open({ mode: 'suppliers' })}>Suppliers</Button>
              {!archived && (
                <Button
                  appearance="primary"
                  icon={<Add20Regular />}
                  onClick={() => open({ mode: 'add' })}
                >
                  Add equipment
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      <div className={styles.row}>
        <Input
          type="search"
          aria-label="Search equipment"
          placeholder="Tag, order no., description…"
          contentBefore={<Search20Regular />}
          value={read('q')}
          onChange={(_, d) => filter({ q: d.value })}
        />
        <Select
          aria-label="Filter by supplier"
          value={supplier}
          onChange={(_, d) => filter({ supplier: d.value })}
        >
          <option value="">All suppliers</option>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Equipment status"
          value={archived ? '1' : ''}
          onChange={(_, d) => filter({ archived: d.value })}
        >
          <option value="">Active</option>
          <option value="1">Archived</option>
        </Select>
        <Caption1 role="status">
          {filtered.length} of {items.length}
        </Caption1>
        {(search || supplier) && (
          <Button appearance="transparent" onClick={() => filter({ q: '', supplier: '' })}>
            Clear filters
          </Button>
        )}
      </div>
      <div className={preview ? styles.split : styles.stack}>
        <div className={styles.stack}>
          <div className={styles.scroll}>
            <table className={styles.table} aria-label={categoryLabels[category]}>
              <thead>
                <tr>
                  {columns.map((key) => (
                    <th
                      key={key}
                      scope="col"
                      aria-sort={sort === key ? (desc ? 'descending' : 'ascending') : 'none'}
                    >
                      <Button
                        size="small"
                        appearance="transparent"
                        onClick={() =>
                          filter({ sort: key, desc: sort === key && !desc ? '1' : '' })
                        }
                      >
                        {labelFor(key, category)}
                        {sort === key ? (desc ? ' ↓' : ' ↑') : ''}
                      </Button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((item) => (
                  <tr
                    key={item.id}
                    tabIndex={0}
                    aria-current={preview === item}
                    ref={preview === item ? selected : undefined}
                    onClick={() => showPreview(item)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && event.target === event.currentTarget)
                        showPreview(item);
                    }}
                  >
                    {columns.map((key) => (
                      <td key={key} title={String(item[key] ?? '')}>
                        {key === 'tag' ? details(item, item.tag) : item[key] || '—'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!rows.length ? (
            <div className={styles.notice}>
              {items.length
                ? 'No equipment matches these filters.'
                : archived
                  ? 'No archived equipment.'
                  : 'No equipment in this category yet.'}
            </div>
          ) : (
            <TablePagination
              styles={styles}
              page={page}
              totalPages={pages}
              onPrevious={() => showPage(page - 1)}
              onNext={() => showPage(page + 1)}
              onPageSelect={showPage}
              dropdownAriaLabel="Equipment page"
              pageSize={size}
              onPageSizeChange={(n) => filter({ size: String(n) })}
            />
          )}
        </div>
        {preview && (
          <Card role="complementary" className={styles.panel} aria-label="Equipment preview">
            <div className={styles.between}>
              <Caption1>
                {categoryLabels[category]} · No. {preview.number}
              </Caption1>
              <Button
                appearance="subtle"
                icon={<Dismiss20Regular />}
                aria-label="Close preview"
                onClick={close}
              />
            </div>
            <Title3 as="h2" className={styles.value}>
              {preview.tag}
            </Title3>
            <div>
              Order No. {preview.orderNo}
              {preview.element ? ' · ' + preview.element : ''}
            </div>
            <div className={styles.row}>
              {details(preview, 'Full details')}
              {canEdit && <ItemActions item={preview} open={open} />}
            </div>
            <Properties item={preview} compact />
          </Card>
        )}
      </div>
      {history && <History key={reload} category={category} projectId={projectId} />}
    </section>
  );
}
