"use client";

import { ArrowRightIcon, CheckIcon } from "@nuvui/icons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@nuvui/react";
import type { Route } from "next";
import Image, { type StaticImageData } from "next/image";
import Link from "next/link";
import { useState } from "react";
import adminClients from "@/content/docs/admin-clients.png";
import adminOrganizations from "@/content/docs/admin-organizations.png";
import mcpConsent from "@/content/docs/mcp-consent.webp";
import { DOCS_PATH } from "@/content/site";
import "./use-cases.scss";

type UseCase = {
  value: string;
  tab: string;
  title: string;
  text: string;
  points: string[];
  link: { href: string; label: string };
  image: StaticImageData;
  alt: string;
};

const USE_CASES: UseCase[] = [
  {
    value: "b2b",
    tab: "Selling to enterprises",
    title: "Pass the security review without building an identity team",
    text: "Each customer company becomes an organization. Its IT admin connects its own identity provider from a one-time setup link, proves its domains, and turns on directory sync. You never handle their certificates.",
    points: [
      "SAML 2.0 and OpenID Connect single sign-on, per company",
      "SCIM 2.0 from Okta and Entra ID creates, changes and turns off accounts",
      "Require single sign-on or two-factor for a company's people",
      "An organization API your product calls to onboard customers",
    ],
    link: { href: `${DOCS_PATH}/organizations`, label: "How organizations work" },
    image: adminOrganizations,
    alt: "The Organizations admin screen: two customer companies, Initech with its domain verified and directory sync in use, and Hooli waiting on its DNS record.",
  },
  {
    value: "platform",
    tab: "One sign-in for every app",
    title: "Every app and API on one account, one session and one audit trail",
    text: "Register each web app, single-page app and backend service once. Apps sign people in with OpenID Connect, services call your APIs with client credentials, and every API gets tokens meant for it alone.",
    points: [
      "Authorization code with PKCE, PAR, consent and rotating refresh tokens",
      "Per-API access tokens with your own scopes (RFC 8707)",
      "Back-channel logout: one sign-out ends the session in every app",
      "Clients declared in a file and provisioned from CI",
    ],
    link: { href: `${DOCS_PATH}/#register-app`, label: "Register an app" },
    image: adminClients,
    alt: "The OIDC clients admin screen: a confidential web app, a public app and a service, each with the APIs and scopes it was given.",
  },
  {
    value: "agents",
    tab: "AI agents and MCP",
    title: "Let AI agents act for people, never as them",
    text: "MCP clients such as Claude and Cursor find your MCP server's sign-in from its 401, register themselves and ask the person for consent. Your MCP server trades their token for one meant for the next API, with the agent named in it.",
    points: [
      "Client ID metadata documents and dynamic client registration",
      "Protected resource metadata (RFC 9728) and the challenges MCP clients follow",
      "Token exchange (RFC 8693), allowed per client and per API",
      "A consent screen that says when an app added itself",
    ],
    link: { href: `${DOCS_PATH}/#resources-mcp`, label: "MCP clients, step by step" },
    image: mcpConsent,
    alt: "The consent screen for a desktop agent that registered itself: what it asks for in plain words, where the answer goes, and a note that the admins didn't add it.",
  },
];

export function UseCases() {
  const [selected, setSelected] = useState("b2b");

  return (
    <section className="section section--muted" id="use-cases" aria-labelledby="use-cases-title">
      <div className="section__inner">
        <div className="section__intro">
          <p className="section__eyebrow">Built for</p>
          <h2 className="section__title" id="use-cases-title">
            The identity layer for products companies buy
          </h2>
          <p className="section__lead">
            Three jobs it does on day one, each shown here on the real admin screens.
          </p>
        </div>
        <Tabs value={selected} onValueChange={setSelected} className="use-cases">
          <TabsList aria-label="Use cases">
            {USE_CASES.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.tab}
              </TabsTrigger>
            ))}
          </TabsList>
          {/* Every panel is in the HTML, for search engines and the browser's find; the others are hidden. */}
          {USE_CASES.map((item) => (
            <TabsContent
              key={item.value}
              value={item.value}
              forceMount
              hidden={item.value !== selected}
            >
              <div className="use-cases__panel">
                <div className="use-cases__words">
                  <h3 className="use-cases__title">{item.title}</h3>
                  <p className="use-cases__text">{item.text}</p>
                  <ul className="use-cases__points">
                    {item.points.map((point) => (
                      <li key={point} className="use-cases__point">
                        <CheckIcon size={16} className="use-cases__check" />
                        {point}
                      </li>
                    ))}
                  </ul>
                  <Link className="use-cases__link" href={item.link.href as Route}>
                    {item.link.label}
                    <ArrowRightIcon size={16} />
                  </Link>
                </div>
                <div className="use-cases__shot">
                  <Image
                    src={item.image}
                    alt={item.alt}
                    sizes="(min-width: 64rem) 40rem, 100vw"
                    className="use-cases__image"
                  />
                </div>
              </div>
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </section>
  );
}
