using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;

namespace NextIdp.Tests;

public sealed class AccessTokenVerifierTests : IDisposable
{
    private readonly FakeIssuer _issuer = new();
    private readonly ServiceProvider _provider;

    public AccessTokenVerifierTests()
    {
        _provider = Setup.Provider(_issuer);
    }

    private IAccessTokenVerifier Verifier => _provider.GetRequiredService<IAccessTokenVerifier>();

    public void Dispose()
    {
        _provider.Dispose();
        _issuer.Dispose();
    }

    [Theory]
    [InlineData("RS256")]
    [InlineData("PS256")]
    [InlineData("ES256")]
    [InlineData("Ed25519")]
    public async Task Accepts_a_JWT_access_token_signed_by_the_issuer(string alg)
    {
        var raw = _issuer.AccessToken(alg: alg);

        var token = await Verifier.VerifyAsync(raw, ["orders:read"], TestContext.Current.CancellationToken);

        Assert.Equal("user-1", token.Subject);
        Assert.Equal(FakeIssuer.ClientId, token.ClientId);
        Assert.False(token.IsService);
        Assert.Equal(["openid", "orders:read"], token.Scopes);
        Assert.Contains(FakeIssuer.ApiUrl, token.Audience);
        Assert.Equal(raw, token.Raw);
    }

