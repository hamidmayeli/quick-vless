using API.Models;
using API.Services.Xray;
using API.Storage;

namespace API.Services;

public sealed class QuotaEnforcerService(
    UserRepository userRepo,
    UsageRepository usageRepo,
    XrayRuntime runtime,
    ILogger<QuotaEnforcerService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            await Task.Delay(TimeSpan.FromSeconds(300), stoppingToken);
            await EnforceAsync();
        }
    }

    public async Task EnforceAsync()
    {
        // First, so that a user who couldn't be disabled completely last time doesn't have to wait for the rest.
        await TryAsync(runtime.RetryAsync);
        await TryAsync(async () =>
        {
            var totals = await usageRepo.GetCumulativeTotalsByUserAsync();
            var today = DateOnly.FromDateTime(DateTime.UtcNow);
            foreach (var user in (await userRepo.GetAllAsync()).Where(u => LimitReached(u, totals, today) is not null))
                // One at a time: a problem with one user must not keep the others connected.
                await TryAsync(() => DisableAsync(user.Id, totals, today));
        });
    }

    private async Task DisableAsync(string id, IReadOnlyDictionary<string, long> totals, DateOnly today)
    {
        string? reason = null;
        var user = await userRepo.UpdateAsync(id, stored =>
        {
            // Checked again: an admin may have just raised the limit.
            reason = LimitReached(stored, totals, today);
            if (reason is not null) stored.Enabled = false;
        });
        if (user is null || reason is null) return;
        logger.LogInformation("User {Name} ({Id}) {Reason}. Disabled.", user.Name, user.Id, reason);
        await runtime.SyncAsync((user.Id, user.Secret));
    }

    /// <summary>Null for a user who is within the limits, or already disabled.</summary>
    private static string? LimitReached(User user, IReadOnlyDictionary<string, long> totals, DateOnly today)
    {
        if (!user.Enabled) return null;
        if (today >= user.Expiry) return $"expired on {user.Expiry:yyyy-MM-dd}";
        if (totals.TryGetValue(user.Id, out var total) && total >= user.Quota) return $"exceeded the quota ({total}/{user.Quota} bytes)";
        return null;
    }

    private async Task TryAsync(Func<Task> action)
    {
        try
        {
            await action();
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Quota enforcement failed");
        }
    }
}
