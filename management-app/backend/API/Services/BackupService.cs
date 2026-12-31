using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using API.Auth;
using API.Models;
using API.Services.Xray;
using API.Storage;

namespace API.Services;

public enum ImportStatus { Imported, Invalid, Busy }

public sealed record ImportResult(ImportStatus Status, int Users = 0, int Admins = 0, int UsageFiles = 0, string? Error = null, string? Warning = null);

/// <summary>
/// Exports users.json, admins.json, settings.json and the usage history as one zip, and restores them from such a zip.
/// An import is all or nothing: the zip is checked before any file is touched, and a failure puts every file back.
/// </summary>
public sealed partial class BackupService(
    UserRepository users,
    AdminRepository admins,
    UsageRepository usage,
    SettingsRepository settings,
    XrayProfileCatalog profiles,
    XrayRuntime runtime,
    ILogger<BackupService> logger)
{
    public const long MaxUploadBytes = 256L * 1024 * 1024;

    // The zip's own size says little about what it unpacks to.
    private const long MaxJsonBytes = 64L * 1024 * 1024;
    private const long MaxUsageBytes = 2L * 1024 * 1024 * 1024;

    private const string UsersEntry = "users.json";
    private const string AdminsEntry = "admins.json";
    private const string SettingsEntry = "settings.json";
    private const string UsageFolder = "usage_history/";

    private readonly SemaphoreSlim _importing = new(1, 1);

    [GeneratedRegex(@"^usage_history/[0-9]{8}\.csv\z")]
    private static partial Regex UsageEntry();

    /// <summary>Builds the zip in a temporary file that is deleted when the returned stream is closed.</summary>
    public async Task<Stream> ExportAsync(CancellationToken ct = default)
    {
        var output = CreateTempFile();
        try
        {
            using (var zip = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
            {
                await WriteJsonAsync(zip, UsersEntry, await users.GetAllLockedAsync(), UserRepository.JsonOptions, ct);
                await WriteJsonAsync(zip, AdminsEntry, WithoutSessions(await admins.GetAllAsync()), AdminRepository.JsonOptions, ct);
                await WriteJsonAsync(zip, SettingsEntry, await settings.GetAsync(), SettingsRepository.JsonOptions, ct);
                await usage.ReadFilesAsync(async files =>
                {
                    foreach (var file in files)
                    {
                        var name = UsageFolder + Path.GetFileName(file);
                        if (!UsageEntry().IsMatch(name)) continue;
                        await using var source = File.OpenRead(file);
                        await using var target = zip.CreateEntry(name).Open();
                        await source.CopyToAsync(target, ct);
                    }
                });
            }
            output.Position = 0;
            return output;
        }
        catch
        {
            await output.DisposeAsync();
            throw;
        }
    }

    public async Task<ImportResult> ImportAsync(Stream upload, CancellationToken ct = default)
    {
        if (!await _importing.WaitAsync(0, ct))
            return new ImportResult(ImportStatus.Busy, Error: "Another import is in progress.");
        try
        {
            await using var file = CreateTempFile();
            await upload.CopyToAsync(file, ct);
            file.Position = 0;
            usage.DiscardStaged();

            using var zip = OpenZip(file);
            var entries = FindEntries(zip);
            var newUsers = await ReadListAsync<User>(entries, UsersEntry, UserRepository.JsonOptions, ct);
            var newAdmins = await ReadListAsync<Admin>(entries, AdminsEntry, AdminRepository.JsonOptions, ct);
            var newSettings = entries.ContainsKey(SettingsEntry)
                ? await ReadJsonAsync<AppSettings>(entries, SettingsEntry, SettingsRepository.JsonOptions, ct)
                : null;
            CheckUsers(newUsers);
            PromoteFirstAdmin(newAdmins);
            CheckAdmins(newAdmins);
            var warning = newSettings is null ? null : CheckSettings(newSettings);
            var usageFiles = await StageUsageAsync(entries.Values, ct);

            // From here on the import finishes or is undone, even if the browser disconnects.
            var error = await ReplaceFilesAsync(newUsers, WithNewSessionStamps(WithoutSessions(newAdmins)), newSettings);
            if (error is not null) return new ImportResult(ImportStatus.Invalid, Error: error);
            return new ImportResult(ImportStatus.Imported, newUsers.Count, newAdmins.Count, usageFiles, Warning: warning);
        }
        catch (InvalidDataException ex)
        {
            return new ImportResult(ImportStatus.Invalid, Error: ex.Message);
        }
        finally
        {
            try
            {
                usage.DiscardStaged();
            }
            catch (IOException ex)
            {
                logger.LogWarning(ex, "Could not remove the import's temporary usage files");
            }
            _importing.Release();
        }
    }

    private async Task<string?> ReplaceFilesAsync(List<User> newUsers, List<Admin> newAdmins, AppSettings? newSettings)
    {
        var undo = new Stack<Func<Task>>();
        var undone = true;
        var error = await runtime.ReplaceDataAsync(
            newUsers,
            newSettings?.XrayActiveProfile,
            replaceFiles: async () =>
            {
                var oldUsers = await users.ReplaceAllAsync(newUsers);
                undo.Push(() => users.ReplaceAllAsync(oldUsers));
                usage.DiscardPrevious();
                await usage.SwapInStagedAsync();
                undo.Push(usage.SwapBackAsync);
                var oldAdmins = await admins.ReplaceAllAsync(newAdmins);
                undo.Push(() => admins.ReplaceAllAsync(oldAdmins));
                if (newSettings is null) return;
                var oldSettings = await settings.GetAsync();
                // A backup without a usable profile keeps the one this server runs.
                newSettings.XrayActiveProfile ??= oldSettings.XrayActiveProfile;
                await SaveSettingsAsync(newSettings);
                undo.Push(() => SaveSettingsAsync(oldSettings));
            },
            restoreFiles: async () =>
            {
                while (undo.TryPop(out var step))
                {
                    try
                    {
                        await step();
                    }
                    catch (Exception ex)
                    {
                        // Keep going: the other files can still be put back.
                        undone = false;
                        logger.LogError(ex, "Could not undo part of a failed import. The previous usage history may still be next to the live folder, with the suffix .previous");
                    }
                }
            });
        try
        {
            // Kept when an undo step failed: it may be the only copy.
            if (undone) usage.DiscardPrevious();
        }
        catch (IOException ex)
        {
            logger.LogWarning(ex, "Could not remove the previous usage files");
        }
        return error;
    }

    private Task SaveSettingsAsync(AppSettings values) =>
        settings.UpdateAsync(s => (s.XrayActiveProfile, s.DomainOverride) = (values.XrayActiveProfile, values.DomainOverride));

    /// <summary>
    /// Profiles are folders on the server and not part of the backup, so another server may not have the one it names.
    /// That profile is then cleared and a warning returned, rather than refusing the whole backup.
    /// </summary>
    private string? CheckSettings(AppSettings values)
    {
        if (!AppSettings.TryNormalizeDomain(values.DomainOverride, out var domain))
            throw new InvalidDataException($"{SettingsEntry} contains an invalid domain override.");
        values.DomainOverride = domain;

        var profile = values.XrayActiveProfile;
        if (profile is null || (runtime.IsProfileMode && profiles.Find(profile) is { IsValid: true })) return null;
        values.XrayActiveProfile = null;
        return $"The backup's profile \"{profile}\" can't be used on this server, so the active profile was not changed.";
    }

    private async Task<int> StageUsageAsync(IEnumerable<ZipArchiveEntry> entries, CancellationToken ct)
    {
        var dir = usage.CreateStagingDirectory();
        var count = 0;
        var remaining = MaxUsageBytes;
        foreach (var entry in entries.Where(e => UsageEntry().IsMatch(e.FullName)))
        {
            // The name was checked against a strict pattern, so it can't point outside the folder.
            await using var target = File.Create(Path.Combine(dir, entry.Name));
            remaining -= await CopyLimitedAsync(entry, target, remaining, ct);
            count++;
        }
        return count;
    }

    private static ZipArchive OpenZip(Stream file)
    {
        try
        {
            return new ZipArchive(file, ZipArchiveMode.Read, leaveOpen: true);
        }
        catch (InvalidDataException)
        {
            throw new InvalidDataException("The file is not a valid zip archive.");
        }
    }

    private static Dictionary<string, ZipArchiveEntry> FindEntries(ZipArchive zip)
    {
        var entries = new Dictionary<string, ZipArchiveEntry>();
        foreach (var entry in zip.Entries)
        {
            var name = entry.FullName;
            if (name == UsageFolder) continue;
            if (name is not (UsersEntry or AdminsEntry or SettingsEntry) && !UsageEntry().IsMatch(name))
                throw new InvalidDataException($"Unexpected file in the backup: {name}");
            if (!entries.TryAdd(name, entry))
                throw new InvalidDataException($"The backup contains {name} more than once.");
        }
        return entries;
    }

    private static async Task<List<T>> ReadListAsync<T>(
        Dictionary<string, ZipArchiveEntry> entries, string name, JsonSerializerOptions options, CancellationToken ct)
    {
        var items = await ReadJsonAsync<List<T>>(entries, name, options, ct);
        return items.All(i => i is not null) ? items : throw new InvalidDataException($"{name} is not valid.");
    }

    private static async Task<T> ReadJsonAsync<T>(
        Dictionary<string, ZipArchiveEntry> entries, string name, JsonSerializerOptions options, CancellationToken ct)
    {
        if (!entries.TryGetValue(name, out var entry))
            throw new InvalidDataException($"{name} is missing from the backup.");

        using var buffer = new MemoryStream();
        await CopyLimitedAsync(entry, buffer, MaxJsonBytes, ct);
        buffer.Position = 0;
        try
        {
            if (await JsonSerializer.DeserializeAsync<T>(buffer, options, ct) is { } value) return value;
        }
        catch (JsonException)
        {
            // Reported below, without echoing parts of a file that holds secrets.
        }
        throw new InvalidDataException($"{name} is not valid.");
    }

    private static async Task<long> CopyLimitedAsync(ZipArchiveEntry entry, Stream target, long limit, CancellationToken ct)
    {
        await using var source = entry.Open();
        var buffer = new byte[81920];
        long total = 0;
        int read;
        while ((read = await source.ReadAsync(buffer, ct)) > 0)
        {
            total += read;
            if (total > limit) throw new InvalidDataException("The backup is too large.");
            await target.WriteAsync(buffer.AsMemory(0, read), ct);
        }
        return total;
    }

    private static void CheckUsers(List<User> users)
    {
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var secrets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var user in users)
        {
            if (string.IsNullOrWhiteSpace(user.Id)) throw Bad("contains a user without an id.");
            // Blank names are fine: the app lets admins create them, so its own backups contain them.
            if (user.Name is null) throw Bad($"contains a user without a name ({user.Id}).");
            if (!IsXrayId(user.Secret)) throw Bad($"contains an invalid secret for user {user.Name}.");
            if (!ids.Add(user.Id)) throw Bad($"contains two users with the same id ({user.Id}).");
            if (!secrets.Add(user.Secret)) throw Bad($"contains two users with the same secret ({user.Name}).");
        }

        static InvalidDataException Bad(string problem) => new($"{UsersEntry} {problem}");
    }

    // Xray accepts a UUID, or any text of up to 30 bytes, as a VLESS id. It won't start with anything else.
    private static bool IsXrayId(string? secret) =>
        !string.IsNullOrWhiteSpace(secret)
        && (Encoding.UTF8.GetByteCount(secret) <= 30
            || Guid.TryParseExact(secret, "D", out _)
            || Guid.TryParseExact(secret, "N", out _));

    /// <summary>A backup from before roles existed has no super admin; startup promotes the first admin, so do the same.</summary>
    private static void PromoteFirstAdmin(List<Admin> admins)
    {
        if (admins.Count > 0 && admins.All(a => a.Role != AdminRole.SuperAdmin))
            admins[0].Role = AdminRole.SuperAdmin;
    }

    private static void CheckAdmins(List<Admin> admins)
    {
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var admin in admins)
        {
            if (string.IsNullOrWhiteSpace(admin.Username)) throw new InvalidDataException($"{AdminsEntry} contains an admin without a username.");
            if (!names.Add(admin.Username)) throw new InvalidDataException($"{AdminsEntry} contains two admins with the same username ({admin.Username}).");
            if (!admin.IsPending && !TokenService.IsWellFormedHash(admin.PasswordHash, admin.PasswordSalt))
                throw new InvalidDataException($"{AdminsEntry} contains an invalid password for {admin.Username}.");
        }

        // Without a password the next person to sign in would become the super admin.
        var supers = admins.Where(a => a.Role == AdminRole.SuperAdmin).ToList();
        if (supers.Count == 0 || supers.Any(a => a.IsPending))
            throw new InvalidDataException($"{AdminsEntry} must contain a super admin with a password.");
    }

    /// <summary>Drops refresh tokens: a backup shouldn't hold live logins, and restoring one shouldn't revive old ones.</summary>
    private static List<Admin> WithoutSessions(List<Admin> admins)
    {
        foreach (var admin in admins) (admin.RefreshTokens, admin.SessionStamp) = ([], null);
        return admins;
    }

    /// <summary>Makes every access token issued before the import invalid.</summary>
    private static List<Admin> WithNewSessionStamps(List<Admin> admins)
    {
        foreach (var admin in admins) admin.SessionStamp = Guid.NewGuid().ToString("N");
        return admins;
    }

    private static async Task WriteJsonAsync<T>(ZipArchive zip, string name, T value, JsonSerializerOptions options, CancellationToken ct)
    {
        await using var stream = zip.CreateEntry(name).Open();
        await JsonSerializer.SerializeAsync(stream, value, options, ct);
    }

    private static FileStream CreateTempFile()
    {
        var options = new FileStreamOptions
        {
            Mode = FileMode.CreateNew,
            Access = FileAccess.ReadWrite,
            Options = FileOptions.DeleteOnClose | FileOptions.Asynchronous,
        };
        // The file holds password hashes and VPN secrets.
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        return new FileStream(Path.Combine(Path.GetTempPath(), $"easy-xray-backup-{Guid.NewGuid():N}.tmp"), options);
    }
}
