using Grpc.Core;
using Grpc.Core.Interceptors;
using Grpc.Net.ClientFactory;
using NextIdp;

namespace Microsoft.Extensions.DependencyInjection;

/// <summary>What a gRPC client's token is asked for with, and where it may go.</summary>
public sealed class NextIdpCallCredentialsOptions
{
    /// <summary>The scopes to ask for (default: none, so the auth server decides).</summary>
    public IList<string> Scopes { get; set; } = [];

    /// <summary>For a service token: the API it's for, default <see cref="NextIdpOptions.Resource"/>.</summary>
    public string? Resource { get; set; }

    /// <summary>
    /// Send the token over plain HTTP, to <c>localhost</c> only, for development. gRPC otherwise sends
    /// call credentials over TLS only, and so does nextidp.
    /// </summary>
    public bool AllowInsecureLoopback { get; set; }
}

/// <summary>Tokens on gRPC calls, through Grpc.Net.ClientFactory's call credentials.</summary>
public static class NextIdpCallCredentialsExtensions
{
    /// <summary>
    /// Sends a service token (client credentials) on every call of this client, kept and renewed like
    /// <c>AddNextIdpServiceToken</c>'s. An <c>Unauthenticated</c> reply drops the kept token, so the
    /// next call gets a new one; the call itself isn't sent again, since a gRPC call may not be safe to repeat.
    /// </summary>
    public static IHttpClientBuilder AddNextIdpServiceTokenCredentials(
        this IHttpClientBuilder builder,
        Action<NextIdpCallCredentialsOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        var options = Configure(builder, configure);
        builder.AddCallCredentials(async (context, metadata, provider) =>
        {
            Check(context.ServiceUrl, options);
            var tokens = provider.GetRequiredService<INextIdpTokens>();
            var token = await tokens.GetServiceTokenAsync(options.Scopes, options.Resource, cancellationToken: context.CancellationToken).ConfigureAwait(false);
            metadata.Add("Authorization", $"Bearer {token}");
        });
        builder.AddInterceptor(provider =>
        {
            var tokens = (NextIdpTokens)provider.GetRequiredService<INextIdpTokens>();
            return new DropOnUnauthenticated(() => tokens.DropServiceKey(tokens.ServiceKey(options.Scopes, options.Resource)));
        });
        return builder;
    }

    /// <summary>
    /// Calls on as the person the current request is for: its access token is exchanged (RFC 8693) for
    /// one meant for <paramref name="resource"/>. Needs an <see cref="ISubjectTokenSource"/>, which
    /// <c>NextIdp.AspNetCore</c>'s <c>AddApi()</c> registers.
    /// </summary>
    public static IHttpClientBuilder AddNextIdpExchangedTokenCredentials(
        this IHttpClientBuilder builder,
        string resource,
        Action<NextIdpCallCredentialsOptions>? configure = null)
    {
        ArgumentNullException.ThrowIfNull(builder);
        ArgumentException.ThrowIfNullOrEmpty(resource);
        var options = Configure(builder, configure);
        builder.AddCallCredentials(async (context, metadata, provider) =>
        {
            Check(context.ServiceUrl, options);
            var subject = provider.GetRequiredService<ISubjectTokenSource>().Current
                ?? throw NextIdpException.Misconfiguration("an exchanged token needs a request with an access token to exchange");
            var token = await provider.GetRequiredService<INextIdpTokens>()
                .ExchangeAsync(subject, resource, options.Scopes, cancellationToken: context.CancellationToken).ConfigureAwait(false);
            metadata.Add("Authorization", $"Bearer {token}");
        });
        builder.AddInterceptor(provider =>
        {
            var tokens = (NextIdpTokens)provider.GetRequiredService<INextIdpTokens>();
            var source = provider.GetRequiredService<ISubjectTokenSource>();
            return new DropOnUnauthenticated(() =>
            {
                if (source.Current is { } subject)
                {
                    tokens.DropExchangedKey(NextIdpTokens.ExchangeKey(subject, resource, NextIdpTokens.ScopeOf(options.Scopes)));
                }
            });
        });
        return builder;
    }