    [Fact]
    public async Task Refuses_the_deprecated_EdDSA_name()
    {
        await AssertInvalid(_issuer.AccessToken(alg: "EdDSA"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("JWT")]
    [InlineData("logout+jwt")]
    public async Task Refuses_a_JWT_that_isnt_an_access_token(string? typ)
    {
        var error = await AssertInvalid(_issuer.AccessToken(typ: typ));
        Assert.Contains("typ", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Accepts_the_media_type_spelling_of_typ_in_any_case()
    {
        var token = await Verifier.VerifyAsync(_issuer.AccessToken(typ: "Application/AT+JWT"), cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal("user-1", token.Subject);
    }

    [Theory]
    [InlineData("RS256")]
    [InlineData("Ed25519")]
    public async Task Refuses_a_forged_signature(string alg)
    {
        await AssertInvalid(_issuer.AccessToken(alg: alg, forge: true));
    }

    [Fact]
    public async Task Refuses_a_token_for_another_API_or_with_a_trailing_slash()
    {
        await AssertInvalid(_issuer.AccessToken(aud: "https://other.example.test"));
        await AssertInvalid(_issuer.AccessToken(aud: FakeIssuer.ApiUrl + "/"));
    }

    [Fact]
    public async Task Refuses_a_token_from_another_issuer()
    {
        await AssertInvalid(_issuer.AccessToken(claims => claims["iss"] = "https://evil.example.test"));
    }

    [Fact]
    public async Task Allows_a_minute_of_clock_skew_and_no_more()
    {
        var raw = _issuer.AccessToken(lifetime: TimeSpan.FromMinutes(1));
        _issuer.Time.Advance(TimeSpan.FromSeconds(110));
        await Verifier.VerifyAsync(raw, cancellationToken: TestContext.Current.CancellationToken);

        _issuer.Time.Advance(TimeSpan.FromSeconds(20));
        await AssertInvalid(raw);
    }

    [Fact]
    public async Task Refuses_a_token_without_an_expiry()
    {
        await AssertInvalid(_issuer.AccessToken(claims => claims.Remove("exp")));
    }

    [Fact]
    public async Task Fetches_the_keys_again_for_an_unknown_kid_at_most_once_a_minute()
    {
        await Verifier.VerifyAsync(_issuer.AccessToken(), cancellationToken: TestContext.Current.CancellationToken);
        _issuer.RsaKid = "k2";
        var rotated = _issuer.AccessToken();

        await AssertInvalid(rotated);
        Assert.Equal(1, _issuer.Calls("/jwks", "GET"));

        _issuer.Time.Advance(TimeSpan.FromMinutes(1));
        await Verifier.VerifyAsync(rotated, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(2, _issuer.Calls("/jwks", "GET"));
    }

    [Fact]
    public async Task Names_the_scopes_the_route_needs_when_one_is_missing()
    {
        var error = await Assert.ThrowsAsync<NextIdpException>(() =>
            Verifier.VerifyAsync(_issuer.AccessToken(), ["orders:read", "orders:write"], TestContext.Current.CancellationToken));

        Assert.Equal(NextIdpErrorCodes.InsufficientScope, error.Code);
        Assert.Equal(403, error.Status);
        Assert.Equal(["orders:read", "orders:write"], error.Scopes);
        Assert.Equal("The access token lacks: orders:write.", error.Message);
    }

    [Fact]
    public async Task Says_missing_token_without_a_bearer_token()
    {
        foreach (var header in new[] { null, "", "Basic abc", "Bearer", "Bearer a b" })
        {
            var error = await Assert.ThrowsAsync<NextIdpException>(() =>
                Verifier.VerifyBearerAsync(header, ["orders:read"], TestContext.Current.CancellationToken));
            Assert.Equal(NextIdpErrorCodes.MissingToken, error.Code);
            Assert.Equal(["orders:read"], error.Scopes);
        }
    }

    [Fact]
    public async Task Reads_the_bearer_token_from_the_header()
    {
        var token = await Verifier.VerifyBearerAsync($"bearer  {_issuer.AccessToken()}", cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal("user-1", token.Subject);
    }

    [Fact]
    public async Task Answers_discovery_failed_when_the_keys_cant_be_fetched()
    {
        _issuer.KeysBroken = true;
        var error = await Assert.ThrowsAsync<NextIdpException>(() =>
            Verifier.VerifyAsync(_issuer.AccessToken(), cancellationToken: TestContext.Current.CancellationToken));
        Assert.Equal(NextIdpErrorCodes.DiscoveryFailed, error.Code);
        Assert.False(error.IsTokenError);
    }

    [Fact]
    public async Task Answers_discovery_failed_when_the_auth_server_is_down_and_tries_again_later()
    {
        _issuer.Down = true;
        var error = await Assert.ThrowsAsync<NextIdpException>(() =>
            Verifier.VerifyAsync(_issuer.AccessToken(), cancellationToken: TestContext.Current.CancellationToken));
        Assert.Equal(NextIdpErrorCodes.DiscoveryFailed, error.Code);

        _issuer.Down = false;
        await Verifier.VerifyAsync(_issuer.AccessToken(), cancellationToken: TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task Checks_an_opaque_token_by_introspection()
    {
        var token = await Verifier.VerifyAsync(_issuer.OpaqueToken(), ["orders:read"], TestContext.Current.CancellationToken);

        Assert.Equal("user-1", token.Subject);
        Assert.Equal(1, _issuer.Calls("/introspect"));
        Assert.Contains($"Basic", _issuer.Requests.Last().Authorization, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Keeps_an_introspection_answer_a_minute()
    {
        var raw = _issuer.OpaqueToken();
        await Verifier.VerifyAsync(raw, cancellationToken: TestContext.Current.CancellationToken);
        _issuer.Revoke(raw);

        var kept = await Verifier.VerifyAsync(raw, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(raw, kept.Raw);
        Assert.Equal(1, _issuer.Calls("/introspect"));

        _issuer.Time.Advance(TimeSpan.FromMinutes(1));
        var error = await AssertInvalid(raw);
        Assert.Equal("The access token isn't active.", error.Message);
    }

    [Fact]
    public async Task Refuses_an_opaque_token_for_another_API_or_issuer_or_expired()
    {
        await AssertInvalid(_issuer.OpaqueToken(claims => claims["aud"] = "https://other.example.test"));
        // RFC 7519: a string aud is one audience, so this API inside a longer one isn't named.
        await AssertInvalid(_issuer.OpaqueToken(claims => claims["aud"] = $"{FakeIssuer.ApiUrl} https://other.example.test"));
        await AssertInvalid(_issuer.OpaqueToken(claims => claims["iss"] = "https://evil.example.test"));
        await AssertInvalid(_issuer.OpaqueToken(claims => claims["exp"] = _issuer.Time.GetUtcNow().ToUnixTimeSeconds() - 1));
    }

    [Fact]
    public async Task Accepts_its_own_opaque_tokens_only_when_asked()
    {
        var own = _issuer.OpaqueToken(claims =>
        {
            claims.Remove("aud");
            claims["client_id"] = FakeIssuer.ApiClientId;
        });
        await AssertInvalid(own);

        using var provider = Setup.Provider(_issuer, options => options.AcceptOwnTokens = true);
        var token = await provider.GetRequiredService<IAccessTokenVerifier>().VerifyAsync(own, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(FakeIssuer.ApiClientId, token.ClientId);
    }

    [Fact]
    public async Task Says_misconfigured_when_introspection_refuses_the_credentials()
    {
        using var provider = Setup.Provider(_issuer, options => options.ClientSecret = "wrong");
        var error = await Assert.ThrowsAsync<NextIdpException>(() =>
            provider.GetRequiredService<IAccessTokenVerifier>().VerifyAsync(_issuer.OpaqueToken(), cancellationToken: TestContext.Current.CancellationToken));
        Assert.Equal(NextIdpErrorCodes.Misconfigured, error.Code);
        Assert.Equal(401, error.Status);
    }

    [Fact]
    public async Task Cant_check_an_opaque_token_without_the_APIs_credentials()
    {
        using var provider = Setup.Provider(_issuer, options => options.ClientSecret = null);
        var error = await Assert.ThrowsAsync<NextIdpException>(() =>
            provider.GetRequiredService<IAccessTokenVerifier>().VerifyAsync(_issuer.OpaqueToken(), cancellationToken: TestContext.Current.CancellationToken));
        Assert.Equal(NextIdpErrorCodes.InvalidToken, error.Code);
        Assert.Contains("introspection", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Names_the_resource_metadata_in_a_refusal_when_its_on()
    {
        using var provider = Setup.Provider(_issuer, options => options.ResourceMetadata = new ResourceMetadataOptions());
        var error = await Assert.ThrowsAsync<NextIdpException>(() =>
            provider.GetRequiredService<IAccessTokenVerifier>().VerifyAsync("nope", cancellationToken: TestContext.Current.CancellationToken));
        Assert.Equal("https://api.example.test/.well-known/oauth-protected-resource", error.ResourceMetadata);
    }

    [Fact]
    public async Task Reads_every_claim()
    {
        var token = await Verifier.VerifyAsync(
            _issuer.AccessToken(claims => claims["act"] = new JsonObject { ["sub"] = "mcp-server" }),
            cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal("mcp-server", token.Claims["act"].GetProperty("sub").GetString());
        Assert.NotNull(token.ExpiresAt);
    }

    private async Task<NextIdpException> AssertInvalid(string token)
    {
        var error = await Assert.ThrowsAsync<NextIdpException>(() => Verifier.VerifyAsync(token, cancellationToken: TestContext.Current.CancellationToken));
        Assert.Equal(NextIdpErrorCodes.InvalidToken, error.Code);
        Assert.Equal(401, error.Status);
        return error;
    }
}
