namespace NextIdp;

/// <summary>
/// nextidp's settings, bound from the <c>NextIdp</c> configuration section. Each one left unset falls
/// back to the environment variable in brackets, as in the npm and Python packages.
/// </summary>
public sealed class NextIdpOptions
{
    /// <summary>The configuration section these are bound from.</summary>
    public const string SectionName = "NextIdp";

    /// <summary>The auth server, also the OpenID issuer: <c>https://auth.example.com</c> (IDP_ISSUER).</summary>
    public string? Issuer { get; set; }

    /// <summary>This API's or service's client ID (IDP_CLIENT_ID).</summary>
    public string? ClientId { get; set; }

    /// <summary>
    /// Its secret: for introspection, service tokens and token exchange, and for signing in as a
    /// confidential client (IDP_CLIENT_SECRET). Without one, sign-in is a public client's.
    /// </summary>
    public string? ClientSecret { get; set; }

    /// <summary>
    /// For signing people in: this app's origin, <c>https://app.example.com</c>. The redirect URI,
    /// the post-logout address and the check on sign-out forms are built from it, never from the
    /// request's Host header (IDP_APP_URL).
    /// </summary>
    public string? AppUrl { get; set; }

    /// <summary>
    /// For signing people in: the scopes asked for (IDP_SCOPES, separated by spaces). Default
    /// <c>openid profile email offline_access</c>; <c>offline_access</c> gets a refresh token.
    /// </summary>
    public IList<string>? Scopes { get; set; }

    /// <summary>The API a service token is for when a call names none (IDP_RESOURCE).</summary>
    public string? Resource { get; set; }

    /// <summary>
    /// For an API: its own URI, exactly as the auth server lists it in OAUTH_RESOURCES. Every access
    /// token must name it in <c>aud</c> (IDP_AUDIENCE). Never taken from <see cref="Resource"/>: that's
    /// the API this app asks tokens for, and accepting those here would let it take tokens meant for
    /// that API.
    /// </summary>
    public string? Audience { get; set; }

    /// <summary>
    /// Also accept an opaque token, by introspection, that doesn't name <see cref="Audience"/> but was
    /// issued to this very client: an app checking its own tokens. Off by default (IDP_ACCEPT_OWN_TOKENS).
    /// </summary>
    public bool? AcceptOwnTokens { get; set; }

    /// <summary>
    /// For an API, an MCP server above all: publish its protected resource metadata (RFC 9728), which
    /// tells a client which auth server to sign in with. <see cref="Audience"/> must then be an http(s)
    /// URL, and every 401 and 403 names the document (IDP_RESOURCE_METADATA=true).
    /// </summary>
    public ResourceMetadataOptions? ResourceMetadata { get; set; }

    /// <summary>Allow an <c>http://</c> issuer that isn't on this machine (IDP_ALLOW_HTTP=true).</summary>
    public bool? AllowHttp { get; set; }
}

/// <summary>What the protected resource metadata says besides the resource and the auth server.</summary>
public sealed class ResourceMetadataOptions
{
    /// <summary>Whether it's published. Default true once this is set.</summary>
    public bool Enabled { get; set; } = true;

    /// <summary>Listed as <c>scopes_supported</c>; <c>offline_access</c> is left out.</summary>
    public IList<string> Scopes { get; set; } = [];

    /// <summary>Listed as <c>resource_name</c>.</summary>
    public string? Name { get; set; }
}
