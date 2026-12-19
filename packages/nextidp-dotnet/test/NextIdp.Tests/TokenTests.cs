using System.Net;
using Microsoft.Extensions.DependencyInjection;
using NextIdp.Tokens;

namespace NextIdp.Tests;

public sealed class TokenTests : IDisposable
{
    private readonly FakeIssuer _issuer = new();
    private readonly ServiceProvider _provider;

    public TokenTests()
    {
        _provider = Setup.Provider(_issuer, options => options.Resource = FakeIssuer.ApiUrl);
    }

    private INextIdpTokens Tokens => _provider.GetRequiredService<INextIdpTokens>();

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    public void Dispose()
    {
        _provider.Dispose();
        _issuer.Dispose();
    }

    [Fact]
    public async Task Keeps_a_service_token_per_scopes_and_API()
    {
        var first = await Tokens.GetServiceTokenAsync(["orders:read", "orders:write"], cancellationToken: Cancel);
        var again = await Tokens.GetServiceTokenAsync(["orders:write", "orders:read", "orders:read"], cancellationToken: Cancel);
        var other = await Tokens.GetServiceTokenAsync(["orders:read"], cancellationToken: Cancel);
        var elsewhere = await Tokens.GetServiceTokenAsync(["orders:read"], "https://billing.example.test", cancellationToken: Cancel);

        Assert.Equal(first, again);
        Assert.NotEqual(first, other);
        Assert.NotEqual(other, elsewhere);
        Assert.Equal(3, _issuer.Calls("/token"));
        Assert.Contains("scope=orders%3Aread+orders%3Awrite", _issuer.Requests.First(request => request.Path == "/token").Body, StringComparison.Ordinal);
        Assert.Contains($"resource={Uri.EscapeDataString(FakeIssuer.ApiUrl)}", _issuer.Requests.First(request => request.Path == "/token").Body, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Shares_one_request_between_callers_at_the_same_time()
    {
        _issuer.HoldTokenEndpoint = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var calls = Enumerable.Range(0, 5).Select(_ => Tokens.GetServiceTokenAsync(cancellationToken: Cancel)).ToList();
        _issuer.HoldTokenEndpoint.SetResult();

        var tokens = await Task.WhenAll(calls);

        Assert.Single(tokens.Distinct());
        Assert.Equal(1, _issuer.Calls("/token"));
    }

    [Fact]
    public async Task Renews_a_minute_before_expiry_or_at_half_a_short_lifetime()
    {
        var first = await Tokens.GetServiceTokenAsync(cancellationToken: Cancel);
        _issuer.Time.Advance(TimeSpan.FromSeconds(539));
        Assert.Equal(first, await Tokens.GetServiceTokenAsync(cancellationToken: Cancel));

        _issuer.Time.Advance(TimeSpan.FromSeconds(1));
        Assert.NotEqual(first, await Tokens.GetServiceTokenAsync(cancellationToken: Cancel));

        _issuer.ServiceTokenLifetime = 60;
        var brief = await Tokens.GetServiceTokenAsync(["orders:read"], cancellationToken: Cancel);
        _issuer.Time.Advance(TimeSpan.FromSeconds(30));
        Assert.NotEqual(brief, await Tokens.GetServiceTokenAsync(["orders:read"], cancellationToken: Cancel));
    }

    [Fact]
    public async Task Doesnt_keep_a_token_without_a_lifetime()
    {
        _issuer.ServiceTokenLifetime = null;

        Assert.NotEqual(await Tokens.GetServiceTokenAsync(cancellationToken: Cancel), await Tokens.GetServiceTokenAsync(cancellationToken: Cancel));
    }

    [Fact]
    public async Task Never_keeps_a_refusal()
    {
        var error = await Assert.ThrowsAsync<NextIdpException>(() => Tokens.GetServiceTokenAsync(["forbidden"], cancellationToken: Cancel));
        Assert.Equal(NextIdpErrorCodes.ServiceTokenFailed, error.Code);
        Assert.Equal("The token endpoint refused: invalid_scope.", error.Message);
        Assert.Equal(400, error.Status);

        await Assert.ThrowsAsync<NextIdpException>(() => Tokens.GetServiceTokenAsync(["forbidden"], cancellationToken: Cancel));
        Assert.Equal(2, _issuer.Calls("/token"));
    }

    [Fact]
    public async Task Says_service_token_failed_when_the_auth_server_is_down()
    {
        await Tokens.GetServiceTokenAsync(cancellationToken: Cancel);
        _issuer.Down = true;

        var error = await Assert.ThrowsAsync<NextIdpException>(() => Tokens.GetServiceTokenAsync(["orders:read"], cancellationToken: Cancel));
        Assert.Equal(NextIdpErrorCodes.ServiceTokenFailed, error.Code);
    }

    [Fact]
    public async Task Forgets_a_dropped_token()
    {
        var first = await Tokens.GetServiceTokenAsync(cancellationToken: Cancel);
        Tokens.DropServiceToken(first);

        Assert.NotEqual(first, await Tokens.GetServiceTokenAsync(cancellationToken: Cancel));
    }

    [Fact]
    public async Task Refuses_a_scope_with_spaces_and_needs_the_clients_secret()
    {
        var spaces = await Assert.ThrowsAsync<NextIdpException>(() => Tokens.GetServiceTokenAsync(["a b"], cancellationToken: Cancel));
        Assert.Equal(NextIdpErrorCodes.Misconfigured, spaces.Code);

        using var provider = Setup.Provider(_issuer, options => options.ClientSecret = null);
        var error = await Assert.ThrowsAsync<NextIdpException>(() =>
            provider.GetRequiredService<INextIdpTokens>().GetServiceTokenAsync(cancellationToken: Cancel));
        Assert.Equal(NextIdpErrorCodes.Misconfigured, error.Code);
    }

    [Fact]
    public async Task Exchanges_a_token_once_per_subject_API_and_scopes()
    {
        var subject = _issuer.AccessToken();
        var first = await Tokens.ExchangeAsync(subject, "https://billing.example.test", ["billing:read"], cancellationToken: Cancel);
        var again = await Tokens.ExchangeAsync(subject, "https://billing.example.test", ["billing:read"], cancellationToken: Cancel);
        var other = await Tokens.ExchangeAsync(_issuer.AccessToken(), "https://billing.example.test", ["billing:read"], cancellationToken: Cancel);

        Assert.Equal(first, again);
        Assert.NotEqual(first, other);
        var body = _issuer.Requests.First(request => request.Path == "/token").Body;
        Assert.Contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Atoken-exchange", body, StringComparison.Ordinal);
        Assert.Contains("requested_token_type=urn%3Aietf%3Aparams%3Aoauth%3Atoken-type%3Aaccess_token", body, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Never_keeps_an_exchanged_token_past_its_subject()
    {
        var subject = _issuer.AccessToken(lifetime: TimeSpan.FromMinutes(3));
        var first = await Tokens.ExchangeAsync(subject, "https://billing.example.test", cancellationToken: Cancel);
        _issuer.Time.Advance(TimeSpan.FromSeconds(119));
        Assert.Equal(first, await Tokens.ExchangeAsync(subject, "https://billing.example.test", cancellationToken: Cancel));

        _issuer.Time.Advance(TimeSpan.FromSeconds(1));
        Assert.NotEqual(first, await Tokens.ExchangeAsync(subject, "https://billing.example.test", cancellationToken: Cancel));
    }

    [Fact]
    public async Task Says_token_exchange_failed_when_refused()
    {
        var error = await Assert.ThrowsAsync<NextIdpException>(() =>
            Tokens.ExchangeAsync(_issuer.AccessToken(), "https://forbidden.example.test", cancellationToken: Cancel));

        Assert.Equal(NextIdpErrorCodes.TokenExchangeFailed, error.Code);
        Assert.Equal("The token endpoint refused: invalid_target.", error.Message);
    }

    [Fact]
    public void Keys_tokens_so_any_values_stay_apart()
    {
        Assert.NotEqual(NextIdpTokens.KeyOf("a\",\"b", null), NextIdpTokens.KeyOf("a", "b"));
        Assert.Null(NextIdpTokens.ExpiryOf("opaque"));
    }

    [Fact]
    public void Renews_a_kept_token_in_time()
    {
        var now = DateTimeOffset.UnixEpoch;
        Assert.Equal(now + TimeSpan.FromSeconds(540), Issued.From("t", 600, now).Until);
        Assert.Equal(now + TimeSpan.FromSeconds(30), Issued.From("t", 60, now).Until);
        Assert.Equal(now, Issued.From("t", null, now).Until);
        Assert.Equal(now + TimeSpan.FromSeconds(240), Issued.From("t", 600, now, now + TimeSpan.FromMinutes(5)).Until);
    }
}

public sealed class TokenHandlerTests : IDisposable
{
    private readonly FakeIssuer _issuer = new();
    private readonly RecordingApi _api = new();

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    public void Dispose() => _issuer.Dispose();

    private ServiceProvider Provider(Action<IServiceCollection> clients) =>
        Setup.Provider(_issuer, options => options.Resource = FakeIssuer.ApiUrl, services =>
        {
            clients(services);
            services.AddSingleton(_api);
        });

    [Fact]
    public async Task Sends_the_token_to_its_API_only()
    {
        using var provider = Provider(services => services.AddHttpClient("orders")
            .AddNextIdpServiceToken(["orders:read"])
            .ConfigurePrimaryHttpMessageHandler(sp => sp.GetRequiredService<RecordingApi>().Handler()));
        var client = provider.GetRequiredService<IHttpClientFactory>().CreateClient("orders");

        using var mine = new HttpRequestMessage(HttpMethod.Get, $"{FakeIssuer.ApiUrl}/orders");
        mine.Headers.TryAddWithoutValidation("authorization", "Bearer theirs");
        (await client.SendAsync(mine, Cancel)).Dispose();
        (await client.GetAsync(new Uri("https://evil.example.test/steal"), Cancel)).Dispose();
        (await client.GetAsync(new Uri("http://api.example.test/orders"), Cancel)).Dispose();

        Assert.StartsWith("Bearer ", _api.Seen[0].Authorization, StringComparison.Ordinal);
        Assert.NotEqual("Bearer theirs", _api.Seen[0].Authorization);
        Assert.Null(_api.Seen[1].Authorization);
        Assert.Null(_api.Seen[2].Authorization);
    }

    [Fact]
    public async Task Uses_the_clients_base_address_when_no_origins_are_listed()
    {
        using var provider = Setup.Provider(_issuer, more: services =>
        {
            services.AddSingleton(_api);
            services.AddHttpClient("billing", client => client.BaseAddress = new Uri("https://billing.example.test/v1/"))
                .AddNextIdpServiceToken()
                .ConfigurePrimaryHttpMessageHandler(sp => sp.GetRequiredService<RecordingApi>().Handler());
        });
        Setup.ValidateOnStart(provider);
        var client = provider.GetRequiredService<IHttpClientFactory>().CreateClient("billing");

        (await client.GetAsync(new Uri("invoices", UriKind.Relative), Cancel)).Dispose();

        Assert.NotNull(_api.Seen[0].Authorization);
    }

    [Fact]
    public void Refuses_to_start_without_a_place_to_send_the_token()
    {
        using var provider = Setup.Provider(_issuer, more: services => services.AddHttpClient("nowhere").AddNextIdpServiceToken());

        var error = Assert.Throws<Microsoft.Extensions.Options.OptionsValidationException>(
            () => Setup.ValidateOnStart(provider));
        Assert.Contains("to know where the token may go", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Sends_once_more_with_a_new_token_after_a_401()
    {
        using var provider = Provider(services => services.AddHttpClient("orders")
            .AddNextIdpServiceToken()
            .ConfigurePrimaryHttpMessageHandler(sp => sp.GetRequiredService<RecordingApi>().Handler()));
        var client = provider.GetRequiredService<IHttpClientFactory>().CreateClient("orders");
        _api.Refuse = 1;

        using var body = new StringContent("{}");
        using var response = await client.PostAsync(new Uri($"{FakeIssuer.ApiUrl}/orders"), body, Cancel);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(2, _api.Seen.Count);
        Assert.NotEqual(_api.Seen[0].Authorization, _api.Seen[1].Authorization);
        Assert.Equal("{}", _api.Seen[1].Body);
    }

    [Fact]
    public async Task Doesnt_send_a_stream_twice_or_retry_twice()
    {
        using var provider = Provider(services => services.AddHttpClient("orders")
            .AddNextIdpServiceToken()
            .ConfigurePrimaryHttpMessageHandler(sp => sp.GetRequiredService<RecordingApi>().Handler()));
        var client = provider.GetRequiredService<IHttpClientFactory>().CreateClient("orders");

        _api.Refuse = 1;
        using var stream = new MemoryStream([1, 2, 3]);
        using var body = new StreamContent(stream);
        using var streamed = await client.PostAsync(new Uri($"{FakeIssuer.ApiUrl}/orders"), body, Cancel);
        Assert.Equal(HttpStatusCode.Unauthorized, streamed.StatusCode);
        Assert.Single(_api.Seen);

        _api.Refuse = 2;
        using var refused = await client.GetAsync(new Uri($"{FakeIssuer.ApiUrl}/orders"), Cancel);
        Assert.Equal(HttpStatusCode.Unauthorized, refused.StatusCode);
        Assert.Equal(3, _api.Seen.Count);
    }

    [Fact]
    public async Task Exchanges_the_current_requests_token_for_the_next_API()
    {
        var source = new FixedSubject { Current = _issuer.AccessToken() };
        using var provider = Provider(services =>
        {
            services.AddSingleton<ISubjectTokenSource>(source);
            services.AddHttpClient("billing")
                .AddNextIdpExchangedToken("https://billing.example.test", ["billing:read"])
                .ConfigurePrimaryHttpMessageHandler(sp => sp.GetRequiredService<RecordingApi>().Handler());
        });
        var client = provider.GetRequiredService<IHttpClientFactory>().CreateClient("billing");

        (await client.GetAsync(new Uri("https://billing.example.test/invoices"), Cancel)).Dispose();

        Assert.NotNull(_api.Seen[0].Authorization);
        Assert.DoesNotContain(source.Current, _api.Seen[0].Authorization!, StringComparison.Ordinal);

        source.Current = null;
        var error = await Assert.ThrowsAsync<NextIdpException>(() => client.GetAsync(new Uri("https://billing.example.test/invoices"), Cancel));
        Assert.Equal(NextIdpErrorCodes.Misconfigured, error.Code);
    }

    private sealed class FixedSubject : ISubjectTokenSource
    {
        public string? Current { get; set; }
    }
}

/// <summary>An API that records what it was sent, and answers 401 to the first <see cref="Refuse"/> requests.</summary>
internal sealed class RecordingApi
{
    public List<(string? Authorization, string Body)> Seen { get; } = [];

    public int Refuse { get; set; }

    public HttpMessageHandler Handler() => new Stub(this);

    private sealed class Stub(RecordingApi api) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var body = request.Content is null ? string.Empty : await request.Content.ReadAsStringAsync(cancellationToken);
            api.Seen.Add((request.Headers.Authorization?.ToString(), body));
            if (api.Refuse > 0)
            {
                api.Refuse--;
                return new HttpResponseMessage(HttpStatusCode.Unauthorized);
            }

            return new HttpResponseMessage(HttpStatusCode.OK);
        }
    }
}
