namespace API.Storage;

public static class AtomicFile
{
    /// <summary>
    /// Writes to a temp file and swaps it in, so a crash mid-write never leaves a truncated file.
    /// Keeps the permissions of the file it replaces.
    /// </summary>
    public static async Task WriteAsync(string path, Func<Stream, Task> write)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        var tempPath = path + ".tmp";
        await using (var stream = File.Create(tempPath))
        {
            if (!OperatingSystem.IsWindows() && File.Exists(path))
                File.SetUnixFileMode(tempPath, File.GetUnixFileMode(path));
            await write(stream);
        }
        File.Move(tempPath, path, overwrite: true);
    }
}
