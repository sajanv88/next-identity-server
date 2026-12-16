using System.Text;

namespace NextIdp;

/// <summary>What to answer a request an API refused with (RFC 6750 3).</summary>
public static class BearerChallenge
{
    /// <summary>
    /// The WWW-Authenticate challenge: no error code when there was no token at all, else
    /// invalid_token or insufficient_scope; then every scope the route needs, and the protected
    /// resource metadata (RFC 9728 5.1) when the API publishes it, which is how an MCP client finds
    /// the auth server.
    /// </summary>
    public static string For(NextIdpException error)
    {
        ArgumentNullException.ThrowIfNull(error);
        var parts = new List<string>();
        if (error.Code != NextIdpErrorCodes.MissingToken)
        {
            var code = error.Code == NextIdpErrorCodes.InsufficientScope ? NextIdpErrorCodes.InsufficientScope : NextIdpErrorCodes.InvalidToken;
            parts.Add($"error={Quoted(code)}");
            parts.Add($"error_description={Quoted(error.Message)}");
        }

        if (error.Scopes.Count > 0)
        {
            parts.Add($"scope={Quoted(string.Join(' ', error.Scopes))}");
        }

        if (error.ResourceMetadata is { } metadata)
        {
            parts.Add($"resource_metadata={Quoted(metadata)}");
        }

        return parts.Count > 0 ? $"Bearer {string.Join(", ", parts)}" : "Bearer";
    }

    /// <summary>The HTTP status for a refusal: 403 for a missing scope, 401 for any other token error, else 503.</summary>
    public static int StatusFor(NextIdpException error)
    {
        ArgumentNullException.ThrowIfNull(error);
        return error.Code switch
        {
            NextIdpErrorCodes.InsufficientScope => 403,
            NextIdpErrorCodes.MissingToken or NextIdpErrorCodes.InvalidToken => 401,
            _ => 503,
        };
    }

    /// <summary>A quoted-string: backslash before each backslash and quote.</summary>
    private static string Quoted(string value)
    {
        var builder = new StringBuilder(value.Length + 2).Append('"');
        foreach (var c in value)
        {
            if (c is '\\' or '"')
            {
                builder.Append('\\');
            }

            builder.Append(c);
        }

        return builder.Append('"').ToString();
    }
}
