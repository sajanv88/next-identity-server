import { CompassIcon } from "@nuvui/icons";
import {
  Button,
  Empty,
  EmptyActions,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@nuvui/react";
import Link from "next/link";
import { getI18n } from "@/shared/i18n/server";

export default async function NotFound() {
  const { t } = await getI18n();
  return (
    <main className="page page--centered" id="content">
      <Empty>
        <EmptyMedia>
          <CompassIcon />
        </EmptyMedia>
        <EmptyTitle asChild>
          <h1>{t.common.notFoundTitle}</h1>
        </EmptyTitle>
        <EmptyDescription>{t.common.notFoundBody}</EmptyDescription>
        <EmptyActions>
          <Button asChild intent="secondary">
            <Link href="/">{t.common.backToStart}</Link>
          </Button>
        </EmptyActions>
      </Empty>
    </main>
  );
}
