using System.Diagnostics;
using System.Diagnostics.Metrics;

namespace NextIdp;

/// <summary>
/// The <c>NextIdp</c> ActivitySource and Meter: OpenTelemetry picks them up by name. Tags are fixed
/// words only (an outcome is <c>ok</c> or an error code), never a token, a subject or a scope.
/// </summary>
internal static class Telemetry
{
    public static readonly ActivitySource Source = new(NextIdpDefaults.TelemetryName);

    private static readonly Meter Meter = new(NextIdpDefaults.TelemetryName);

    private static readonly Counter<long> TokenChecks =
        Meter.CreateCounter<long>("nextidp.token.checks", description: "Access tokens checked, by outcome.");

    private static readonly Counter<long> TokenRequests =
        Meter.CreateCounter<long>("nextidp.token.requests", description: "Service tokens and exchanged tokens asked for at the token endpoint, by kind and outcome.");

    private static readonly Counter<long> SessionRefreshes =
        Meter.CreateCounter<long>("nextidp.session.refreshes", description: "Signed-in sessions refreshed, by outcome.");

    public static void SessionRefreshed(string outcome) => SessionRefreshes.Add(1, new KeyValuePair<string, object?>("outcome", outcome));

    public static void TokenChecked(string outcome) => TokenChecks.Add(1, new KeyValuePair<string, object?>("outcome", outcome));

    public static void TokenRequested(string kind, string outcome) =>
        TokenRequests.Add(1, new KeyValuePair<string, object?>("kind", kind), new KeyValuePair<string, object?>("outcome", outcome));
}
