using API.Auth;
using API.Services;
using API.Services.SystemInfo;
using API.Services.Xray;

namespace API.Endpoints;

public static class SystemEndpoints
{
    private sealed class Log { }

    public static void MapSystemEndpoints(this IEndpointRouteBuilder builder)
    {
        builder.MapGet("/system", async (
            string? range,
            SystemInfoOptions options,
            SystemHistory history,
            HostReader reader,
            IXrayClient xray,
            XrayRuntime runtime,
            XrayProfileCatalog catalog,
            ILogger<Log> logger) =>
        {
            var ranges = SystemSummary.RangesFor(options.HistoryDays);
            var selected = ranges.FirstOrDefault(r => r.Name == (range ?? "1h"));
            if (selected is null)
                return Results.BadRequest(new { error = $"range must be one of: {string.Join(", ", ranges.Select(r => r.Name))}." });

            var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            var samples = history.Between(SystemSummary.Start(selected, now), now);

            HostStatus? host = null;
            try
            {
                host = reader.ReadStatus();
            }
            catch (Exception ex)
            {
                logger.LogDebug(ex, "Reading the host status failed");
            }

            var profileName = runtime.SelectedProfile;
            return Results.Ok(new SystemResponse(
                selected.Name,
                selected.BucketSeconds,
                ranges.Select(r => r.Name).ToList(),
                history.Latest,
                host,
                new XrayStatus(
                    await xray.ProbeAsync(),
                    profileName,
                    ProfileCertificate.Find(profileName is null ? null : catalog.Find(profileName))),
                reader.NetworkAvailable,
                samples.Sum(s => s.ReceivedBytes ?? 0),
                samples.Sum(s => s.SentBytes ?? 0),
                SystemSummary.Summarize(samples, selected, now)));
        }).RequireAuthorization(AdminRoles.SuperAdminPolicy);
    }

    public record XrayStatus(bool Running, string? Profile, CertificateStatus? Certificate);

    public record SystemResponse(
        string Range,
        int BucketSeconds,
        IReadOnlyList<string> Ranges,
        SystemSample? Current,
        HostStatus? Host,
        XrayStatus Xray,
        bool NetworkAvailable,
        long ReceivedTotal,
        long SentTotal,
        IReadOnlyList<SystemPoint> Points);
}
