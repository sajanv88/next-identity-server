"use client";

import { AlertTriangleIcon } from "@nuvui/icons";
import {
  Button,
  Empty,
  EmptyActions,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@nuvui/react";
import { useI18n } from "@/shared/i18n/client";
import { format } from "@/shared/i18n/format";

// The error itself is logged on the server by onRequestError in instrumentation.ts. The user
// sees the digest, which support can match to that log line, and never the message.
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { common } = useI18n();
  return (
    <main className="page page--centered" id="content">
      <Empty>
        <EmptyMedia>
          <AlertTriangleIcon />
        </EmptyMedia>
        <EmptyTitle asChild>
          <h1>{common.errorTitle}</h1>
        </EmptyTitle>
        <EmptyDescription>
          {common.errorBody}
          {error.digest ? ` ${format(common.errorReference, { digest: error.digest })}` : null}
        </EmptyDescription>
        <EmptyActions>
          <Button type="button" onClick={reset}>
            {common.tryAgain}
          </Button>
        </EmptyActions>
      </Empty>
    </main>
  );
}
