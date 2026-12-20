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
import { endSetupLinksAction } from "../actions/organizations";

/**
 * Stops an organization's setup, after asking: every setup link the platform gave it, used or
 * not, and the setup sessions they started. What was set up stays.
 */
export function EndSetupLinksButton({
  organizationId,
  organizationName,
}: {
  organizationId: string;
  organizationName: string;
}) {
  const [open, setOpen] = useState(false);
  const [ending, setEnding] = useState(false);
  const [problem, setProblem] = useState("");

  async function end(event: MouseEvent) {
    event.preventDefault();
    setEnding(true);
    setProblem("");
    const { ok, ended } = await endSetupLinksAction({ organizationId });
    setEnding(false);
    if (ok) {
      setOpen(false);
      toast(
        ended === 0
          ? `${organizationName} had no setup links in use.`
          : `${organizationName}'s setup links are ended.`,
        { intent: "success" },
      );
    } else {
      setProblem("That organization is gone. Reload the page.");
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
        <Button intent="ghost" size="sm" aria-label={`End ${organizationName}'s setup links`}>
          End setup links
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogTitle>End {organizationName}'s setup links?</AlertDialogTitle>
        <AlertDialogDescription>
          Every setup link the platform gave this organization stops working, and anyone on its
          setup page is sent away. Its identity provider and domains stay as they are. The platform
          can ask for a new link. This is recorded.
        </AlertDialogDescription>
        {problem ? (
          <p role="alert" className="organizations-screen__problem">
            {problem}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={ending}>Keep them</AlertDialogCancel>
          <AlertDialogAction intent="danger" disabled={ending} onClick={end}>
            {ending ? "Ending…" : "End setup links"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
