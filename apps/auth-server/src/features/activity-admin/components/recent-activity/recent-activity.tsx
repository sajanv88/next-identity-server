import { ActivityIcon } from "@nuvui/icons";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@nuvui/react";
import type { Route } from "next";
import { Suspense } from "react";
import { SectionBoundary } from "@/shared/ui/section-boundary/section-boundary";
import { TextLink } from "@/shared/ui/text-link/text-link";
import { activityHref } from "../../paths";
import { RECENT_ACTIVITY } from "../../schemas/activity";
import { recentActivityForAdmin } from "../../server/activity";
import { ActivityTable, ActivityTableSkeleton } from "../activity-table/activity-table";
import "./recent-activity.scss";

type Of = { userId: string } | { clientId: string };

async function RecentRows({ of, returnTo }: { of: Of; returnTo: Route }) {
  const items = await recentActivityForAdmin(of, returnTo);
  if (items.length === 0) {
    return (
      <Empty>
        <EmptyMedia>
          <ActivityIcon />
        </EmptyMedia>
        <EmptyTitle asChild>
          <h3>No activity yet</h3>
        </EmptyTitle>
        <EmptyDescription>Sign-ins and tokens show up here as they happen.</EmptyDescription>
      </Empty>
    );
  }
  const all = activityHref("userId" in of ? { user: of.userId } : { app: of.clientId });
  return (
    <div className="recent-activity">
      <ActivityTable
        items={items}
        label="Recent activity"
        hide={"userId" in of ? "person" : "app"}
      />
      {items.length === RECENT_ACTIVITY ? (
        <p className="recent-activity__more">
          <TextLink href={all}>
            {"userId" in of ? "See all their activity" : "See all its activity"}
          </TextLink>
        </p>
      ) : null}
    </div>
  );
}

/** The latest events about a person or an app, streamed in, on its admin page at `returnTo`. */
export function RecentActivity({ of, returnTo }: { of: Of; returnTo: Route }) {
  const person = "userId" in of;
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>Recent activity</h2>
        </CardTitle>
        <CardDescription>
          {person
            ? "Their latest sign-ins, and the tokens apps got for them."
            : "The latest sign-ins through this app, and the tokens it got or was refused."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SectionBoundary what="the activity">
          <Suspense fallback={<ActivityTableSkeleton rows={3} hide={person ? "person" : "app"} />}>
            <RecentRows of={of} returnTo={returnTo} />
          </Suspense>
        </SectionBoundary>
      </CardContent>
    </Card>
  );
}
