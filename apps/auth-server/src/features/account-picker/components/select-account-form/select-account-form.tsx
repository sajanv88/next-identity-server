"use client";

import { UserMinusIcon, UserPlusIcon } from "@nuvui/icons";
import {
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
  Spinner,
} from "@nuvui/react";
import type { Route } from "next";
import Form from "next/form";
import Link from "next/link";
import { useActionState } from "react";
import { useFormStatus } from "react-dom";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { LeavingFor } from "@/shared/ui/leaving-for/leaving-for";
import { UserAvatar } from "@/shared/ui/user-avatar/user-avatar";
import { removeAccountAction, selectAccountAction } from "../../actions/select-account";
import type { PickerAccount, SelectAccountState } from "../../types";
import "./select-account-form.scss";

const INITIAL: SelectAccountState = { status: "choosing", attempt: 0 };

type Words = Dictionary["selectAccount"];

function ContinueButton({ name, t }: { name: string; t: Words }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending} aria-label={format(t.continueAs, { name })}>
      {pending ? <Spinner size="sm" label={t.continuing} /> : t.continue}
    </Button>
  );
}

function RemoveButton({ name, t }: { name: string; t: Words }) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      size="sm"
      intent="ghost"
      disabled={pending}
      aria-label={format(t.removeAccount, { name })}
    >
      {pending ? <Spinner size="sm" label="" /> : <UserMinusIcon size={16} />}
    </Button>
  );
}

/**
 * Each account the browser remembers, to continue as or to sign out of this browser, then one
 * more to sign in with. Every button is a form, so it works without JavaScript.
 */
export function SelectAccountForm({
  accounts,
  oidcQuery,
  addAccountHref,
  t,
}: {
  accounts: PickerAccount[];
  oidcQuery: string;
  addAccountHref: Route;
  t: Words;
}) {
  const [state, action] = useActionState(selectAccountAction, INITIAL);
  if (state.status === "leaving") return <LeavingFor url={state.url} />;

  return (
    <div className="select-account-form">
      <ItemGroup variant="outline" aria-label={t.accounts}>
        {accounts.map((account) => {
          const name = account.name.trim() || account.email;
          return (
            <Item key={account.sessionId}>
              <ItemMedia>
                <UserAvatar user={account} size="sm" />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{name}</ItemTitle>
                <ItemDescription>{account.email}</ItemDescription>
              </ItemContent>
              <ItemActions className="select-account-form__actions">
                <Form action={action} className="select-account-form__choice">
                  <input type="hidden" name="oidcQuery" value={oidcQuery} />
                  <input type="hidden" name="sessionId" value={account.sessionId} />
                  <ContinueButton name={name} t={t} />
                </Form>
                <Form action={removeAccountAction} className="select-account-form__choice">
                  <input type="hidden" name="oidcQuery" value={oidcQuery} />
                  <input type="hidden" name="sessionId" value={account.sessionId} />
                  <RemoveButton name={name} t={t} />
                </Form>
              </ItemActions>
            </Item>
          );
        })}
      </ItemGroup>
      <Button asChild intent="secondary" size="lg" className="select-account-form__another">
        <Link href={addAccountHref}>
          <UserPlusIcon size={16} />
          {t.useAnotherAccount}
        </Link>
      </Button>
    </div>
  );
}
