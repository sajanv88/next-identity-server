"use client";

import { QRCode } from "@nuvui/barcodes";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Spinner,
  toast,
} from "@nuvui/react";
import Form from "next/form";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { useI18n } from "@/shared/i18n/client";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { OtpField } from "@/shared/ui/localized/localized-inputs";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { setupAction } from "../../actions/settings";
import type { SetupStep } from "../../types";
import { BackupCodesList } from "./backup-codes-list";
import "./enable-dialog.scss";
import { keepDialogOpen } from "@/shared/ui/keep-dialog-open";
import { PasswordForm } from "./password-form";
import { setupKeyFrom } from "./setup-key";

const INITIAL: SetupStep = { step: "password", attempt: 0 };

/** The dialog's content, one step per server action answer. Mounted only while it's open. */
type SettingsStrings = Dictionary["twoFactorSettings"];

function SetupPanel({
  appName,
  onEnabled,
  onFinish,
  t,
}: {
  appName: string;
  onEnabled: () => void;
  onFinish: () => void;
  t: SettingsStrings;
}) {
  const [setup, action, pending] = useActionState(setupAction, INITIAL);
  const codeField = useRef<HTMLFormElement>(null);
  // Two-factor is on from the moment the code is accepted, however the dialog is then closed.
  useEffect(() => {
    if (setup.step === "backup-codes") onEnabled();
  }, [setup.step, onEnabled]);
  useEffect(() => {
    if (setup.step === "scan" && setup.error) {
      codeField.current?.querySelector<HTMLInputElement>("input:not([type=hidden])")?.focus();
    }
  }, [setup]);

  if (setup.step === "password") {
    return (
      <>
        <DialogTitle>{t.setupTitle}</DialogTitle>
        <DialogDescription>{t.setupDescription}</DialogDescription>
        <PasswordForm
          key={setup.attempt}
          action={action}
          pending={pending}
          attempt={setup}
          submitLabel={t.continue}
          pendingLabel={t.checking}
          t={t}
        />
      </>
    );
  }

  if (setup.step === "scan") {
    return (
      <>
        <DialogTitle>{t.scanTitle}</DialogTitle>
        <DialogDescription>{t.scanDescription}</DialogDescription>
        <Form
          key={setup.attempt}
          ref={codeField}
          action={action}
          className="enable-dialog"
          noValidate
        >
          <div className="enable-dialog__key">
            <QRCode value={setup.totpURI} size={176} aria-label={format(t.qrLabel, { appName })} />
            <div className="enable-dialog__manual">
              <p className="enable-dialog__label">{t.setupKey}</p>
              <code className="enable-dialog__secret">{setupKeyFrom(setup.totpURI)}</code>
              <p className="enable-dialog__hint">{t.setupKeyHint}</p>
            </div>
          </div>
          <Field required className="code-field">
            <FieldLabel asChild>
              <span>{t.appCode}</span>
            </FieldLabel>
            <FieldControl>
              <OtpField name="code" groupSize={3} autoComplete="one-time-code" />
            </FieldControl>
            <FieldDescription>{t.appCodeHint}</FieldDescription>
            <FieldError>{setup.error}</FieldError>
          </Field>
          <Turnstile />
          <DialogFooter>
            <Button type="submit" disabled={pending}>
              {pending ? (
                <>
                  <Spinner size="sm" label="" />
                  {t.checking}
                </>
              ) : (
                t.turnOn
              )}
            </Button>
          </DialogFooter>
        </Form>
      </>
    );
  }

  return (
    <>
      <DialogTitle>{t.saveTitle}</DialogTitle>
      <DialogDescription>{t.saveDescription}</DialogDescription>
      <Alert intent="success" role="status">
        <AlertDescription>{t.isOn}</AlertDescription>
      </Alert>
      <BackupCodesList codes={setup.backupCodes} appName={appName} t={t} />
      <DialogFooter>
        <Button type="button" onClick={onFinish}>
          {t.saved}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Turning two-factor on: the password, then the authenticator (QR code, or the setup key typed
 * in) confirmed with a code, then the backup codes. Two-factor is only on once a code from the
 * new authenticator has been accepted, so a half-finished setup locks nobody out.
 *
 * `available`: two-factor is off, so the button shows. Once it's on, the dialog stays open
 * until the backup codes have been seen. `appName` (APP_NAME) labels the QR code and the codes.
 */
export function EnableDialog({
  available,
  appName,
  t,
}: {
  available: boolean;
  appName: string;
  t: SettingsStrings;
}) {
  const router = useRouter();
  const { common } = useI18n();
  const [open, setOpen] = useState(false);
  const finished = useRef(false);

  function changeOpen(next: boolean) {
    setOpen(next);
    if (next) {
      finished.current = false;
      return;
    }
    // Closing after the codes were shown: the account has two-factor now.
    if (finished.current) {
      toast(t.turnedOn, { intent: "success" });
      router.refresh();
    }
  }

  if (!available && !open) return null;
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {available ? (
        <DialogTrigger asChild>
          <Button>{t.setUp}</Button>
        </DialogTrigger>
      ) : null}
      <DialogContent onInteractOutside={keepDialogOpen} closeLabel={common.close}>
        <SetupPanel
          appName={appName}
          onEnabled={() => {
            finished.current = true;
          }}
          onFinish={() => changeOpen(false)}
          t={t}
        />
      </DialogContent>
    </Dialog>
  );
}
