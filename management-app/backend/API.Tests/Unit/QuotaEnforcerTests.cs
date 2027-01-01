using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using API.Models;
using API.Services;
using API.Services.Xray;
using API.Storage;
using API.Tests.Fakes;
using API.Tests.Integration;

namespace API.Tests.Unit;

public sealed class QuotaEnforcerTests : IDisposable
{
    private readonly FakeXrayClient _xray = new();
    private readonly CustomWebApplicationFactory _factory;
    private readonly UserRepository _users;
    private readonly QuotaEnforcerService _enforcer;

    public QuotaEnforcerTests()
    {
        _factory = new CustomWebApplicationFactory { TestServices = s => s.AddSingleton<IXrayClient>(_xray) }.WithProfiles("vless-reality");
        _users = _factory.Services.GetRequiredService<UserRepository>();
        _enforcer = new QuotaEnforcerService(_users, _factory.Services.GetRequiredService<UsageRepository>(),
            _factory.Services.GetRequiredService<XrayRuntime>(), NullLogger<QuotaEnforcerService>.Instance);
    }

    public void Dispose() => _factory.Dispose();

    private async Task AddAsync(string id, DateOnly? expiry = null, long? quota = null)
    {
        await _users.AddAsync(new User { Id = id, Name = id, Secret = id, Expiry = expiry, Quota = quota, Enabled = true });
        await _factory.Services.GetRequiredService<XrayRuntime>().SyncAsync((id, id));
    }

    [Fact]
    public async Task DisablesUsersWhoReachedALimit_AndOnlyThem()
    {
        await AddAsync("expired", expiry: new DateOnly(2020, 1, 1));
        await AddAsync("used-up", quota: 100);
        await AddAsync("within", expiry: new DateOnly(2100, 1, 1), quota: 1_000);
        foreach (var id in new[] { "used-up", "within" })
            await _factory.Services.GetRequiredService<UsageRepository>().AppendAsync(
                new UsageRecord { UserId = id, Date = DateTime.UtcNow.ToString("O"), Uplink = 0, Downlink = 0, Total = 100 });

        await _enforcer.EnforceAsync();

        Assert.Equal(["within"], (await _users.GetAllAsync()).Where(u => u.Enabled).Select(u => u.Id));
        Assert.Equal(["within"], _xray.Secrets);
    }

    [Fact]
    public async Task AUserWhoCouldNotBeDisabledCompletely_IsTriedAgain()
    {
        await AddAsync("a", expiry: new DateOnly(2020, 1, 1));
        await AddAsync("b", expiry: new DateOnly(2020, 1, 1));
        // A folder in the place of the temporary file makes writing Xray's config fail.
        var blocked = Directory.CreateDirectory(Path.Combine(_factory.RuntimeDir, "config.json.tmp"));
        await _enforcer.EnforceAsync();
        // The problem with the first one doesn't keep the second one enabled.
        Assert.DoesNotContain(await _users.GetAllAsync(), u => u.Enabled);
        Assert.Equal(["a", "b"], _xray.Secrets.Order());
        blocked.Delete();

        await _enforcer.EnforceAsync();

        Assert.Empty(_xray.Secrets);
    }
}
