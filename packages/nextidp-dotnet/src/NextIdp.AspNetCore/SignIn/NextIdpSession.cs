using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Http;
using NextIdp.AspNetCore.SignIn;

namespace NextIdp.AspNetCore;

/// <summary>The signed-in person and their tokens, as the npm package's session has them.</summary>
public sealed record NextIdpSession
{
    /// <summary>Their user ID at the auth server: the ID token's <c>sub</c>.</summary>
    public required string Subject { get; init; }

    /// <summary>From the ID token, or userinfo with <c>Userinfo</c> on.</summary>
    public string? Email { get; init; }

    /// <summary>Whether the auth server confirmed <see cref="Email"/>; from the same source as it.</summary>
    public bool? EmailVerified { get; init; }

    /// <summary>Their name, from the ID token or userinfo.</summary>
    public string? Name { get; init; }

    /// <summary>A picture URL, from the ID token or userinfo.</summary>
    public string? Picture { get; init; }

    /// <summary>The auth server's session (<c>sid</c>), which back-channel logout names.</summary>
    public string? SessionId { get; init; }

    /// <summary>For calling APIs as this person: <c>Authorization: Bearer …</c>.</summary>
    public required string AccessToken { get; init; }

    /// <summary>When <see cref="AccessToken"/> expires; refreshed a minute before, when it can be.</summary>
    public DateTimeOffset? AccessTokenExpiresAt { get; init; }

    /// <summary>The scopes granted, as the token endpoint named them.</summary>
    public string? Scope { get; init; }

    /// <summary>Whether there's a refresh token (<c>offline_access</c> was granted).</summary>
    public bool CanRefresh { get; init; }

    /// <summary>Every claim the session carries: the ID token's, and the profile's.</summary>
    public required ClaimsPrincipal User { get; init; }
}

/// <summary>Reads the signed-in person's session.</summary>
public static class NextIdpSessionExtensions
{
    /// <summary>
    /// The session of whoever is signed in, its tokens refreshed if they were due; null when nobody
    /// is. Reads the <c>NextIdp.Cookies</c> scheme whatever the app's default scheme is.
    /// </summary>
    public static async Task<NextIdpSession?> GetNextIdpSessionAsync(this HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        var result = await context.AuthenticateAsync(NextIdpDefaults.CookieScheme).ConfigureAwait(false);
        if (!result.Succeeded || result.Principal is not { } user || result.Properties is not { } properties
            || user.FindFirstValue("sub") is not { } subject || properties.GetTokenValue("access_token") is not { } accessToken)
        {
            return null;
        }

        var verified = user.FindFirstValue("email_verified");
        return new NextIdpSession
        {
            Subject = subject,
            Email = user.FindFirstValue("email"),
            EmailVerified = bool.TryParse(verified, out var isVerified) ? isVerified : null,
            Name = user.FindFirstValue("name"),
            Picture = user.FindFirstValue("picture"),
            SessionId = user.FindFirstValue("sid"),
            AccessToken = accessToken,
            AccessTokenExpiresAt = SessionRefresher.ExpiresAt(properties, out var expiresAt) ? expiresAt : null,
            Scope = properties.Items.TryGetValue(SignInEvents.ScopeItem, out var scope) ? scope : null,
            CanRefresh = properties.GetTokenValue("refresh_token") is not null,
            User = user,
        };
    }
}
