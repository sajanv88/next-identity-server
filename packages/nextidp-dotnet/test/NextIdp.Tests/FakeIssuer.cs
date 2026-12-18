using System.Collections.Concurrent;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Time.Testing;
using Microsoft.IdentityModel.Tokens;
using Org.BouncyCastle.Math.EC.Rfc8032;

namespace NextIdp.Tests;

/// <summary>
/// A small OpenID provider for the tests, in memory: discovery, JWKS (RSA, EC, Ed25519), the token
/// endpoint (client credentials and token exchange for <see cref="ApiClientId"/>), and introspection.
/// <see cref="AccessToken"/> mints a JWT access token as Next-Identity Server's OAuth plugin does, and
/// <see cref="OpaqueToken"/> registers one introspection knows. Ported from the npm package's
/// test/fake-issuer.ts.
/// </summary>
public sealed class FakeIssuer : IDisposable
{
    public const string Issuer = "https://auth.example.test";
    public const string ClientId = "client-123";
    public const string ApiUrl = "https://api.example.test";
    public const string ApiClientId = "api-client";
    public const string ApiClientSecret = "api-client-secret";
    public const string WebClientId = "web-client";
    public const string WebClientSecret = "web-client-secret";
    public const string PublicClientId = "public-client";
    public const string AppUrl = "https://app.example.test";
    public const string Subject = "user-1";
    public const string SessionId = "sid-1";

    private readonly RSA _rsa = RSA.Create(2048);
    private readonly RSA _other = RSA.Create(2048);
    private readonly ECDsa _ec = ECDsa.Create(ECCurve.NamedCurves.nistP256);
    private readonly byte[] _edwards = RandomNumberGenerator.GetBytes(Ed25519.SecretKeySize);
    private readonly ConcurrentDictionary<string, JsonObject> _opaque = new();
    private readonly ConcurrentDictionary<string, Dictionary<string, string>> _codes = new();
    private readonly ConcurrentDictionary<string, Dictionary<string, string>> _pushed = new();
    private readonly ConcurrentDictionary<string, string> _refreshTokens = new();

    public FakeIssuer(FakeTimeProvider? time = null)
    {
        Time = time ?? new FakeTimeProvider(new DateTimeOffset(2026, 12, 16, 9, 0, 0, TimeSpan.Zero));
    }

    public FakeTimeProvider Time { get; }

    public ConcurrentQueue<(string Method, string Path, string Body, string? Authorization)> Requests { get; } = new();

    /// <summary>How long a service token lasts; null: the answer says no lifetime.</summary>
    public long? ServiceTokenLifetime { get; set; } = 600;

    public long AccessTokenLifetime { get; set; } = 600;

    /// <summary>Every request fails, as when the auth server is down.</summary>
    public bool Down { get; set; }

    /// <summary>The JWKS answers 500.</summary>
    public bool KeysBroken { get; set; }

    /// <summary>The token endpoint waits for this before answering.</summary>
    public TaskCompletionSource? HoldTokenEndpoint { get; set; }

    /// <summary>Discovery advertises pushed_authorization_request_endpoint.</summary>
    public bool Par { get; set; } = true;

    /// <summary>The PAR endpoint answers 500.</summary>
    public bool ParBroken { get; set; }

    /// <summary>Every refresh token is refused (invalid_grant), as after a sign-out elsewhere.</summary>
    public bool RefreshRefused { get; set; }

    /// <summary>The token endpoint answers 500 to refreshes.</summary>
    public bool RefreshBroken { get; set; }

    /// <summary>A refresh brings a new ID token.</summary>
    public bool IdTokenOnRefresh { get; set; } = true;

    /// <summary>Userinfo answers for this subject instead of the token's.</summary>
    public string? UserinfoSubject { get; set; }

    /// <summary>The ID tokens the token endpoint issues are signed with this algorithm.</summary>
    public string IdTokenAlg { get; set; } = "RS256";

    /// <summary>The ID token's nonce is replaced with another.</summary>
    public bool WrongNonce { get; set; }

    /// <summary>The authorize parameters of the last sign-in, pushed ones included.</summary>
    public Dictionary<string, string> LastAuthorize { get; private set; } = [];

    /// <summary>The parameters the last push carried.</summary>
    public Dictionary<string, string> LastPush { get; private set; } = [];

    /// <summary>The refresh tokens revoked, in order.</summary>
    public ConcurrentQueue<string> Revoked { get; } = new();

