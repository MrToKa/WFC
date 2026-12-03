import { drawingRoutingContainsTray } from '../../shared/trayDrawingInputs.js';

type Placement = { id: string; routing: string | null };
// Bounds retained text and the number of possible slash-separated memberships.
// Oversized inputs keep the drawing reader's ordinary on-demand behavior.
const MAX_ROUTE_CHARACTERS = 2 * 1024 * 1024;
const MAX_CABLES = 100_000;

const routeNames = (routing: string) => new Set(routing.split('/').map(name => name.trim().toLowerCase()).filter(Boolean));

/** Reconcile only the derived index. Every call supplies the complete placement
 * observed by its own transaction, including protected and provisional routes. */
export class TrayMembershipCache {
  private routes = new Map<string, string>();
  private byTray = new Map<string, Set<string>>();

  snapshot<T extends Placement>(placements: ReadonlyMap<string, T>, group: ReadonlySet<string>,
    replaceable: ReadonlySet<string>): (trayName: string) => T[] {
    const included = (id: string) => !group.has(id) || !replaceable.has(id);
    const scan = (name: string) => [...placements.values()].filter(cable =>
      included(cable.id) && drawingRoutingContainsTray(cable.routing, name));
    if (placements.size > MAX_CABLES) return scan;

    const changes = new Map<string, string>();
    let characters = 0;
    for (const [id, cable] of placements) {
      if (!cable.routing) continue;
      characters += cable.routing.length;
      if (characters > MAX_ROUTE_CHARACTERS) return scan;
      if (this.routes.get(id) !== cable.routing) changes.set(id, cable.routing);
    }
    for (const id of this.routes.keys()) if (!placements.get(id)?.routing) changes.set(id, '');
    if (changes.size) {
      const byTray = new Map(this.byTray);
      const edited = new Set<string>();
      const bucket = (name: string) => {
        if (!edited.has(name)) {
          byTray.set(name, new Set(byTray.get(name)));
          edited.add(name);
        }
        return byTray.get(name)!;
      };
      for (const [id, routing] of changes) {
        const old = routeNames(this.routes.get(id) ?? ''), next = routeNames(routing);
        for (const name of old) if (!next.has(name)) bucket(name).delete(id);
        for (const name of next) if (!old.has(name)) bucket(name).add(id);
        if (routing) this.routes.set(id, routing);
        else this.routes.delete(id);
      }
      for (const name of edited) if (!byTray.get(name)!.size) byTray.delete(name);
      this.byTray = byTray;
    }
    // Older contexts may still score candidate paths while a newer transaction
    // builds the next context. Capture its own cable objects and immutable buckets.
    const byTray = this.byTray;
    return name => {
      const cables: T[] = [];
      for (const id of byTray.get(name.trim().toLowerCase()) ?? []) {
        if (included(id)) cables.push(placements.get(id)!);
      }
      return cables;
    };
  }
}
