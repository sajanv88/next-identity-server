import { CallToAction } from "@/components/call-to-action/call-to-action";
import { Compare } from "@/components/compare/compare";
import { Faq, QUESTIONS } from "@/components/faq/faq";
import { Features } from "@/components/features/features";
import { Hero } from "@/components/hero/hero";
import { HowItWorks } from "@/components/how-it-works/how-it-works";
import { InProduction } from "@/components/in-production/in-production";
import { Preview } from "@/components/preview/preview";
import { QuickStart } from "@/components/quick-start/quick-start";
import { Sdks } from "@/components/sdks/sdks";
import { Security } from "@/components/security/security";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { Standards } from "@/components/standards/standards";
import { UseCases } from "@/components/use-cases/use-cases";
import { PRODUCT_NAME, REPO_URL, SITE_DESCRIPTION, SITE_URL } from "@/content/site";

// What search engines read about the project, beside the page itself.
const STRUCTURED_DATA = JSON.stringify([
  {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: PRODUCT_NAME,
    description: SITE_DESCRIPTION,
    url: `${SITE_URL}/`,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "Linux, Docker, Kubernetes",
    image: `${SITE_URL}/og.png`,
    license: "https://opensource.org/licenses/MIT",
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    featureList: [
      "OpenID Connect and OAuth 2.0 with PKCE and pushed authorization requests",
      "Single sign-on for companies over SAML and OpenID Connect",
      "Organizations for business customers, set up from a link",
      "Directory sync over SCIM 2.0 from Okta and Entra ID",
      "Two-factor authentication and passkeys",
      "Activity log with export, and access reviews",
      "Webhooks as signed Security Event Tokens",
      "Sign-in for MCP servers and AI agents, with token exchange",
      "SDKs for Node.js, Python, .NET and Go",
    ],
    sameAs: [REPO_URL],
  },
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: QUESTIONS.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  },
]).replace(/</g, "\\u003c");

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
        <InProduction />
        <Standards />
        <UseCases />
        <Features />
        <Preview />
        <Compare />
        <HowItWorks />
        <Security />
        <QuickStart />
        <Sdks />
        <Faq />
        <CallToAction />
      </main>
      <SiteFooter />
    </div>
  );
}
