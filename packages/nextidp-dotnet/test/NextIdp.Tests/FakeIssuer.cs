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

    /// <summary>Changes every ID token the token endpoint issues.</summary>
    public Action<JsonObject>? IdTokenClaims { get; set; }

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

    /// <summary>Runs once, just before the next refresh is answered: another instance's request, in the race tests.</summary>
    public Func<Task>? BeforeRefresh { get; set; }

    /// <summary>The management API refuses the next token it's sent (401), valid or not.</summary>
    public bool RefuseNextManagementToken { get; set; }

    /// <summary>The management API doesn't answer.</summary>
    public bool ManagementDown { get; set; }

    /// <summary>The management API's address, as nextidp works it out from the issuer.</summary>
    public const string ManagementUrl = $"{Issuer}/api/auth/management";

    /// <summary>The bodies posted to the management API, in order.</summary>
    public ConcurrentQueue<JsonObject> ManagementBodies { get; } = new();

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
        IdTokenClaims?.Invoke(payload);
        return Sign(new JsonObject { ["alg"] = IdTokenAlg, ["kid"] = KidFor(IdTokenAlg), ["typ"] = "JWT" }, payload, forge: false);
    }

    /// <summary>A logout token as Next-Identity Server's OAuth plugin sends one, for the web client.</summary>
    public string LogoutToken(Action<JsonObject>? claims = null, string? typ = "logout+jwt", bool forge = false)
    {
        var now = Time.GetUtcNow().ToUnixTimeSeconds();
        var payload = new JsonObject
        {
            ["iss"] = Issuer,
            ["aud"] = WebClientId,
            ["iat"] = now,
            ["exp"] = now + 120,
            ["jti"] = Guid.NewGuid().ToString(),
            ["sid"] = SessionId,
            ["sub"] = Subject,
            ["events"] = new JsonObject { ["http://schemas.openid.net/event/backchannel-logout"] = new JsonObject() },
        };
        claims?.Invoke(payload);
        var header = new JsonObject { ["alg"] = "RS256", ["kid"] = RsaKid };
        if (typ is not null)
        {
            header["typ"] = typ;
        }

        return Sign(header, payload, forge);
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
            (_, _) when path.StartsWith(ManagementUrl + "/", StringComparison.Ordinal) =>
                Management(
                    request.Method.Method,
                    path[ManagementUrl.Length..],
                    request.RequestUri.Query,
                    body,
                    request.Headers.Authorization?.Parameter,
                    request.Headers.TryGetValues("X-Acting-User", out var acting) ? acting.Single() : null),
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
                if (BeforeRefresh is { } before)
                {
                    BeforeRefresh = null;
                    await before();
                }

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

    private readonly ConcurrentDictionary<string, JsonObject> _managementRequests = new();

    /// <summary>
    /// Next-Identity Server's management API, as much as the tests need: <see cref="Subject"/> is
    /// ada@example.test, admin-1 an admin, user-2 disabled by an admin; requests are 202 and pending.
    /// </summary>
    private HttpResponseMessage Management(string method, string path, string query, string body, string? bearer, string? actingUser)
    {
        if (ManagementDown)
        {
            throw new HttpRequestException("Connection refused.");
        }

        var refusal = (string error, int status) => Json(new JsonObject { ["error"] = error, ["error_description"] = $"Refused: {error}." }, status);
        if (RefuseNextManagementToken)
        {
            RefuseNextManagementToken = false;
            return refusal("invalid_token", 401);
        }

        if (bearer is null || !_opaque.TryGetValue(bearer, out var token) || token["aud"]?.GetValue<string>() != ManagementUrl)
        {
            return refusal("invalid_token", 401);
        }

        var needed = path switch
        {
            _ when path.StartsWith("/organizations", StringComparison.Ordinal) && path.Contains("/scim", StringComparison.Ordinal) =>
                "organizations:directory",
            _ when path.StartsWith("/organizations", StringComparison.Ordinal) =>
                path.Contains("/accounts", StringComparison.Ordinal) || path.Contains("/groups", StringComparison.Ordinal)
                    ? "organizations:accounts"
                    : "organizations:manage",
            _ when path.StartsWith("/users", StringComparison.Ordinal) && method == "GET" => "management:users.read",
            _ => "management:users.manage",
        };
        if (!(token["scope"]?.GetValue<string>() ?? string.Empty).Split(' ').Contains(needed))
        {
            return refusal("insufficient_scope", 403);
        }

        var parameters = Microsoft.AspNetCore.WebUtilities.QueryHelpers.ParseQuery(query);
        if (path.StartsWith("/organizations", StringComparison.Ordinal))
        {
            OrganizationCalls.Enqueue((method, path + query, body.Length > 0 ? body : null, actingUser));
            return Organizations(method, path, query, refusal);
        }

        switch (method, path)
        {
            case ("GET", "/users"):
                var wanted = parameters.TryGetValue("email", out var email) ? email.ToString() : parameters["id"].ToString();
                return wanted is "ada@example.test" or Subject
                    ? Json(new JsonObject
                    {
                        ["user"] = new JsonObject
                        {
                            ["id"] = Subject,
                            ["email"] = "ada@example.test",
                            ["name"] = "Ada",
                            ["emailVerified"] = true,
                            ["status"] = "active",
                            ["disabledUntil"] = null,
                            ["twoFactorEnabled"] = false,
                            ["createdAt"] = "2026-01-02T03:04:05.000Z",
                            ["lastActiveAt"] = null,
                        },
                    })
                    : refusal("not_found", 404);
            case ("POST", "/users/sign-out" or "/users/disable" or "/users/enable"):
                var posted = JsonNode.Parse(body)!.AsObject();
                ManagementBodies.Enqueue(posted);
                var userId = posted["userId"]!.GetValue<string>();
                if (userId == "admin-1")
                {
                    return refusal("admin_account", 403);
                }

                if (path == "/users/enable" && userId == "user-2")
                {
                    return refusal("disabled_by_admin", 409);
                }

                var id = $"req-{_managementRequests.Count + 1}";
                var filed = new JsonObject
                {
                    ["id"] = id,
                    ["action"] = path switch { "/users/sign-out" => "user.sign_out", "/users/disable" => "user.disable", _ => "user.enable" },
                    ["userId"] = userId,
                    ["status"] = "pending",
                    ["until"] = posted["until"]?.DeepClone(),
                    ["note"] = null,
                    ["problem"] = null,
                    ["createdAt"] = "2026-12-18T09:00:00.000Z",
                    ["expiresAt"] = "2026-12-25T09:00:00.000Z",
                    ["decidedAt"] = null,
                };
                _managementRequests[id] = filed;
                return Json(new JsonObject { ["request"] = filed.DeepClone() }, 202);
            case ("GET", "/requests"):
                LastManagementQuery = query;
                var all = _managementRequests.Values.OrderByDescending(entry => entry["id"]!.GetValue<string>(), StringComparer.Ordinal).ToList();
                return Json(new JsonObject
                {
                    ["requests"] = new JsonArray([.. all.Select(entry => entry.DeepClone())]),
                    ["page"] = 1,
                    ["pageCount"] = 1,
                    ["total"] = all.Count,
                });
            case ("GET", _) when path.StartsWith("/requests/", StringComparison.Ordinal):
                return _managementRequests.TryGetValue(Uri.UnescapeDataString(path["/requests/".Length..]), out var found)
                    ? Json(new JsonObject { ["request"] = found.DeepClone() })
                    : refusal("not_found", 404);
            default:
                return refusal("not_found", 404);
        }
    }

    /// <summary>What the organization API was sent: method, path with query, JSON body and X-Acting-User.</summary>
    public ConcurrentQueue<(string Method, string Path, string? Body, string? ActingUser)> OrganizationCalls { get; } = new();

    /// <summary>The platform's organization API, as much as the tests need: Acme, managing ada@acme.test.</summary>
    public const string OrganizationId = "0b6d7e3a-1c2d-4e5f-9a8b-7c6d5e4f3a2b";

    private static HttpResponseMessage Organizations(string method, string path, string query, Func<string, int, HttpResponseMessage> refusal)
    {
        var acme = new JsonObject
        {
            ["id"] = OrganizationId,
            ["name"] = "Acme",
            ["domains"] = new JsonArray(new JsonObject
            {
                ["domain"] = "acme.test",
                ["verified"] = true,
                ["record"] = new JsonObject { ["name"] = "_next-identity.acme.test", ["value"] = "next-identity-domain=abc" },
            }),
            ["requireSso"] = false,
            ["requireTwoFactor"] = false,
            ["createdAt"] = "2026-12-19T12:00:00.000Z",
        };
        var required = acme.DeepClone().AsObject();
        required["requireSso"] = true;
        required["requireTwoFactor"] = true;
        var account = new JsonObject
        {
            ["id"] = Subject,
            ["email"] = "ada@acme.test",
            ["name"] = "Ada",
            ["emailVerified"] = true,
            ["status"] = "active",
            ["disabledUntil"] = null,
            ["twoFactorEnabled"] = false,
            ["createdAt"] = "2026-01-02T03:04:05.000Z",
            ["lastActiveAt"] = null,
        };
        var group = new JsonObject
        {
            ["id"] = GroupId,
            ["name"] = "Engineering",
            ["externalId"] = "ext-engineering",
            ["members"] = 3,
            ["createdAt"] = "2026-12-24T10:00:00.000Z",
            ["updatedAt"] = "2026-12-24T10:00:00.000Z",
        };
        var mine = $"/organizations/{OrganizationId}";
        if (path == "/organizations" && method == "POST")
        {
            return Json(new JsonObject { ["organization"] = acme }, 201);
        }

        if (!path.StartsWith(mine, StringComparison.Ordinal))
        {
            return refusal("not_found", 404);
        }

        return path[mine.Length..] switch
        {
            "" or "/rename" or "/domains" => Json(new JsonObject { ["organization"] = acme }),
            "/verify-domains" => Json(new JsonObject { ["organization"] = acme, ["missing"] = new JsonArray("acme.example") }),
            "/delete" => Json(new JsonObject { ["deleted"] = true }),
            "/settings" => Json(new JsonObject { ["organization"] = required }),
            "/setup-link" => Json(new JsonObject { ["url"] = "https://auth.example.test/setup?token=nsl_x", ["expiresAt"] = "2026-12-21T10:00:00.000Z" }, 201),
            "/setup-link/end" => Json(new JsonObject { ["ended"] = 2 }),
            "/accounts" => Json(new JsonObject { ["accounts"] = new JsonArray(account), ["page"] = 2, ["pageCount"] = 2, ["total"] = 51 }),
            "/accounts/enable" => refusal("disabled_elsewhere", 409),
            "/scim" => Json(new JsonObject
            {
                ["url"] = $"{Issuer}/api/auth/scim/v2",
                ["token"] = new JsonObject { ["createdAt"] = "2026-12-24T10:00:00.000Z", ["expiresAt"] = "2027-12-24T10:00:00.000Z", ["lastUsedAt"] = null },
            }),
            "/scim/token" => Json(new JsonObject { ["url"] = $"{Issuer}/api/auth/scim/v2", ["token"] = "scim_x", ["expiresAt"] = "2027-12-26T10:00:00.000Z" }, 201),
            "/scim/token/revoke" => Json(new JsonObject { ["revoked"] = true }),
            "/groups" => Json(new JsonObject { ["groups"] = new JsonArray(group), ["page"] = 1, ["pageCount"] = 1, ["total"] = 1 }),
            $"/groups/{GroupId}/members" => Json(new JsonObject
            {
                ["group"] = group.DeepClone(),
                ["accounts"] = new JsonArray(account),
                ["page"] = 1,
                ["pageCount"] = 1,
                ["total"] = 1,
            }),
            $"/accounts/{Subject}/groups" => Json(new JsonObject { ["groups"] = new JsonArray(group) }),
            "/accounts/lookup" when query.Contains("elsewhere", StringComparison.Ordinal) => refusal("not_found", 404),
            "/accounts/lookup" or "/accounts/sign-out" or "/accounts/disable" or "/accounts/reset-two-factor" =>
                Json(new JsonObject { ["account"] = account }),
            _ => refusal("not_found", 404),
        };
    }

    /// <summary>The one directory group the fake organization has.</summary>
    public const string GroupId = "3c2b1a09-8f7e-4d6c-9b5a-4e3d2c1b0a99";

    /// <summary>The query of the last request list asked for.</summary>
    public string? LastManagementQuery { get; private set; }

    /// <summary>An admin decided a request.</summary>
    public void Decide(string id, string status, string? note = null)
    {
        _managementRequests[id]["status"] = status;
        _managementRequests[id]["note"] = note;
        _managementRequests[id]["decidedAt"] = "2026-12-19T10:00:00.000Z";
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
