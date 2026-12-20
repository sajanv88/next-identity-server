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
import { removeDomainClaimAction } from "../actions/organizations";

/**
 * A deployment admin's emergency brake on one domain claim, after asking. The dialog stays open
 * until the server has answered, and says so there if it couldn't.
 */
export function RemoveDomainButton({
  organizationId,
  organizationName,
  domain,
}: {
  organizationId: string;
  organizationName: string;
  domain: string;
}) {
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState("");

  async function remove(event: MouseEvent) {
    event.preventDefault();
    setRemoving(true);
    setProblem("");
    const { ok } = await removeDomainClaimAction({ organizationId, domain });
    setRemoving(false);
    if (ok) {
      setOpen(false);
      toast(`${organizationName} no longer claims ${domain}.`, { intent: "success" });
    } else {
      setProblem("That domain isn't claimed any more. Reload the page.");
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
        <Button intent="ghost" size="sm" aria-label={`Remove ${domain} from ${organizationName}`}>
          Remove
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogTitle>
          Take {domain} away from {organizationName}?
        </AlertDialogTitle>
        <AlertDialogDescription>
          For a wrong or disputed claim. Accounts at {domain} stop being managed by this
          organization at once, and its single sign-on stops signing people in there. To claim it
          again, the organization has to prove it with its DNS record again. This is recorded.
        </AlertDialogDescription>
        {problem ? (
          <p role="alert" className="organizations-screen__problem">
            {problem}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removing}>Keep it</AlertDialogCancel>
          <AlertDialogAction intent="danger" disabled={removing} onClick={remove}>
            {removing ? "Removing…" : "Remove domain claim"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
