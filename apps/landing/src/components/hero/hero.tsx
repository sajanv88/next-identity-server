import { ArrowRightIcon, BookIcon, RepositoryIcon } from "@nuvui/icons";
import { Badge, Button } from "@nuvui/react";
import type { Route } from "next";
import Link from "next/link";
import { DOCS_PATH, REPO_URL } from "@/content/site";
import "./hero.scss";

type Claim = { name: string; value: string; note?: string };

/** The ID token an app gets after Ada signs in through her company. The notes say what each claim proves. */
const CLAIMS: Claim[] = [
  { name: "iss", value: '"https://auth.example.com"' },
  { name: "sub", value: '"5b1c2f9e-3d4a-4e6b-9f10-2a7c8d9e0f12"' },
  { name: "aud", value: '"billing-dashboard"' },
  { name: "email", value: '"ada@acme.com"' },
  {
    name: "sso_org",
    value: '"6f1c2d3e-4b5a-4c6d-8e7f-90a1b2c3d4e5"',
    note: "She signed in through Acme's own identity provider, over SAML or OpenID Connect.",
  },
  {
    name: "auth_methods",
    value: '["fed", "mfa"]',
    note: "Acme's multi-factor sign-in counts, so your two-factor policy is met.",
  },
  {
    name: "sid",
    value: '"8f3a91c0-2b6d-4e1f-9a7c-5d0e3b8f2c61"',
    note: "When the session ends, every app that holds it is signed out too.",
  },
  { name: "exp", value: "1798546200" },
];

const NOTES = CLAIMS.filter((claim): claim is Required<Claim> => Boolean(claim.note));

const PROMISES = ["MIT licensed", "No per-user pricing", "Docker image and Helm chart"];

export function Hero() {
  return (
    <section className="hero" aria-labelledby="hero-title" id="top">
      <div className="hero__inner">
        <div className="hero__words">
          <Link className="hero__news" href={`${DOCS_PATH}/webhooks` as Route}>
            <Badge intent="primary">New</Badge>
            Webhooks, signed with the server's keys
            <ArrowRightIcon size={14} />
          </Link>
          <h1 className="hero__title" id="hero-title">
            Enterprise SSO on infrastructure you own
          </h1>
          <p className="hero__lead">
            Next-Identity Server is an open-source, self-hosted OpenID Connect server. Your
            customers' companies sign in with their own SAML or OIDC provider and sync people over
            SCIM; everyone gets MFA and passkeys; your admins get an audit trail; your AI agents get
            tokens of their own.
          </p>
          <div className="hero__actions">
            <Button asChild size="lg">
              <a href="#quick-start">
                Get started
                <ArrowRightIcon size={16} />
              </a>
            </Button>
            <Button asChild size="lg" intent="secondary">
              <Link href={DOCS_PATH as Route}>
                <BookIcon size={16} />
                Read the docs
              </Link>
            </Button>
            <a className="hero__repo" href={REPO_URL}>
              <RepositoryIcon size={16} />
              Source on GitHub
            </a>
          </div>
          <ul className="hero__promises" aria-label="In short">
            {PROMISES.map((item) => (
              <li key={item} className="hero__promise">
                {item}
              </li>
            ))}
          </ul>
        </div>

        <figure className="hero__token" aria-labelledby="hero-token-caption">
          <div className="hero__token-bar">
            <span className="hero__token-name">id_token</span>
            <span className="hero__token-alg">RS256 · signature checked against /jwks</span>
          </div>
          <pre className="hero__token-body">
            <code className="hero__token-code">
              <span className="hero__line">{"{"}</span>
              {CLAIMS.map((claim, index) => {
                const marker = claim.note ? NOTES.indexOf(claim as Required<Claim>) + 1 : 0;
                return (
                  <span
                    key={claim.name}
                    className={marker ? "hero__line hero__line--noted" : "hero__line"}
                  >
                    {"  "}
                    <span className="hero__key">"{claim.name}"</span>: {claim.value}
                    {index < CLAIMS.length - 1 ? "," : ""}
                    {marker ? (
                      <span className="hero__marker" aria-hidden="true">
                        {marker}
                      </span>
                    ) : null}
                  </span>
                );
              })}
              <span className="hero__line">{"}"}</span>
            </code>
          </pre>
          <ol className="hero__notes">
            {NOTES.map((claim) => (
              <li key={claim.name} className="hero__note">
                <code className="hero__note-claim">{claim.name}</code>
                <span>{claim.note}</span>
              </li>
            ))}
          </ol>
          <figcaption className="hero__caption" id="hero-token-caption">
            What your app gets back when someone at Acme signs in: standard OpenID Connect, so any
            OIDC library reads it.
          </figcaption>
        </figure>
      </div>
    </section>
  );
}
