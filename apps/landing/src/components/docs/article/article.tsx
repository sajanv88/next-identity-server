import { ChevronDownIcon } from "@nuvui/icons";
import {
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  TableOfContents,
  type TableOfContentsItem,
} from "@nuvui/react";
import type { ReactNode } from "react";
import "./article.scss";

// From nuvui's "Page with its contents" block: the text, and a list of its headings that marks
// the one being read, beside the text on a wide screen and behind a button on a narrow one.
// Both lists get the same items, so they mark the same heading. The offset is the sticky bar.
const OFFSET = 96;

type ArticleProps = {
  kicker: string;
  title: string;
  lead: ReactNode;
  /** The page's headings, in order. Each `id` is a heading's id in `children`. */
  contents: TableOfContentsItem[];
  /** Above the kicker: a breadcrumb. */
  crumbs?: ReactNode;
  /** Under the lead: who wrote it and when. */
  meta?: ReactNode;
  children: ReactNode;
};

export function Article({ kicker, title, lead, contents, crumbs, meta, children }: ArticleProps) {
  const listed = contents.length > 0;
  return (
    <div className="article">
      <article className="article__main">
        <header className="article__head">
          {crumbs}
          <p className="article__kicker">{kicker}</p>
          <h1 className="article__title">{title}</h1>
          <p className="article__lead">{lead}</p>
          {meta}
        </header>

        {listed ? (
          <Collapsible className="article__drawer">
            <CollapsibleTrigger asChild>
              <Button intent="secondary" className="article__toggle">
                On this page
                <ChevronDownIcon size={16} />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <TableOfContents
                aria-label="On this page"
                items={contents}
                offset={OFFSET}
                className="article__contents"
              />
            </CollapsibleContent>
          </Collapsible>
        ) : null}

        {children}
      </article>

      {listed ? (
        <aside className="article__side">
          <p className="article__label" id="article-contents">
            On this page
          </p>
          <TableOfContents aria-labelledby="article-contents" items={contents} offset={OFFSET} />
        </aside>
      ) : null}
    </div>
  );
}

/** A part of the guide: an h2 with its id, for the contents list. */
export function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="article__section" aria-labelledby={id}>
      <h2 id={id} className="article__heading">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** A heading inside a part. */
export function Subheading({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h3 id={id} className="article__subheading">
      {children}
    </h3>
  );
}
