using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using API.Services;
using API.Tests.Fakes;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;

namespace API.Tests.Integration;

public sealed class SystemIntegrationTests : IDisposable
{
    private readonly CustomWebApplicationFactory _factory = new();

    public void Dispose() => _factory.Dispose();

    private Task<HttpClient> SuperAsync() => TestAuth.CreateSuperAdminClientAsync(_factory);

    [Fact]
    public async Task System_IsForSuperAdminsOnly()
    {
        var super = await SuperAsync();
        var admin = await TestAuth.CreateAdminClientAsync(_factory, super, "alice");

        Assert.Equal(HttpStatusCode.Unauthorized, (await _factory.CreateClient().GetAsync("/api/v1/system")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await admin.GetAsync("/api/v1/system")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await super.GetAsync("/api/v1/system")).StatusCode);
    }

    [Fact]
    public async Task System_ReturnsTheFirstSampleSoonAfterStart()
    {
        _factory.SeedFile("net_dev", "  eth0: 1 1 0 0 0 0 0 0 1 1 0 0 0 0 0 0\n");
        var super = await SuperAsync();
        JsonElement body = default;
        for (var i = 0; i < 50; i++)
        {
            body = await super.GetFromJsonAsync<JsonElement>("/api/v1/system?range=15m");
            if (body.GetProperty("current").ValueKind != JsonValueKind.Null) break;
            await Task.Delay(200);
        }

        var current = body.GetProperty("current");
        Assert.InRange(current.GetProperty("cpu_percent").GetDouble(), 0, 100);
        Assert.InRange(current.GetProperty("memory_used").GetInt64(), 1, current.GetProperty("memory_total").GetInt64());
        Assert.Equal(0, current.GetProperty("received_bytes").GetInt64());
        Assert.True(body.GetProperty("network_available").GetBoolean());
        Assert.True(body.GetProperty("host").GetProperty("cores").GetInt32() > 0);
        Assert.Equal(60, body.GetProperty("points").GetArrayLength());
        Assert.NotEmpty(Directory.GetFiles(Path.Combine(_factory.DataDir, "system_history")));
    }

    [Fact]
    public async Task System_LeavesSamplesFromTheFutureOutOfTheTotals()
    {
        var now = DateTimeOffset.UtcNow;
        string Line(DateTimeOffset time, int bytes) => $"{time.ToUnixTimeSeconds()},15,1,1,1,1,1,{bytes},{bytes}\n";
        _factory.SeedFile($"system_history/{now:yyyyMMdd}.csv", Line(now.AddMinutes(-5), 100) + Line(now.AddMinutes(50), 999));
        var super = await SuperAsync();

        JsonElement body = default;
        for (var i = 0; i < 50; i++)
        {
            body = await super.GetFromJsonAsync<JsonElement>("/api/v1/system?range=1h");
            if (body.GetProperty("received_total").GetInt64() > 0) break;
            await Task.Delay(100);
        }
        Assert.Equal(100, body.GetProperty("received_total").GetInt64());
        Assert.Equal(100, body.GetProperty("sent_total").GetInt64());
    }

    [Fact]
    public async Task System_OffersOnlyPeriodsWithinTheKeptHistory()
    {
        _factory.Settings["System:HistoryDays"] = "1";
        var super = await SuperAsync();

        var body = await super.GetFromJsonAsync<JsonElement>("/api/v1/system");
        Assert.Equal("1h", body.GetProperty("range").GetString());
        Assert.Equal(["15m", "1h", "6h", "12h", "1d"], body.GetProperty("ranges").EnumerateArray().Select(r => r.GetString()));
        Assert.Equal(HttpStatusCode.BadRequest, (await super.GetAsync("/api/v1/system?range=7d")).StatusCode);
    }

    [Theory]
    [InlineData(TestProfiles.Reality, false)]
    [InlineData(TestProfiles.WebSocket, true)]
    public async Task System_ReportsXrayAndTheCertificateOfTheActiveProfile(string profile, bool hasCertificate)
    {
        _factory.WithProfiles(profile);
        _factory.TestServices = s => s.AddSingleton<IXrayClient>(new FakeXrayClient());
        var super = await SuperAsync();
        var expires = DateTimeOffset.UtcNow.AddDays(62);
        var catalogProfile = API.Services.Xray.XrayProfileCatalog.Load(profile, Path.Combine(_factory.ProfilesDir, profile));
        if (hasCertificate)
        {
            using var key = RSA.Create(2048);
            using var certificate = new CertificateRequest("CN=vpn.example.com", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1)
                .CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), expires);
            var path = catalogProfile.Config!["inbounds"]![0]!["streamSettings"]!["tlsSettings"]!["certificates"]![0]!["certificateFile"]!.GetValue<string>();
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            await File.WriteAllTextAsync(path, certificate.ExportCertificatePem());
        }

        var xray = (await super.GetFromJsonAsync<JsonElement>("/api/v1/system")).GetProperty("xray");
        Assert.True(xray.GetProperty("running").GetBoolean());
        Assert.Equal(profile, xray.GetProperty("profile").GetString());
        if (hasCertificate)
            Assert.Equal(expires.ToUnixTimeSeconds(), xray.GetProperty("certificate").GetProperty("expires_at").GetDateTimeOffset().ToUnixTimeSeconds());
        else
            Assert.Equal(JsonValueKind.Null, xray.GetProperty("certificate").ValueKind);
    }
}
