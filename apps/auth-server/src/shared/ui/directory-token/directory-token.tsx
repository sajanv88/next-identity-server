"use client";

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
  AlertTitle,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Spinner,
  toast,
} from "@nuvui/react";
import { type MouseEvent, useState } from "react";
import { CopyableValue } from "@/shared/ui/copyable-value/copyable-value";
import { keepDialogOpen } from "@/shared/ui/keep-dialog-open";
import "./directory-token.scss";

/** What making a token answers: the token this once, or why not. */
export type MadeDirectoryToken =
  | { ok: true; token: string; expiresAt: string }
  | { ok: false; problem: string };

const until = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "long",
  timeZone: "UTC",
});

/**
 * Makes the organization's directory sync token and shows it once, with the base URL to paste
 * beside it. With `replacing`, the token in force stops working when the new one is made.
 */
export function MakeDirectoryToken({
  make,
  url,
  organizationName,
  replacing,
  size = "md",
}: {
  make: () => Promise<MadeDirectoryToken>;
  url: string;
  organizationName: string;
  replacing: boolean;
  size?: "sm" | "md";
}) {
  const [made, setMade] = useState<{ token: string; expiresAt: string }>();
  const [making, setMaking] = useState(false);
  const [problem, setProblem] = useState("");

  async function makeIt() {
    setMaking(true);
    setProblem("");
    try {
      const result = await make();
      if (result.ok) setMade(result);
      else setProblem(result.problem);
    } catch {
      setProblem("The token couldn't be made. Check your connection and try again.");
    } finally {
      setMaking(false);
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) return;
        setMade(undefined);
        setProblem("");
      }}
    >
      <DialogTrigger asChild>
        <Button intent={replacing ? "secondary" : "primary"} size={size}>
          {replacing ? "New token" : "Make a token"}
        </Button>
      </DialogTrigger>
      <DialogContent onInteractOutside={keepDialogOpen}>
        {made ? (
          <>
            <DialogHeader>
              <DialogTitle>{organizationName}'s directory sync token</DialogTitle>
              <DialogDescription>
                Paste both into the identity provider's provisioning settings. The token works until{" "}
                {until.format(new Date(made.expiresAt))}.
              </DialogDescription>
            </DialogHeader>
            <DialogBody className="directory-token__made">
              <CopyableValue label="the SCIM base URL" value={url} />
              <CopyableValue label="the directory sync token" value={made.token} />
              <Alert intent="warning">
                <AlertTitle>Copy the token now</AlertTitle>
                <AlertDescription>
                  Only its digest is stored, so it can't be shown again. If it's lost, make a new
                  one.
                </AlertDescription>
              </Alert>
            </DialogBody>
            <DialogFooter>
              <DialogClose asChild>
                <Button>Done</Button>
              </DialogClose>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {replacing ? "Make a new token?" : `Make ${organizationName}'s token?`}
              </DialogTitle>
              <DialogDescription>
                {replacing
                  ? "The token in force stops working at once. Paste the new one into the identity provider straight away, or provisioning stops until you do."
                  : "The identity provider uses it to create, update and turn off the accounts at the organization's proven domains. It works for a year."}
              </DialogDescription>
            </DialogHeader>
            {problem ? (
              <DialogBody>
                <Alert intent="danger">
                  <AlertDescription>{problem}</AlertDescription>
                </Alert>
              </DialogBody>
            ) : null}
            <DialogFooter>
              <DialogClose asChild>
                <Button intent="secondary" disabled={making}>
                  Cancel
                </Button>
              </DialogClose>
              <Button onClick={makeIt} disabled={making}>
                {making ? (
                  <>
                    <Spinner size="sm" label="" />
                    Making…
                  </>
                ) : replacing ? (
                  "Make a new token"
                ) : (
                  "Make the token"
                )}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Stops the organization's directory sync token, after asking. */
export function RevokeDirectoryToken({
  revoke,
  organizationName,
  size = "md",
}: {
  revoke: () => Promise<{ ok: boolean }>;
  organizationName: string;
  size?: "sm" | "md";
}) {
  const [open, setOpen] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [problem, setProblem] = useState("");

  async function revokeIt(event: MouseEvent) {
    event.preventDefault();
    setRevoking(true);
    setProblem("");
    let ok = false;
    try {
      ({ ok } = await revoke());
    } catch {
      // Answered below like a refusal.
    } finally {
      setRevoking(false);
    }
    if (ok) {
      setOpen(false);
      toast(`${organizationName}'s directory sync token is revoked.`, { intent: "success" });
    } else {
      setProblem("It couldn't be revoked. Reload the page and try again.");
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
        <Button intent="ghost" size={size}>
          Revoke token
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogTitle>Revoke {organizationName}'s directory sync token?</AlertDialogTitle>
        <AlertDialogDescription>
          The identity provider can't create, change or turn off anyone here until it's given a new
          token. The accounts it made stay as they are. This is recorded.
        </AlertDialogDescription>
        {problem ? (
          <p role="alert" className="directory-token__problem">
            {problem}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={revoking}>Keep it</AlertDialogCancel>
          <AlertDialogAction intent="danger" disabled={revoking} onClick={revokeIt}>
            {revoking ? "Revoking…" : "Revoke token"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
