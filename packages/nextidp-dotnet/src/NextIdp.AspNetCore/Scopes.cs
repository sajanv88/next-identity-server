using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;

namespace NextIdp.AspNetCore;

/// <summary>Every one of these scopes must be granted to the access token.</summary>
public sealed class ScopeRequirement : IAuthorizationRequirement
{
    /// <summary>Creates one.</summary>
    public ScopeRequirement(IEnumerable<string> scopes)
    {
        ArgumentNullException.ThrowIfNull(scopes);
        Scopes = [.. scopes];
    }

    /// <summary>The scopes needed.</summary>
    public IReadOnlyList<string> Scopes { get; }
}

internal sealed class ScopeAuthorizationHandler : AuthorizationHandler<ScopeRequirement>
{
    protected override Task HandleRequirementAsync(AuthorizationHandlerContext context, ScopeRequirement requirement)
    {
        var granted = GrantedScopes(context.User);
        if (requirement.Scopes.All(granted.Contains))
        {
            context.Succeed(requirement);
        }

        return Task.CompletedTask;
    }

    private static HashSet<string> GrantedScopes(ClaimsPrincipal user) =>
        user.Identities
            .Where(identity => identity.AuthenticationType == NextIdpDefaults.AuthenticationScheme)
            .SelectMany(identity => identity.FindAll("scope"))
            .SelectMany(claim => claim.Value.Split(' ', StringSplitOptions.RemoveEmptyEntries))
            .ToHashSet(StringComparer.Ordinal);
}

/// <summary>
/// The access token must have every one of these scopes. On a controller and on its action they add up,
/// and so do they on a route group and its endpoints. A missing one is answered 403 with
/// <c>insufficient_scope</c>, naming every scope the route needs.
/// </summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method, AllowMultiple = true, Inherited = true)]
public sealed class RequireScopesAttribute : AuthorizeAttribute, IAuthorizationRequirementData
{
    /// <summary>Creates one.</summary>
    public RequireScopesAttribute(params string[] scopes)
    {
        Scopes = scopes;
        AuthenticationSchemes = NextIdpDefaults.AuthenticationScheme;
    }

    /// <summary>The scopes needed.</summary>
    public IReadOnlyList<string> Scopes { get; }

    /// <inheritdoc />
    public IEnumerable<IAuthorizationRequirement> GetRequirements() => [new ScopeRequirement(Scopes)];
}