    /// <summary>More keys the JWKS lists, after the issuer's own.</summary>
    public List<JsonObject> ExtraKeys { get; } = [];

    /// <summary>The kid the RSA key is listed under; change it to rotate.</summary>
    public string RsaKid { get; set; } = "k1";

    public HttpMessageHandler Handler() => new Stub(this);

    public int Calls(string path, string method = "POST") =>
        Requests.Count(request => request.Method == method && request.Path == path);

    /// <summary>A JWT access token, as the auth server's plugin makes one for a resource.</summary>
    public string AccessToken(
        Action<JsonObject>? claims = null,
        string alg = "RS256",
        string? typ = "at+jwt",
        bool forge = false,
        string? kid = null,
        TimeSpan? lifetime = null,
        JsonNode? aud = null)
    {
        var now = Time.GetUtcNow().ToUnixTimeSeconds();
        var payload = new JsonObject
        {
            ["iss"] = Issuer,
            ["sub"] = "user-1",
            ["aud"] = aud ?? new JsonArray(ApiUrl, $"{Issuer}/api/auth/oauth2/userinfo"),
            ["client_id"] = ClientId,
            ["azp"] = ClientId,
            ["scope"] = "openid orders:read",
            ["jti"] = Guid.NewGuid().ToString("N"),
            ["iat"] = now,
            ["exp"] = now + (long)(lifetime ?? TimeSpan.FromMinutes(10)).TotalSeconds,
        };
        claims?.Invoke(payload);
        var header = new JsonObject { ["alg"] = alg, ["kid"] = kid ?? KidFor(alg) };
        if (typ is not null)
        {
            header["typ"] = typ;
        }

        return Sign(header, payload, forge);
    }

    /// <summary>An opaque access token introspection knows, with these claims.</summary>
    public string OpaqueToken(Action<JsonObject>? claims = null)
    {
        var token = Base64UrlEncoder.Encode(RandomNumberGenerator.GetBytes(16));
        var entry = new JsonObject
        {
            ["scope"] = "orders:read",
            ["client_id"] = ClientId,
            ["sub"] = "user-1",
            ["aud"] = ApiUrl,
            ["exp"] = Time.GetUtcNow().ToUnixTimeSeconds() + 600,
        };
        claims?.Invoke(entry);
        _opaque[token] = entry;
        return token;
    }

    /// <summary>
    /// What the auth server's authorize endpoint does for a browser that signs in (and allows): the
    /// redirect URI with a code and the state, or with error=access_denied.
    /// </summary>
    public Uri Authorize(Uri authorize, bool deny = false)
    {
        var query = Microsoft.AspNetCore.WebUtilities.QueryHelpers.ParseQuery(authorize.Query)
            .ToDictionary(pair => pair.Key, pair => pair.Value.ToString());
        if (query.TryGetValue("request_uri", out var requestUri))
        {
            if (!_pushed.TryRemove(requestUri, out var pushed) || pushed.GetValueOrDefault("client_id") != query.GetValueOrDefault("client_id"))
            {
                throw new InvalidOperationException("Unknown request_uri.");
            }

            query = pushed;
        }

        LastAuthorize = query;
        var redirect = query["redirect_uri"];
        var state = query.GetValueOrDefault("state") ?? string.Empty;
        if (deny)
        {
            return new Uri($"{redirect}?error=access_denied&state={Uri.EscapeDataString(state)}");
        }

        var code = Base64UrlEncoder.Encode(RandomNumberGenerator.GetBytes(16));
        _codes[code] = query;
        return new Uri($"{redirect}?code={code}&state={Uri.EscapeDataString(state)}&iss={Uri.EscapeDataString(Issuer)}");
    }

    /// <summary>An ID token for <see cref="Subject"/>, as the auth server signs one.</summary>
    public string IdToken(string clientId, string? nonce, Action<JsonObject>? claims = null)
    {
        var now = Time.GetUtcNow().ToUnixTimeSeconds();
        var payload = new JsonObject
        {
            ["iss"] = Issuer,
            ["sub"] = Subject,
            ["aud"] = clientId,
            ["iat"] = now,
            ["exp"] = now + 600,
            ["sid"] = SessionId,
            ["email"] = "ada.id-token@example.test",
            ["email_verified"] = false,
        };
        if (nonce is not null)
        {
            payload["nonce"] = WrongNonce ? "another-nonce" : nonce;
        }

        claims?.Invoke(payload);
        return Sign(new JsonObject { ["alg"] = IdTokenAlg, ["kid"] = KidFor(IdTokenAlg), ["typ"] = "JWT" }, payload, forge: false);
    }

