import type { Metadata } from "next";
import { Article } from "@/components/docs/article/article";
import { GoGuide, goContents } from "@/components/docs/sdk/go";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { PRODUCT_NAME } from "@/content/site";

export const metadata: Metadata = {
  title: `nextidp for Go · ${PRODUCT_NAME}`,
  description:
    "Sign people in to Go apps on chi, net/http and Fiber with nextidp, keep sessions in Redis, protect APIs, gRPC services and MCP servers, call APIs as a service, and use the management API.",
};

export default function GoDocsPage() {
  return (
    // One element at the root, as on /docs: a navigation scrolls the page's top into view.
    <div>
      <SkipLink />
      <SiteHeader current="go" />
      <main id="content">
        <Article
          kicker="SDK"
          title="nextidp for Go"
          lead={
            <>
              Sign-in for chi, net/http and Fiber apps, and bearer tokens for APIs, gRPC services
              and MCP servers, on Go 1.26 and later.
            </>
          }
          contents={goContents}
        >
          <GoGuide />
        </Article>
      </main>
      <SiteFooter />
    </div>
  );
}
