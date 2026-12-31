using API.Auth;
using API.Storage;

namespace API.Endpoints;

public static class SettingsEndpoints
{
    public static void MapSettingsEndpoints(this IEndpointRouteBuilder builder)
    {
        var group = builder.MapGroup("/settings").RequireAuthorization();

        group.MapGet("/", async (SettingsRepository settings) =>
        {
            var current = await settings.GetAsync();
            return Results.Ok(new SettingsResponse(current.DomainOverride));
        });

        group.MapPut("/", async (UpdateSettingsRequest request, SettingsRepository settings) =>
        {
            if (!AppSettings.TryNormalizeDomain(request.DomainOverride, out var domain))
                return Results.BadRequest(new { error = "Enter a hostname, optionally with a port, without a scheme or path." });

            await settings.UpdateAsync(current => current.DomainOverride = domain);
            return Results.Ok(new SettingsResponse(domain));
        }).RequireAuthorization(AdminRoles.SuperAdminPolicy);
    }

    public record UpdateSettingsRequest(string? DomainOverride);

    public record SettingsResponse(string? DomainOverride);
}