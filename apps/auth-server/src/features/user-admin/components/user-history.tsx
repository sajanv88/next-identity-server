import { ClockIcon } from "@nuvui/icons";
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
  Timeline,
  TimelineContent,
  TimelineDescription,
  TimelineItem,
  TimelineMarker,
  TimelineTime,
  TimelineTitle,
} from "@nuvui/react";
import type { AdminActionKind } from "@repo/db";
import { Suspense } from "react";
import { SectionBoundary } from "@/shared/ui/section-boundary/section-boundary";
import { titleOf } from "../history-words";
import { userHistoryForAdmin } from "../server/pages";
import type { HistoryEntry } from "../types";
import { momentFormat } from "./user-badges";
import { HistorySkeleton } from "./user-skeletons/user-skeletons";

const INTENT: Partial<Record<AdminActionKind, "danger" | "success" | "warning">> = {
  "user.disable": "danger",
  "user.delete": "danger",
  "user.enable": "success",
  "user.two_factor.reset": "warning",
  "user.grant_remove": "warning",
};

/** What admins did to this account, newest first. */
function UserHistory({ entries, name }: { entries: HistoryEntry[]; name: string }) {
  return (
    <Timeline aria-label={`What admins did to ${name}'s account`}>
      {entries.map((entry) => (
        <TimelineItem key={entry.id}>
          <TimelineMarker intent={INTENT[entry.action] ?? "neutral"} />
          <TimelineContent>
            <TimelineTitle>{titleOf(entry)}</TimelineTitle>
            <TimelineDescription>By {entry.by}</TimelineDescription>
            <TimelineTime dateTime={entry.at}>
              {momentFormat.format(new Date(entry.at))} UTC
            </TimelineTime>
          </TimelineContent>
        </TimelineItem>
      ))}
    </Timeline>
  );
}

/** The timeline, which waits for the database: the card around it doesn't. */
async function HistoryEntries({ userId, name }: { userId: string; name: string }) {
  const entries = await userHistoryForAdmin(userId);
  if (entries.length === 0) {
    return (
      <Empty>
        <EmptyMedia>
          <ClockIcon />
        </EmptyMedia>
        <EmptyTitle asChild>
          <h3>Nothing yet</h3>
        </EmptyTitle>
        <EmptyDescription>No admin has changed this account.</EmptyDescription>
      </Empty>
    );
  }
  return <UserHistory entries={entries} name={name} />;
}

/** What admins did to the account, and who: "who disabled this?" months later. */
export function UserHistoryCard({ userId, name }: { userId: string; name: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>History</h2>
        </CardTitle>
        <CardDescription>What admins changed, newest first.</CardDescription>
      </CardHeader>
      <CardContent>
        <SectionBoundary what="the history">
          <Suspense fallback={<HistorySkeleton />}>
            <HistoryEntries userId={userId} name={name} />
          </Suspense>
        </SectionBoundary>
      </CardContent>
    </Card>
  );
}
