import type { Metadata } from "next";
import { Article } from "@/components/docs/article/article";
import { NodeGuide, nodeContents } from "@/components/docs/sdk/node";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { PRODUCT_NAME } from "@/content/site";

export const metadata: Metadata = {
  title: `nextidp for Node.js · ${PRODUCT_NAME}`,
  description:
    "Sign people in to Next.js, Express, Fastify, Hono and Node apps with nextidp, keep sessions in a store, protect APIs and MCP servers, call APIs as a service, and use the management API.",
};

export default function NodeDocsPage() {
  return (
    // One element at the root, as on /docs: a navigation scrolls the page's top into view.
    <div>
      <SkipLink />
      <SiteHeader current="node" />
      <main id="content">
        <Article
          kicker="SDK"
          title="nextidp for Node.js"
          lead={
            <>
              Sign-in, sessions and API tokens for Next.js, Express, Fastify, Hono, NestJS and edge
              runtimes, in one package on npm.
            </>
          }
          contents={nodeContents}
        >
          <NodeGuide />
        </Article>
      </main>
      <SiteFooter />
    </div>
  );
}
