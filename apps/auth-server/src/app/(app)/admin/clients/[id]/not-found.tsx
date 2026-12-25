import { GridIcon } from "@nuvui/icons";
import {
  Button,
  Empty,
  EmptyActions,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@nuvui/react";
import Link from "next/link";
import { CLIENTS_LIST_PATH } from "@/features/oidc-clients";

// An id that isn't a client's: an old link, or a client that was deleted.
export default function ClientNotFound() {
  return (
    <Empty>
      <EmptyMedia>
        <GridIcon />
      </EmptyMedia>
      <EmptyTitle asChild>
        <h1>No such client</h1>
      </EmptyTitle>
      <EmptyDescription>
        The client may have been deleted, or the link is out of date.
      </EmptyDescription>
      <EmptyActions>
        <Button asChild intent="secondary">
          <Link href={CLIENTS_LIST_PATH}>Back to OIDC clients</Link>
        </Button>
      </EmptyActions>
    </Empty>
  );
}
