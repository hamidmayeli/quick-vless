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
        // Loading a month of history takes a moment; don't hold up the start of the app.
        await Task.Yield();
        Try(() => history.Load(DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
        Try(() => reader.Read(0));

        // An early first sample, so the page has something to show right after a start.
        await Task.Delay(TimeSpan.FromSeconds(1), stoppingToken);
        Sample(DateTimeOffset.UtcNow.ToUnixTimeSeconds());

        long last = 0;
        while (!stoppingToken.IsCancellationRequested)
        {
            // On the clock's quarter minutes, so that every 15-second chart point gets exactly one sample.
            const long step = SystemInfoOptions.SampleSeconds * 1000;
            var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var next = (now / step + 1) * step;
            // The timer can fire slightly early.
            if (next == last) next += step;
            last = next;
            await Task.Delay(TimeSpan.FromMilliseconds(next - now), stoppingToken);
            Sample(next / 1000);
        }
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
