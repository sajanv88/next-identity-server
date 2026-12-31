using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Http;
using Microsoft.Extensions.Options;
using NextIdp;
using NextIdp.Http;
using NextIdp.Keys;
using NextIdp.Management;
using NextIdp.Tokens;
using NextIdp.Webhooks;

namespace Microsoft.Extensions.DependencyInjection;

/// <summary>What <c>AddNextIdp</c> returns, for adding nextidp's parts: <c>AddApi()</c> and the like.</summary>
public sealed class NextIdpBuilder
{
    internal NextIdpBuilder(IServiceCollection services, NextIdpParts parts)
    {
        Services = services;
        Parts = parts;
    }

    /// <summary>The services nextidp is added to.</summary>
    public IServiceCollection Services { get; }

    internal NextIdpParts Parts { get; }

    /// <summary>
    /// Checks at startup that the client's ID is set, for a service that receives Next-Identity Server's
    /// webhooks through <see cref="IWebhookVerifier"/>: they're addressed to it.
    /// </summary>
    public NextIdpBuilder AddWebhooks()
    {
        Parts.Webhooks = true;
        return this;
    }

    /// <summary>Checks the client's ID and secret at startup, for an app that gets service tokens or exchanges tokens.</summary>
    public NextIdpBuilder AddServiceTokens()
    {
        Parts.ServiceTokens = true;
        return this;
    }

    /// <summary>
    /// Adds <see cref="INextIdpManagement"/>, a client for Next-Identity Server's management API, with
    /// this service's own token: needs the client's ID and secret, checked at startup, and the API and
    /// its scopes given to the client on the auth server's admin screen. Its organization API is
    /// <see cref="INextIdpManagement.Organizations"/>, also injectable as <see cref="INextIdpOrganizations"/>.
    /// </summary>
    public NextIdpBuilder AddManagement(Action<NextIdpManagementOptions>? configure = null)
    {
        Parts.ServiceTokens = true;
        var options = Services.AddOptions<NextIdpManagementOptions>();
        if (configure is not null)
        {
            options.Configure(configure);
        }

        options.ValidateOnStart();
        Services.TryAddEnumerable(ServiceDescriptor.Singleton<IValidateOptions<NextIdpManagementOptions>, NextIdpManagementOptionsValidator>());
        Services.TryAddSingleton<NextIdpManagement>();
        Services.TryAddSingleton<INextIdpManagement>(services => services.GetRequiredService<NextIdpManagement>());
        Services.TryAddSingleton<INextIdpOrganizations>(services => services.GetRequiredService<NextIdpManagement>());
        return this;
    }
}

/// <summary>Adds nextidp to an app's services.</summary>
public static class NextIdpServiceCollectionExtensions
{
    private static readonly TimeSpan RequestTimeout = TimeSpan.FromSeconds(10);

    /// <summary>
    /// Adds nextidp: settings from <paramref name="configuration"/>'s <c>NextIdp</c> section, each one
    /// left unset from its IDP_* variable, checked at startup. Then the token verifier
    /// (<see cref="IAccessTokenVerifier"/>) and service tokens and token exchange
    /// (<see cref="INextIdpTokens"/>). Calling it again returns the same builder.
    /// </summary>
    public static NextIdpBuilder AddNextIdp(
        this IServiceCollection services,
        IConfiguration? configuration = null,
        Action<NextIdpOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(services);
        var options = services.AddOptions<NextIdpOptions>();
        if (configuration is not null)
        {
            options.Bind(configuration.GetSection(NextIdpOptions.SectionName));
        }

        if (configure is not null)
        {
            options.Configure(configure);
        }

        if (PartsOf(services) is { } existing)
        {
            return new NextIdpBuilder(services, existing);
        }

        var parts = new NextIdpParts();
        services.AddSingleton(parts);
        services.AddSingleton(new NextIdpEnvironmentFallback(configuration));
        services.AddSingleton<IPostConfigureOptions<NextIdpOptions>>(provider => provider.GetRequiredService<NextIdpEnvironmentFallback>());
        services.AddSingleton<IValidateOptions<NextIdpOptions>, NextIdpOptionsValidator>();
        options.ValidateOnStart();

        services.TryAddSingleton(TimeProvider.System);
        services.AddHttpClient(NextIdpDefaults.HttpClientName, client => client.Timeout = RequestTimeout);
        services.TryAddSingleton<IdpHttp>();
        services.TryAddSingleton<Discovery>();
        services.TryAddSingleton<SigningKeys>();
        services.TryAddSingleton<IAccessTokenVerifier, AccessTokenVerifier>();
        services.TryAddSingleton<IWebhookVerifier, WebhookVerifier>();
        services.TryAddSingleton<INextIdpTokens, NextIdpTokens>();
        services.TryAddEnumerable(ServiceDescriptor.Singleton<IValidateOptions<TokenHandlerSettings>, TokenHandlerValidator>());
        return new NextIdpBuilder(services, parts);
    }

