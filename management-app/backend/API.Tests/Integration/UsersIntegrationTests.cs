using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using API.Services;
using API.Tests.Fakes;

namespace API.Tests.Integration;

public sealed class UsersIntegrationTests : IDisposable
{
    private readonly CustomWebApplicationFactory _factory = new();
    private readonly HttpClient _client;

    public UsersIntegrationTests()
    {
        // The bootstrap login makes this client the super admin.
        _client = TestAuth.CreateSuperAdminClientAsync(_factory).GetAwaiter().GetResult();
    }

    public void Dispose() => _factory.Dispose();

    [Fact]
    public async Task GetUsers_EmptyState_ReturnsEmptyArray()
    {
        var response = await _client.GetAsync("/api/v1/users");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var users = await response.Content.ReadFromJsonAsync<JsonElement[]>();
        Assert.Empty(users!);
    }

    [Fact]
    public async Task GetUsers_WithoutAuth_Returns401()
    {
        var noAuth = _factory.CreateClient();
        var response = await noAuth.GetAsync("/api/v1/users");

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task CreateUser_ValidRequest_Returns201WithUser()
    {
        var response = await _client.PostAsJsonAsync("/api/v1/users", new
        {
            name = "TestUser",
            quota = 50L * 1_073_741_824L,
            expiry = (string?)null,
            single_connection = false,
            enabled = false,
        });

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var user = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("TestUser", user.GetProperty("name").GetString());
        Assert.Equal(50L * 1_073_741_824L, user.GetProperty("quota").GetInt64());
        Assert.True(user.TryGetProperty("id", out var id) && !string.IsNullOrEmpty(id.GetString()));
    }

    private static string[] TagsOf(JsonElement user) =>
        [.. user.GetProperty("tags").EnumerateArray().Select(t => t.GetString()!)];

    private Task<HttpResponseMessage> CreateWithTagsAsync(params string?[] tags) =>
        _client.PostAsJsonAsync("/api/v1/users", new { name = "Tagged", single_connection = false, enabled = false, tags });

    [Fact]
    public async Task Tags_AreCleanedUpAndStored()
    {
        var response = await CreateWithTagsAsync(" family ", "", null, "VIP", "vip", "  ");

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal(["family", "VIP"], TagsOf(await response.Content.ReadFromJsonAsync<JsonElement>()));
        Assert.Equal(["family", "VIP"], TagsOf(Assert.Single((await _client.GetFromJsonAsync<JsonElement[]>("/api/v1/users"))!)));
    }

    [Fact]
    public async Task Tags_StayWhenLeftOut_AndCanBeReplacedAndRemoved()
    {
        var created = await (await CreateWithTagsAsync("family")).Content.ReadFromJsonAsync<JsonElement>();
        var url = $"/api/v1/users/{created.GetProperty("id").GetString()}";
        async Task<string[]> UpdateAsync(object change) =>
            TagsOf(await (await _client.PutAsJsonAsync(url, change)).Content.ReadFromJsonAsync<JsonElement>());

        Assert.Equal(["family"], await UpdateAsync(new { name = "Renamed" }));
        Assert.Equal(["work", "VIP"], await UpdateAsync(new { tags = new[] { "work", "VIP" } }));
        Assert.Empty(await UpdateAsync(new { tags = Array.Empty<string>() }));
    }

    [Fact]
    public async Task Tags_UserWithoutThem_HasAnEmptyList()
    {
        // Also how users look that were stored before tags existed.
        _factory.SeedFile("users.json", """[{ "id": "old", "name": "Old", "secret": "s", "enabled": false }]""");

        Assert.Empty(TagsOf(Assert.Single((await _client.GetFromJsonAsync<JsonElement[]>("/api/v1/users"))!)));
    }

    [Fact]
    public async Task Tags_TooManyOrTooLong_Return400AndChangeNothing()
    {
        string[] tooMany = [.. Enumerable.Range(1, 11).Select(i => $"tag{i}")];
        var tooLong = new string('x', 31);
        Assert.Equal(HttpStatusCode.Created, (await CreateWithTagsAsync(tooMany[..10])).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateWithTagsAsync(tooMany)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await CreateWithTagsAsync(tooLong)).StatusCode);

        var user = Assert.Single((await _client.GetFromJsonAsync<JsonElement[]>("/api/v1/users"))!);
        var update = await _client.PutAsJsonAsync($"/api/v1/users/{user.GetProperty("id").GetString()}", new { name = "Changed", tags = new[] { tooLong } });

        Assert.Equal(HttpStatusCode.BadRequest, update.StatusCode);
        user = Assert.Single((await _client.GetFromJsonAsync<JsonElement[]>("/api/v1/users"))!);
        Assert.Equal("Tagged", user.GetProperty("name").GetString());
        Assert.Equal(10, TagsOf(user).Length);
    }

