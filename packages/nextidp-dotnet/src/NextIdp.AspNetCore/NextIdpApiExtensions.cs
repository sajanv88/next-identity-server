using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection.Extensions;
using NextIdp;
using NextIdp.AspNetCore;

namespace Microsoft.Extensions.DependencyInjection;

/// <summary>What an API sets besides <see cref="NextIdpOptions"/>; each one left null keeps that setting.</summary>
public sealed class NextIdpApiOptions
{
    /// <summary>This API's URI, exactly as the auth server lists it. See <see cref="NextIdpOptions.Audience"/>.</summary>
    public string? Audience { get; set; }

    /// <summary>See <see cref="NextIdpOptions.AcceptOwnTokens"/>.</summary>
    public bool? AcceptOwnTokens { get; set; }

    /// <summary>See <see cref="NextIdpOptions.ResourceMetadata"/>; serve it with <c>MapNextIdpResourceMetadata()</c>.</summary>
    public ResourceMetadataOptions? ResourceMetadata { get; set; }

    /// <summary>
    /// Make every endpoint need a nextidp access token unless it's marked <c>[AllowAnonymous]</c>, through
    /// the fallback policy. Default true: an endpoint someone forgot to protect is refused, not open.
    /// </summary>
    public bool ProtectAll { get; set; } = true;
}

/// <summary>Adds nextidp to an API.</summary>
public static class NextIdpApiExtensions
{
    /// <summary>
    /// Adds nextidp's bearer handler as the <c>NextIdp</c> authentication scheme (the default when the
    /// app has none), scope policies (<c>RequireScopes</c>, <c>[RequireScopes]</c>), RFC 6750 challenges,
    /// and, unless <see cref="NextIdpApiOptions.ProtectAll"/> is false, a fallback policy that needs a token.
    /// </summary>
    public static NextIdpBuilder AddApi(this NextIdpBuilder builder, Action<NextIdpApiOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        var api = new NextIdpApiOptions();
        configure?.Invoke(api);
        builder.Parts.Api = true;
        var services = builder.Services;
        services.Configure<NextIdpOptions>(options =>
        {
            options.Audience = api.Audience ?? options.Audience;
            options.AcceptOwnTokens = api.AcceptOwnTokens ?? options.AcceptOwnTokens;
            options.ResourceMetadata = api.ResourceMetadata ?? options.ResourceMetadata;
        });

        services.AddAuthentication().AddScheme<NextIdpBearerOptions, NextIdpBearerHandler>(NextIdpDefaults.AuthenticationScheme, null);
        services.PostConfigure<AuthenticationOptions>(options =>
        {
            // With sign-in added too, pages keep the cookie as their default, whichever was added first.
            if (!builder.Parts.SignIn && options.DefaultScheme is null && options.DefaultAuthenticateScheme is null && options.DefaultChallengeScheme is null)
            {
                options.DefaultScheme = NextIdpDefaults.AuthenticationScheme;
            }
        });
        services.AddAuthorization(options =>
        {
            if (api.ProtectAll)
            {
                options.FallbackPolicy = new AuthorizationPolicyBuilder(NextIdpDefaults.AuthenticationScheme).RequireAuthenticatedUser().Build();
            }
        });
        services.TryAddEnumerable(ServiceDescriptor.Singleton<IAuthorizationHandler, ScopeAuthorizationHandler>());
        services.Replace(ServiceDescriptor.Singleton<IAuthorizationMiddlewareResultHandler, NextIdpAuthorizationResultHandler>());
        services.AddHttpContextAccessor();
        services.TryAddSingleton<ISubjectTokenSource, HttpContextSubjectTokenSource>();
        return builder;
    }

    /// <summary>The access token the current request was called with, once checked; null without one.</summary>
    public static NextIdpToken? GetNextIdpToken(this HttpContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        return context.Features.Get<NextIdpTokenFeature>()?.Token;
    }
}

internal sealed class HttpContextSubjectTokenSource(IHttpContextAccessor accessor) : ISubjectTokenSource
{
    public string? Current => accessor.HttpContext?.GetNextIdpToken()?.Raw;
}
