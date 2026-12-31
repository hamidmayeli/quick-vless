using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using API.Models;
using API.Services;
using API.Services.Xray;

namespace API.Tests.Integration;

public sealed class BackupIntegrationTests : IDisposable
{
    private const string BackupUrl = "/api/v1/backup";
    private const string SecretA = "11111111-1111-4111-8111-111111111111";
    private const string SecretB = "22222222-2222-4222-8222-222222222222";
    private const string DisabledSecret = "33333333-3333-4333-8333-333333333333";

    private const string Users = $$"""
        [
          { "id": "a", "name": "Restored", "secret": "{{SecretA}}", "enabled": true, "created_by": "root" },
          { "id": "b", "name": "Off", "secret": "{{DisabledSecret}}", "enabled": false }
        ]
        """;
    private const string Admins = """
        [{ "username": "root", "role": "super_admin", "password_hash": "aGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGg=", "password_salt": "c2FsdA==",
           "refresh_tokens": [{ "token": "old-session", "expiry": "2099-01-01T00:00:00Z" }] }]
        """;
    private const string UsageLine = "a,2026-09-01T00:00:00Z,0,0,42\n";

    private readonly FakeXrayClient _xray = new();
    private readonly FakeConfigTester _tester = new();
    private readonly CustomWebApplicationFactory _factory;
    private readonly HttpClient _super;

    public BackupIntegrationTests()
    {
        _factory = CreateFactory().WithProfiles();
        _super = TestAuth.CreateSuperAdminClientAsync(_factory).GetAwaiter().GetResult();
    }

    public void Dispose() => _factory.Dispose();

    private CustomWebApplicationFactory CreateFactory() => new()
    {
        TestServices = services =>
        {
            services.AddSingleton<IXrayClient>(_xray);
            services.AddSingleton<IXrayConfigTester>(_tester);
        },
    };

    private string DataFile(string name) => Path.Combine(_factory.DataDir, name);
    private string RuntimeConfig() => File.ReadAllText(Path.Combine(_factory.RuntimeDir, "config.json"));

    private static byte[] Zip(params (string Name, string Content)[] entries)
    {
        using var buffer = new MemoryStream();
        using (var zip = new ZipArchive(buffer, ZipArchiveMode.Create, leaveOpen: true))
            foreach (var (name, content) in entries)
            {
                using var writer = new StreamWriter(zip.CreateEntry(name).Open());
                writer.Write(content);
            }
        return buffer.ToArray();
    }

    private static byte[] ValidZip() =>
        Zip(("users.json", Users), ("admins.json", Admins), ("usage_history/20260901.csv", UsageLine));

    private static Task<HttpResponseMessage> ImportAsync(HttpClient client, byte[] zip)
    {
        var content = new ByteArrayContent(zip);
        content.Headers.ContentType = new MediaTypeHeaderValue("application/zip");
        return client.PostAsync(BackupUrl, content);
    }

    private static async Task<Dictionary<string, string>> ReadZipAsync(HttpResponseMessage response)
    {
        using var zip = new ZipArchive(await response.Content.ReadAsStreamAsync());
        return zip.Entries.ToDictionary(e => e.FullName, e =>
        {
            using var reader = new StreamReader(e.Open());
            return reader.ReadToEnd();
        });
    }

    private async Task<User> CreateEnabledUserAsync(string name)
    {
        var response = await _super.PostAsJsonAsync("/api/v1/users", new { name, single_connection = false, enabled = true });
        var json = await response.Content.ReadFromJsonAsync<JsonElement>();
        return new User { Id = json.GetProperty("id").GetString()!, Name = name, Secret = json.GetProperty("secret").GetString()! };
    }

