"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  toast,
} from "@nuvui/react";
import { type MouseEvent, useState } from "react";
import { revokeRegistrationTokenAction } from "../../actions/registration-tokens";

/**
 * Revokes a token after asking: whoever holds it can't register another client. The dialog
 * stays open until the server has answered, and says so there if it couldn't.
 */
export function RevokeTokenButton({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [problem, setProblem] = useState("");

  async function revoke(event: MouseEvent) {
    event.preventDefault();
    setRevoking(true);
    setProblem("");
    const { ok } = await revokeRegistrationTokenAction(id);
    setRevoking(false);
    if (ok) {
      setOpen(false);
      toast(`${name} is revoked.`, { intent: "success" });
    } else {
      setProblem("That token no longer exists. Reload the page.");
    }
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
        <Button intent="ghost" size="sm" aria-label={`Revoke ${name}`}>
          Revoke
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogTitle>Revoke {name}?</AlertDialogTitle>
        <AlertDialogDescription>
          No client can register with it any more. The clients it registered stay; disable them in
          the list above if they should go too.
        </AlertDialogDescription>
        {problem ? (
          <p role="alert" className="registration-tokens__problem">
            {problem}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={revoking}>Keep it</AlertDialogCancel>
          <AlertDialogAction intent="danger" disabled={revoking} onClick={revoke}>
            {revoking ? "Revoking…" : "Revoke token"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
