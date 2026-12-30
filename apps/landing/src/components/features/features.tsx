import { ActivityIcon, BuildingIcon, KeyIcon, PlugIcon } from "@nuvui/icons";
import "./features.scss";

/** Everything in the image, grouped by who asks for it. */
const GROUPS = [
  {
    Icon: BuildingIcon,
    title: "Single sign-on and organizations",
    items: [
      [
        "Company SSO",
        "Each customer signs in through its own Okta, Entra ID, Google Workspace or Keycloak, over SAML 2.0 or OpenID Connect.",
      ],
      [
        "Organizations",
        "Customer companies with their proven domains, set up by their own IT admin from a one-time link.",
      ],
      [
        "Directory sync",
        "SCIM 2.0: the company's directory creates accounts, keeps them current and turns them off.",
      ],
      [
        "Social sign-in",
        "Google, Microsoft, GitHub or any OpenID Connect provider, when you set its keys.",
      ],
      [
        "Several accounts",
        "Up to five signed in at once in one browser, with an account picker when an app signs someone in.",
      ],
    ],
  },
  {
    Icon: KeyIcon,
    title: "Authentication and MFA",
    items: [
      [
        "Passwords and links",
        "Email and password, magic links, confirmation and resets that never reveal who has an account.",
      ],
      [
        "Two-factor",
        "Authenticator apps with backup codes, required per person, for every admin, or for a whole company.",
      ],
      [
        "Passkeys",
        "A fingerprint, face or PIN on the person's own device, counted as two factors.",
      ],
      [
        "Step-up",
        "An app that asks for a fresh sign-in gets one, at a company's OpenID Connect provider too.",
      ],
      [
        "Abuse protection",
        "Rate limits per client IP on every sign-in path, and Cloudflare Turnstile when you turn it on.",
      ],
    ],
  },
  {
    Icon: PlugIcon,
    title: "Apps, APIs and AI agents",
    items: [
      [
        "OpenID Connect",
        "Authorization code with PKCE, pushed requests, consent, rotating refresh tokens and logout.",
      ],
      [
        "Tokens per API",
        "JWT access tokens for each API you list, with your own scopes, only for the apps you link to it.",
      ],
      [
        "Services",
        "Client credentials for jobs and backends, limited to the scopes each was given.",
      ],
      [
        "MCP and agents",
        "Self-registering MCP clients, protected resource metadata and token exchange with the agent named.",
      ],
      [
        "SDKs",
        "nextidp for Node.js, Python, .NET and Go: sign-in, sessions and token checks in a few lines.",
      ],
    ],
  },
  {
    Icon: ActivityIcon,
    title: "Governance and lifecycle",
    items: [
      [
        "Activity log",
        "Sign-ins, failures, consent and tokens, filtered by person, app and outcome, exported to Excel.",
      ],
      [
        "Access reviews",
        "Which apps hold access to someone, and one button to take it away everywhere.",
      ],
      [
        "Admin console",
        "Disable, sign out, require two-factor or change roles, each recorded with who did it.",
      ],
      [
        "Management API",
        "Your products ask to change accounts; nothing happens until an admin approves.",
      ],
      [
        "Webhooks and logout",
        "Signed events to your services, and back-channel logout to every app when a session ends.",
      ],
    ],
  },
] as const;

export function Features() {
  return (
    <section className="section" id="features" aria-labelledby="features-title">
      <div className="section__inner">
        <div className="section__intro">
          <p className="section__eyebrow">Capabilities</p>
          <h2 className="section__title" id="features-title">
            Everything an enterprise asks for, in one image
          </h2>
          <p className="section__lead">
            Company SSO, directory sync, MFA, audit and agent sign-in aren't a higher tier or an
            add-on. They're in the open-source server, on when you set their keys.
          </p>
        </div>
        <div className="features">
          {GROUPS.map(({ Icon, title, items }) => (
            <section key={title} className="features__group" aria-label={title}>
              <h3 className="features__title">
                <span className="features__icon">
                  <Icon size={18} />
                </span>
                {title}
              </h3>
              <dl className="features__list">
                {items.map(([name, text]) => (
                  <div key={name} className="features__item">
                    <dt className="features__name">{name}</dt>
                    <dd className="features__text">{text}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <p className="features__more">
          Also: your name and logo on every page and email, sign-in in English, Dutch and Tamil, and
          light, dark and six color themes.
        </p>
      </div>
    </section>
  );
}