    /// <summary>Introspection answers inactive for it from now on.</summary>
    public void Revoke(string token) => _opaque.TryRemove(token, out _);

    public void Dispose()
    {
        _rsa.Dispose();
        _other.Dispose();
        _ec.Dispose();
    }

    private string KidFor(string alg) => alg switch
    {
        "ES256" => "c1",
        "Ed25519" or "EdDSA" => "e1",
        _ => RsaKid,
    };

    private string Sign(JsonObject header, JsonObject payload, bool forge)
    {
        var input = $"{Encode(header)}.{Encode(payload)}";
        var bytes = Encoding.ASCII.GetBytes(input);
        var alg = header["alg"]!.GetValue<string>();
        byte[] signature;
        switch (alg)
        {
            case "ES256":
                signature = _ec.SignData(bytes, HashAlgorithmName.SHA256);
                break;
            case "Ed25519" or "EdDSA":
                signature = new byte[Ed25519.SignatureSize];
                var secret = forge ? RandomNumberGenerator.GetBytes(Ed25519.SecretKeySize) : _edwards;
                Ed25519.Sign(secret, 0, bytes, 0, bytes.Length, signature, 0);
                break;
            default:
                var padding = alg == "PS256" ? RSASignaturePadding.Pss : RSASignaturePadding.Pkcs1;
                signature = (forge ? _other : _rsa).SignData(bytes, HashAlgorithmName.SHA256, padding);
                break;
        }

        return $"{input}.{Base64UrlEncoder.Encode(signature)}";
    }

    private static string Encode(JsonNode node) => Base64UrlEncoder.Encode(Encoding.UTF8.GetBytes(node.ToJsonString()));

    private JsonObject Jwks()
    {
        var rsa = _rsa.ExportParameters(false);
        var ec = _ec.ExportParameters(false);
        var edwards = new byte[Ed25519.PublicKeySize];
        Ed25519.GeneratePublicKey(_edwards, 0, edwards, 0);
        var keys = new JsonArray(
                new JsonObject
                {
                    ["kty"] = "RSA",
                    ["kid"] = RsaKid,
                    ["use"] = "sig",
                    ["n"] = Base64UrlEncoder.Encode(rsa.Modulus),
                    ["e"] = Base64UrlEncoder.Encode(rsa.Exponent),
                },
                new JsonObject
                {
                    ["kty"] = "EC",
                    ["kid"] = "c1",
                    ["use"] = "sig",
                    ["crv"] = "P-256",
                    ["alg"] = "ES256",
                    ["x"] = Base64UrlEncoder.Encode(ec.Q.X),
                    ["y"] = Base64UrlEncoder.Encode(ec.Q.Y),
                },
                new JsonObject { ["kty"] = "OKP", ["kid"] = "e1", ["use"] = "sig", ["crv"] = "Ed25519", ["x"] = Base64UrlEncoder.Encode(edwards) });
        foreach (var key in ExtraKeys)
        {
            keys.Add(key.DeepClone());
        }

        return new JsonObject { ["keys"] = keys };
    }

