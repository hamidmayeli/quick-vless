using Microsoft.Extensions.Configuration;
using API.Models;
using API.Storage;

namespace API.Tests.Unit;

public sealed class UserRepositoryTests : IDisposable
{
    private readonly string _tempDir = Path.Combine(Path.GetTempPath(), "easy-xray-users-" + Guid.NewGuid());

    private string UsersPath => Path.Combine(_tempDir, "users.json");

    public void Dispose()
    {
        if (Directory.Exists(_tempDir))
            Directory.Delete(_tempDir, recursive: true);
    }

    private UserRepository CreateRepo() =>
        new(new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["Storage:UsersPath"] = UsersPath })
            .Build());

    private static User UserCreatedBy(string id, string? createdBy) => new()
    {
        Id = id,
        Name = id,
        Secret = Guid.NewGuid().ToString(),
        CreatedBy = createdBy,
    };

    [Fact]
    public async Task ReassignOwner_MovesOnlyMatchingUsers_ReturnsCount()
    {
        var repo = CreateRepo();
        await repo.AddAsync(UserCreatedBy("a1", "alice"));
        await repo.AddAsync(UserCreatedBy("a2", "Alice"));
        await repo.AddAsync(UserCreatedBy("b1", "bob"));
        await repo.AddAsync(UserCreatedBy("l1", null));

        var moved = await repo.ReassignOwnerAsync("alice", "root");

        Assert.Equal(2, moved);
        var owners = (await repo.GetAllAsync()).ToDictionary(u => u.Id, u => u.CreatedBy);
        Assert.Equal("root", owners["a1"]);
        Assert.Equal("root", owners["a2"]);
        Assert.Equal("bob", owners["b1"]);
        Assert.Null(owners["l1"]);
    }

    [Fact]
    public async Task ReassignOwner_NoMatchingUsers_ReturnsZero()
    {
        var repo = CreateRepo();
        await repo.AddAsync(UserCreatedBy("b1", "bob"));

        Assert.Equal(0, await repo.ReassignOwnerAsync("alice", "root"));
        Assert.Equal("bob", (await repo.GetByIdAsync("b1"))!.CreatedBy);
    }

    [Fact]
    public async Task LegacyFileWithoutCreatedBy_DeserializesAsNull()
    {
        Directory.CreateDirectory(_tempDir);
        await File.WriteAllTextAsync(UsersPath, """
            [{ "id": "legacy", "name": "Legacy", "secret": "s", "enabled": true }]
            """);

        var user = Assert.Single(await CreateRepo().GetAllAsync());

        Assert.Null(user.CreatedBy);
    }

    [Fact]
    public async Task GetAll_NormalizesAdminUsernames()
    {
        Directory.CreateDirectory(_tempDir);
        await File.WriteAllTextAsync(UsersPath, """
            [
              { "id": "first", "name": "First", "secret": "s", "created_by": "Admin" },
              { "id": "second", "name": "Second", "secret": "s", "created_by": "admin" }
            ]
            """);

        var users = await CreateRepo().GetAllAsync();

        Assert.All(users, user => Assert.Equal("admin", user.CreatedBy));
    }

    [Fact]
    public async Task ConcurrentReadsDuringWrites_NeverFail()
    {
        var repo = CreateRepo();
        await repo.AddAsync(UserCreatedBy("first", "root"));

        var writes = Enumerable.Range(0, 20).Select(i => Task.Run(() => repo.AddAsync(UserCreatedBy($"user{i}", "root"))));
        var reads = Enumerable.Range(0, 50).Select(_ => Task.Run(() => repo.GetByIdAsync("first")));
        await Task.WhenAll(writes.Cast<Task>().Concat(reads));

        Assert.Equal(21, (await repo.GetAllAsync()).Count);
    }

    [Fact]
    public async Task Saving_ReplacesTheFile_InsteadOfWritingIntoIt()
    {
        var repo = CreateRepo();
        await repo.AddAsync(UserCreatedBy("first", "root"));
        var before = await File.ReadAllTextAsync(UsersPath);
        // Stays on the old file when a new one takes its place. Writing into it would show here, and a crash
        // while doing that would leave it cut off.
        using var reader = new StreamReader(new FileStream(UsersPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete));

        await repo.AddAsync(UserCreatedBy("second", "root"));

        Assert.Equal(before, await reader.ReadToEndAsync());
        Assert.Equal(2, (await repo.GetAllAsync()).Count);
    }

    [Fact]
    public async Task Update_ChangesAtTheSameTime_AreAllKept()
    {
        var repo = CreateRepo();
        await repo.AddAsync(UserCreatedBy("first", "root"));

        await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => Task.Run(() => repo.UpdateAsync("first", u => u.Quota = (u.Quota ?? 0) + 1))));

        Assert.Equal(20, (await repo.GetByIdAsync("first"))!.Quota);
        Assert.Null(await repo.UpdateAsync("unknown", u => u.Enabled = true));
    }

    [Fact]
    public async Task Saving_KeepsThePermissionsOfTheFile()
    {
        if (OperatingSystem.IsWindows()) return;
        var repo = CreateRepo();
        await repo.AddAsync(UserCreatedBy("first", "root"));
        const UnixFileMode onlyOwner = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        File.SetUnixFileMode(UsersPath, onlyOwner);

        await repo.AddAsync(UserCreatedBy("second", "root"));

        Assert.Equal(onlyOwner, File.GetUnixFileMode(UsersPath));
    }
}
