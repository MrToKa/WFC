using AddinRibbon.Routing;

// One immutable barrier/profile and prepared model (including CAD overlay) per owner.
// The session processes one request at a time. No observations are persisted.
internal sealed class SessionCheckedSegments
{
    internal const int Capacity = 16_384;
    private readonly Dictionary<Segment, RouteCollisionObservation> clear = new();
    internal int Count => clear.Count;
    internal long Hits { get; private set; }
    internal long Misses { get; private set; }
    internal void BeginRequest() { Hits = 0; Misses = 0; }

    private readonly record struct Bits(long X, long Y, long Z)
    {
        internal Bits(RoutePoint p) : this(BitConverter.DoubleToInt64Bits(p.X),
            BitConverter.DoubleToInt64Bits(p.Y), BitConverter.DoubleToInt64Bits(p.Z)) { }
    }
    private readonly record struct Segment(Bits From, Bits To);
    // Both kernels use exact numeric equality (including either sign of zero)
    // for segment endpoint incidence on a cable terminal in TerminalSurfaceContact.
    private static bool Same(RoutePoint a, RoutePoint b) => a.X == b.X && a.Y == b.Y && a.Z == b.Z;

    internal RouteCollisionQuery Bind(RouteCollisionQuery fresh, RoutePoint terminalFrom, RoutePoint terminalTo) =>
        SearchCollisionOracle.Bind(fresh, (a, b, token) => Search(fresh, a, b, terminalFrom, terminalTo, token));

    internal RouteCollisionObservation Search(RouteCollisionQuery fresh, RoutePoint from, RoutePoint to,
        RoutePoint terminalFrom, RoutePoint terminalTo, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (Same(from, terminalFrom) || Same(from, terminalTo) || Same(to, terminalFrom) || Same(to, terminalTo))
            return fresh(from, to, token);
        var key = new Segment(new(from), new(to));
        if (clear.TryGetValue(key, out var previous)) { Hits++; return previous; }
        Misses++;
        var result = fresh(from, to, token);
        token.ThrowIfCancellationRequested();
        // A blocked observation also registers its witness against this request's
        // parents. An indeterminate observation can reflect a per-query deadline.
        // Retain the original reason and work so all ordinary budget checks apply.
        if (result is { Status: RouteCollisionStatus.Clear, ShellId: null } && result.Reason.Length <= 128)
        {
            if (clear.Count == Capacity) clear.Clear();
            clear.Add(key, result);
        }
        return result;
    }
}