    private async Task<HttpResponseMessage> AnswerAsync(HttpRequestMessage request)
    {
        var body = request.Content is null ? string.Empty : await request.Content.ReadAsStringAsync();
        var path = request.RequestUri!.GetLeftPart(UriPartial.Path);
        Requests.Enqueue((request.Method.Method, request.RequestUri.AbsolutePath, body, request.Headers.Authorization?.ToString()));
        if (Down)
        {
            throw new HttpRequestException("Connection refused.");
        }

        var form = body.Split('&', StringSplitOptions.RemoveEmptyEntries)
            .Select(pair => pair.Split('=', 2))
            .ToDictionary(pair => Uri.UnescapeDataString(pair[0].Replace('+', ' ')), pair => Uri.UnescapeDataString(pair.Length > 1 ? pair[1].Replace('+', ' ') : string.Empty));
        var basic = $"Basic {Convert.ToBase64String(Encoding.UTF8.GetBytes($"{ApiClientId}:{ApiClientSecret}"))}";
        return (request.Method.Method, path) switch
        {
            ("GET", $"{Issuer}/.well-known/openid-configuration") => Json(new JsonObject
            {
                ["issuer"] = Issuer,
                ["authorization_endpoint"] = $"{Issuer}/authorize",
                ["token_endpoint"] = $"{Issuer}/token",
                ["jwks_uri"] = $"{Issuer}/jwks",
                ["introspection_endpoint"] = $"{Issuer}/introspect",
                ["userinfo_endpoint"] = $"{Issuer}/userinfo",
                ["revocation_endpoint"] = $"{Issuer}/revoke",
                ["end_session_endpoint"] = $"{Issuer}/end-session",
                ["pushed_authorization_request_endpoint"] = Par ? $"{Issuer}/par" : null,
                ["response_types_supported"] = new JsonArray("code"),
                ["subject_types_supported"] = new JsonArray("public"),
                ["id_token_signing_alg_values_supported"] = new JsonArray("RS256", "ES256", "Ed25519"),
            }),
            ("GET", $"{Issuer}/jwks") => KeysBroken ? Json(new JsonObject { ["error"] = "server_error" }, 500) : Json(Jwks()),
            ("POST", $"{Issuer}/introspect") => request.Headers.Authorization?.ToString() != basic
                ? Json(new JsonObject { ["error"] = "invalid_client" }, 401)
                : Json(_opaque.TryGetValue(form.GetValueOrDefault("token") ?? string.Empty, out var claims)
                    ? Merge(new JsonObject { ["active"] = true, ["iss"] = Issuer }, claims)
                    : new JsonObject { ["active"] = false }),
            ("POST", $"{Issuer}/token") => await TokenAsync(form, request.Headers.Authorization?.ToString() == basic, ClientOf(request, form)),
            ("GET", $"{Issuer}/userinfo") => Userinfo(request.Headers.Authorization?.Parameter),
            ("POST", $"{Issuer}/revoke") => Revoke(form),
            ("POST", $"{Issuer}/par") => Push(form, ClientOf(request, form)),
            _ => Json(new JsonObject { ["error"] = "not_found" }, 404),
        };
    }

    /// <summary>The sign-in client a request authenticated as: the web client by Basic, the public one by its client_id.</summary>
    private static string? ClientOf(HttpRequestMessage request, Dictionary<string, string> form)
    {
        var web = $"Basic {Convert.ToBase64String(Encoding.UTF8.GetBytes($"{WebClientId}:{WebClientSecret}"))}";
        if (request.Headers.Authorization?.ToString() == web)
        {
            return WebClientId;
        }

        return request.Headers.Authorization is null && form.GetValueOrDefault("client_id") == PublicClientId ? PublicClientId : null;
    }

    private HttpResponseMessage Userinfo(string? accessToken)
    {
        if (accessToken is null || !_opaque.TryGetValue(accessToken, out var claims))
        {
            return Json(new JsonObject { ["error"] = "invalid_token" }, 401);
        }

        return Json(new JsonObject
        {
            ["sub"] = UserinfoSubject ?? claims["sub"]!.GetValue<string>(),
            ["email"] = "ada@example.test",
            ["email_verified"] = true,
            ["name"] = "Ada Lovelace",
            ["picture"] = "https://pictures.example.test/ada.png",
            ["birthdate"] = "1815-12-10",
        });
    }

    private HttpResponseMessage Revoke(Dictionary<string, string> form)
    {
        if (form.GetValueOrDefault("token") is { } token)
        {
            Revoked.Enqueue(token);
            _refreshTokens.TryRemove(token, out _);
        }

        return Json(new JsonObject());
    }

    private HttpResponseMessage Push(Dictionary<string, string> form, string? client)
    {
        if (ParBroken)
        {
            return Json(new JsonObject { ["error"] = "server_error" }, 500);
        }

        if (client is null || form.GetValueOrDefault("client_id") != client)
        {
            return Json(new JsonObject { ["error"] = "invalid_client" }, 401);
        }

        LastPush = form;
        var requestUri = $"urn:ietf:params:oauth:request_uri:{Guid.NewGuid():N}";
        _pushed[requestUri] = form;
        return Json(new JsonObject { ["request_uri"] = requestUri, ["expires_in"] = 60 }, 201);
    }

    private JsonObject SessionAnswer(string client, string? nonce, bool idToken)
    {
        var accessToken = OpaqueToken(entry =>
        {
            entry["client_id"] = client;
            entry["scope"] = "openid profile email offline_access";
            entry["aud"] = $"{Issuer}/api/auth/oauth2/userinfo";
        });
        var refreshToken = Base64UrlEncoder.Encode(RandomNumberGenerator.GetBytes(16));
        _refreshTokens[refreshToken] = client;
        var answer = new JsonObject
        {
            ["access_token"] = accessToken,
            ["refresh_token"] = refreshToken,
            ["token_type"] = "Bearer",
            ["expires_in"] = AccessTokenLifetime,
            ["scope"] = "openid profile email offline_access",
        };
        if (idToken)
        {
            answer["id_token"] = IdToken(client, nonce);
        }

        return answer;
    }

