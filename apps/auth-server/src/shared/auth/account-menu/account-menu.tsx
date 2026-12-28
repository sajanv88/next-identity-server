"use client";

import { UserPlusIcon } from "@nuvui/icons";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@nuvui/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTransition } from "react";
import { format } from "@/shared/i18n/format";
import { UserAvatar } from "@/shared/ui/user-avatar/user-avatar";
import { ADD_ACCOUNT, authPageHref } from "../auth-pages";
import { switchAccountAction } from "../switch-account-action";
import "./account-menu.scss";

type Person = { name: string; email: string; image: string | null };

export type AccountMenuLabels = {
  accounts: string;
  signedInAs: string;
  switchTo: string;
  addAccount: string;
};

/**
 * The top bar's accounts (ACCOUNT_PICKER): who's signed in, the browser's other accounts to
 * switch to, and one more to add. Switching needs JavaScript, as the menu does.
 */
export function AccountMenu({
  current,
  others,
  labels,
}: {
  current: Person;
  others: (Person & { sessionId: string })[];
  labels: AccountMenuLabels;
}) {
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const addHref = authPageHref(
    "login",
    new URLSearchParams([[...ADD_ACCOUNT], ["returnTo", pathname]]),
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button intent="ghost" size="sm" aria-label={labels.accounts} disabled={pending}>
          <UserAvatar user={current} size="sm" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>{format(labels.signedInAs, { email: current.email })}</DropdownMenuLabel>
        {others.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>{labels.switchTo}</DropdownMenuLabel>
              {others.map((account) => (
                <DropdownMenuItem
                  key={account.sessionId}
                  className="account-menu__account"
                  textValue={account.name || account.email}
                  onSelect={() =>
                    startTransition(() => switchAccountAction(account.sessionId, pathname))
                  }
                >
                  <UserAvatar user={account} size="sm" />
                  <span className="account-menu__person">
                    <span>{account.name.trim() || account.email}</span>
                    <span className="account-menu__email">{account.email}</span>
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href={addHref}>
            <UserPlusIcon size={16} />
            {labels.addAccount}
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
