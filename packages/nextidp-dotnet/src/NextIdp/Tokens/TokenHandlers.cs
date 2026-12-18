using System.Net;
using System.Net.Http.Headers;
using Microsoft.Extensions.Http;
using Microsoft.Extensions.Options;

namespace NextIdp.Tokens;

/// <summary>Where the token of one HTTP client may go, and what it's asked for; checked at startup.</summary>
internal sealed class TokenHandlerSettings
{
    public IReadOnlyList<string> Scopes { get; set; } = [];

    public string? Resource { get; set; }

    public HashSet<string> Origins { get; } = new(StringComparer.OrdinalIgnoreCase);

    public string? Problem { get; set; }

    /// <summary>The origin of an http(s) URL, as <see cref="Uri"/> writes it, or null.</summary>
    public static string? OriginOf(Uri? url) =>
        url is { IsAbsoluteUri: true } && (url.Scheme == Uri.UriSchemeHttps || url.Scheme == Uri.UriSchemeHttp)
            ? url.GetLeftPart(UriPartial.Authority)
            : null;

    /// <summary>
    /// The listed origins, else the client's own <c>BaseAddress</c>, else the origin of an http(s)
    /// resource. A request anywhere else goes out with no token: a URL from elsewhere must never carry
    /// it away.
    /// </summary>
    public void Resolve(IEnumerable<string> listed, HttpClientFactoryOptions client, string? resource)
    {
        Origins.Clear();
        foreach (var value in listed)
        {
            if (OriginOf(Uri.TryCreate(value, UriKind.Absolute, out var url) ? url : null) is { } origin)
            {
                Origins.Add(origin);
            }
            else
            {
                Problem = "a token handler's origins must be http(s) URLs";
                return;
            }
        }

        if (Origins.Count == 0 && BaseAddressOf(client) is { } baseOrigin)
        {
            Origins.Add(baseOrigin);
        }

        if (Origins.Count == 0 && OriginOf(Uri.TryCreate(resource, UriKind.Absolute, out var target) ? target : null) is { } resourceOrigin)
        {
            Origins.Add(resourceOrigin);
        }

        if (Origins.Count == 0)
        {
            Problem = "a token handler needs origins, the client's BaseAddress, or an http(s) resource, to know where the token may go";
        }
    }

    private static string? BaseAddressOf(HttpClientFactoryOptions client)
    {
        using var probe = new HttpClient();
        foreach (var configure in client.HttpClientActions)
        {
            configure(probe);
        }

        return OriginOf(probe.BaseAddress);
    }
}

internal sealed class TokenHandlerValidator : IValidateOptions<TokenHandlerSettings>
{
    public ValidateOptionsResult Validate(string? name, TokenHandlerSettings options) =>
        options.Problem is { } problem
            ? ValidateOptionsResult.Fail($"nextidp is misconfigured: {problem} (HTTP client \"{name}\").")
            : ValidateOptionsResult.Success;
}

/// <summary>
/// Puts a token on every request to the allowed origins, and nowhere else. When the API answers 401,
/// the token is dropped and the request sent once more with a new one (a token revoked early), when
/// its body can be sent again; a second 401 is the caller's.
/// </summary>
internal abstract class TokenHandler(TokenHandlerSettings settings) : DelegatingHandler
{
    protected TokenHandlerSettings Settings { get; } = settings;

    protected abstract Task<string> TokenAsync(CancellationToken cancellationToken);

    protected abstract void Drop(string token);

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (TokenHandlerSettings.OriginOf(request.RequestUri) is not { } origin || !Settings.Origins.Contains(origin))
        {
            return await base.SendAsync(request, cancellationToken).ConfigureAwait(false);
        }

        var token = await TokenAsync(cancellationToken).ConfigureAwait(false);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var response = await base.SendAsync(request, cancellationToken).ConfigureAwait(false);
        if (response.StatusCode != HttpStatusCode.Unauthorized || !CanSendAgain(request.Content))
        {
            return response;
        }

        Drop(token);
        response.Dispose();
        using var again = Copy(request);
        again.Headers.Authorization = new AuthenticationHeaderValue("Bearer", await TokenAsync(cancellationToken).ConfigureAwait(false));
        return await base.SendAsync(again, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>A body held in memory can be sent twice; a stream can't.</summary>
    private static bool CanSendAgain(HttpContent? content) => content is null or ByteArrayContent or ReadOnlyMemoryContent;

    /// <summary>An <see cref="HttpRequestMessage"/> can't be sent twice, so the retry is a copy.</summary>
    private static HttpRequestMessage Copy(HttpRequestMessage request)
    {
        var copy = new HttpRequestMessage(request.Method, request.RequestUri)
        {
            Version = request.Version,
            VersionPolicy = request.VersionPolicy,
            Content = request.Content,
        };
        foreach (var header in request.Headers)
        {
            copy.Headers.TryAddWithoutValidation(header.Key, header.Value);
        }

        foreach (var option in request.Options)
        {
            ((IDictionary<string, object?>)copy.Options)[option.Key] = option.Value;
        }

        return copy;
    }
}

internal sealed class ServiceTokenHandler(TokenHandlerSettings settings, INextIdpTokens tokens) : TokenHandler(settings)
{
    protected override Task<string> TokenAsync(CancellationToken cancellationToken) =>
        tokens.GetServiceTokenAsync(Settings.Scopes, Settings.Resource, cancellationToken: cancellationToken);

    protected override void Drop(string token) => tokens.DropServiceToken(token);
}

internal sealed class ExchangedTokenHandler(TokenHandlerSettings settings, INextIdpTokens tokens, ISubjectTokenSource subject)
    : TokenHandler(settings)
{
    protected override Task<string> TokenAsync(CancellationToken cancellationToken)
    {
        var subjectToken = subject.Current
            ?? throw NextIdpException.Misconfiguration("an exchanged token needs a request with an access token to exchange");
        return tokens.ExchangeAsync(subjectToken, Settings.Resource!, Settings.Scopes, cancellationToken: cancellationToken);
    }

    protected override void Drop(string token) => tokens.DropExchangedToken(token);
}