    private static NextIdpCallCredentialsOptions Configure(IHttpClientBuilder builder, Action<NextIdpCallCredentialsOptions>? configure)
    {
        NextIdpServiceCollectionExtensions.RequireParts(builder.Services).ServiceTokens = true;
        var options = new NextIdpCallCredentialsOptions();
        configure?.Invoke(options);
        if (options.AllowInsecureLoopback)
        {
            builder.ConfigureChannel(channel => channel.UnsafeUseInsecureChannelCallCredentials = true);
        }

        return options;
    }

    /// <summary>Over plain HTTP only to this machine, and only when it was allowed.</summary>
    private static void Check(string serviceUrl, NextIdpCallCredentialsOptions options)
    {
        if (!Uri.TryCreate(serviceUrl, UriKind.Absolute, out var url) || url.Scheme == Uri.UriSchemeHttps)
        {
            return;
        }

        if (!options.AllowInsecureLoopback || !url.IsLoopback)
        {
            throw NextIdpException.Misconfiguration("a token is sent over plain HTTP only to localhost, with AllowInsecureLoopback");
        }
    }

    private sealed class DropOnUnauthenticated(Action drop) : Interceptor
    {
        public override TResponse BlockingUnaryCall<TRequest, TResponse>(
            TRequest request,
            ClientInterceptorContext<TRequest, TResponse> context,
            BlockingUnaryCallContinuation<TRequest, TResponse> continuation)
        {
            try
            {
                return continuation(request, context);
            }
            catch (RpcException error) when (error.StatusCode == StatusCode.Unauthenticated)
            {
                drop();
                throw;
            }
        }

        public override AsyncUnaryCall<TResponse> AsyncUnaryCall<TRequest, TResponse>(
            TRequest request,
            ClientInterceptorContext<TRequest, TResponse> context,
            AsyncUnaryCallContinuation<TRequest, TResponse> continuation)
        {
            var call = continuation(request, context);
            return new AsyncUnaryCall<TResponse>(Watch(call.ResponseAsync), Watch(call.ResponseHeadersAsync), call.GetStatus, call.GetTrailers, call.Dispose);
        }

        public override AsyncClientStreamingCall<TRequest, TResponse> AsyncClientStreamingCall<TRequest, TResponse>(
            ClientInterceptorContext<TRequest, TResponse> context,
            AsyncClientStreamingCallContinuation<TRequest, TResponse> continuation)
        {
            var call = continuation(context);
            return new AsyncClientStreamingCall<TRequest, TResponse>(
                call.RequestStream, Watch(call.ResponseAsync), Watch(call.ResponseHeadersAsync), call.GetStatus, call.GetTrailers, call.Dispose);
        }

        public override AsyncServerStreamingCall<TResponse> AsyncServerStreamingCall<TRequest, TResponse>(
            TRequest request,
            ClientInterceptorContext<TRequest, TResponse> context,
            AsyncServerStreamingCallContinuation<TRequest, TResponse> continuation)
        {
            var call = continuation(request, context);
            return new AsyncServerStreamingCall<TResponse>(call.ResponseStream, Watch(call.ResponseHeadersAsync), call.GetStatus, call.GetTrailers, call.Dispose);
        }

        public override AsyncDuplexStreamingCall<TRequest, TResponse> AsyncDuplexStreamingCall<TRequest, TResponse>(
            ClientInterceptorContext<TRequest, TResponse> context,
            AsyncDuplexStreamingCallContinuation<TRequest, TResponse> continuation)
        {
            var call = continuation(context);
            return new AsyncDuplexStreamingCall<TRequest, TResponse>(
                call.RequestStream, call.ResponseStream, Watch(call.ResponseHeadersAsync), call.GetStatus, call.GetTrailers, call.Dispose);
        }

        private async Task<T> Watch<T>(Task<T> task)
        {
            try
            {
                return await task.ConfigureAwait(false);
            }
            catch (RpcException error) when (error.StatusCode == StatusCode.Unauthenticated)
            {
                drop();
                throw;
            }
        }
    }
}
