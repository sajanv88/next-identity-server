import { ActivityIcon } from "@nuvui/icons";
import {
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
  VisuallyHidden,
} from "@nuvui/react";
import { redirect } from "next/navigation";
import * as v from "valibot";
import { ListPagination } from "@/shared/ui/list-pagination/list-pagination";
import { PageHeader } from "@/shared/ui/page-header/page-header";
import { PageNumberSchema } from "@/shared/validation/paging";
import { activityHref } from "../../paths";
import { ActivityQuerySchema } from "../../schemas/activity";
import { activityForAdmin } from "../../server/activity";
import { ActivityFilter } from "../activity-filter/activity-filter";
import { ActivityTable, ActivityTableSkeleton } from "../activity-table/activity-table";
import "./activity-screen.scss";

type Query = string | string[] | undefined;

function ActivityHeader() {
  return (
    <PageHeader
      title="Activity"
      description="Sign-ins, consent, and the tokens apps were given or refused, kept for a set number of days. No passwords, codes or tokens are kept, and no email addresses typed at sign-in."
    />
  );
}

/** The screen while it loads: the route's loading.tsx. */
export function ActivityScreenSkeleton() {
  return (
    <div className="activity-screen" aria-busy="true">
      <VisuallyHidden role="status">Loading the activity</VisuallyHidden>
      <ActivityHeader />
      <Skeleton className="activity-screen__filter-skeleton" aria-hidden="true" />
      <ActivityTableSkeleton rows={8} />
    </div>
  );
}

const one = (value: Query) => (Array.isArray(value) ? value[0] : value);

/** /admin/activity. Checks the admin session itself. The query is the URL's, as it has it. */
export async function ActivityScreen({ searchParams }: { searchParams: Record<string, Query> }) {
  const query = v.parse(ActivityQuerySchema, {
    type: one(searchParams.type) || undefined,
    user: one(searchParams.user) || undefined,
    email: one(searchParams.email) || undefined,
    app: one(searchParams.app) || undefined,
    outcome: one(searchParams.outcome) || undefined,
    from: one(searchParams.from) || undefined,
    to: one(searchParams.to) || undefined,
  });
  const requested = v.parse(PageNumberSchema, one(searchParams.page));
  const { items, shown, filtered, ...pages } = await activityForAdmin(query, requested);
  // Links keep the person by id when that's how they came.
  const link = { ...shown, user: query.user, email: query.user ? undefined : shown.email };
  // Past the end (an old link, or events that aged out): the last page.
  if (pages.page !== requested) redirect(activityHref({ ...link, page: pages.page }));

  return (
    <div className="activity-screen">
      <ActivityHeader />
      <ActivityFilter shown={shown} filtered={filtered} />
      {items.length > 0 ? (
        <>
          <ActivityTable items={items} label="Activity" />
          {pages.pageCount > 1 ? (
            <ListPagination
              {...pages}
              things="events"
              hrefFor={(n) => activityHref({ ...link, page: n })}
            />
          ) : null}
        </>
      ) : (
        <Empty>
          <EmptyMedia>
            <ActivityIcon />
          </EmptyMedia>
          <EmptyTitle asChild>
            <h2>{filtered ? "Nothing matches" : "No activity yet"}</h2>
          </EmptyTitle>
          <EmptyDescription>
            {filtered
              ? "Try another person, app or outcome, or a wider range of days."
              : "Sign-ins and tokens appear here as they happen."}
          </EmptyDescription>
        </Empty>
      )}
    </div>
  );
}
