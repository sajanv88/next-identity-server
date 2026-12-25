import { Alert, AlertActions, AlertDescription, AlertTitle, Button } from "@nuvui/react";
import Link from "next/link";
import { RecentActivity } from "@/features/activity-admin";
import { SECURITY_PAGES } from "@/shared/auth/account-pages";
import { REQUESTS_PATH, userPath } from "../paths";
import { pendingRequestsForUser, userProfileForAdmin } from "../server/pages";
import type { UserProfile } from "../types";
import { momentFormat } from "./user-badges";
import { UserGrants } from "./user-grants/user-grants";
import { UserBreadcrumb, UserHeader } from "./user-header/user-header";
import { UserHistoryCard } from "./user-history";
import { UserDangerZone, UserManage } from "./user-manage/user-manage";
import { UserSessions } from "./user-sessions/user-sessions";
import "./user-screen.scss";

function DisabledNotice({ user }: { user: UserProfile }) {
  if (user.status !== "disabled") return null;
  return (
    <Alert intent="danger">
      <AlertTitle>
        {user.disabledUntil
          ? `Disabled until ${momentFormat.format(new Date(user.disabledUntil))} UTC`
          : "Disabled until an admin enables it"}
      </AlertTitle>
      <AlertDescription>
        {user.disabledReason ? `Reason: ${user.disabledReason}` : "No reason was given."} They can't
        sign in, by any method, until then.
      </AlertDescription>
    </Alert>
  );
}

/** Services' requests about this account that wait for an admin. */
function PendingRequestsNotice({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <Alert intent="warning">
      <AlertTitle>
        {count === 1
          ? "A service asked to change this account"
          : `Services asked to change this account ${count} times`}
      </AlertTitle>
      <AlertDescription>
        Nothing happens until an admin approves it on the requests screen.
      </AlertDescription>
      <AlertActions>
        <Button asChild size="sm" intent="secondary">
          <Link href={REQUESTS_PATH}>Review requests</Link>
        </Button>
      </AlertActions>
    </Alert>
  );
}

function SelfNotice() {
  return (
    <Alert>
      <AlertTitle>This is your account</AlertTitle>
      <AlertDescription>
        Another admin manages it here. Your own password, two-factor and sessions are under My
        profile.
      </AlertDescription>
      <AlertActions>
        <Button asChild size="sm" intent="secondary">
          <Link href={SECURITY_PAGES.password}>Go to My profile</Link>
        </Button>
      </AlertActions>
    </Alert>
  );
}

/**
 * /admin/users/[id]. Checks the admin session itself. The header comes first; the sessions and
 * the history load on their own, each with a placeholder and its own error boundary, so a slow
 * or failing section never holds up the rest. `sessionsPage` is the sessions' page number.
 */
export async function UserScreen({ id, sessionsPage }: { id: string; sessionsPage: number }) {
  const [user, pendingRequests] = await Promise.all([
    userProfileForAdmin(id),
    pendingRequestsForUser(id),
  ]);
  const name = user.name.trim() || user.email;

  return (
    <div className="user-screen">
      <UserBreadcrumb current={name} />
      <UserHeader user={user} name={name} />
      {user.isSelf ? <SelfNotice /> : <DisabledNotice user={user} />}
      <PendingRequestsNotice count={pendingRequests} />

      <div className="user-screen__columns">
        <div className="user-screen__main">
          <UserSessions user={user} name={name} page={sessionsPage} />
          <UserGrants userId={user.id} />
          <RecentActivity of={{ userId: user.id }} returnTo={userPath(user.id)} />
          {user.isSelf ? null : (
            <>
              <UserManage user={user} name={name} />
              <UserDangerZone user={user} name={name} />
            </>
          )}
        </div>
        <UserHistoryCard userId={user.id} name={name} />
      </div>
    </div>
  );
}
