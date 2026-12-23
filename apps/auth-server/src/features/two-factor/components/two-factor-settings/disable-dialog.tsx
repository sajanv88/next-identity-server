"use client";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  toast,
} from "@nuvui/react";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { useI18n } from "@/shared/i18n/client";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { keepDialogOpen } from "@/shared/ui/keep-dialog-open";
import { disableAction } from "../../actions/settings";
import type { DisableState } from "../../types";
import { PasswordForm } from "./password-form";

const INITIAL: DisableState = { status: "password", attempt: 0 };

type SettingsStrings = Dictionary["twoFactorSettings"];

function DisablePanel({ onDone, t }: { onDone: () => void; t: SettingsStrings }) {
  const [state, action, pending] = useActionState(disableAction, INITIAL);
  const reported = useRef(false);
  useEffect(() => {
    if (state.status !== "done" || reported.current) return;
    reported.current = true;
    onDone();
  }, [state.status, onDone]);
  if (state.status === "done") return null;
  return (
    <PasswordForm
      key={state.attempt}
      action={action}
      pending={pending}
      attempt={state}
      submitLabel={t.disableSubmit}
      pendingLabel={t.disabling}
      intent="danger"
      t={t}
    />
  );
}

/**
 * Turning two-factor off, after the password. A Dialog, not an AlertDialog: it holds a form
 * (nuvui's guidance). Its content unmounts when closed, so each opening starts afresh.
 *
 * `available`: two-factor is on, so the button shows. Once it's off, the dialog stays until
 * it has closed itself and said so.
 */
export function DisableDialog({ available, t }: { available: boolean; t: SettingsStrings }) {
  const router = useRouter();
  const { common } = useI18n();
  const [open, setOpen] = useState(false);

  if (!available && !open) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {available ? (
        <DialogTrigger asChild>
          <Button intent="danger">{t.turnOff}</Button>
        </DialogTrigger>
      ) : null}
      <DialogContent onInteractOutside={keepDialogOpen} size="sm" closeLabel={common.close}>
        <DialogTitle>{t.disableTitle}</DialogTitle>
        <DialogDescription>{t.disableDescription}</DialogDescription>
        <DisablePanel
          onDone={() => {
            setOpen(false);
            toast(t.turnedOff);
            router.refresh();
          }}
          t={t}
        />
      </DialogContent>
    </Dialog>
  );
}
