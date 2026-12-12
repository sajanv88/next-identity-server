"use client";

import { LogOutIcon } from "@nuvui/icons";
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Spinner,
  toast,
} from "@nuvui/react";
import { type MouseEvent, useState, useTransition } from "react";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { revokeSessionAction, signOutEverywhereAction } from "../../actions/sessions";

type ProfileStrings = Dictionary["profile"];

/**
 * Signs one other session out. No confirmation: it costs that device a sign-in, nothing more.
 * The row goes with the refresh the action asks for.
 */
export function RevokeSessionButton({
  sessionId,
  label,
  labelledBy,
  t,
}: {
  sessionId: string;
  label: string;
  labelledBy: string;
  t: ProfileStrings;
}) {
  const [pending, startTransition] = useTransition();

  function revoke() {
    startTransition(async () => {
      const result = await revokeSessionAction(sessionId);
      if (result.ok || result.problem === "not-found") {
        toast(format(t.signedOutOf, { device: label }));
        return;
      }
      toast(t.revokeFailed, { intent: "danger", description: t.tryAgainLater });
    });
  }

  return (
    <Button
      type="button"
      intent="secondary"
      size="sm"
      disabled={pending}
      onClick={revoke}
      aria-describedby={labelledBy}
    >
      {pending ? <Spinner size="sm" label="" /> : <LogOutIcon size={16} />}
      {pending ? t.signingOut : t.signOut}
    </Button>
  );
}

export function SignOutEverywhereButton({ t }: { t: ProfileStrings }) {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");

  async function signOut(event: MouseEvent) {
    // Keeps the dialog open; on success the action redirects to the login page.
    event.preventDefault();
    setWorking(true);
    setProblem("");
    const result = await signOutEverywhereAction();
    setWorking(false);
    if (!result.ok) setProblem(t.tryAgainLater);
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setProblem("");
      }}
    >
      <AlertDialogTrigger asChild>
        <Button intent="danger" size="sm">
          {t.signOutEverywhere}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogTitle>{t.everywhereTitle}</AlertDialogTitle>
        <AlertDialogDescription>{t.everywhereBody}</AlertDialogDescription>
        {problem ? (
          <Alert intent="danger">
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={working}>{t.staySignedIn}</AlertDialogCancel>
          <AlertDialogAction intent="danger" disabled={working} onClick={signOut}>
            {working ? t.signingOut : t.signOutEverywhere}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
