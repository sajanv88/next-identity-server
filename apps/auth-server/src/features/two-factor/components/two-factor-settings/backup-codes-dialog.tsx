"use client";

import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "@nuvui/react";
import { useActionState } from "react";
import { useI18n } from "@/shared/i18n/client";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { keepDialogOpen } from "@/shared/ui/keep-dialog-open";
import { backupCodesAction } from "../../actions/settings";
import type { BackupCodesState } from "../../types";
import { BackupCodesList } from "./backup-codes-list";
import { PasswordForm } from "./password-form";

const INITIAL: BackupCodesState = { status: "password", attempt: 0 };

/** The dialog's content: mounted while it's open, so each opening starts afresh. */
type SettingsStrings = Dictionary["twoFactorSettings"];

function BackupCodesPanel({ appName, t }: { appName: string; t: SettingsStrings }) {
  const [state, action, pending] = useActionState(backupCodesAction, INITIAL);
  return (
    <>
      <DialogTitle>{state.status === "done" ? t.newCodesDoneTitle : t.newCodesTitle}</DialogTitle>
      <DialogDescription>
        {state.status === "done" ? t.newCodesDoneDescription : t.newCodesDescription}
      </DialogDescription>
      {state.status === "done" ? (
        <>
          <BackupCodesList codes={state.backupCodes} appName={appName} t={t} />
          <DialogFooter>
            <DialogClose asChild>
              <Button>{t.saved}</Button>
            </DialogClose>
          </DialogFooter>
        </>
      ) : (
        <PasswordForm
          key={state.attempt}
          action={action}
          pending={pending}
          attempt={state}
          submitLabel={t.getNewCodes}
          pendingLabel={t.generating}
          t={t}
        />
      )}
    </>
  );
}

/** New backup codes, after the password. The old ones stop working at once. */
export function BackupCodesDialog({ appName, t }: { appName: string; t: SettingsStrings }) {
  const { common } = useI18n();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button intent="secondary">{t.newBackupCodes}</Button>
      </DialogTrigger>
      <DialogContent onInteractOutside={keepDialogOpen} closeLabel={common.close}>
        <BackupCodesPanel appName={appName} t={t} />
      </DialogContent>
    </Dialog>
  );
}