    private async Task<HttpResponseMessage> TokenAsync(Dictionary<string, string> form, bool authenticated, string? client)
    {
        if (HoldTokenEndpoint is { } hold)
        {
            await hold.Task;
        }

        switch (form.GetValueOrDefault("grant_type"))
        {
            case "authorization_code":
                if (client is null)
                {
                    return Json(new JsonObject { ["error"] = "invalid_client" }, 401);
                }

                if (!_codes.TryRemove(form.GetValueOrDefault("code") ?? string.Empty, out var grant)
                    || grant["client_id"] != client
                    || grant["redirect_uri"] != form.GetValueOrDefault("redirect_uri")
                    || Base64UrlEncoder.Encode(SHA256.HashData(Encoding.ASCII.GetBytes(form.GetValueOrDefault("code_verifier") ?? string.Empty))) != grant.GetValueOrDefault("code_challenge"))
                {
                    return Json(new JsonObject { ["error"] = "invalid_grant" }, 400);
                }

                return Json(SessionAnswer(client, grant.GetValueOrDefault("nonce"), idToken: true));
            case "refresh_token":
                if (RefreshBroken)
                {
                    return Json(new JsonObject { ["error"] = "server_error" }, 500);
                }

                if (client is null || RefreshRefused
                    || !_refreshTokens.TryRemove(form.GetValueOrDefault("refresh_token") ?? string.Empty, out var owner) || owner != client)
                {
                    return Json(new JsonObject { ["error"] = "invalid_grant" }, 400);
                }

                return Json(SessionAnswer(client, null, IdTokenOnRefresh));
        }

        if (!authenticated)
        {
            return Json(new JsonObject { ["error"] = "invalid_client" }, 401);
        }

        var scope = form.GetValueOrDefault("scope");
        switch (form.GetValueOrDefault("grant_type"))
        {
            case "client_credentials":
                if (scope?.Split(' ').Contains("forbidden") == true)
                {
                    return Json(new JsonObject { ["error"] = "invalid_scope" }, 400);
                }

                var service = OpaqueToken(entry =>
                {
                    entry["client_id"] = ApiClientId;
                    entry["sub"] = ApiClientId;
                    entry["scope"] = scope ?? string.Empty;
                    entry["aud"] = form.GetValueOrDefault("resource") ?? ApiUrl;
                });
                var answer = new JsonObject { ["access_token"] = service, ["token_type"] = "Bearer" };
                if (ServiceTokenLifetime is { } lifetime)
                {
                    answer["expires_in"] = lifetime;
                }

                return Json(answer);
            case "urn:ietf:params:oauth:grant-type:token-exchange":
                if (string.IsNullOrEmpty(form.GetValueOrDefault("subject_token"))
                    || form.GetValueOrDefault("subject_token_type") != "urn:ietf:params:oauth:token-type:access_token")
                {
                    return Json(new JsonObject { ["error"] = "invalid_request" }, 400);
                }

                if (form.GetValueOrDefault("resource")?.Contains("forbidden", StringComparison.Ordinal) == true)
                {
                    return Json(new JsonObject { ["error"] = "invalid_target" }, 400);
                }

                var exchanged = OpaqueToken(entry =>
                {
                    entry["aud"] = form["resource"];
                    entry["scope"] = scope ?? "orders:read";
                });
                return Json(new JsonObject
                {
                    ["access_token"] = exchanged,
                    ["issued_token_type"] = "urn:ietf:params:oauth:token-type:access_token",
                    ["token_type"] = "Bearer",
                    ["expires_in"] = AccessTokenLifetime,
                });
            default:
                return Json(new JsonObject { ["error"] = "unsupported_grant_type" }, 400);
        }
    }

    private static JsonObject Merge(JsonObject into, JsonObject from)
    {
        foreach (var (name, value) in from)
        {
            into[name] = value?.DeepClone();
        }

        return into;
    }

    private static HttpResponseMessage Json(JsonNode body, int status = 200) =>
        new((HttpStatusCode)status) { Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json") };

    private sealed class Stub(FakeIssuer issuer) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            issuer.AnswerAsync(request);
    }
}
