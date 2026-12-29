import { SendIcon } from "@nuvui/icons";
import {
  Button,
  Empty,
  EmptyActions,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@nuvui/react";
import Link from "next/link";
import { WEBHOOKS_PATH } from "@/features/webhooks";

// An id that isn't a webhook's: an old link, or one that was deleted.
export default function WebhookNotFound() {
  return (
    <Empty>
      <EmptyMedia>
        <SendIcon />
      </EmptyMedia>
      <EmptyTitle asChild>
        <h1>No such webhook</h1>
      </EmptyTitle>
      <EmptyDescription>
        The webhook may have been deleted, or the link is out of date.
      </EmptyDescription>
      <EmptyActions>
        <Button asChild intent="secondary">
          <Link href={WEBHOOKS_PATH}>Back to webhooks</Link>
        </Button>
      </EmptyActions>
    </Empty>
  );
}
