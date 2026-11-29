using AddinRibbon.Routing;

internal static class BundleRoute
{
    internal const string Mismatch = "The exact shared route, including its equipment approaches, could not be verified for this cable.";
    internal static void Validate(string[] displayCodes)
    {
        if (displayCodes.Length is 0 or > ManualOrderedRoute.MaximumPhysicalCodes + 2 ||
            displayCodes.Any(c => string.IsNullOrEmpty(c) || c.Length > 256))
            throw new ArgumentException("The shared tray route exceeds its supported bounds.");
        if (displayCodes is ["/SECONDARY"]) return;
        var codes = ManualOrderedRoute.Parse(string.Concat(displayCodes));
        int leading = displayCodes[0] == "/SECONDARY" ? 1 : 0;
        int trailing = displayCodes[^1] == "/SECONDARY" ? 1 : 0;
        if (!displayCodes.Skip(leading).Take(displayCodes.Length - leading - trailing).SequenceEqual(codes, StringComparer.Ordinal))
            throw new ArgumentException("The shared tray route must use a canonical ordered sequence of physical codes.");
    }

    internal static string? OrderedText(Request request)
    {
        if (request.PreferredBundleRouteCodes is not { } codes || codes is ["/SECONDARY"]) return null;
        return string.Concat(request.Reverse ? codes.Reverse() : codes);
    }

    internal static bool MatchesComputed(Request request, RouteResult route) =>
        request.PreferredBundleRouteCodes is not { } expected || route.Success &&
            (request.Reverse ? route.RouteCodes.Reverse() : route.RouteCodes).SequenceEqual(expected, StringComparer.Ordinal);
}
