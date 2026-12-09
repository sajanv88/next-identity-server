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
import { removeTrustedOriginAction } from "../../actions/origins";

/**
 * Removes an origin admins added, after asking. The dialog stays open until the server has
 * answered, and says so there if it couldn't.
 */
export function RemoveOriginButton({ id, origin }: { id: string; origin: string }) {
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState("");

  async function remove(event: MouseEvent) {
    event.preventDefault();
    setRemoving(true);
    setProblem("");
    const { ok } = await removeTrustedOriginAction(id);
    setRemoving(false);
    if (ok) {
      setOpen(false);
      toast(`${origin} is no longer trusted.`, { intent: "success" });
    } else {
      setProblem("That origin isn't in the list any more. Reload the page.");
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
        <Button intent="ghost" size="sm" aria-label={`Remove ${origin}`}>
          Remove
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogTitle>Stop trusting {origin}?</AlertDialogTitle>
        <AlertDialogDescription>
          Pages there can no longer post to sign-in with people's cookies, and sign-in, email
          confirmation and password resets won't send anyone back there. It applies on every server
          within 30 seconds.
        </AlertDialogDescription>
        {problem ? (
          <p role="alert" className="origins-table__problem">
            {problem}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={removing}>Keep it</AlertDialogCancel>
          <AlertDialogAction intent="danger" disabled={removing} onClick={remove}>
            {removing ? "Removing…" : "Remove origin"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