    [Fact]
    public async Task Backup_NormalAdminGets403_AnonymousGets401()
    {
        var alice = await TestAuth.CreateAdminClientAsync(_factory, _super, "alice");
        var anonymous = _factory.CreateClient();

        Assert.Equal(HttpStatusCode.Forbidden, (await alice.GetAsync(BackupUrl)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await ImportAsync(alice, ValidZip())).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync(BackupUrl)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await ImportAsync(anonymous, ValidZip())).StatusCode);
    }

    [Fact]
    public async Task Export_DownloadsEveryDataFileAsOneZip()
    {
        var user = await CreateEnabledUserAsync("Alice");
        _factory.SeedFile("usage_history/20260901.csv", UsageLine);
        _factory.SeedFile("usage_history/20260902.csv", "second day\n");

        var response = await _super.GetAsync(BackupUrl);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/zip", response.Content.Headers.ContentType?.MediaType);
        Assert.Matches(@"^easy-xray-backup-\d{8}-\d{6}\.zip$", response.Content.Headers.ContentDisposition?.FileName);
        Assert.True(response.Headers.CacheControl?.NoStore);
        var files = await ReadZipAsync(response);
        Assert.Equal(["admins.json", "settings.json", "usage_history/20260901.csv", "usage_history/20260902.csv", "users.json"], files.Keys.Order());
        Assert.Contains(user.Secret, files["users.json"]);
        Assert.Contains("password_hash", files["admins.json"]);
        Assert.Contains(TestProfiles.Reality, files["settings.json"]);
        Assert.Equal(UsageLine, files["usage_history/20260901.csv"]);
    }

    [Fact]
    public async Task Export_LeavesOutLoginSessions()
    {
        var files = await ReadZipAsync(await _super.GetAsync(BackupUrl));

        Assert.Equal(0, SessionCount(files["admins.json"]));
        // The live file keeps them: exporting must not sign anyone out.
        Assert.Equal(1, SessionCount(await File.ReadAllTextAsync(DataFile("admins.json"))));

        static int SessionCount(string admins) =>
            JsonElement.Parse(admins)[0].GetProperty("refresh_tokens").GetArrayLength();
    }

    [Fact]
    public async Task Import_ReplacesEveryFile()
    {
        await CreateEnabledUserAsync("Current");
        _factory.SeedFile("usage_history/20260815.csv", "current usage\n");

        var response = await ImportAsync(_super, ValidZip());

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(2, body.GetProperty("users").GetInt32());
        Assert.Equal(1, body.GetProperty("admins").GetInt32());
        Assert.Equal(1, body.GetProperty("usage_files").GetInt32());
        var users = await File.ReadAllTextAsync(DataFile("users.json"));
        Assert.Contains("Restored", users);
        Assert.DoesNotContain("Current", users);
        Assert.Contains("root", await File.ReadAllTextAsync(DataFile("admins.json")));
        var usage = Assert.Single(Directory.GetFiles(DataFile("usage_history")));
        Assert.Equal("20260901.csv", Path.GetFileName(usage));
        Assert.Equal(UsageLine, await File.ReadAllTextAsync(usage));
        Assert.Single(Directory.GetDirectories(_factory.DataDir, "usage_history*"));
    }

    [Fact]
    public async Task Import_AdminAlsoInTheBackup_StaysSignedIn()
    {
        static string Tokens(string admins) => JsonElement.Parse(admins)[0].GetProperty("refresh_tokens").GetRawText();
        var before = Tokens(await File.ReadAllTextAsync(DataFile("admins.json")));
        var zip = Zip(("users.json", Users), ("admins.json", Admins.Replace("root", TestAuth.SuperAdmin.ToUpperInvariant())));

        Assert.Equal(HttpStatusCode.OK, (await ImportAsync(_super, zip)).StatusCode);

        // The current session is kept; the one in the backup is not revived.
        Assert.Equal(before, Tokens(await File.ReadAllTextAsync(DataFile("admins.json"))));
        Assert.Equal(HttpStatusCode.OK, (await _super.GetAsync("/api/v1/users")).StatusCode);
    }

    [Fact]
    public async Task Import_AdminNotInTheBackup_IsSignedOut()
    {
        await ImportAsync(_super, ValidZip());

        Assert.DoesNotContain("old-session", await File.ReadAllTextAsync(DataFile("admins.json")));
        Assert.Equal(HttpStatusCode.Unauthorized, (await _super.GetAsync("/api/v1/users")).StatusCode);
    }

    [Fact]
    public async Task ExportThenImport_AcceptsAUserWithoutAName()
    {
        await CreateEnabledUserAsync("");

        var response = await ImportAsync(_super, await _super.GetByteArrayAsync(BackupUrl));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Import_RegeneratesTheXrayConfigAndUpdatesTheRunningXray()
    {
        var current = await CreateEnabledUserAsync("Current");
        var hash = await File.ReadAllTextAsync(Path.Combine(_factory.RuntimeDir, "structure.sha256"));
        _xray.Calls.Clear();

        await ImportAsync(_super, ValidZip());

        Assert.Contains(SecretA, RuntimeConfig());
        Assert.DoesNotContain(current.Secret, RuntimeConfig());
        Assert.DoesNotContain(DisabledSecret, RuntimeConfig());
        Assert.Equal(new[] { ("remove", current.Secret), ("add", SecretA) }, _xray.Calls);
        // Only the clients changed, so Xray must not be told to restart.
        Assert.Equal(hash, await File.ReadAllTextAsync(Path.Combine(_factory.RuntimeDir, "structure.sha256")));
    }

    [Fact]
    public async Task ExportThenImport_RestoresTheExportedState()
    {
        var kept = await CreateEnabledUserAsync("Kept");
        _factory.SeedFile("usage_history/20260901.csv", UsageLine);
        var zip = await _super.GetByteArrayAsync(BackupUrl);
        var added = await CreateEnabledUserAsync("AddedLater");
        await _super.DeleteAsync($"/api/v1/users/{kept.Id}");

        var response = await ImportAsync(_super, zip);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains(kept.Secret, RuntimeConfig());
        Assert.DoesNotContain(added.Secret, RuntimeConfig());
        var super = await TestAuth.CreateSuperAdminClientAsync(_factory);
        var users = await super.GetFromJsonAsync<JsonElement>("/api/v1/users");
        Assert.Equal("Kept", Assert.Single(users.EnumerateArray()).GetProperty("name").GetString());
    }

    private static byte[] ZipWithSettings(string settings) =>
        Zip(("users.json", Users), ("admins.json", Admins), ("settings.json", settings));

    private static string Settings(string profile) =>
        $$"""{ "xray_active_profile": "{{profile}}", "domain_override": "vpn.restored.test" }""";

    [Fact]
    public async Task Import_SwitchesToTheProfileAndDomainFromTheBackup()
    {
        var response = await ImportAsync(_super, ZipWithSettings(Settings(TestProfiles.WebSocket)));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(JsonValueKind.Null, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("warning").ValueKind);
        Assert.Contains("\"vless-cf\"", RuntimeConfig());
        Assert.Contains(SecretA, RuntimeConfig());
        var settings = await File.ReadAllTextAsync(DataFile("settings.json"));
        Assert.Contains(TestProfiles.WebSocket, settings);
        Assert.Contains("vpn.restored.test", settings);
        Assert.Contains("type=ws", await _factory.CreateClient().GetStringAsync("/api/v1/config/a"));
    }

    [Theory]
    [InlineData("not-on-this-server")]
    [InlineData(TestProfiles.Broken)]
    public async Task Import_ProfileNotUsableHere_KeepsTheCurrentOneAndWarns(string profile)
    {
        var response = await ImportAsync(_super, ZipWithSettings(Settings(profile)));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains(profile, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("warning").GetString());
        Assert.Contains("\"vless-in\"", RuntimeConfig());
        Assert.Contains(SecretA, RuntimeConfig());
        var settings = await File.ReadAllTextAsync(DataFile("settings.json"));
        Assert.Contains(TestProfiles.Reality, settings);
        Assert.Contains("vpn.restored.test", settings);
    }

    [Fact]
    public async Task Import_WithoutSettings_KeepsTheCurrentSettings()
    {
        await _super.PutAsJsonAsync("/api/v1/settings", new { domain_override = "vpn.current.test" });

        await ImportAsync(_super, ValidZip());

        var settings = await File.ReadAllTextAsync(DataFile("settings.json"));
        Assert.Contains("vpn.current.test", settings);
        Assert.Contains(TestProfiles.Reality, settings);
    }

    [Fact]
    public async Task Import_InvalidDomainOverride_Returns400()
    {
        var response = await ImportAsync(_super, ZipWithSettings("""{ "domain_override": "https://evil.test/path" }"""));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Contains("domain override", (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString());
    }

    [Fact]
    public async Task Import_ProfileRejectedByXray_KeepsTheCurrentOneAndWarns()
    {
        _tester.Result = new XrayConfigTestResult(false, "Failed to start: bad inbound");

        var response = await ImportAsync(_super, ZipWithSettings(Settings(TestProfiles.WebSocket)));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains("bad inbound", (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("warning").GetString());
        Assert.Contains("\"vless-in\"", RuntimeConfig());
        Assert.Contains(SecretA, RuntimeConfig());
    }

    [Fact]
    public async Task Import_CurrentProfileEditedOnDisk_DoesNotApplyTheEditUnconfirmed()
    {
        TestProfiles.Write(_factory.ProfilesDir, TestProfiles.Reality,
            TestProfiles.RealityConfig.Replace("a1b2c3d4", "ed17ed00"), TestProfiles.RealityTemplate);

        await ImportAsync(_super, ZipWithSettings(Settings("not-on-this-server")));

        Assert.DoesNotContain("ed17ed00", RuntimeConfig());
        Assert.Contains(SecretA, RuntimeConfig());
    }

    [Fact]
    public async Task Import_CurrentProfileUnusable_StillPutsTheUsersInTheXrayConfig()
    {
        Directory.Delete(Path.Combine(_factory.ProfilesDir, TestProfiles.Reality), recursive: true);

        await ImportAsync(_super, ValidZip());

        Assert.Contains(SecretA, RuntimeConfig());
    }

    [Fact]
    public async Task Import_XrayDoesNotRestartWithTheNewProfile_RollsBackTheProfileAndWarns()
    {
        var monitor = new FakeRestartMonitor();
        using var factory = CreateFactory().WithProfiles();
        var fakes = factory.TestServices!;
        factory.TestServices = services => { fakes(services); services.AddSingleton<IXrayRestartMonitor>(monitor); };
        var super = await TestAuth.CreateSuperAdminClientAsync(factory);
        monitor.Rejected = true;

        var response = await ImportAsync(super, ZipWithSettings(Settings(TestProfiles.WebSocket)));

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains("did not confirm", (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("warning").GetString());
        Assert.Contains(TestProfiles.Reality, await File.ReadAllTextAsync(Path.Combine(factory.DataDir, "settings.json")));
        // The rollback restores the config from before the import, so the imported users must be put in again.
        var config = await File.ReadAllTextAsync(Path.Combine(factory.RuntimeDir, "config.json"));
        Assert.Contains("\"vless-in\"", config);
        Assert.Contains(SecretA, config);
        // Still shown on the Profiles page.
        Assert.Contains("did not confirm", factory.Services.GetRequiredService<XrayRuntime>().LastError);
    }

    [Fact]
    public async Task Import_FolderEntriesAreIgnored()
    {
        var zip = Zip(("users.json", Users), ("admins.json", Admins), ("usage_history/", ""));

        Assert.Equal(HttpStatusCode.OK, (await ImportAsync(_super, zip)).StatusCode);
    }

    public static TheoryData<string, string, string, string?> InvalidBackups => new()
    {
        { "users.json is missing", "", Admins, null },
        { "admins.json is missing", Users, "", null },
        { "users.json is not valid", "{ not json", Admins, null },
        { "users.json is not valid", "null", Admins, null },
        { "users.json is not valid", "[null]", Admins, null },
        { "without an id", $$"""[{ "id": "", "name": "x", "secret": "{{SecretA}}" }]""", Admins, null },
        { "without a name", $$"""[{ "id": "a", "name": null, "secret": "{{SecretA}}" }]""", Admins, null },
        { "invalid secret", """[{ "id": "a", "name": "x", "secret": "this-is-neither-a-uuid-nor-short-enough" }]""", Admins, null },
        { "same id", $$"""[{ "id": "a", "name": "x", "secret": "{{SecretA}}" }, { "id": "a", "name": "y", "secret": "{{SecretB}}" }]""", Admins, null },
        { "same secret", $$"""[{ "id": "a", "name": "x", "secret": "{{SecretA}}" }, { "id": "b", "name": "y", "secret": "{{SecretA}}" }]""", Admins, null },
        { "invalid password", Users, """[{ "username": "root", "role": "super_admin", "password_hash": "h", "password_salt": "s" }]""", null },
        // An empty or pending super admin would let the next visitor take the server over.
        { "super admin with a password", Users, "[]", null },
        { "super admin with a password", Users, """[{ "username": "root", "password_hash": "aGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGg=", "password_salt": "c2FsdA==" }]""", null },
        { "super admin with a password", Users, """[{ "username": "root", "role": "super_admin" }]""", null },
        { "without a username", Users, """[{ "username": " ", "role": "super_admin", "password_hash": "aGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGg=", "password_salt": "c2FsdA==" }]""", null },
        { "same username", Users, """[{ "username": "root", "role": "super_admin", "password_hash": "aGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGg=", "password_salt": "c2FsdA==" }, { "username": "ROOT" }]""", null },
        { "Unexpected file", Users, Admins, "notes.txt" },
        { "Unexpected file", Users, Admins, "../20260901.csv" },
        { "Unexpected file", Users, Admins, "usage_history/../../evil.csv" },
        { "Unexpected file", Users, Admins, "usage_history/notes.csv" },
        { "more than once", Users, Admins, "users.json" },
        { "settings.json is not valid", Users, Admins, "settings.json" },
    };

    [Theory]
    [MemberData(nameof(InvalidBackups))]
    public async Task Import_InvalidBackup_Returns400AndChangesNothing(string expected, string users, string admins, string? extra)
    {
        var before = await File.ReadAllTextAsync(DataFile("admins.json"));
        var entries = new List<(string, string)>();
        if (users != "") entries.Add(("users.json", users));
        if (admins != "") entries.Add(("admins.json", admins));
        if (extra is not null) entries.Add((extra, "x"));

        var response = await ImportAsync(_super, Zip([.. entries]));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Contains(expected, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString());
        Assert.Equal(before, await File.ReadAllTextAsync(DataFile("admins.json")));
        Assert.False(File.Exists(DataFile("users.json")));
        Assert.Empty(Directory.GetDirectories(_factory.DataDir, "usage_history*"));
    }

    [Fact]
    public async Task Import_NotAZip_Returns400()
    {
        var response = await ImportAsync(_super, "hello"u8.ToArray());

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Contains("not a valid zip", (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString());
    }

    [Fact]
    public async Task Import_LegacyMode_RewritesTheLegacyConfig()
    {
        using var legacy = CreateFactory();
        var path = Path.Combine(legacy.DataDir, "nonexistent-config.json");
        legacy.SeedFile("nonexistent-config.json", """{ "inbounds": [{ "tag": "vless-in", "protocol": "vless", "settings": { "clients": [] } }] }""");
        var super = await TestAuth.CreateSuperAdminClientAsync(legacy);

        var response = await ImportAsync(super, ValidZip());

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains(SecretA, await File.ReadAllTextAsync(path));
    }

    private sealed class FakeXrayClient : IXrayClient
    {
        public List<(string Op, string Secret)> Calls { get; } = [];

        public Task<bool> AddUserAsync(User user, string tag, string flow)
        {
            Calls.Add(("add", user.Secret));
            return Task.FromResult(true);
        }

        public Task<bool> RemoveUserAsync(string userId, string secret, string tag)
        {
            Calls.Add(("remove", secret));
            return Task.FromResult(true);
        }

        public Task<bool> ProbeAsync() => Task.FromResult(true);
    }

    private sealed class FakeRestartMonitor : IXrayRestartMonitor
    {
        public bool Rejected { get; set; }
        public bool IsEnabled => true;

        public Task<bool> WaitForAsync(string structureHash, CancellationToken ct = default) => Task.FromResult(!Rejected);
    }

    private sealed class FakeConfigTester : IXrayConfigTester
    {
        public XrayConfigTestResult Result { get; set; } = new(true, null);

        public Task<XrayConfigTestResult> TestAsync(string configPath, CancellationToken ct = default) => Task.FromResult(Result);
    }
}
