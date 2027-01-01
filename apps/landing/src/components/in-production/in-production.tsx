import { ExternalLinkIcon, RocketIcon } from "@nuvui/icons";
import { Button } from "@nuvui/react";
import "./in-production.scss";

/** Products that sign their users in with the server. */
const PRODUCTS = [
  {
    name: "Strolio",
    url: "https://strolio.eu",
    domain: "strolio.eu",
    about:
      "Invoicing and payment links for freelancers and small businesses in the Netherlands, with Peppol e-invoicing. Its customers sign up and sign in through Next-Identity Server.",
  },
  {
    name: "AAYV",
    url: "https://aayv.dev",
    domain: "aayv.dev",
    about:
      "AI code review for GitHub pull requests. Teams sign in through Next-Identity Server, and the Pro plan adds company sign-in with Okta, Entra ID, Google Workspace or any SAML or OpenID Connect provider, with two-factor.",
  },
];

const SERVER_OS_URL = "https://serveros.com/";

export function InProduction() {
  return (
    <section className="in-production" aria-labelledby="in-production-title">
      <div className="in-production__inner">
        <div className="in-production__intro">
          <p className="in-production__eyebrow">In production</p>
          <h2 className="in-production__title" id="in-production-title">
            Self-hosted sign-in that real products run on
          </h2>
        </div>
        <ul className="in-production__products">
          {PRODUCTS.map((product) => (
            <li key={product.name} className="in-production__product">
              <p className="in-production__name">{product.name}</p>
              <p className="in-production__about">{product.about}</p>
              <a className="in-production__link" href={product.url}>
                {product.domain}
                <ExternalLinkIcon size={14} aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
        <div className="in-production__deploy">
          <RocketIcon size={24} className="in-production__icon" aria-hidden="true" />
          <div className="in-production__deploy-text">
            <h3 className="in-production__deploy-title">
              On your own server in under 50 seconds, with ServerOS
            </h3>
            <p className="in-production__deploy-about">
              Next-Identity Server is in the marketplace of ServerOS, the panel for running your own
              Linux servers, beside its 400+ other apps. Deploy it from there in one click.
            </p>
          </div>
          <Button asChild className="in-production__deploy-action">
            <a href={SERVER_OS_URL}>
              Deploy on ServerOS
              <ExternalLinkIcon size={16} aria-hidden="true" />
            </a>
          </Button>
        </div>
      </div>
    </section>
  );
}
