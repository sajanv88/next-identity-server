using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;
using Microsoft.AspNetCore.Http;

namespace NextIdp.AspNetCore;

/// <summary>
/// Refuses a request under a nextidp policy through nextidp's own challenge, with every scope the
/// route needs; ASP.NET Core's default challenge and 403 say neither.
/// </summary>
internal sealed class NextIdpAuthorizationResultHandler : IAuthorizationMiddlewareResultHandler
{
    private readonly AuthorizationMiddlewareResultHandler _fallback = new();

    public async Task HandleAsync(RequestDelegate next, HttpContext context, AuthorizationPolicy policy, PolicyAuthorizationResult authorizeResult)
    {
        if (authorizeResult.Succeeded || !policy.AuthenticationSchemes.Contains(NextIdpDefaults.AuthenticationScheme))
        {
            await _fallback.HandleAsync(next, context, policy, authorizeResult).ConfigureAwait(false);
            return;
        }

        var scopes = policy.Requirements.OfType<ScopeRequirement>().SelectMany(requirement => requirement.Scopes).Distinct(StringComparer.Ordinal).ToArray();
        var properties = new AuthenticationProperties();
        properties.Items[NextIdpBearerHandler.ScopesItem] = string.Join(' ', scopes);
        if (authorizeResult.Challenged)
        {
            await context.ChallengeAsync(NextIdpDefaults.AuthenticationScheme, properties).ConfigureAwait(false);
            return;
        }

        if (authorizeResult.AuthorizationFailure?.FailedRequirements.OfType<ScopeRequirement>().Any() == true)
        {
            properties.Items[NextIdpBearerHandler.InsufficientScopeItem] = "true";
        }

        await context.ForbidAsync(NextIdpDefaults.AuthenticationScheme, properties).ConfigureAwait(false);
    }
}
