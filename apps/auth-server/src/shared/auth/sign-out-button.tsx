"use client";

import { LogOutIcon } from "@nuvui/icons";
import { Button, Spinner } from "@nuvui/react";
import Form from "next/form";
import { useFormStatus } from "react-dom";
import { signOutAction } from "./sign-out-action";

type SignOutLabels = { signOut: string; signingOut: string };

function SignOutSubmit({ labels }: { labels: SignOutLabels }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" intent="ghost" size="sm" disabled={pending}>
      {pending ? <Spinner size="sm" label="" /> : <LogOutIcon size={16} />}
      {pending ? labels.signingOut : labels.signOut}
    </Button>
  );
}

/** A form, so it works before JavaScript loads. */
export function SignOutButton({ labels }: { labels: SignOutLabels }) {
  return (
    <Form action={signOutAction}>
      <SignOutSubmit labels={labels} />
    </Form>
  );
}
