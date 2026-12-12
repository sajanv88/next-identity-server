import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@nuvui/react";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import * as v from "valibot";
import { SECURITY_PAGES } from "@/shared/auth/account-pages";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { getI18n } from "@/shared/i18n/server";
import { ListPagination } from "@/shared/ui/list-pagination/list-pagination";
import { RowsSkeleton } from "@/shared/ui/list-skeleton/list-skeleton";
import { SectionBoundary } from "@/shared/ui/section-boundary/section-boundary";
import { SessionList } from "@/shared/ui/session-list/session-list";
import { PageNumberSchema } from "@/shared/validation/paging";
import { listSessionsForAccount } from "../server/sessions";
import type { AccountUser } from "../types";
import { SecurityLayout } from "./security-layout/security-layout";
import { RevokeSessionButton, SignOutEverywhereButton } from "./session-list/session-actions";

const HEADING_ID = "sessions-heading";

/** The address of a page of the session list; page 1 is the list's own. */
function sessionsPageHref(page: number) {
  return page > 1 ? (`${SECURITY_PAGES.sessions}?page=${page}` as const) : SECURITY_PAGES.sessions;
}

function paginationWords(t: Dictionary) {
  return {
    summary: t.profile.sessionsSummary,
    pages: t.profile.sessionsPages,
    page: t.pagination.page,
    previous: t.common.previous,
    next: t.common.next,
    morePages: t.common.morePages,
  };
}

/** The list itself, which waits for the database: the page around it doesn't. */
async function Sessions({ page }: { page: number }) {
  const [{ sessions, ...pages }, { locale, t }] = await Promise.all([
    listSessionsForAccount(page),
    getI18n(),
  ]);
  // Past the end (the last session on the last page was signed out, or an old link).
  if (pages.page !== page) redirect(sessionsPageHref(pages.page));
  return (
    <>
      <SessionList
        sessions={sessions}
        labelledBy={HEADING_ID}
        words={t.sessionList}
        locale={locale}
        actionFor={(session, titleId) =>
          session.current ? null : (
            <RevokeSessionButton
              sessionId={session.id}
              label={session.device.label}
              labelledBy={titleId}
              t={t.profile}
            />
          )
        }
      />
      {pages.pageCount > 1 ? (
        <ListPagination
          {...pages}
          things="sessions"
          hrefFor={sessionsPageHref}
          words={paginationWords(t)}
        />
      ) : null}
    </>
  );
}

/**
 * /account/security/sessions: where the account is signed in, ten to a page, this device
 * first. Checks the session itself. `page` is the list's `?page=`, as the URL has it. The
 * profile and the tabs show at once; the list streams in behind a skeleton, with its own error
 * boundary.
 */
export async function SecuritySessionsScreen({
  user,
  page,
}: {
  user: AccountUser;
  page: string | string[] | undefined;
}) {
  const requested = v.parse(PageNumberSchema, page);
  const { t } = await getI18n();
  const text = t.profile;
  return (
    <SecurityLayout user={user} active="sessions">
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2 id={HEADING_ID}>{text.sessionsTitle}</h2>
          </CardTitle>
          <CardDescription>{text.sessionsDescription}</CardDescription>
          <CardAction>
            <SignOutEverywhereButton t={text} />
          </CardAction>
        </CardHeader>
        <CardContent>
          <SectionBoundary
            what="your sessions"
            words={{ title: text.sessionsFailed, ...t.sectionError }}
          >
            {/* Keyed by page, so moving between pages shows the placeholder again. */}
            <Suspense
              key={requested}
              fallback={<RowsSkeleton count={3} label={text.loadingSessions} />}
            >
              <Sessions page={requested} />
            </Suspense>
          </SectionBoundary>
        </CardContent>
      </Card>
    </SecurityLayout>
  );
}
