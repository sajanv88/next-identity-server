using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace NextIdp.Tests;

internal static class Setup
{
    public static IConfiguration Empty { get; } = new ConfigurationBuilder().Build();

    public static IConfiguration Configuration(params (string Key, string Value)[] values) =>
        new ConfigurationBuilder()
            .AddInMemoryCollection(values.Select(value => new KeyValuePair<string, string?>(value.Key, value.Value)))
            .Build();

    /// <summary>nextidp as an API of <see cref="FakeIssuer.ApiUrl"/>, with the API's own client.</summary>
    public static void ApiSettings(NextIdpOptions options)
    {
        options.Issuer = FakeIssuer.Issuer;
        options.Audience = FakeIssuer.ApiUrl;
        options.ClientId = FakeIssuer.ApiClientId;
        options.ClientSecret = FakeIssuer.ApiClientSecret;
    }

    public static NextIdpBuilder AddFakeNextIdp(this IServiceCollection services, FakeIssuer issuer, Action<NextIdpOptions>? configure = null)
    {
        services.AddLogging();
        services.AddSingleton<TimeProvider>(issuer.Time);
        var builder = services.AddNextIdp(Empty, options =>
        {
            ApiSettings(options);
            configure?.Invoke(options);
        });
        services.AddHttpClient(NextIdpDefaults.HttpClientName).ConfigurePrimaryHttpMessageHandler(issuer.Handler);
        return builder;
    }

    public static ServiceProvider Provider(FakeIssuer issuer, Action<NextIdpOptions>? configure = null, Action<IServiceCollection>? more = null)
    {
        var services = new ServiceCollection();
        services.AddFakeNextIdp(issuer, configure);
        more?.Invoke(services);
        return services.BuildServiceProvider();
    }

    /// <summary>What the host does at startup: every ValidateOnStart check.</summary>
    public static void ValidateOnStart(IServiceProvider provider)
    {
#if NET11_0_OR_GREATER
        provider.GetRequiredService<IAsyncStartupValidator>().ValidateAsync(CancellationToken.None).GetAwaiter().GetResult();
#else
        provider.GetRequiredService<IStartupValidator>().Validate();
#endif
    }
}
