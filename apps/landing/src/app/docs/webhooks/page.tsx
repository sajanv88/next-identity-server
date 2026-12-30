import type { Metadata } from "next";
import { Article } from "@/components/docs/article/article";
import { WebhooksGuide, webhooksContents } from "@/components/docs/webhooks/webhooks";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { PRODUCT_NAME } from "@/content/site";

export const metadata: Metadata = {
  title: `Webhooks · ${PRODUCT_NAME}`,
  description:
    "Tell your services when accounts, sign-ins, apps and trusted origins change: Security Event Tokens signed with the server's keys, received and checked with nextidp in Node.js, Python, .NET and Go.",
};

export default function WebhooksDocsPage() {
  return (
    // One element at the root, as on /docs: a navigation scrolls the page's top into view.
    <div>
      <SkipLink />
      <SiteHeader current="webhooks" />
      <main id="content">
        <Article
          kicker="Guide"
          title="Webhooks"
          lead={
            <>
              Your services hear what happens on the auth server, each event signed with its own
              keys and checked against them: no shared secret.
            </>
          }
          contents={webhooksContents}
        >
          <WebhooksGuide />
        </Article>
      </main>
      <SiteFooter />
    </div>
  );
}
