import "./standards.scss";

/** What the server implements, each with the document that defines it. */
const STANDARDS = [
  { name: "OpenID Connect", spec: "Core 1.0, Discovery, logout" },
  { name: "SAML 2.0", spec: "OASIS, signed requests" },
  { name: "SCIM 2.0", spec: "RFC 7643, RFC 7644" },
  { name: "Passkeys", spec: "W3C WebAuthn" },
  { name: "Authenticator apps", spec: "RFC 6238 (TOTP)" },
  { name: "Authorization code with PKCE", spec: "RFC 6749, RFC 7636" },
  { name: "Pushed authorization requests", spec: "RFC 9126" },
  { name: "Resource indicators", spec: "RFC 8707" },
  { name: "Token exchange", spec: "RFC 8693" },
  { name: "Dynamic client registration", spec: "RFC 7591" },
  { name: "Protected resource metadata", spec: "RFC 9728" },
  { name: "Security event tokens", spec: "RFC 8417, RFC 8935" },
];

export function Standards() {
  return (
    <section className="standards" aria-labelledby="standards-title">
      <div className="standards__inner">
        <h2 className="standards__title" id="standards-title">
          Speaks the standards your customers' IT already runs
        </h2>
        <dl className="standards__list">
          {STANDARDS.map((item) => (
            <div key={item.name} className="standards__item">
              <dt className="standards__name">{item.name}</dt>
              <dd className="standards__spec">{item.spec}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
