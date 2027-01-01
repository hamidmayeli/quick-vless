namespace API.Services.SystemInfo;

/// <summary>Takes a sample of the host's resources every 15 seconds.</summary>
public sealed class SystemSamplerService(
    HostReader reader,
    SystemHistory history,
    ILogger<SystemSamplerService> logger) : BackgroundService
{
    private bool _failing;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // The charts are drawn from memory, so bring back the history from before the restart.
        // In the background: a month of it takes a moment, and the app shouldn't wait for that.
        await Task.Yield();
        Try(() => history.Load(DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
        Try(() => reader.Read(0));

        // An early first sample, so the page has something to show right after a start.
        await Task.Delay(TimeSpan.FromSeconds(1), stoppingToken);
        Sample(DateTimeOffset.UtcNow.ToUnixTimeSeconds());

        while (!stoppingToken.IsCancellationRequested)
        {
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var next = NextSample(now);
            await Task.Delay(TimeSpan.FromMilliseconds(next - now), stoppingToken);
            Sample(next / 1000);
        }
    }

    /// <summary>
    /// On the clock's quarter minutes, so that every 15-second chart point gets exactly one sample. One that is
    /// almost due is skipped: either the timer fired slightly early and it was just taken, or it would be too short.
    /// </summary>
    public static long NextSample(long now)
    {
        const long step = SystemInfoOptions.SampleSeconds * 1000;
        var next = (now / step + 1) * step;
        return next - now < SystemInfoOptions.MinSampleSeconds * 1000 ? next + step : next;
    }

    private void Sample(long time) => Try(() => history.Add(reader.Read(time)));

    private void Try(Action action)
    {
        try
        {
            action();
            _failing = false;
        }
        catch (Exception ex)
        {
            // Once per problem: every 15 seconds would flood the log.
            if (!_failing) logger.LogError(ex, "Reading or saving system information failed");
            _failing = true;
        }
    }
}
