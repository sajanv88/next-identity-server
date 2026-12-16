using Grpc.Core;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using NextIdp.AspNetCore;
using NextIdp.Tests.Grpc;

namespace NextIdp.Tests;

[RequireScopes("orders:read")]
public sealed class OrdersService : Orders.OrdersBase
{
    public override Task<ListReply> List(ListRequest request, ServerCallContext context) =>
        Task.FromResult(new ListReply { Subject = context.GetHttpContext().GetNextIdpToken()!.Subject });
}

public sealed class GrpcTests : IAsyncDisposable
{
    private readonly FakeIssuer _issuer = new();
    private readonly List<IAsyncDisposable> _disposables = [];

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    public async ValueTask DisposeAsync()
    {
        foreach (var disposable in _disposables)
        {
            await disposable.DisposeAsync();
        }

        _issuer.Dispose();
    }

    private async Task<TestServer> ServerAsync()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddGrpc();
        builder.Services.AddFakeNextIdp(_issuer).AddApi();
        var app = builder.Build();
        app.UseAuthentication();
        app.UseAuthorization();
        app.MapGrpcService<OrdersService>();
        await app.StartAsync(Cancel);
        _disposables.Add(app);
        return app.GetTestServer();
    }

    private (Orders.OrdersClient Client, INextIdpTokens Tokens) Client(TestServer server, string address, Action<NextIdpCallCredentialsOptions> configure)
    {
        var services = new ServiceCollection();
        services.AddFakeNextIdp(_issuer);
        services.AddGrpcClient<Orders.OrdersClient>(options => options.Address = new Uri(address))
            .ConfigurePrimaryHttpMessageHandler(server.CreateHandler)
            .AddNextIdpServiceTokenCredentials(configure);
        var provider = services.BuildServiceProvider();
        _disposables.Add(provider);
        return (provider.GetRequiredService<Orders.OrdersClient>(), provider.GetRequiredService<INextIdpTokens>());
    }

    [Fact]
    public async Task Calls_with_a_service_token_over_TLS()
    {
        var (client, _) = Client(await ServerAsync(), "https://localhost", options => options.Scopes = ["orders:read"]);

        var reply = await client.ListAsync(new ListRequest(), cancellationToken: Cancel);

        Assert.Equal(FakeIssuer.ApiClientId, reply.Subject);
    }

    [Fact]
    public async Task Refuses_a_client_on_plain_HTTP()
    {
        var server = await ServerAsync();

        var error = Assert.Throws<InvalidOperationException>(() => Client(server, "http://localhost", options => options.Scopes = ["orders:read"]));

        Assert.Contains("requires TLS", error.Message, StringComparison.Ordinal);
        Assert.Equal(0, _issuer.Calls("/token"));
    }

    [Fact]
    public async Task Sends_it_over_plain_HTTP_to_localhost_when_allowed()
    {
        var (client, _) = Client(await ServerAsync(), "http://localhost", options =>
        {
            options.Scopes = ["orders:read"];
            options.AllowInsecureLoopback = true;
        });

        var reply = await client.ListAsync(new ListRequest(), cancellationToken: Cancel);

        Assert.Equal(FakeIssuer.ApiClientId, reply.Subject);
    }

    [Fact]
    public async Task Refuses_elsewhere_over_plain_HTTP_even_when_allowed()
    {
        var (client, _) = Client(await ServerAsync(), "http://orders.example.test", options => options.AllowInsecureLoopback = true);

        var error = await Assert.ThrowsAsync<RpcException>(async () => await client.ListAsync(new ListRequest(), cancellationToken: Cancel));

        Assert.IsType<NextIdpException>(error.Status.DebugException);
        Assert.Equal(0, _issuer.Calls("/token"));
    }

    [Fact]
    public async Task Answers_PermissionDenied_without_the_scope()
    {
        var (client, _) = Client(await ServerAsync(), "https://localhost", options => options.Scopes = ["orders:write"]);

        var error = await Assert.ThrowsAsync<RpcException>(async () => await client.ListAsync(new ListRequest(), cancellationToken: Cancel));

        Assert.Equal(StatusCode.PermissionDenied, error.StatusCode);
    }

    [Fact]
    public async Task Answers_Unavailable_when_the_token_cant_be_checked()
    {
        var (client, _) = Client(await ServerAsync(), "https://localhost", options => options.Scopes = ["orders:read"]);
        await client.ListAsync(new ListRequest(), cancellationToken: Cancel);
        _issuer.Down = true;
        _issuer.Time.Advance(TimeSpan.FromMinutes(2));

        var error = await Assert.ThrowsAsync<RpcException>(async () => await client.ListAsync(new ListRequest(), cancellationToken: Cancel));

        Assert.Equal(StatusCode.Unavailable, error.StatusCode);
    }

    [Fact]
    public async Task Drops_the_kept_token_after_Unauthenticated_without_calling_again()
    {
        var (client, tokens) = Client(await ServerAsync(), "https://localhost", options => options.Scopes = ["orders:read"]);
        await client.ListAsync(new ListRequest(), cancellationToken: Cancel);
        _issuer.Revoke(await tokens.GetServiceTokenAsync(["orders:read"], cancellationToken: Cancel));
        _issuer.Time.Advance(TimeSpan.FromMinutes(2));

        var error = await Assert.ThrowsAsync<RpcException>(async () => await client.ListAsync(new ListRequest(), cancellationToken: Cancel));
        Assert.Equal(StatusCode.Unauthenticated, error.StatusCode);
        Assert.Equal(1, _issuer.Calls("/token"));

        var reply = await client.ListAsync(new ListRequest(), cancellationToken: Cancel);
        Assert.Equal(FakeIssuer.ApiClientId, reply.Subject);
        Assert.Equal(2, _issuer.Calls("/token"));
    }
}
