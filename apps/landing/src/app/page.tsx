import { CallToAction } from "@/components/call-to-action/call-to-action";
import { Connect } from "@/components/connect/connect";
import { Deploy } from "@/components/deploy/deploy";
import { Facts } from "@/components/facts/facts";
import { Faq } from "@/components/faq/faq";
import { Features } from "@/components/features/features";
import { Hero } from "@/components/hero/hero";
import { HowItWorks } from "@/components/how-it-works/how-it-works";
import { Pillars } from "@/components/pillars/pillars";
import { Preview } from "@/components/preview/preview";
import { QuickStart } from "@/components/quick-start/quick-start";
import { Sdks } from "@/components/sdks/sdks";
import { Security } from "@/components/security/security";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { Stack } from "@/components/stack/stack";
import { Why } from "@/components/why/why";
import { PRODUCT_NAME, REPO_URL, SITE_DESCRIPTION, SITE_URL } from "@/content/site";

// What search engines read about the project, beside the page itself.
const STRUCTURED_DATA = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: PRODUCT_NAME,
  description: SITE_DESCRIPTION,
  url: `${SITE_URL}/`,
  applicationCategory: "DeveloperApplication",
  operatingSystem: "Linux, Docker, Kubernetes",
  license: "https://opensource.org/licenses/MIT",
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  featureList: [
    "OpenID Connect and OAuth 2.0 with PKCE and pushed authorization requests",
    "Single sign-on for companies over SAML and OpenID Connect",
    "Organizations for business customers, set up from a link",
    "Directory sync over SCIM 2.0 from Okta and Entra ID",
    "Two-factor authentication and passkeys",
    "Webhooks as signed Security Event Tokens",
    "Sign-in for MCP servers and AI agents, with token exchange",
    "SDKs for Node.js, Python, .NET and Go",
  ],
  sameAs: [REPO_URL],
}).replace(/</g, "\\u003c");

export default function Home() {
  return (
    // One element at the root, not a fragment: on a navigation Next scrolls the new page's
    // root into view, and with the bar, the page and the footer side by side it scrolled to
    // each in turn, ending at the footer. One box is scrolled to its top.
    <div>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON written in this repo, with < escaped.
        dangerouslySetInnerHTML={{ __html: STRUCTURED_DATA }}
      />
      <SkipLink />
      <SiteHeader />
      <main id="content">
        <Hero />
        <Facts />
        <Pillars />
        <Why />
        <Features />
        <Preview />
        <HowItWorks />
        <QuickStart />
        <Sdks />
        <Connect />
        <Security />
        <Deploy />
        <Stack />
        <Faq />
        <CallToAction />
      </main>
      <SiteFooter />
    </div>
  );
}
