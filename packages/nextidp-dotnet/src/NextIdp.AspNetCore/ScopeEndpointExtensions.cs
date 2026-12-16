using NextIdp.AspNetCore;

namespace Microsoft.AspNetCore.Builder;

/// <summary>Scopes on Minimal API endpoints and route groups.</summary>
public static class ScopeEndpointExtensions
{
    /// <summary>Requires a nextidp access token with every one of these scopes.</summary>
    public static TBuilder RequireScopes<TBuilder>(this TBuilder builder, params string[] scopes)
        where TBuilder : IEndpointConventionBuilder
    {
        ArgumentNullException.ThrowIfNull(builder);
        return builder.RequireAuthorization(new RequireScopesAttribute(scopes));
    }
}