    [Fact]
    public async Task CreateUser_AppearsInList()
    {
        await _client.PostAsJsonAsync("/api/v1/users", new
        {
            name = "ListUser",
            quota = (double?)null,
            expiry = (string?)null,
            single_connection = false,
            enabled = false,
        });

        var list = await _client.GetFromJsonAsync<JsonElement[]>("/api/v1/users");
        Assert.Contains(list!, u => u.GetProperty("name").GetString() == "ListUser");
    }

    [Fact]
    public async Task UpdateUser_ExistingUser_ReturnsUpdated()
    {
        var created = await CreateTestUser("OriginalName");
        var id = created.GetProperty("id").GetString()!;

        var response = await _client.PutAsJsonAsync($"/api/v1/users/{id}", new
        {
            name = "UpdatedName",
            quota = 100L * 1_073_741_824L,
            expiry = (string?)null,
            single_connection = false,
            enabled = false,
        });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var updated = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("UpdatedName", updated.GetProperty("name").GetString());
    }

    [Fact]
    public async Task UpdateUser_NonExistent_Returns404()
    {
        var response = await _client.PutAsJsonAsync("/api/v1/users/nonexistent-id", new
        {
            name = "X",
            quota = (double?)null,
            expiry = (string?)null,
            single_connection = false,
            enabled = false,
        });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task DeleteUser_ExistingUser_Returns204AndRemoves()
    {
        var created = await CreateTestUser("DeleteMe");
        var id = created.GetProperty("id").GetString()!;

        var delete = await _client.DeleteAsync($"/api/v1/users/{id}");
        Assert.Equal(HttpStatusCode.NoContent, delete.StatusCode);

        var list = await _client.GetFromJsonAsync<JsonElement[]>("/api/v1/users");
        Assert.DoesNotContain(list!, u => u.GetProperty("id").GetString() == id);
    }

    [Fact]
    public async Task UpdateUser_LeavesOutQuotaAndExpiry_KeepsThem()
    {
        var id = await CreateLimitedUserAsync();

        // What the Enable and Disable buttons send.
        var response = await _client.PutAsJsonAsync($"/api/v1/users/{id}", new { enabled = true });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var stored = Assert.Single((await _client.GetFromJsonAsync<JsonElement[]>("/api/v1/users"))!);
        Assert.True(stored.GetProperty("enabled").GetBoolean());
        Assert.Equal(10_737_418_240, stored.GetProperty("quota").GetInt64());
        Assert.Equal("2030-01-01", stored.GetProperty("expiry").GetString());
    }

    [Fact]
    public async Task UpdateUser_QuotaAndExpiryNull_RemovesThem()
    {
        var id = await CreateLimitedUserAsync();

        // What the edit form sends when both fields are cleared.
        var response = await _client.PutAsJsonAsync($"/api/v1/users/{id}", new { quota = (long?)null, expiry = (string?)null });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var stored = Assert.Single((await _client.GetFromJsonAsync<JsonElement[]>("/api/v1/users"))!);
        Assert.Equal(JsonValueKind.Null, stored.GetProperty("quota").ValueKind);
        Assert.Equal(JsonValueKind.Null, stored.GetProperty("expiry").ValueKind);
        Assert.Equal("Limited", stored.GetProperty("name").GetString());
    }

    [Theory]
    [InlineData(true, "add")]
    [InlineData(false, "remove")]
    public async Task UpdateUser_RetryAfterXrayConfigCouldNotBeWritten_StillReachesXray(bool enabled, string operation)
    {
        var xray = new FakeXrayClient();
        using var factory = new CustomWebApplicationFactory { TestServices = s => s.AddSingleton<IXrayClient>(xray) }.WithProfiles("vless-reality");
        var client = await TestAuth.CreateSuperAdminClientAsync(factory);
        var user = await TestAuth.CreateUserAsync(client, "Alice", enabled: !enabled);
        var url = $"/api/v1/users/{user.GetProperty("id").GetString()}";
        // A folder in the place of the temporary file makes the write fail.
        var blocked = Path.Combine(factory.RuntimeDir, "config.json.tmp");
        Directory.CreateDirectory(blocked);
        xray.Calls.Clear();

        var first = await TryPutAsync();
        Assert.NotEqual(HttpStatusCode.OK, first);
        Assert.Empty(xray.Calls);
        Directory.Delete(blocked);

        Assert.Equal(HttpStatusCode.OK, await TryPutAsync());
        Assert.NotEmpty(xray.Calls);
        Assert.All(xray.Calls, call => Assert.Equal((operation, user.GetProperty("secret").GetString()), (call.Op, call.Secret)));

        // The test server passes an unhandled exception on instead of answering 500.
        async Task<HttpStatusCode> TryPutAsync()
        {
            try { return (await client.PutAsJsonAsync(url, new { enabled })).StatusCode; }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { return HttpStatusCode.InternalServerError; }
        }
    }

    [Fact]
    public async Task DeletedUser_IsNeverLeftInXray()
    {
        var xray = new FakeXrayClient();
        using var factory = new CustomWebApplicationFactory { TestServices = s => s.AddSingleton<IXrayClient>(xray) }.WithProfiles("vless-reality");
        var client = await TestAuth.CreateSuperAdminClientAsync(factory);

        // Edited, or given a new secret, at the moment they are deleted.
        for (var i = 0; i < 60; i++)
        {
            var user = await TestAuth.CreateUserAsync(client, "Alice", enabled: true);
            var id = user.GetProperty("id").GetString();
            await client.PutAsJsonAsync($"/api/v1/users/{id}", new { single_connection = true });
            await Task.WhenAll(
                client.PutAsJsonAsync($"/api/v1/users/{id}", new { name = "Renamed" }),
                client.GetAsync($"/api/v1/config/{id}"),
                client.DeleteAsync($"/api/v1/users/{id}"));
        }

        Assert.Empty(xray.Secrets);
    }

    [Fact]
    public async Task DeleteUser_AfterAHalfFailedDisable_RemovesThemFromXray()
    {
        var xray = new FakeXrayClient();
        using var factory = new CustomWebApplicationFactory { TestServices = s => s.AddSingleton<IXrayClient>(xray) }.WithProfiles("vless-reality");
        var client = await TestAuth.CreateSuperAdminClientAsync(factory);
        var user = await TestAuth.CreateUserAsync(client, "Alice", enabled: true);
        var url = $"/api/v1/users/{user.GetProperty("id").GetString()}";

        xray.Result = XrayResult.Failed;
        Assert.Equal(HttpStatusCode.InternalServerError, (await client.PutAsJsonAsync(url, new { enabled = false })).StatusCode);
        Assert.NotEmpty(xray.Secrets);
        xray.Result = XrayResult.Done;

        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync(url)).StatusCode);
        Assert.Empty(xray.Secrets);
    }

    private async Task<string> CreateLimitedUserAsync()
    {
        var response = await _client.PostAsJsonAsync("/api/v1/users", new
        {
            name = "Limited",
            quota = 10_737_418_240,
            expiry = "2030-01-01",
            single_connection = false,
            enabled = false,
        });
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
    }

    [Fact]
    public async Task DeleteUser_NonExistent_Returns404()
    {
        var response = await _client.DeleteAsync("/api/v1/users/nonexistent-id");
        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task CreateUser_SetsCreatedByToCaller()
    {
        var alice = await TestAuth.CreateAdminClientAsync(_factory, _client, "alice");

        var bySuper = await TestAuth.CreateUserAsync(_client, "SuperUser");
        var byAlice = await TestAuth.CreateUserAsync(alice, "AliceUser");

        Assert.Equal(TestAuth.SuperAdmin, bySuper.GetProperty("created_by").GetString());
        Assert.Equal("alice", byAlice.GetProperty("created_by").GetString());
    }

    [Fact]
    public async Task NormalAdmin_ListUsers_ReturnsOnlyOwnUsers()
    {
        var alice = await TestAuth.CreateAdminClientAsync(_factory, _client, "alice");
        var bob = await TestAuth.CreateAdminClientAsync(_factory, _client, "bob");
        await TestAuth.CreateUserAsync(_client, "SuperUser");
        await TestAuth.CreateUserAsync(alice, "AliceUser");
        await TestAuth.CreateUserAsync(bob, "BobUser");

        var aliceList = await alice.GetFromJsonAsync<JsonElement[]>("/api/v1/users");
        var bobList = await bob.GetFromJsonAsync<JsonElement[]>("/api/v1/users");

        Assert.Equal("AliceUser", Assert.Single(aliceList!).GetProperty("name").GetString());
        Assert.Equal("BobUser", Assert.Single(bobList!).GetProperty("name").GetString());
    }

    [Fact]
    public async Task SuperAdmin_ListUsers_ReturnsAllUsersIncludingOtherAdmins()
    {
        var alice = await TestAuth.CreateAdminClientAsync(_factory, _client, "alice");
        await TestAuth.CreateUserAsync(_client, "SuperUser");
        await TestAuth.CreateUserAsync(alice, "AliceUser");

        var list = await _client.GetFromJsonAsync<JsonElement[]>("/api/v1/users");

        Assert.Equal(
            new[] { "AliceUser", "SuperUser" },
            list!.Select(u => u.GetProperty("name").GetString()).Order().ToArray());
    }

    [Fact]
    public async Task NormalAdmin_UpdateOtherAdminsUser_Returns404AndLeavesUserUnchanged()
    {
        var alice = await TestAuth.CreateAdminClientAsync(_factory, _client, "alice");
        var bob = await TestAuth.CreateAdminClientAsync(_factory, _client, "bob");
        var bobUser = await TestAuth.CreateUserAsync(bob, "BobUser");
        var id = bobUser.GetProperty("id").GetString()!;

        var response = await alice.PutAsJsonAsync($"/api/v1/users/{id}", new { name = "Hijacked", enabled = true });

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var stored = Assert.Single((await bob.GetFromJsonAsync<JsonElement[]>("/api/v1/users"))!);
        Assert.Equal("BobUser", stored.GetProperty("name").GetString());
        Assert.False(stored.GetProperty("enabled").GetBoolean());
    }

    [Fact]
    public async Task NormalAdmin_DeleteSuperAdminsUser_Returns404AndUserStillExists()
    {
        var alice = await TestAuth.CreateAdminClientAsync(_factory, _client, "alice");
        var superUser = await TestAuth.CreateUserAsync(_client, "SuperUser");
        var id = superUser.GetProperty("id").GetString()!;

        var response = await alice.DeleteAsync($"/api/v1/users/{id}");

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        var list = await _client.GetFromJsonAsync<JsonElement[]>("/api/v1/users");
        Assert.Contains(list!, u => u.GetProperty("id").GetString() == id);
    }

    [Fact]
    public async Task NormalAdmin_UpdateAndDeleteOwnUser_Succeeds()
    {
        var alice = await TestAuth.CreateAdminClientAsync(_factory, _client, "alice");
        var user = await TestAuth.CreateUserAsync(alice, "AliceUser");
        var id = user.GetProperty("id").GetString()!;

        var update = await alice.PutAsJsonAsync($"/api/v1/users/{id}", new { name = "Renamed" });
        var delete = await alice.DeleteAsync($"/api/v1/users/{id}");

        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, delete.StatusCode);
    }

    [Fact]
    public async Task SuperAdmin_UpdateAdminsUser_Returns200AndKeepsCreatedBy()
    {
        var alice = await TestAuth.CreateAdminClientAsync(_factory, _client, "alice");
        var user = await TestAuth.CreateUserAsync(alice, "AliceUser");
        var id = user.GetProperty("id").GetString()!;

        var response = await _client.PutAsJsonAsync($"/api/v1/users/{id}", new { name = "EditedBySuper" });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var updated = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("EditedBySuper", updated.GetProperty("name").GetString());
        Assert.Equal("alice", updated.GetProperty("created_by").GetString());
    }

    [Fact]
    public async Task UpdateUser_BodyWithCreatedBy_IsIgnored()
    {
        var alice = await TestAuth.CreateAdminClientAsync(_factory, _client, "alice");
        var user = await TestAuth.CreateUserAsync(alice, "AliceUser");
        var id = user.GetProperty("id").GetString()!;

        await alice.PutAsJsonAsync($"/api/v1/users/{id}", new { name = "AliceUser", created_by = "bob" });

        var stored = Assert.Single((await alice.GetFromJsonAsync<JsonElement[]>("/api/v1/users"))!);
        Assert.Equal("alice", stored.GetProperty("created_by").GetString());
    }

    [Fact]
    public async Task LegacyUsersWithoutOwner_VisibleToSuperAdminOnly()
    {
        using var factory = new CustomWebApplicationFactory();
        factory.SeedFile("users.json", """
            [{ "id": "legacy-1", "name": "LegacyUser", "secret": "legacy-secret", "quota": null,
               "expiry": null, "single_connection": false, "enabled": false }]
            """);
        var super = await TestAuth.CreateSuperAdminClientAsync(factory);
        var alice = await TestAuth.CreateAdminClientAsync(factory, super, "alice");

        var superList = await super.GetFromJsonAsync<JsonElement[]>("/api/v1/users");
        var aliceList = await alice.GetFromJsonAsync<JsonElement[]>("/api/v1/users");

        var legacy = Assert.Single(superList!);
        Assert.Equal(JsonValueKind.Null, legacy.GetProperty("created_by").ValueKind);
        Assert.Empty(aliceList!);
        Assert.Equal(HttpStatusCode.NotFound, (await alice.DeleteAsync("/api/v1/users/legacy-1")).StatusCode);
    }

    private Task<JsonElement> CreateTestUser(string name) => TestAuth.CreateUserAsync(_client, name);
}
