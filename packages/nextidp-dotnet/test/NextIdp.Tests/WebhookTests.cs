using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using NextIdp.Webhooks;

namespace NextIdp.Tests;

/// <summary>
/// Receiving webhooks: the shared vectors (Vectors/webhook-vectors.json, tokens Next-Identity Server
/// signed and ones it must refuse), and MapNextIdpWebhook on a real ASP.NET Core app.
/// </summary>
public sealed class WebhookTests : IAsyncDisposable
{
    private const string ContentType = "application/secevent+jwt";

    private static readonly JsonObject Vectors =
        JsonNode.Parse(File.ReadAllText(Path.Join(AppContext.BaseDirectory, "Vectors", "webhook-vectors.json")))!.AsObject();

    private static readonly string Issuer = (string)Vectors["issuer"]!;
    private static readonly JsonObject Created = Vectors["valid"]![0]!.AsObject();
    private static readonly JsonObject Refusal = Vectors["invalid"]![0]!.AsObject();

    private readonly VectorIssuer _issuer = new();
    private readonly FakeTimeProvider _time = new(DateTimeOffset.FromUnixTimeSeconds((long)Vectors["now"]!));
    private ServiceProvider? _provider;
    private WebApplication? _app;

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    public static TheoryData<int> Valid => [.. Enumerable.Range(0, Vectors["valid"]!.AsArray().Count)];

    public static TheoryData<int> Invalid => [.. Enumerable.Range(0, Vectors["invalid"]!.AsArray().Count)];

    public async ValueTask DisposeAsync()
    {
        if (_app is not null)
        {
            await _app.DisposeAsync();
        }

        if (_provider is not null)
        {
            await _provider.DisposeAsync();
        }

        _issuer.Dispose();
    }

    private void Settings(NextIdpOptions options)
    {
        options.Issuer = Issuer;
        options.AllowHttp = true;
        options.ClientId = (string)Vectors["clientId"]!;
        options.Audience = "https://billing.example.com";
    }

    private IServiceCollection AddServices(IServiceCollection services)
    {
        services.AddLogging();
        services.AddSingleton<TimeProvider>(_time);
        services.AddNextIdp(Setup.Empty, Settings).AddWebhooks();
        services.AddHttpClient(NextIdpDefaults.HttpClientName).ConfigurePrimaryHttpMessageHandler(() => _issuer);
        return services;
    }

    private IWebhookVerifier Verifier()
    {
        _provider ??= AddServices(new ServiceCollection()).BuildServiceProvider();
        return _provider.GetRequiredService<IWebhookVerifier>();
    }

    private static byte[] Body(JsonObject vector) => Encoding.UTF8.GetBytes((string)vector["token"]!);

    [Theory]
    [MemberData(nameof(Valid))]
    public async Task Takes_what_the_server_signed(int index)
    {
        var vector = Vectors["valid"]![index]!.AsObject();
        var webhook = await Verifier().VerifyAsync(ContentType, Body(vector), cancellationToken: Cancel);

        Assert.Equal((string)vector["type"]!, webhook.Type);
        Assert.Equal((string)vector["uri"]!, webhook.Uri);
        Assert.Equal((string)vector["jti"]!, webhook.Jti);
        Assert.Null(webhook.Txn);
        Assert.True(JsonNode.DeepEquals(vector["payload"], JsonNode.Parse(webhook.Payload.GetRawText())));
    }

    [Theory]
    [MemberData(nameof(Invalid))]
    public async Task Refuses_with_RFC_8935_s_code(int index)
    {
        var vector = Vectors["invalid"]![index]!.AsObject();
        var error = await Assert.ThrowsAsync<NextIdpException>(() => Verifier().VerifyAsync(ContentType, Body(vector), cancellationToken: Cancel));

        Assert.Equal(NextIdpErrorCodes.InvalidWebhook, error.Code);
        Assert.Equal((string)vector["err"]!, error.WebhookError);
    }

    [Fact]
    public async Task Refuses_another_content_type_and_an_old_token_unless_maxAge_allows_it()
    {
        var verifier = Verifier();
        var wrongType = await Assert.ThrowsAsync<NextIdpException>(() => verifier.VerifyAsync("application/jwt", Body(Created), cancellationToken: Cancel));
        Assert.Equal(WebhookErrors.InvalidRequest, wrongType.WebhookError);

        _time.Advance(TimeSpan.FromMinutes(10));
        var old = await Assert.ThrowsAsync<NextIdpException>(() => verifier.VerifyAsync(ContentType, Body(Created), cancellationToken: Cancel));
        Assert.Equal(WebhookErrors.InvalidRequest, old.WebhookError);
        var allowed = await verifier.VerifyAsync(ContentType, Body(Created), TimeSpan.FromHours(1), Cancel);
        Assert.Equal((string)Created["jti"]!, allowed.Jti);
    }

