using System.Text.Json.Nodes;
using static MixedRuntimeFixtures;

internal static partial class Program
{
    private static async Task BundleTransport(string runner, string root)
    {
        var scope = Store(root, null);
        JsonObject Target()
        {
            var r = Protected(Fixtures.Request(root, [(0, 10, 0, .1), (0, 5, .5, .1), (5, 10, .5, .1)]), scope.Context);
            r["from"] = Fixtures.Point(0, 0, .1); r["to"] = Fixtures.Point(10, 0, .1);
            r["directSecondaryPolicy"] = "nearest-eligible-tray-or.v1";
            return r;
        }
        foreach (string category in new[] { "LV", "Control", "Instrumentation" })
            await Check(category + " shares the complete ordered route under automatic barrier and length checks", async () => {
                var r = Target(); r["category"] = category; r["preferredBundleRouteCodes"] = new JsonArray("/BC002", "/BC003");
                var result = await OneShot(runner, root, r); Successful(result, scope.Context);
                Equal("/BC002/BC003", result.GetProperty("route").GetProperty("routeText").GetString());
                Equal("tray-network", Execution(result).GetProperty("directSecondary").GetProperty("mode").GetString());
                Need(result.TryGetProperty("lengthLedger", out _));
            });
        await Check("Reverse output follows the donor in the target cable's direction", async () => {
            var r = Target(); r["reverse"] = true; r["preferredBundleRouteCodes"] = new JsonArray("/BC003", "/BC002");
            var result = await OneShot(runner, root, r); Successful(result, scope.Context);
            Equal("/BC003/BC002", result.GetProperty("route").GetProperty("routeText").GetString());
            var points = Points(result); Equal(10.0, points[0].X); Equal(0.0, points[^1].X);
        });
        await Check("An excluded middle section cannot become a partial bundle or a successful split route", async () => {
            var r = Target(); r["excludedRouteCodes"] = new JsonArray("/BC003");
            r["preferredBundleRouteCodes"] = new JsonArray("/BC002", "/BC003");
            var result = await OneShot(runner, root, r); Refused(result); Equal("no_path", Status(result));
        });
        await Check("Any difference in terminal SECONDARY prevents the group assignment", async () => {
            var r = Target(); r["preferredBundleRouteCodes"] = new JsonArray("/SECONDARY", "/BC002", "/BC003");
            var result = await OneShot(runner, root, r); Refused(result);
            Equal("SHARED_ROUTE_SEQUENCE_MISMATCH", Execution(result).GetProperty("diagnostics").GetProperty("reasonCode").GetString());
        });
        await Check("A qualified direct-only bundle retains its automatic direct proof", async () => {
            var r = Target(); r["from"] = Fixtures.Point(0, 4, .1); r["to"] = Fixtures.Point(.1, 4, .1);
            r["preferredBundleRouteCodes"] = new JsonArray("/SECONDARY");
            var result = await OneShot(runner, root, r); Successful(result, scope.Context);
            Equal("/SECONDARY", result.GetProperty("route").GetProperty("routeText").GetString());
            Equal("direct-secondary", Execution(result).GetProperty("directSecondary").GetProperty("mode").GetString());
        });
        await Check("Legacy protected and unprotected routes honor the same ordered sequence", async () => {
            var legacyScope = Fixtures.Store(root, Fixtures.Box(100, 101));
            var input = Target(); input["preferredBundleRouteCodes"] = new JsonArray("/BC002", "/BC003");
            var legacy = Protected(input.DeepClone().AsObject(), legacyScope.Context);
            var protectedRoute = await OneShot(runner, root, legacy);
            Equal("calculated", Status(protectedRoute));
            Equal("/BC002/BC003", protectedRoute.GetProperty("route").GetProperty("routeText").GetString());
            input.Remove("barriers"); input["schemaVersion"] = "pathfinder.model.runner.v1";
            var plainRoute = await OneShot(runner, root, input);
            Equal("calculated", Status(plainRoute));
            Equal("/BC002/BC003", plainRoute.GetProperty("route").GetProperty("routeText").GetString());
        });
        await Check("A purpose-forbidden rail cannot be restored by a donor's preferred sequence", async () => {
            var r = Target(); r["allowedPurposeRouteCodes"] = new JsonArray("/BC001", "/BC003");
            r["preferredBundleRouteCodes"] = new JsonArray("/BC002", "/BC003");
            var result = await OneShot(runner, root, r); Refused(result); Equal("no_path", Status(result));
        });
        await Check("Malformed or ambiguous donor tokens fail validation", async () => {
            foreach (var codes in new[] { new JsonArray("/bc002"), new JsonArray("/BC002/BC003"), new JsonArray("/BC002", "/BC002") }) {
                var r = Target(); r["preferredBundleRouteCodes"] = codes;
                Equal("invalid_request", Status(await OneShot(runner, root, r)));
            }
        });
    }
}
