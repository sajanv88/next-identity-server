using NextIdp.Http;

namespace NextIdp;

/// <summary>Names nextidp registers things under.</summary>
public static class NextIdpDefaults
{
    /// <summary>The <see cref="IHttpClientFactory"/> client every request to the auth server goes through.</summary>
    public const string HttpClientName = "NextIdp";

    /// <summary>The authentication scheme of nextidp's bearer handler, for APIs.</summary>
    public const string AuthenticationScheme = "NextIdp";

    /// <summary>The cookie authentication scheme a signed-in person's session lives in.</summary>
    public const string CookieScheme = "NextIdp.Cookies";

    /// <summary>The OpenID Connect authentication scheme that signs people in.</summary>
    public const string OpenIdConnectScheme = "NextIdp.OpenIdConnect";

    /// <summary>The name of nextidp's <c>ActivitySource</c> and <c>Meter</c>.</summary>
    public const string TelemetryName = "NextIdp";
}

/// <summary>The auth server's endpoints, from its discovery document (OpenID Connect Discovery 1.0).</summary>
internal sealed record DiscoveryDocument(
    string Issuer,
    string TokenEndpoint,
    string JwksUri,
    string? IntrospectionEndpoint)
{
    public string? UserinfoEndpoint { get; init; }

    public string? RevocationEndpoint { get; init; }

    public string? EndSessionEndpoint { get; init; }

    public string? PushedAuthorizationRequestEndpoint { get; init; }
}

/// <summary>The issuer's discovery document, fetched once an hour; callers at the same time share a fetch.</summary>
internal sealed class Discovery(IdpHttp http, TimeProvider time)
{
    private static readonly TimeSpan KeptFor = TimeSpan.FromHours(1);
    private readonly Lock _gate = new();
    private (string Issuer, Task<DiscoveryDocument> Value, DateTimeOffset Until)? _cached;

    public Task<DiscoveryDocument> GetAsync(string issuer)
    {
        lock (_gate)
        {
            if (_cached is { } cached && cached.Issuer == issuer && cached.Until > time.GetUtcNow())
            {
                return cached.Value;
            }

            var value = FetchAsync(issuer);
            _cached = (issuer, value, time.GetUtcNow() + KeptFor);
            // A failure isn't kept: the next request tries again.
            _ = value.ContinueWith(
                failed =>
                {
                    lock (_gate)
                    {
                        if (_cached?.Value == failed)
                        {
                            _cached = null;
                        }
                    }
                },
                CancellationToken.None,
                TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously,
                TaskScheduler.Default);
            return value;
        }
    }

    private async Task<DiscoveryDocument> FetchAsync(string issuer)
    {
        IdpAnswer answer;
        try
        {
            answer = await http.GetAsync($"{issuer}/.well-known/openid-configuration", CancellationToken.None).ConfigureAwait(false);
        }
        catch (HttpRequestException error)
        {
            throw new NextIdpException(NextIdpErrorCodes.DiscoveryFailed, "The auth server didn't answer.", innerException: error);
        }

        if (!answer.Ok)
        {
            throw new NextIdpException(NextIdpErrorCodes.DiscoveryFailed, $"Discovery answered {answer.Status}.", answer.Status);
        }

        return Parse(answer, issuer);
    }

    /// <summary>
    /// Its <c>issuer</c> must be the issuer it was fetched for (Discovery 4.3), or tokens could be
    /// accepted from a server that only claims to be it.
    /// </summary>
    internal static DiscoveryDocument Parse(IdpAnswer answer, string expectedIssuer)
    {
        var issuer = answer.String("issuer");
        var token = Url(answer.String("token_endpoint"));
        var jwks = Url(answer.String("jwks_uri"));
        if (issuer is null || token is null || jwks is null || Url(answer.String("authorization_endpoint")) is null)
        {
            throw new NextIdpException(NextIdpErrorCodes.DiscoveryFailed, "The discovery document is missing endpoints.");
        }

        if (NextIdpSettings.WithoutTrailingSlashes(issuer) != expectedIssuer)
        {
            throw new NextIdpException(NextIdpErrorCodes.DiscoveryFailed, "The discovery document names a different issuer.");
        }

        return new DiscoveryDocument(issuer, token, jwks, Url(answer.String("introspection_endpoint")))
        {
            UserinfoEndpoint = Url(answer.String("userinfo_endpoint")),
            RevocationEndpoint = Url(answer.String("revocation_endpoint")),
            EndSessionEndpoint = Url(answer.String("end_session_endpoint")),
            PushedAuthorizationRequestEndpoint = Url(answer.String("pushed_authorization_request_endpoint")),
        };
    }

    private static string? Url(string? value) =>
        value is not null && Uri.TryCreate(value, UriKind.Absolute, out var url)
            && (url.Scheme == Uri.UriSchemeHttps || url.Scheme == Uri.UriSchemeHttp)
            ? value
            : null;
}
