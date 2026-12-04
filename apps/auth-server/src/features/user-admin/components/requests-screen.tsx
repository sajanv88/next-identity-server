import { InboxIcon } from "@nuvui/icons";
import {
  Badge,
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
  NavigationMenu,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  VisuallyHidden,
} from "@nuvui/react";
import Link from "next/link";
import { redirect } from "next/navigation";
import * as v from "valibot";
import { ListPagination } from "@/shared/ui/list-pagination/list-pagination";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { PageNumberSchema } from "@/shared/validation/paging";
import { requestsHref } from "../paths";
import { RequestViewSchema } from "../schemas/requests";
import { requestsForAdmin } from "../server/pages";
import type { RequestView } from "../types";
import { RequestList, RequestListSkeleton } from "./request-list/request-list";
import "./requests-screen.scss";

type Query = string | string[] | undefined;

function RequestsHeader() {
  return (
    <PageHeader
      title="Requests"
      description="What services asked to do to people's accounts through the management API. Nothing happens until an admin approves it; a request nobody decides expires after 7 days."
    />
  );
}

function Views({ view, pendingCount }: { view: RequestView; pendingCount: number }) {
  return (
    <NavigationMenu aria-label="Requests to show">
      <NavigationMenuList>
        <NavigationMenuItem>
          <NavigationMenuLink asChild active={view === "pending"}>
            <Link href={requestsHref({ view: "pending" })}>
              Waiting{" "}
              {pendingCount > 0 ? (
                <Badge intent="primary">
                  {pendingCount}
                  <VisuallyHidden> waiting</VisuallyHidden>
                </Badge>
              ) : null}
            </Link>
          </NavigationMenuLink>
        </NavigationMenuItem>
        <NavigationMenuItem>
          <NavigationMenuLink asChild active={view === "decided"}>
            <Link href={requestsHref({ view: "decided" })}>Decided</Link>
          </NavigationMenuLink>
        </NavigationMenuItem>
      </NavigationMenuList>
    </NavigationMenu>
  );
}

/** The screen while it loads: the route's loading.tsx. */
export function RequestsScreenSkeleton() {
  return (
    <div className="requests-screen" aria-busy="true">
      <VisuallyHidden role="status">Loading the requests</VisuallyHidden>
      <RequestsHeader />
      <RequestListSkeleton rows={3} />
    </div>
  );
}

/** /admin/requests. Checks the admin session itself. The query is the URL's, as it has it. */
export async function RequestsScreen({ page, view }: { page: Query; view: Query }) {
  const query = { page: v.parse(PageNumberSchema, page), view: v.parse(RequestViewSchema, view) };
  const { requests, pendingCount, ...pages } = await requestsForAdmin(query);
  // Past the end (an old link, or the last request on the last page was decided): the last page.
  if (pages.page !== query.page) redirect(requestsHref({ ...query, page: pages.page }));
  const waiting = query.view === "pending";

  return (
    <div className="requests-screen">
      <RequestsHeader />
      <Views view={query.view} pendingCount={pendingCount} />
      {requests.length > 0 ? (
        <>
          <RequestList
            requests={requests}
            label={waiting ? "Requests waiting, oldest first" : "Decided requests, newest first"}
          />
          {pages.pageCount > 1 ? (
            <ListPagination
              {...pages}
              things="requests"
              hrefFor={(n) => requestsHref({ view: query.view, page: n })}
            />
          ) : null}
        </>
      ) : (
        <Empty>
          <EmptyMedia>
            <InboxIcon />
          </EmptyMedia>
          <EmptyTitle asChild>
            <h2>{waiting ? "Nothing is waiting" : "Nothing decided yet"}</h2>
          </EmptyTitle>
          <EmptyDescription>
            {waiting
              ? "When a service asks to sign someone out, disable or enable them, it shows up here."
              : "Requests show up here once an admin approves or denies them, or they expire."}
          </EmptyDescription>
        </Empty>
      )}
    </div>
  );
}