    [Fact]
    public async Task Cant_check_one_while_the_keys_cant_be_fetched()
    {
        _issuer.KeysDown = true;
        var error = await Assert.ThrowsAsync<NextIdpException>(() => Verifier().VerifyAsync(ContentType, Body(Created), cancellationToken: Cancel));
        Assert.Equal(NextIdpErrorCodes.DiscoveryFailed, error.Code);
    }

    [Fact]
    public void Needs_the_service_s_client_ID_at_startup()
    {
        var services = new ServiceCollection();
        services.AddNextIdp(Setup.Empty, options => options.Issuer = "https://auth.example.com").AddWebhooks();
        using var provider = services.BuildServiceProvider();

        var error = Assert.ThrowsAny<Exception>(() => Setup.ValidateOnStart(provider));
        Assert.Contains("ClientId (IDP_CLIENT_ID) is required for webhooks", error.Message, StringComparison.Ordinal);
    }

    private async Task<(HttpClient Client, List<string> Seen)> StartAsync()
    {
        var seen = new List<string>();
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        AddServices(builder.Services).AddNextIdp(Setup.Empty).AddApi();
        _app = builder.Build();
        _app.UseAuthentication();
        _app.UseAuthorization();
        _app.MapNextIdpWebhook("/identity-events", (webhook, _) =>
        {
            seen.Add(webhook.Type);
            return Task.CompletedTask;
        });
        await _app.StartAsync(Cancel);
        return (_app.GetTestClient(), seen);
    }

    private static async Task<HttpResponseMessage> PostAsync(HttpClient client, string body)
    {
        using var content = new StringContent(body, Encoding.UTF8, ContentType);
        return await client.PostAsync("/identity-events", content, Cancel);
    }

    [Fact]
    public async Task MapNextIdpWebhook_takes_a_webhook_with_no_bearer_token_and_answers_a_refusal()
    {
        var (client, seen) = await StartAsync();

        var taken = await PostAsync(client, (string)Created["token"]!);
        Assert.Equal(HttpStatusCode.Accepted, taken.StatusCode);

        var refused = await PostAsync(client, (string)Refusal["token"]!);
        Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
        using var answer = JsonDocument.Parse(await refused.Content.ReadAsStringAsync(Cancel));
        Assert.Equal((string)Refusal["err"]!, answer.RootElement.GetProperty("err").GetString());

        var tooLarge = await PostAsync(client, new string('a', 65 * 1024));
        Assert.Equal(HttpStatusCode.BadRequest, tooLarge.StatusCode);
        Assert.Equal(["user.created"], seen);
    }

    [Fact]
    public async Task MapNextIdpWebhook_answers_503_without_keys_and_405_to_a_GET()
    {
        var (client, _) = await StartAsync();
        _issuer.KeysDown = true;

        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await PostAsync(client, (string)Created["token"]!)).StatusCode);
        Assert.Equal(HttpStatusCode.MethodNotAllowed, (await client.GetAsync("/identity-events", Cancel)).StatusCode);
    }

    /// <summary>The issuer that signed the vectors: its discovery document and its keys.</summary>
    private sealed class VectorIssuer : HttpMessageHandler
    {
        public bool KeysDown { get; set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var url = request.RequestUri!.ToString();
            JsonNode? body = url switch
            {
                _ when url == $"{Issuer}/.well-known/openid-configuration" => new JsonObject
                {
                    ["issuer"] = Issuer,
                    ["authorization_endpoint"] = $"{Issuer}/authorize",
                    ["token_endpoint"] = $"{Issuer}/token",
                    ["jwks_uri"] = $"{Issuer}/jwks",
                },
                _ when url == $"{Issuer}/jwks" && !KeysDown => Vectors["jwks"]!.DeepClone(),
                _ => null,
            };
            return Task.FromResult(Answer(body));
        }

        private static HttpResponseMessage Answer(JsonNode? body) =>
            body is null
                ? new(HttpStatusCode.ServiceUnavailable)
                : new(HttpStatusCode.OK) { Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json") };
    }
}
