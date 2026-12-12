import {
  Pagination,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationList,
  PaginationNext,
  PaginationPrevious,
  paginationRange,
} from "@nuvui/react";
import type { Route } from "next";
import Link from "next/link";
import { format } from "@/shared/i18n/format";
import type { PageWindow } from "@/shared/validation/paging";
import "./list-pagination.scss";

type ListPaginationProps = PageWindow & {
  /** What the list holds, in the plural: "clients", "sessions". */
  things: string;
  /** The address of a page of the list. */
  hrefFor: (page: number) => Route;
  /**
   * Its words in the page's language, with {first}, {last}, {total} and {page}: without them,
   * English built from `things` (the admin screens').
   */
  words?: PaginationWords | undefined;
};

export type PaginationWords = {
  summary: string;
  pages: string;
  page: string;
  previous: string;
  next: string;
  morePages: string;
};

function englishWords(things: string): PaginationWords {
  return {
    summary: `{first}–{last} of {total} ${things}`,
    pages: `Pages of ${things}`,
    page: "Page {page}",
    previous: "Previous",
    next: "Next",
    morePages: "More pages",
  };
}

/** Links to the other pages of a list, as links, and which things this page shows. */
export function ListPagination({
  page,
  pageCount,
  total,
  perPage,
  things,
  hrefFor,
  words = englishWords(things),
}: ListPaginationProps) {
  const first = (page - 1) * perPage + 1;
  const last = Math.min(page * perPage, total);
  return (
    <div className="list-pagination">
      <p className="list-pagination__summary">{format(words.summary, { first, last, total })}</p>
      <Pagination aria-label={words.pages}>
        <PaginationList>
          <PaginationItem>
            {page > 1 ? (
              <PaginationPrevious asChild>
                <Link href={hrefFor(page - 1)}>{words.previous}</Link>
              </PaginationPrevious>
            ) : (
              <PaginationPrevious disabled>{words.previous}</PaginationPrevious>
            )}
          </PaginationItem>
          {paginationRange({ page, count: pageCount }).map((entry) => (
            <PaginationItem key={entry}>
              {typeof entry === "number" ? (
                <PaginationLink asChild active={entry === page}>
                  <Link href={hrefFor(entry)} aria-label={format(words.page, { page: entry })}>
                    {entry}
                  </Link>
                </PaginationLink>
              ) : (
                <PaginationEllipsis label={words.morePages} />
              )}
            </PaginationItem>
          ))}
          <PaginationItem>
            {page < pageCount ? (
              <PaginationNext asChild>
                <Link href={hrefFor(page + 1)}>{words.next}</Link>
              </PaginationNext>
            ) : (
              <PaginationNext disabled>{words.next}</PaginationNext>
            )}
          </PaginationItem>
        </PaginationList>
      </Pagination>
    </div>
  );
}
