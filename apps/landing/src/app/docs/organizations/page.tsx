import type { Metadata } from "next";
import { Article } from "@/components/docs/article/article";
import {
  OrganizationsGuide,
  organizationsContents,
} from "@/components/docs/organizations/organizations";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { PRODUCT_NAME } from "@/content/site";

export const metadata: Metadata = {
  title: `Organizations · ${PRODUCT_NAME}`,
  description:
    "Keep your customers' companies as organizations: create them from your product, hand their admins a setup link for company sign-in, require single sign-on or two-factor, send people to their organization's sign-in, and act on the accounts they manage.",
};

export default function OrganizationsDocsPage() {
  return (
    // One element at the root, as on /docs: a navigation scrolls the page's top into view.
    <div>
      <SkipLink />
      <SiteHeader current="organizations" />
      <main id="content">
        <Article
          kicker="Guide"
          title="Organizations"
          lead={
            <>
              For a product whose customers are companies: each company proves its domains, sets up
              its own sign-in from a link, and decides how its people sign in.
            </>
          }
          contents={organizationsContents}
        >
          <OrganizationsGuide />
        </Article>
      </main>
      <SiteFooter />
    </div>
  );
}
