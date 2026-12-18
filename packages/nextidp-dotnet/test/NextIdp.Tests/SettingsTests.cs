using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace NextIdp.Tests;

public sealed class SettingsTests
{
    private static Action Validator(IConfiguration configuration, Action<NextIdpBuilder>? parts = null, Action<NextIdpOptions>? configure = null)
    {
        var services = new ServiceCollection();
        var builder = services.AddNextIdp(configuration, configure);
        parts?.Invoke(builder);
        var provider = services.BuildServiceProvider();
        return () => Setup.ValidateOnStart(provider);
    }

    [Fact]
    public void Names_every_problem_at_startup()
    {
        var validator = Validator(Setup.Empty, builder => builder.AddApi().AddServiceTokens());

        var error = Assert.Throws<OptionsValidationException>(validator);

        Assert.Equal(
            [
                "nextidp is misconfigured: Issuer (IDP_ISSUER) is required.",
                "nextidp is misconfigured: Audience (IDP_AUDIENCE) is required to check access tokens: this API's URI.",
                "nextidp is misconfigured: ClientId (IDP_CLIENT_ID) is required for service tokens.",
                "nextidp is misconfigured: ClientSecret (IDP_CLIENT_SECRET) is required for service tokens: a confidential client.",
            ],
            error.Failures);
    }

    [Fact]
    public void Reads_the_NextIdp_section_then_the_IDP_variables()
    {
        var configuration = Setup.Configuration(
            ("NextIdp:Issuer", "https://auth.example.test/"),
            ("IDP_ISSUER", "https://ignored.example.test"),
            ("IDP_AUDIENCE", "https://api.example.test"),
            ("IDP_CLIENT_ID", "api-client"),
            ("IDP_CLIENT_SECRET", "secret"),
            ("IDP_RESOURCE_METADATA", "true"));
        var services = new ServiceCollection();
        services.AddNextIdp(configuration).AddApi();
        using var provider = services.BuildServiceProvider();
        Setup.ValidateOnStart(provider);

        var options = provider.GetRequiredService<IOptions<NextIdpOptions>>().Value;
        var settings = NextIdpSettings.ResolveOrThrow(options, new NextIdpParts());
        Assert.Equal("https://auth.example.test", settings.Issuer);
        Assert.Equal("https://api.example.test", settings.Audience);
        Assert.Equal("api-client", settings.ClientId);
        Assert.Equal("https://api.example.test/.well-known/oauth-protected-resource", settings.ResourceMetadata!.Url);
    }

    [Fact]
    public void Lets_AddApi_set_the_audience()
    {
        var services = new ServiceCollection();
        services.AddNextIdp(Setup.Configuration(("IDP_ISSUER", "https://auth.example.test"), ("IDP_AUDIENCE", "https://from-env.example.test")))
            .AddApi(api => api.Audience = "https://orders.example.test");
        using var provider = services.BuildServiceProvider();

        Assert.Equal("https://orders.example.test", provider.GetRequiredService<IOptions<NextIdpOptions>>().Value.Audience);
    }

    [Theory]
    [InlineData("http://auth.example.test", false)]
    [InlineData("http://localhost:3000", true)]
    [InlineData("http://127.0.0.1:3000", true)]
    [InlineData("http://auth.localhost", true)]
    [InlineData("https://auth.example.test?x=1", false)]
    [InlineData("auth.example.test", false)]
    public void Accepts_http_only_on_this_machine(string issuer, bool ok)
    {
        var validator = Validator(Setup.Configuration(("IDP_ISSUER", issuer)));
        if (ok)
        {
            validator();
        }
        else
        {
            Assert.Throws<OptionsValidationException>(validator);
        }
    }

    [Fact]
    public void Accepts_any_http_issuer_with_AllowHttp()
    {
        Validator(Setup.Configuration(("IDP_ISSUER", "http://auth.localtest.me:3000"), ("IDP_ALLOW_HTTP", "true")))();
    }

    [Fact]
    public void Refuses_a_flag_that_isnt_true_or_false()
    {
        var error = Assert.Throws<OptionsValidationException>(
            Validator(Setup.Configuration(("IDP_ISSUER", "https://auth.example.test"), ("IDP_ALLOW_HTTP", "yes"))));
        Assert.Contains("AllowHttp (IDP_ALLOW_HTTP) must be \"true\" or \"false\"", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Puts_the_metadata_between_the_host_and_the_resources_path()
    {
        var problems = new List<string>();
        var settings = NextIdpSettings.Resolve(
            new NextIdpOptions
            {
                Issuer = "https://auth.example.test",
                Audience = "https://mcp.example.test/mcp/",
                ResourceMetadata = new ResourceMetadataOptions { Scopes = ["orders:read", "offline_access", " orders:read "], Name = " Orders " },
            },
            new NextIdpParts { Api = true },
            problems);

        Assert.Empty(problems);
        Assert.Equal("https://mcp.example.test/.well-known/oauth-protected-resource/mcp", settings!.ResourceMetadata!.Url);
        Assert.Equal(["orders:read"], settings.ResourceMetadata.Scopes);
        Assert.Equal("Orders", settings.ResourceMetadata.Name);
    }

    [Fact]
    public void Refuses_metadata_for_an_audience_that_isnt_an_http_URL()
    {
        var problems = new List<string>();
        NextIdpSettings.Resolve(
            new NextIdpOptions { Issuer = "https://auth.example.test", Audience = "urn:orders", ResourceMetadata = new ResourceMetadataOptions() },
            new NextIdpParts { Api = true },
            problems);

        Assert.Equal(["ResourceMetadata needs Audience (IDP_AUDIENCE) to be an http(s) URL with no query, like https://mcp.example.com/mcp"], problems);
    }

    [Fact]
    public void Keeps_a_resource_exactly_as_written()
    {
        var settings = NextIdpSettings.ResolveOrThrow(
            new NextIdpOptions { Issuer = "https://auth.example.test", Resource = "https://API.example.test/", Audience = "urn:orders" },
            new NextIdpParts());

        Assert.Equal("https://API.example.test/", settings.Resource);
        Assert.Equal("urn:orders", settings.Audience);
    }
}
