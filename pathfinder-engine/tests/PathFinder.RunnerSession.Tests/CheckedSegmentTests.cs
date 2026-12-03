using AddinRibbon.Routing;
using System.Text.Json;

namespace PathFinder.RunnerSession.Tests;

internal static partial class TestProgram
{
    private static void CheckedSegmentTests()
    {
        RoutePoint P(double x, double y = 0, double z = 0) => new(x, y, z);
        var terminalFrom = P(-100); var terminalTo = P(100);
        var a = P(0); var b = P(1, 2, 3);
        var cache = new SessionCheckedSegments();
        int calls = 0;
        RouteCollisionObservation Clear(RoutePoint first, RoutePoint last, CancellationToken token)
        {
            calls++;
            return new(RouteCollisionStatus.Clear, null, "exact", 27);
        }
        RouteCollisionObservation Search(RoutePoint first, RoutePoint last) =>
            cache.Search(Clear, first, last, terminalFrom, terminalTo, default);

        Search(a, b);
        var replay = cache.Search(Clear, a, b, P(-101), P(101), default);
        Check("identical interior segment is reusable for a different pair of terminals with its original work",
            calls == 1 && cache.Hits == 1 && replay.Status == RouteCollisionStatus.Clear && replay.Work == 27);
        Search(b, a);
        Search(P(BitConverter.Int64BitsToDouble(long.MinValue)), b);
        for (int axis = 0; axis < 6; axis++)
        {
            double[] v = [0, 0, 0, 1, 2, 3]; v[axis] = Math.BitIncrement(v[axis]);
            Search(P(v[0], v[1], v[2]), P(v[3], v[4], v[5]));
        }
        Check("changing direction, one coordinate bit or signed zero forces the physical query", calls == 9);

        int blockedCalls = 0;
        RouteCollisionObservation Blocked(RoutePoint first, RoutePoint last, CancellationToken token) {
            blockedCalls++; return new(RouteCollisionStatus.Blocked, "owner-A", "contact", 5);
        }
        foreach (var terminals in new[] { (a, terminalTo), (terminalFrom, a), (b, terminalTo), (terminalFrom, b),
            (P(BitConverter.Int64BitsToDouble(long.MinValue)), terminalTo) })
        {
            var actual = cache.Search(Blocked, a, b, terminals.Item1, terminals.Item2, default);
            Check("terminal incidence rechecks contact and returns its current owner", actual.Status == RouteCollisionStatus.Blocked && actual.ShellId == "owner-A");
        }
        Check("both terminal orientations and signed zero bypass previously stored clearance", blockedCalls == 5);

        var separate = new SessionCheckedSegments(); int verdictCalls = 0;
        RouteCollisionObservation Changing(RoutePoint first, RoutePoint last, CancellationToken token) => ++verdictCalls switch {
            1 => new(RouteCollisionStatus.Blocked, "first", "contact", 3),
            2 => new(RouteCollisionStatus.Blocked, "second", "contact", 4),
            3 => new(RouteCollisionStatus.Indeterminate, null, "budget", 5),
            _ => new(RouteCollisionStatus.Clear, null, "clear", 6),
        };
        RouteCollisionObservation Next() => separate.Search(Changing, a, b, terminalFrom, terminalTo, default);
        var firstBlock = Next(); var secondBlock = Next(); var uncertain = Next();
        Check("blocked owners and indeterminate observations are evaluated again", firstBlock.ShellId == "first"
            && secondBlock.ShellId == "second" && uncertain.Status == RouteCollisionStatus.Indeterminate && separate.Count == 0);
        Check("only conclusive clearance is admitted", Next().Work == 6 && Next().Work == 6 && verdictCalls == 4 && separate.Count == 1);
        using (var cancellation = new CancellationTokenSource())
        {
            cancellation.Cancel();
            Throws<OperationCanceledException>("cancelled warm lookup cannot return historical clearance",
                () => separate.Search(Changing, a, b, terminalFrom, terminalTo, cancellation.Token));
        }
        var excluded = new SessionCheckedSegments(); int excludedCalls = 0;
        foreach (var unusual in new[] { new RouteCollisionObservation(RouteCollisionStatus.Clear, "owner", "contact policy", 1),
            new RouteCollisionObservation(RouteCollisionStatus.Clear, null, new string('x', 129), 1) }) {
            RouteCollisionQuery Unusual = (_, _, _) => { excludedCalls++; return unusual; };
            excluded.Search(Unusual, a, b, terminalFrom, terminalTo, default);
            excluded.Search(Unusual, a, b, terminalFrom, terminalTo, default);
        }
        Check("owner-qualified or oversized clear observations stay request-local", excludedCalls == 4 && excluded.Count == 0);
        using (var cancellation = new CancellationTokenSource()) {
            Throws<OperationCanceledException>("an interrupted cold check cannot admit its returned clearance",
                () => excluded.Search((_, _, _) => { cancellation.Cancel(); return new(RouteCollisionStatus.Clear, null, "late", 1); },
                    a, b, terminalFrom, terminalTo, cancellation.Token));
            Check("cancelled clearance was discarded", excluded.Count == 0);
        }

        var context = new SessionExecutionContext();
        void Admit() => context.CheckedSegments.Search(Clear, a, b, terminalFrom, terminalTo, default);
        context.SelectBarrierKey("barrier-A"); Admit(); context.BeginRequest(); context.SelectBarrierKey("barrier-A");
        Check("ordinary request boundaries retain same-scope clearance", context.CheckedSegments.Count == 1);
        context.SelectBarrierKey("barrier-B"); context.SelectBarrierKey("barrier-A");
        Check("changing and restoring the barrier identity does not resurrect a segment", context.CheckedSegments.Count == 0);
        Admit(); context.SelectPlanningSource("root", new string('a', 64), null, default);
        Check("changing the planning source clears prior segments", context.CheckedSegments.Count == 0);
        Admit(); context.Discard();
        Check("discarded model context releases segment memory", context.CheckedSegments.Count == 0);

        var bounded = new SessionCheckedSegments();
        for (int i = 0; i <= SessionCheckedSegments.Capacity; i++)
            bounded.Search(Clear, P(i, 1), P(i, 2), terminalFrom, terminalTo, default);
        Check("the session never retains more than its published entry limit", bounded.Count > 0 && bounded.Count <= SessionCheckedSegments.Capacity);
        CheckedSegmentRouting();
    }

