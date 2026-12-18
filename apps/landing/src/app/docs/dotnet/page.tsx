import type { Metadata } from "next";
import { Article } from "@/components/docs/article/article";
import { DotnetGuide, dotnetContents } from "@/components/docs/sdk/dotnet";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { PRODUCT_NAME } from "@/content/site";

export const metadata: Metadata = {
  title: `nextidp for .NET · ${PRODUCT_NAME}`,
  description:
    "Sign people in to ASP.NET Core apps with nextidp, keep sessions in a distributed cache, protect APIs, gRPC services and MCP servers, call APIs as a service, and use the management API.",
};

export default function DotnetDocsPage() {
  return (
    // One element at the root, as on /docs: a navigation scrolls the page's top into view.
    <div>
      <SkipLink />
      <SiteHeader current="dotnet" />
      <main id="content">
        <Article
          kicker="SDK"
          title="nextidp for .NET"
          lead={
            <>
              Sign-in on ASP.NET Core's own handlers, and bearer tokens for APIs, gRPC services and
              MCP servers, on .NET 10 and 11.
            </>
          }
          contents={dotnetContents}
        >
          <DotnetGuide />
        </Article>
      </main>
      <SiteFooter />
    </div>
  );
}
