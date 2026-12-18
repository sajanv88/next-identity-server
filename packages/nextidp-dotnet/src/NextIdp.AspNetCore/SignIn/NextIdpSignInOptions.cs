using Microsoft.Extensions.Options;
using NextIdp.AspNetCore.SignIn;

namespace Microsoft.Extensions.DependencyInjection;

/// <summary>Whether a sign-in's parameters are pushed to the auth server first (RFC 9126).</summary>
public enum PushedAuthorization
{
    /// <summary>An ordinary authorize request: PKCE, state and nonce already protect it.</summary>
    Off,

    /// <summary>Push when discovery advertises <c>pushed_authorization_request_endpoint</c>, else sign in the ordinary way.</summary>
    Auto,

    /// <summary>Always push. Without the endpoint, or when a push fails, sign-in answers 503.</summary>
    Required,
}

/// <summary>How an app signs people in; the auth server and the client come from <see cref="NextIdp.NextIdpOptions"/>.</summary>
public sealed class NextIdpSignInOptions
{
    /// <summary>Where the routes live: <c>/auth/login</c>, <c>/auth/callback</c> (the redirect URI), <c>/auth/logout</c>.</summary>
    public string BasePath { get; set; } = "/auth";

    /// <summary>Where a sign-in lands without a <c>returnTo</c>.</summary>
    public string AfterSignIn { get; set; } = "/";

    /// <summary>Where sign-out lands; also the post-logout redirect URI to register on the auth server.</summary>
    public string AfterSignOut { get; set; } = "/";

    /// <summary>Where a failed sign-in lands, with <c>?error=</c> one of <see cref="NextIdpSignInErrors"/>.</summary>
    public string ErrorPath { get; set; } = "/";

    /// <summary>Sign out of the auth server too, unless the form says <c>signOutOfIdp=false</c>.</summary>
    public bool SignOutOfIdp { get; set; }

    /// <summary>
    /// After a sign-out, the next sign-in asks for the password again (<c>prompt=login</c>), unless its
    /// link says <c>reauthenticate=false</c>: a small cookie on <see cref="BasePath"/> marks it, 30 days.
    /// </summary>
    public bool ReauthenticateAfterSignOut { get; set; }

    /// <summary>
    /// Fill the session's email, name and picture from userinfo after sign-in, for an auth server that
    /// keeps them out of the ID token (Next-Identity Server does). Only those four, 1 KB each at most.
    /// </summary>
    public bool Userinfo { get; set; }

    /// <summary>Push each sign-in's parameters first (PAR). Default <see cref="PushedAuthorization.Auto"/>, as ASP.NET Core's handler does.</summary>
    public PushedAuthorization PushedAuthorization { get; set; } = PushedAuthorization.Auto;

    /// <summary>How long a session lasts, renewed at every refresh. Default 7 days.</summary>
    public TimeSpan SessionMaxAge { get; set; } = TimeSpan.FromDays(7);

    /// <summary>Cookies are <c>__Host-nextidp.session</c> on https, <c>nextidp.session</c> on http.</summary>
    public string CookiePrefix { get; set; } = "nextidp";
}

internal sealed class NextIdpSignInOptionsValidator : IValidateOptions<NextIdpSignInOptions>
{
    public ValidateOptionsResult Validate(string? name, NextIdpSignInOptions options)
    {
        var problems = new List<string>();
        if (!options.BasePath.StartsWith('/') || options.BasePath.EndsWith('/') || ReturnPath.Safe(options.BasePath) != options.BasePath || options.BasePath.Contains('?'))
        {
            problems.Add("BasePath must be a path like /auth, with no trailing slash");
        }

        foreach (var (label, path) in new[] { ("AfterSignIn", options.AfterSignIn), ("AfterSignOut", options.AfterSignOut), ("ErrorPath", options.ErrorPath) })
        {
            if (ReturnPath.Safe(path) is null || path.Contains('?') || path.Contains('#'))
            {
                problems.Add($"{label} must be a path of this app, like /");
            }
        }

        if (options.SessionMaxAge <= TimeSpan.Zero)
        {
            problems.Add("SessionMaxAge must be longer than zero");
        }

        if (options.CookiePrefix.Length == 0 || !options.CookiePrefix.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '-'))
        {
            problems.Add("CookiePrefix may hold letters, digits, dots, dashes and underscores only");
        }

        return problems.Count == 0
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail(problems.Select(problem => $"nextidp is misconfigured: {problem}."));
    }
}
