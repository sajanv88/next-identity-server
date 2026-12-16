using System.Text.Json.Nodes;
using Microsoft.Extensions.DependencyInjection;

namespace NextIdp.Tests;

/// <summary>Ed25519 tokens signed by jose, the auth server's JOSE library (Vectors/jose-ed25519.json).</summary>
public sealed class JoseVectorTests : IDisposable
{
    private static readonly JsonObject Vectors =
        JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Vectors", "jose-ed25519.json")))!.AsObject();

    private readonly FakeIssuer _issuer = new();
    private readonly ServiceProvider _provider;

    public JoseVectorTests()
    {
        _issuer.ExtraKeys.Add(Vectors["jwk"]!.AsObject());
        _provider = Setup.Provider(_issuer);
    }

    private IAccessTokenVerifier Verifier => _provider.GetRequiredService<IAccessTokenVerifier>();

    public void Dispose()
    {
        _provider.Dispose();
        _issuer.Dispose();
    }

    [Fact]
    public async Task Accepts_jose_s_Ed25519_token()
    {
        var token = await Verifier.VerifyAsync((string)Vectors["ed25519"]!, ["orders:read"], TestContext.Current.CancellationToken);

        Assert.Equal("user-1", token.Subject);
        Assert.Equal("client-123", token.ClientId);
        Assert.Equal([FakeIssuer.ApiUrl], token.Audience);
    }

    [Fact]
    public async Task Refuses_jose_s_token_under_the_deprecated_EdDSA_name()
    {
        var error = await Assert.ThrowsAsync<NextIdpException>(() =>
            Verifier.VerifyAsync((string)Vectors["eddsa"]!, cancellationToken: TestContext.Current.CancellationToken));
        Assert.Equal(NextIdpErrorCodes.InvalidToken, error.Code);
    }

    [Fact]
    public async Task Refuses_jose_s_token_with_a_changed_signature()
    {
        var token = (string)Vectors["ed25519"]!;
        var changed = token[..^2] + (token[^2] == 'A' ? 'B' : 'A') + token[^1];

        var error = await Assert.ThrowsAsync<NextIdpException>(() =>
            Verifier.VerifyAsync(changed, cancellationToken: TestContext.Current.CancellationToken));
        Assert.Equal(NextIdpErrorCodes.InvalidToken, error.Code);
    }
}
