import { useEffect, useRef, useState } from 'react';
import { Button, Field, Input, Select } from '@fluentui/react-components';
import { useSearchParams } from 'react-router-dom';
import { readConnections } from '@/api/equipmentCables';
import { fetchCableRows } from '@/api/cables';
import { readModelInventory, writeModelLinks } from '@/api/equipmentModel';
import { equipmentObjectIdentity } from '../../../viewer-runtime/equipment-names.mjs';
import {
  modelNames,
  groupObjects,
  type ModelInventory,
  type ModelObject,
  type ModelScope,
} from '../../../shared/equipmentModel';
import { collectModelLocationMatch } from '../ProjectDetails/hooks/useModelLocationMatch';
import type { usePathFinder } from '../ProjectDetails/hooks/usePathFinder';
import type { useRoutingsViewer } from '../ProjectDetails/hooks/useRoutingsViewer';
import { modelStatus } from './ModelDetails';
import { categoryLabels, errorMessage } from './fields';
type Props = {
  project: string;
  edit: boolean;
  active: boolean;
  pf?: ReturnType<typeof usePathFinder>;
  viewer?: ReturnType<typeof useRoutingsViewer>;
};
export function ModelExplorer({ project, edit, active, pf, viewer }: Props) {
  const [params] = useSearchParams();
  const initial = params.get('equipmentId') ?? '';
  const route = params.get('equipmentRoute');
  const [id, setId] = useState(initial);
  const [data, setData] = useState<ModelInventory>();
  const [query, setQuery] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<ModelObject>();
  const [hits, setHits] = useState<ModelObject[]>();
  const [revision, reload] = useState(0);
  const [limit, setLimit] = useState(40);
  const started = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const ready = active && (pf ? pf.viewerPhase === 'ready' : viewer?.canShow);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const refresh = () => reload((n) => n + 1);
    window.addEventListener('equipment-model-refresh', refresh);
    readModelInventory(project, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setSelected(undefined);
          setData(result);
          setHits(undefined);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setMessage(errorMessage(e));
      });
    return () => {
      controller.abort();
      abort.current?.abort();
      window.removeEventListener('equipment-model-refresh', refresh);
    };
  }, [project, ready, revision, pf?.data?.activeModel?.selectionRevision, viewer?.model?.id]);
  const group = data?.groups.find((g) => g.items.some((i) => i.id === id));
  const current = group && modelStatus(group, id);
  const scope = data?.scope;
  function check(s: ModelScope) {
    const m = pf?.data?.activeModel;
    if (
      !ready ||
      (pf
        ? m?.modelVersionId !== s.modelVersionId ||
          m.selectionRevision !== s.selectionRevision ||
          m.contentFingerprint !== s.contentFingerprint
        : viewer?.model?.id !== s.modelVersionId)
    )
      throw Error('Model changed. Reload Locator.');
  }
  async function run(task: (s: ModelScope, signal: AbortSignal) => Promise<string>) {
    if (!scope || busy) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy(true);
    setMessage('');
    try {
      check(scope);
      const text = await task(scope, ctrl.signal);
      if (!ctrl.signal.aborted) setMessage(text);
    } catch (e) {
      if (!ctrl.signal.aborted) setMessage(errorMessage(e));
    } finally {
      if (abort.current === ctrl) setBusy(false);
    }
  }
  async function show(s: ModelScope, o?: ModelObject) {
    if (!o && !group?.point) throw Error('Find an object first.');
    if (pf) {
      const ok = o
        ? await pf.showLocation(o.objectId)
        : await pf.showLocationPoint(group!.point!, s);
      if (!ok) throw Error('Unable to focus the object. Check the active model.');
    } else
      await viewer!.showAssistantSelection(
        s.modelVersionId,
        o?.objectId ?? null,
        o ? null : group!.point!,
      );
    return o ? 'Showing ' + o.name + ' · ID ' + o.objectId : 'Showing location';
  }
  async function find(s: ModelScope, signal: AbortSignal) {
    if (!group) return 'Select equipment.';
    const names = [...new Map(group.names.map((n) => [n.toUpperCase(), n])).values()];
    const scan = pf
      ? await pf.runProjectPreparation(
          s,
          (v) => collectModelLocationMatch({ names }, v, setMessage, signal),
          signal,
        )
      : await collectModelLocationMatch(
          { names },
          viewer!.equipmentDiscovery(s, signal),
          setMessage,
          signal,
        );
    if (signal.aborted) return '';
    const objects = groupObjects([group], scan.candidates)[0].objects;
    setHits(objects);
    setSelected(undefined);
    if (objects.length === 1) return show(s, objects[0]);
    return objects.length ? 'Choose a matching object.' : 'No matching objects.';
  }
  async function displayRoute(s: ModelScope, signal: AbortSignal) {
    if (!route || !data?.cables.some((c) => c.id === route)) throw Error('Cable unavailable.');
    const cable = (await fetchCableRows(project, [route], signal)).cables[0];
    if (!cable?.routing?.trim()) return 'No saved route';
    check(s);
    const result = pf
      ? await pf.showStoredRoute(cable.routing, cable.id, {
          signal,
          cableWriteRevision: cable.cableWriteRevision,
          designLength: cable.designLength == null ? null : String(cable.designLength),
        })
      : await viewer!.equipmentRoute(s, cable.routing, cable.id, signal);
    if (!result) return 'Route display unavailable.';
    if (result.status === 'historical') return 'Showing saved route geometry.';
    const missing = result.segments.filter((r) => !r.model.drawable).map((r) => r.token);
    return (
      '3D preview · ' +
      result.status +
      (missing.length ? ' · Missing or ambiguous segments: ' + missing.join(', ') : '')
    );
  }
  useEffect(() => {
    if (!scope || !ready || started.current || pf?.busy || busy) return;
    started.current = true;
    const cable = params.get('focusCable'),
      end = params.get('focusEnd');
    if (cable && (end === 'From' || end === 'To'))
      void run(async (s, signal) => {
        const row = (await readConnections(project, [cable], signal))[0];
        const location = row?.[end].location;
        if (signal.aborted) return '';
        if (!location?.point || location.modelId !== s.modelVersionId)
          throw Error('Cable location unavailable for this model.');
        check(s);
        if (pf) {
          if (!(await pf.showLocationPoint(location.point, s)))
            throw Error('Unable to show cable location.');
        } else await viewer!.showAssistantSelection(s.modelVersionId, null, location.point);
        return 'Showing ' + end + ' · ' + row[end].text + ' · ' + location.status;
      });
    else if (route) void run(displayRoute);
    else if (group && params.get('focus'))
      void run(params.get('focus') === 'find' ? find : (s) => show(s, current?.object));
  });
  const select = () =>
    run(async (s, signal) => {
      const selection = pf ? await pf.readSelection() : await viewer!.equipmentSelection(s);
      if (selection?.objects.length !== 1) throw Error('Select one object in the model.');
      const o = selection.objects[0];
      if (signal.aborted) return '';
      setSelected({
        objectId: o.objectId,
        name: o.name,
        objectIdentity: equipmentObjectIdentity(o.properties) ?? undefined,
      });
      return 'Selected ' + o.name;
    });
  const confirm = (object: ModelObject, itemId: string | null) =>
    run(async (s, signal) => {
      if (!group) return 'Select equipment.';
      await writeModelLinks(
        project,
        {
          mode: 'verify',
          scope: s,
          componentId: group.componentId,
          revision: group.revision,
          object,
          itemId,
          expected: group.links.find((l) => l.itemId === itemId)?.version ?? null,
        },
        signal,
      );
      setSelected(undefined);
      reload((n) => n + 1);
      return 'Verified ' + object.name;
    });
  if (!ready) return null;
  const names = data ? modelNames(data) : [];
  const options =
    data?.groups.flatMap((g) =>
      g.items.map((i) => ({ ...i, status: modelStatus(g, i.id).status })),
    ) ?? [];
  const filter = query.trim().toUpperCase();
  const rows = options.filter((i) =>
    [i.tag, i.orderNo, i.status].join(' ').toUpperCase().includes(filter),
  );
  const candidates = hits ?? (current?.link?.current ? current.link.objects : []);
  const linked = selected
    ? data?.groups.flatMap((g) =>
        g.items.filter((i) => modelStatus(g, i.id).object?.objectId === selected.objectId),
      )
    : [];
  const disabled = busy || !!pf?.busy || !scope;
  const cables =
    data?.cables.filter((c) => [c.from, c.to].some((n) => n?.toUpperCase().includes(filter))) ?? [];
  return (
    <section aria-label="Equipment in 3D" style={{ overflowWrap: 'anywhere' }}>
      <h3>Equipment in 3D</h3>
      {data && (
        <div>
          {names.length} unique names · {names.filter((n) => n.equipment).length} equipment ·{' '}
          {names.filter((n) => n.cable).length} cable ·{' '}
          {names.filter((n) => n.equipment && n.cable).length} shared
        </div>
      )}
      {route && (
        <Button disabled={disabled} onClick={() => run(displayRoute)}>
          Show route
        </Button>
      )}
      {message && <p role="status">{message}</p>}
      <Button size="small" disabled={busy} onClick={() => reload((n) => n + 1)}>
        Refresh equipment
      </Button>
      <Button size="small" disabled={disabled} onClick={select}>
        Read viewer selection
      </Button>
      {linked?.map((i) => (
        <p key={i.id}>
          <a href={'/projects/' + project + '/equipment/' + i.id}>
            {i.tag} · {i.orderNo}
          </a>
        </p>
      ))}
      <Field label="Search tags, order numbers or status">
        <Input
          value={query}
          onChange={(_, d) => {
            setQuery(d.value);
            setLimit(40);
          }}
        />
      </Field>
      <Field label={'Equipment results (' + rows.length + ')'}>
        <Select
          disabled={busy}
          value={id}
          onChange={(_, d) => {
            setId(d.value);
            setHits(undefined);
            setMessage('');
          }}
        >
          <option value="">Select equipment</option>
          {rows
            .slice(0, limit)
            .concat(rows.slice(limit).filter((i) => i.id === id))
            .map((i) => (
              <option key={i.id} value={i.id}>
                {i.status} · {categoryLabels[i.category]} #{i.number} · {i.tag} · {i.orderNo}
              </option>
            ))}
        </Select>
      </Field>
      {rows.length > limit && (
        <Button onClick={() => setLimit((n) => n + 100)}>More equipment</Button>
      )}
      <details>
        <summary>Cable endpoints ({cables.length})</summary>
        {cables.slice(0, limit).map((c) => (
          <p key={c.id}>
            <a href={'/projects/' + project + '/cables/' + c.id}>
              #{c.number} · {c.from} → {c.to}
            </a>
          </p>
        ))}
        {cables.length > limit && (
          <Button onClick={() => setLimit((n) => n + 100)}>More cables</Button>
        )}
      </details>
      {group && current && (
        <>
          <a href={'/projects/' + project + '/equipment/' + id}>Equipment details</a>
          <div>
            {group.names.join(' · ')} · {current.status} {current.link?.actor}
          </div>
          <Button disabled={disabled} onClick={() => run(find)}>
            Find in 3D
          </Button>
          {current.action !== 'Find in 3D' && (
            <Button disabled={disabled} onClick={() => run((s) => show(s, current.object))}>
              {current.action}
            </Button>
          )}
        </>
      )}
      {(selected
        ? [selected, ...candidates.filter((o) => o.objectId !== selected.objectId)]
        : candidates
      ).map((o) => (
        <div key={o.objectId} style={{ marginBlock: 8 }}>
          <strong>
            {o.name} · ID {o.objectId}
          </strong>
          <div>
            {o.objectIdentity?.sourceFile ?? 'Source unavailable'} {o.objectIdentity?.guid}
          </div>
          <Button size="small" disabled={disabled} onClick={() => run((s) => show(s, o))}>
            Preview object
          </Button>
          {edit && group && (
            <>
              <Button size="small" disabled={disabled} onClick={() => confirm(o, id)}>
                Verify element
              </Button>
              <Button size="small" disabled={disabled} onClick={() => confirm(o, null)}>
                Verify component
              </Button>
            </>
          )}
        </div>
      ))}
    </section>
  );
}
