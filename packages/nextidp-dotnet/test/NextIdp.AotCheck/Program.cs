using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using NextIdp;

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
services.AddNextIdp(configuration).AddServiceTokens();
services.AddHttpClient("orders", client => client.BaseAddress = new Uri("https://orders.example.test"))
    .AddNextIdpServiceToken(["orders:read"]);

using var provider = services.BuildServiceProvider();
var verifier = provider.GetRequiredService<IAccessTokenVerifier>();
var error = await Assert(() => verifier.VerifyBearerAsync(null));
Console.WriteLine(error.Code == NextIdpErrorCodes.MissingToken ? "ok" : $"unexpected: {error.Code}");
return error.Code == NextIdpErrorCodes.MissingToken ? 0 : 1;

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
