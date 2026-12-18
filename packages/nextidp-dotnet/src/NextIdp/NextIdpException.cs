namespace NextIdp;

/// <summary>The codes a <see cref="NextIdpException"/> carries: the same as the npm and Python packages'.</summary>
public static class NextIdpErrorCodes
{
    /// <summary>A setting is missing or wrong: the message names it.</summary>
    public const string Misconfigured = "misconfigured";

    /// <summary>The auth server's discovery document or keys couldn't be fetched, or aren't valid.</summary>
    public const string DiscoveryFailed = "discovery_failed";

    /// <summary>An API was called without an access token (401, no error code in the challenge).</summary>
    public const string MissingToken = "missing_token";

    /// <summary>The access token is expired, revoked, for another API, or not valid at all (401).</summary>
    public const string InvalidToken = "invalid_token";

    /// <summary>The access token is valid but lacks a scope this route needs (403).</summary>
    public const string InsufficientScope = "insufficient_scope";

    /// <summary>The token endpoint refused this service's client credentials, or didn't answer.</summary>
    public const string ServiceTokenFailed = "service_token_failed";

    /// <summary>The token endpoint refused a token exchange (RFC 8693), or didn't answer.</summary>
    public const string TokenExchangeFailed = "token_exchange_failed";

    /// <summary>
    /// A sign-in's parameters couldn't be pushed (RFC 9126): the push was refused or got no answer, or
    /// pushing is required and the auth server doesn't offer it. Never an ordinary sign-in instead.
    /// </summary>
    public const string PushedAuthorizationFailed = "pushed_authorization_failed";

    /// <summary>A session's refresh token was refused, or the token endpoint didn't answer.</summary>
    public const string RefreshFailed = "refresh_failed";

    /// <summary>Userinfo failed or answered for someone else; the sign-in went ahead without it.</summary>
    public const string UserinfoFailed = "userinfo_failed";
}

/// <summary>Every error nextidp throws. Its message never holds a token, a secret or a claim.</summary>
public sealed class NextIdpException : Exception
{
    /// <summary>Creates one.</summary>
    public NextIdpException(string code, string message, int? status = null, Exception? innerException = null)
        : base(message, innerException)
    {
        Code = code;
        Status = status;
    }

    /// <summary>One of <see cref="NextIdpErrorCodes"/>.</summary>
    public string Code { get; }

    /// <summary>
    /// The HTTP status the auth server answered with, when there was one; for a token error, the
    /// status to answer the caller with (401 or 403).
    /// </summary>
    public int? Status { get; }

    /// <summary>For a token error: the scopes the route needs, for the WWW-Authenticate challenge.</summary>
    public IReadOnlyList<string> Scopes { get; init; } = [];

    /// <summary>
    /// For a token error: this API's protected resource metadata (RFC 9728), named in the challenge so
    /// a client (an MCP client) can find the auth server.
    /// </summary>
    public string? ResourceMetadata { get; init; }

    /// <summary>Whether it's one of the three an API answers a caller with: missing, invalid or insufficient.</summary>
    public bool IsTokenError =>
        Code is NextIdpErrorCodes.MissingToken or NextIdpErrorCodes.InvalidToken or NextIdpErrorCodes.InsufficientScope;

    internal static NextIdpException Invalid(string message, Exception? inner = null) =>
        new(NextIdpErrorCodes.InvalidToken, message, 401, inner);

    internal static NextIdpException Misconfiguration(string problem) =>
        new(NextIdpErrorCodes.Misconfigured, $"nextidp is misconfigured: {problem}.");
}
