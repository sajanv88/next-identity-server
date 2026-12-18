import type { Metadata } from "next";
import { Article } from "@/components/docs/article/article";
import { PythonGuide, pythonContents } from "@/components/docs/sdk/python";
import { SiteFooter } from "@/components/site-footer/site-footer";
import { SiteHeader } from "@/components/site-header/site-header";
import { SkipLink } from "@/components/skip-link/skip-link";
import { PRODUCT_NAME } from "@/content/site";

export const metadata: Metadata = {
  title: `nextidp for Python · ${PRODUCT_NAME}`,
  description:
    "Sign people in to FastAPI and Flask apps with nextidp, keep sessions in a store, protect APIs and MCP servers, call APIs as a service, and use the management API.",
};

export default function PythonDocsPage() {
  return (
    // One element at the root, as on /docs: a navigation scrolls the page's top into view.
    <div>
      <SkipLink />
      <SiteHeader current="python" />
      <main id="content">
        <Article
          kicker="SDK"
          title="nextidp for Python"
          lead={
            <>
              The npm package for Python: FastAPI, Flask and the MCP Python SDK, with the same
              settings, routes and cookies.
            </>
          }
          contents={pythonContents}
        >
          <PythonGuide />
        </Article>
      </main>
      <SiteFooter />
    </div>
  );
}