    /// <summary>
    /// Sends a service token (client credentials) on this client's requests to its API, and on no
    /// other. It goes to <paramref name="origins"/>, else the client's <c>BaseAddress</c>, else the
    /// origin of <paramref name="resource"/>; with none of them the app refuses to start. A 401 drops
    /// the token and sends the request once more with a new one, when its body can be sent again.
    /// </summary>
    public static IHttpClientBuilder AddNextIdpServiceToken(
        this IHttpClientBuilder builder,
        IEnumerable<string>? scopes = null,
        string? resource = null,
        IEnumerable<string>? origins = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        RequireParts(builder.Services).ServiceTokens = true;
        AddSettings(builder, scopes, resource, origins);
        return builder.AddHttpMessageHandler(provider =>
            new ServiceTokenHandler(SettingsFor(provider, builder.Name), provider.GetRequiredService<INextIdpTokens>()));
    }

    /// <summary>
    /// Calls the API at <paramref name="resource"/> as the person the current request is for: the
    /// request's access token is exchanged (RFC 8693) for one meant for that API, kept and renewed like
    /// a service token. It needs an <see cref="ISubjectTokenSource"/>, which <c>NextIdp.AspNetCore</c>'s
    /// <c>AddApi()</c> registers.
    /// </summary>
    public static IHttpClientBuilder AddNextIdpExchangedToken(
        this IHttpClientBuilder builder,
        string resource,
        IEnumerable<string>? scopes = null,
        IEnumerable<string>? origins = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        ArgumentException.ThrowIfNullOrEmpty(resource);
        RequireParts(builder.Services).ServiceTokens = true;
        AddSettings(builder, scopes, resource, origins);
        return builder.AddHttpMessageHandler(provider => new ExchangedTokenHandler(
            SettingsFor(provider, builder.Name),
            provider.GetRequiredService<INextIdpTokens>(),
            provider.GetRequiredService<ISubjectTokenSource>()));
    }

    internal static NextIdpParts? PartsOf(IServiceCollection services) =>
        services.FirstOrDefault(service => service.ServiceType == typeof(NextIdpParts))?.ImplementationInstance as NextIdpParts;

    internal static NextIdpParts RequireParts(IServiceCollection services) =>
        PartsOf(services) ?? throw new InvalidOperationException("Call services.AddNextIdp() first.");

    internal static void AddSettings(IHttpClientBuilder builder, IEnumerable<string>? scopes, string? resource, IEnumerable<string>? origins)
    {
        var scopeList = scopes?.ToArray() ?? [];
        var originList = origins?.ToArray() ?? [];
        builder.Services.AddOptions<TokenHandlerSettings>(builder.Name)
            .Configure<IOptionsMonitor<HttpClientFactoryOptions>, IOptions<NextIdpOptions>>((settings, clients, nextIdp) =>
            {
                settings.Scopes = scopeList;
                settings.Resource = resource;
                settings.Resolve(originList, clients.Get(builder.Name), resource ?? nextIdp.Value.Resource);
            })
            .ValidateOnStart();
    }

    internal static TokenHandlerSettings SettingsFor(IServiceProvider provider, string name)
    {
        var settings = provider.GetRequiredService<IOptionsMonitor<TokenHandlerSettings>>().Get(name);
        return settings.Problem is { } problem ? throw NextIdpException.Misconfiguration(problem) : settings;
    }
}
