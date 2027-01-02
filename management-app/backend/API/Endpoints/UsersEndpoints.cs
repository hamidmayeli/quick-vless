using System.Security.Claims;
using System.Text.Json.Serialization;
using API.Auth;
using API.Models;
using API.Services.Xray;
using API.Storage;

namespace API.Endpoints;

public static class UsersEndpoints
{
    private sealed class Log { }

    public static void MapUsersEndpoints(this IEndpointRouteBuilder builder)
    {
        var group = builder.MapGroup("/users").RequireAuthorization();

        group.MapGet("/", async (ClaimsPrincipal me, UserRepository repo, ILogger<Log> logger) =>
        {
            var users = (await repo.GetAllAsync()).Where(me.CanSee).ToList();
            logger.LogInformation("GET /users — {Count} users returned to {Admin}", users.Count, me.GetUsername());
            return Results.Ok(users);
        });

        group.MapPost("/", async (
            CreateUserRequest req,
            ClaimsPrincipal me,
            UserRepository repo,
            XrayRuntime xray,
            ILogger<Log> logger) =>
        {
            if (!UserTags.AreValid(req.Tags)) return InvalidTags();
            var user = new User
            {
                Id = Guid.NewGuid().ToString(),
                Name = req.Name,
                Secret = Guid.NewGuid().ToString(),
                Quota = req.Quota,
                Expiry = req.Expiry,
                SingleConnection = req.SingleConnection,
                Enabled = req.Enabled,
                CreatedBy = me.GetUsername(),
                Tags = req.Tags ?? [],
            };
            await repo.AddAsync(user);
            if (!await xray.SyncAsync((user.Id, user.Secret))) return XrayRefused();
            logger.LogInformation("POST /users — {Admin} created user {Name} id={Id} enabled={Enabled}",
                user.CreatedBy, user.Name, user.Id, user.Enabled);
            return Results.Created($"/users/{user.Id}", user);
        });

        group.MapPut("/{id}", async (
            string id,
            UpdateUserRequest req,
            ClaimsPrincipal me,
            UserRepository repo,
            XrayRuntime xray,
            ILogger<Log> logger) =>
        {
            logger.LogDebug("PUT /users/{Id}", id);
            var existing = await repo.GetByIdAsync(id);
            if (existing is null || !me.CanSee(existing))
            {
                logger.LogWarning("PUT /users/{Id} — not found", id);
                return Results.NotFound();
            }

            if (!UserTags.AreValid(req.Tags)) return InvalidTags();
            var updated = await repo.UpdateAsync(id, user =>
            {
                user.Name = req.Name ?? user.Name;
                if (req.HasQuota) user.Quota = req.Quota;
                if (req.HasExpiry) user.Expiry = req.Expiry;
                user.SingleConnection = req.SingleConnection ?? user.SingleConnection;
                user.Enabled = req.Enabled ?? user.Enabled;
                user.Tags = req.Tags ?? user.Tags;
            });
            if (updated is null)
            {
                logger.LogWarning("PUT /users/{Id} — deleted meanwhile", id);
                return Results.NotFound();
            }
            if (!await xray.SyncAsync((updated.Id, updated.Secret))) return XrayRefused();
            logger.LogInformation("PUT /users/{Id} — updated, enabled={Enabled}", id, updated.Enabled);
            return Results.Ok(updated);
        });

        group.MapDelete("/{id}", async (
            string id,
            ClaimsPrincipal me,
            UserRepository repo,
            XrayRuntime xray,
            ILogger<Log> logger) =>
        {
            logger.LogDebug("DELETE /users/{Id}", id);
            var user = await repo.DeleteAsync(id, me.CanSee);
            if (user is null)
            {
                logger.LogWarning("DELETE /users/{Id} — not found", id);
                return Results.NotFound();
            }
            if (!await xray.SyncAsync((user.Id, user.Secret))) return XrayRefused();
            logger.LogInformation("DELETE /users/{Id} — deleted {Name}", id, user.Name);
            return Results.NoContent();
        });
    }

    /// <summary>The user is saved, but the running Xray doesn't have the change yet. It is sent again later.</summary>
    private static IResult XrayRefused() => Results.StatusCode(StatusCodes.Status500InternalServerError);

    private static IResult InvalidTags() => Results.BadRequest(new
    {
        error = $"A user can have at most {UserTags.MaxCount} tags of at most {UserTags.MaxLength} characters.",
    });

    public record CreateUserRequest(
        string Name,
        long? Quota,
        DateOnly? Expiry,
        bool SingleConnection,
        bool Enabled,
        List<string>? Tags = null);

    /// <summary>Fields that are left out stay as they are. For quota and expiry, null means "remove it".</summary>
    public sealed class UpdateUserRequest
    {
        private readonly long? _quota;
        private readonly DateOnly? _expiry;

        public string? Name { get; init; }
        public bool? SingleConnection { get; init; }
        public bool? Enabled { get; init; }
        public List<string>? Tags { get; init; }

        // Only set when the field is in the request.
        public long? Quota { get => _quota; init { _quota = value; HasQuota = true; } }
        public DateOnly? Expiry { get => _expiry; init { _expiry = value; HasExpiry = true; } }

        [JsonIgnore] public bool HasQuota { get; private init; }
        [JsonIgnore] public bool HasExpiry { get; private init; }
    }
}
