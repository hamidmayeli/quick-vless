using System.Text.Json;
using API.Models;

namespace API.Storage;

public sealed class UserRepository(IConfiguration config)
{
    private readonly string _path = config["Storage:UsersPath"] ?? "/data/users.json";
    internal static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
    private static readonly SemaphoreSlim _lock = new(1, 1);

    public async Task<List<User>> GetAllAsync()
    {
        if (!File.Exists(_path)) return [];
        await using var stream = File.OpenRead(_path);
        var users = await JsonSerializer.DeserializeAsync<List<User>>(stream, JsonOptions) ?? [];
        NormalizeOwners(users);
        return users;
    }

    /// <summary>Like <see cref="GetAllAsync"/>, but never overlaps a change that is still being saved.</summary>
    public async Task<List<User>> GetAllLockedAsync()
    {
        await _lock.WaitAsync();
        try
        {
            return await GetAllAsync();
        }
        finally { _lock.Release(); }
    }

    /// <summary>Replaces every user. Returns the previous ones.</summary>
    public async Task<List<User>> ReplaceAllAsync(List<User> users)
    {
        await _lock.WaitAsync();
        try
        {
            var previous = await GetAllAsync();
            await SaveAllAsync(users);
            return previous;
        }
        finally { _lock.Release(); }
    }

    // Writes to a temp file and swaps it in, so a failed write never leaves a truncated users.json.
    public async Task SaveAllAsync(List<User> users)
    {
        NormalizeOwners(users);
        Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
        var tempPath = _path + ".tmp";
        await using (var stream = File.Create(tempPath))
        {
            await JsonSerializer.SerializeAsync(stream, users, JsonOptions);
        }
        File.Move(tempPath, _path, overwrite: true);
    }

    public async Task<User?> GetByIdAsync(string id)
    {
        var users = await GetAllAsync();
        return users.FirstOrDefault(u => u.Id == id);
    }

    public async Task<User> AddAsync(User user)
    {
        await _lock.WaitAsync();
        try
        {
            var users = await GetAllAsync();
            users.Add(user);
            await SaveAllAsync(users);
            return user;
        }
        finally { _lock.Release(); }
    }

    public async Task<User?> UpdateAsync(User updated)
    {
        await _lock.WaitAsync();
        try
        {
            var users = await GetAllAsync();
            var idx = users.FindIndex(u => u.Id == updated.Id);
            if (idx < 0) return null;
            users[idx] = updated;
            await SaveAllAsync(users);
            return updated;
        }
        finally { _lock.Release(); }
    }

    /// <summary>Moves every user created by <paramref name="fromUsername"/> to <paramref name="toUsername"/>. Returns the number moved.</summary>
    public async Task<int> ReassignOwnerAsync(string fromUsername, string toUsername)
    {
        await _lock.WaitAsync();
        try
        {
            var users = await GetAllAsync();
            var owned = users
                .Where(u => string.Equals(u.CreatedBy, fromUsername, StringComparison.OrdinalIgnoreCase))
                .ToList();
            if (owned.Count == 0) return 0;
            foreach (var user in owned) user.CreatedBy = NormalizeOwner(toUsername);
            await SaveAllAsync(users);
            return owned.Count;
        }
        finally { _lock.Release(); }
    }

    public async Task<bool> DeleteAsync(string id)
    {
        await _lock.WaitAsync();
        try
        {
            var users = await GetAllAsync();
            var removed = users.RemoveAll(u => u.Id == id);
            if (removed == 0) return false;
            await SaveAllAsync(users);
            return true;
        }
        finally { _lock.Release(); }
    }

    private static void NormalizeOwners(IEnumerable<User> users)
    {
        foreach (var user in users)
            user.CreatedBy = NormalizeOwner(user.CreatedBy);
    }

    private static string? NormalizeOwner(string? username) => username?.ToLowerInvariant();
}
