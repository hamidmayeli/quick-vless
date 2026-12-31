using System.Globalization;
using System.Security.Claims;
using Microsoft.AspNetCore.Mvc;
using API.Auth;
using API.Services;

namespace API.Endpoints;

public static class BackupEndpoints
{
    private sealed class Log { }

    public static void MapBackupEndpoints(this IEndpointRouteBuilder builder)
    {
        // Super admin only: the zip holds every VPN secret and the admins' password hashes.
        var group = builder.MapGroup("/backup").RequireAuthorization(AdminRoles.SuperAdminPolicy);

        group.MapGet("/", async (HttpContext context, ClaimsPrincipal me, BackupService backup, ILogger<Log> logger) =>
        {
            var zip = await backup.ExportAsync(context.RequestAborted);
            logger.LogInformation("GET /backup — exported by {Actor}", me.GetUsername());
            context.Response.Headers.CacheControl = "no-store";
            var timestamp = DateTime.UtcNow.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture);
            return Results.Stream(zip, "application/zip", $"easy-xray-backup-{timestamp}.zip");
        });

        // The request body is the zip itself.
        group.MapPost("/", async (HttpContext context, ClaimsPrincipal me, BackupService backup, ILogger<Log> logger) =>
        {
            try
            {
                var result = await backup.ImportAsync(context.Request.Body, context.RequestAborted);
                logger.LogInformation("POST /backup — {Actor} imported {Users} users, {Admins} admins and {UsageFiles} usage files. Warning: {Warning}",
                    me.GetUsername(), result.Users, result.Admins, result.UsageFiles, result.Warning);
                return Results.Ok(result);
            }
            catch (InvalidDataException ex)
            {
                logger.LogWarning("POST /backup — import by {Actor} refused: {Error}", me.GetUsername(), ex.Message);
                return Results.BadRequest(new { error = ex.Message });
            }
        }).WithMetadata(new RequestSizeLimitAttribute(BackupService.MaxUploadBytes));
    }
}
