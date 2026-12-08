import type { AutomaticPairOutcome } from '../../shared/pathfinderAutomaticPair.js';
import type { AutomaticPairDispatch } from './automaticPairDispatch.js';
import type { AutomaticPairWriter } from './automaticPairWriter.js';
import { PathFinderError } from './errors.js';

export function automaticPairFailureOutcome(error: unknown, interrupted: boolean): AutomaticPairOutcome {
  const code = error instanceof PathFinderError ? error.code : interrupted ? 'AUTOMATIC_PAIR_INTERRUPTED' : 'AUTOMATIC_PAIR_WRITE_REFUSED';
  const unknown = interrupted || /COMMIT_OUTCOME_UNKNOWN|DATABASE_BUSY/.test(code);
  return { status: unknown ? 'unknown' : /EXPIRED|REVOKED|AUTHORITY|ADMIN_REQUIRED|RESTORE_FENCED/.test(code) ? 'authority-expired'
    : /STALE|SUPERSEDED|SCOPE_CHANGED|CABLE_WRITE_CONFLICT/.test(code) ? 'stale' : 'refused', receiptId: null, code };
}
/** Separate bounded service; importing/constructing does not start it. */
export function createAutomaticPairProducer(dispatch: AutomaticPairDispatch, writer: AutomaticPairWriter) {
  const controller = new AbortController();
  let loop: Promise<void> | undefined, ticking: Promise<boolean> | undefined, lastErrorCode: string | null = null;
  let notified = false, finishWait: (() => void) | undefined;
  function wake() {
    notified = true;
    finishWait?.();
  }
  const tick = () => {
    if (controller.signal.aborted) return Promise.resolve(false); if (ticking) return ticking;
    ticking = (async () => {
      await dispatch.discover(controller.signal);
      const reconciled = await dispatch.reconcileNext(writer.inspectInTransaction, controller.signal);
      for (let at = 0; at < 5 && !controller.signal.aborted; at++) {
        const claim = await dispatch.claim(controller.signal); if (!claim) return reconciled !== null;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
        try { const outcome = await writer.apply(claim, dispatch.fence, signal); await dispatch.finish(claim, outcome); lastErrorCode = null; }
        catch (error) {
          if (error instanceof PathFinderError && error.code === 'BUNDLE_REPLAN_PENDING' && !signal.aborted) {
            await dispatch.deferBundle(claim);
            continue;
          }
          const outcome = automaticPairFailureOutcome(error, signal.aborted);
          lastErrorCode = outcome.code ?? null;
          await dispatch.finish(claim, outcome);
        }
      }
      return true;
    })().catch(error => { if (!controller.signal.aborted) lastErrorCode = error instanceof PathFinderError ? error.code : 'AUTOMATIC_PAIR_PRODUCER_UNAVAILABLE'; return false; })
      .finally(() => { ticking = undefined; }); return ticking;
  };
  return { tick, wake, get lastErrorCode() { return lastErrorCode; }, start() {
    if (loop || controller.signal.aborted) return;
    loop = (async () => {
      while (!controller.signal.aborted) {
        notified = false;
        if (await tick() || notified || controller.signal.aborted) continue;
        // A commit during the tick sets notified. A later one releases this wait.
        // Poll even without a local notification for retries, recovery and other workers.
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 1000);
          finishWait = () => { clearTimeout(timer); resolve(); };
        });
        finishWait = undefined;
      }
    })();
  }, async stop() { controller.abort(); wake(); await loop; await ticking; } };
}