    private static void CheckedSegmentRouting()
    {
        RoutePoint P(double x, double y = 0) => new(x, y, 0);
        TraySegment T(string id, RoutePoint from, RoutePoint to) => new(id, "/" + id, CableCategory.Control, [from, to]);
        var from = P(0); var to = P(10);
        TraySegment[] trays = [T("A", P(-1), P(1)), T("B", P(9), P(11)), T("C", P(0, 5), P(10, 5))];
        var options = new RoutingOptions { ConnectionToleranceMeters = .25, SampleSpacingMeters = .125,
            SecondaryDistanceMeters = 2, MaxGraphNodes = 100000, MaxGraphConnections = 300000 };
        int calls = 0;
        RouteCollisionObservation Real(RoutePoint a, RoutePoint b, CancellationToken token) {
            calls++; return new(RouteCollisionStatus.Clear, null, "physical", 11);
        }
        ConstrainedRouteEvaluation Run(RouteCollisionQuery oracle, ConstrainedRoutingLimits? limits = null) =>
            new RouteCalculator().CalculateConstrained(trays, from, to, CableCategory.Control, oracle, options, limits);
        var cold = Run(Real);
        var cache = new SessionCheckedSegments();
        Run(cache.Bind(Real, from, to)); calls = 0; long hits = cache.Hits;
        var warm = Run(cache.Bind(Real, from, to));
        Check("routing uses session hits on a real candidate search", cold.Route.Success && warm.Route.Success
            && cache.Hits > hits && calls < cold.CollisionQueries);
        Check("the route, final ordered checks, search counters and reported work match a fresh calculation",
            JsonSerializer.Serialize(cold) == JsonSerializer.Serialize(warm));
        int extraCalls = 0;
        RouteCollisionQuery extra = (_, _, _) => { extraCalls++; return new(RouteCollisionStatus.Clear, null, "physical", 11); };
        var bound = cache.Bind(Real, from, to);
        foreach (var combined in new[] { bound + extra, extra + bound }) {
            long before = cache.Hits; calls = 0; extraCalls = 0;
            var combinedResult = Run(combined);
            Check("a composed multicast delegate runs both current observers without substituting cached checks",
                combinedResult.Route.Success && calls == cold.CollisionQueries && extraCalls == calls && cache.Hits == before);
        }
        var work = new ConstrainedRoutingLimits { MaxWork = cold.Work - 1 };
        var queries = new ConstrainedRoutingLimits { MaxCollisionQueries = cold.CollisionQueries - 1 };
        foreach (var limits in new[] { work, queries }) {
            var fresh = Run(Real, limits); var limited = Run(cache.Bind(Real, from, to), limits);
            Check("warm search respects the current request limit " + fresh.Reason,
                !fresh.Route.Success && fresh.Status == limited.Status && fresh.Reason == limited.Reason
                && fresh.Work == limited.Work && fresh.CollisionQueries == limited.CollisionQueries);
        }
        // After the second search has warmed all eligible edges, every edge on the final
        // path must still reach a physical oracle. Change the physical outcome on an
        // interior edge that was clear in the previous request; refusal must win.
        var bendFrom = P(-1); var bendTo = P(6);
        TraySegment[] bend = [new("BENT", "/BENT", CableCategory.Control, [P(0), P(0, 3), P(5, 3), P(5)])];
        ConstrainedRouteEvaluation RunBend(RouteCollisionQuery oracle) =>
            new RouteCalculator().CalculateConstrained(bend, bendFrom, bendTo, CableCategory.Control, oracle, options);
        var expectedBend = RunBend(Real);
        var interior = expectedBend.FinalChecks.FirstOrDefault(check => !check.From.Equals(bendFrom) && !check.From.Equals(bendTo)
            && !check.To.Equals(bendFrom) && !check.To.Equals(bendTo) && !check.From.Equals(check.To));
        Check("bent-tray fixture has an interior physical edge in its final proof", expectedBend.Route.Success && interior != null);
        if (interior == null) return;
        var finalCache = new SessionCheckedSegments();
        finalCache.Search(Real, interior.From, interior.To, bendFrom, bendTo, default);
        int refused = 0;
        var failed = RunBend(finalCache.Bind((a, b, token) => {
            if (a.Equals(interior.From) && b.Equals(interior.To)) {
                refused++; return new(RouteCollisionStatus.Blocked, "physical-owner", "changed final edge", 11);
            }
            return Real(a, b, token);
        }, bendFrom, bendTo));
        Check("a warm search never supplies the final route proof after actual contact changes",
            refused > 0 && failed.FinalChecks.All(check => !check.From.Equals(interior.From) || !check.To.Equals(interior.To)));
    }
}
