using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace NextIdp.Http;

/// <summary>An answer from the auth server: its status and, when it sent JSON, the document.</summary>
internal sealed record IdpAnswer(int Status, JsonElement? Data)
{
    public bool Ok => Status is >= 200 and < 300;

    public string? String(string name) =>
        Data is { ValueKind: JsonValueKind.Object } data && data.TryGetProperty(name, out var value)
            && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    /// <summary>The OAuth error code in a refusal, if it's a plain word; never its description.</summary>
    public string? OAuthError()
    {
        var error = String("error");
        return error is { Length: > 0 and <= 64 } && error.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '.' or '-')
            ? error
            : null;
    }
}

/// <summary>
/// Requests to the auth server, through the <see cref="NextIdpDefaults.HttpClientName"/> client of
/// <see cref="IHttpClientFactory"/>, so an app can add its own handlers to it. A failed request is
/// rethrown as <see cref="HttpRequestException"/> with its message only.
/// </summary>
internal sealed class IdpHttp(IHttpClientFactory factory)
{
    /// <summary>Discovery documents, keys and token answers are small; anything bigger is refused.</summary>
    private const int MaxAnswerBytes = 1024 * 1024;

    public Task<IdpAnswer> GetAsync(string url, CancellationToken cancellationToken, string? bearer = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, url);
        if (bearer is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        }

        return SendAsync(request, cancellationToken);
    }

    public Task<IdpAnswer> PostJsonAsync(
        string url,
        string json,
        string bearer,
        CancellationToken cancellationToken,
        IReadOnlyDictionary<string, string>? headers = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        foreach (var (name, value) in headers ?? new Dictionary<string, string>())
        {
            request.Headers.Add(name, value);
        }

        return SendAsync(request, cancellationToken);
    }

    public Task<IdpAnswer> PostFormAsync(
        string url,
        IEnumerable<KeyValuePair<string, string>> form,
        CancellationToken cancellationToken,
        (string ClientId, string ClientSecret)? basic = null)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, url) { Content = new FormUrlEncodedContent(form) };
        if (basic is var (id, secret))
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Basic", BasicCredentials(id, secret));
        }

        return SendAsync(request, cancellationToken);
    }

    /// <summary>RFC 6749 2.3.1: each part form-encoded before Basic.</summary>
    public static string BasicCredentials(string clientId, string clientSecret) =>
        Convert.ToBase64String(Encoding.UTF8.GetBytes($"{FormEncode(clientId)}:{FormEncode(clientSecret)}"));

    private static string FormEncode(string value) => Uri.EscapeDataString(value).Replace("%20", "+", StringComparison.Ordinal);

    private async Task<IdpAnswer> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        using var _ = request;
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        var client = factory.CreateClient(NextIdpDefaults.HttpClientName);
        HttpResponseMessage response;
        try
        {
            response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException && !cancellationToken.IsCancellationRequested)
        {
            throw new HttpRequestException(error is TaskCanceledException ? "The request timed out." : error.Message);
        }

        using (response)
        {
            if (response.Content.Headers.ContentLength > MaxAnswerBytes)
            {
                throw new HttpRequestException("The answer is too large.");
            }

            var bytes = await ReadAsync(response.Content, cancellationToken).ConfigureAwait(false);
            JsonElement? data = null;
            if (bytes.Length > 0)
            {
                try
                {
                    using var document = JsonDocument.Parse(bytes);
                    data = document.RootElement.Clone();
                }
                catch (JsonException)
                {
                    data = null;
                }
            }

            return new IdpAnswer((int)response.StatusCode, data);
        }
    }

    private static async Task<byte[]> ReadAsync(HttpContent content, CancellationToken cancellationToken)
    {
        var stream = await content.ReadAsStreamAsync(cancellationToken).ConfigureAwait(false);
        await using (stream.ConfigureAwait(false))
        {
            using var buffer = new MemoryStream();
            var chunk = new byte[16 * 1024];
            int read;
            while ((read = await stream.ReadAsync(chunk, cancellationToken).ConfigureAwait(false)) > 0)
            {
                if (buffer.Length + read > MaxAnswerBytes)
                {
                    throw new HttpRequestException("The answer is too large.");
                }

                buffer.Write(chunk, 0, read);
            }

            return buffer.ToArray();
        }
    }
}
