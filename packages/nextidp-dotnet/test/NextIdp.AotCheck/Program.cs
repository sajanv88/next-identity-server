using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using NextIdp;
using NextIdp.Management;
using NextIdp.Webhooks;

var configuration = new ConfigurationBuilder()
    .AddInMemoryCollection(new Dictionary<string, string?>
    {
        ["NextIdp:Issuer"] = "https://auth.example.test",
        ["NextIdp:Audience"] = "https://api.example.test",
        ["NextIdp:ClientId"] = "service",
        ["NextIdp:ClientSecret"] = "secret",
    })
    .Build();

var services = new ServiceCollection();
services.AddLogging();
services.AddNextIdp(configuration).AddServiceTokens().AddManagement().AddWebhooks();
services.AddHttpClient(NextIdpDefaults.HttpClientName).ConfigurePrimaryHttpMessageHandler(() => new Unreachable());
services.AddHttpClient("orders", client => client.BaseAddress = new Uri("https://orders.example.test"))
    .AddNextIdpServiceToken(["orders:read"]);

using var provider = services.BuildServiceProvider();
var verifier = provider.GetRequiredService<IAccessTokenVerifier>();
var error = await Assert(() => verifier.VerifyBearerAsync(null));
var management = provider.GetRequiredService<INextIdpManagement>();
var refused = await Assert(() => management.DisableAsync("user-1", DateTimeOffset.UtcNow.AddDays(1), "AOT check"));
var webhooks = provider.GetRequiredService<IWebhookVerifier>();
var webhook = await Assert(() => webhooks.VerifyAsync("application/secevent+jwt", "a.b.c"u8.ToArray()));
var ok = error.Code == NextIdpErrorCodes.MissingToken
    && refused.Code == NextIdpErrorCodes.DiscoveryFailed
    && webhook.Code == NextIdpErrorCodes.DiscoveryFailed;
Console.WriteLine(ok ? "ok" : $"unexpected: {error.Code}, {refused.Code}, {webhook.Code}");
return ok ? 0 : 1;

static async Task<NextIdpException> Assert(Func<Task> call)
{
    try
    {
        await call();
    }
    catch (NextIdpException error)
    {
        return error;
    }

    throw new InvalidOperationException("No NextIdpException.");
}

/// <summary>The auth server can't be reached: the check needs no network.</summary>
internal sealed class Unreachable : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
        throw new HttpRequestException("Connection refused.");
}
