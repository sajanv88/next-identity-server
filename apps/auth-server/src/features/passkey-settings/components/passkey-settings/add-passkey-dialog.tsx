"use client";

import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogClose,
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
  Input,
  Spinner,
  toast,
} from "@nuvui/react";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import Form from "next/form";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { useI18n } from "@/shared/i18n/client";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { PasswordInput } from "@/shared/ui/localized/localized-inputs";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { finishAddPasskeyAction, startAddPasskeyAction } from "../../actions/passkeys";
import type { AddPasskeyState } from "../../types";

type Strings = Dictionary["passkeySettings"];

/** A click or focus outside doesn't close it: what's typed, or a prompt under way, would be lost. */
const keepOpen = (event: Event) => event.preventDefault();

const INITIAL: AddPasskeyState = { step: "password", attempt: 0, name: "", errors: {} };

function cancelled(error: unknown): boolean {
  return (
    error instanceof Error && (error.name === "NotAllowedError" || error.name === "AbortError")
  );
}

/** One try: the password and a name, then the browser's prompt. Remounted for the next try. */
function AddPanel({
  problem,
  onFailed,
  onAdded,
  t,
}: {
  problem: string;
  onFailed: (message: string) => void;
  onAdded: () => void;
  t: Strings;
}) {
  const [state, action, pending] = useActionState(startAddPasskeyAction, INITIAL);
  const started = useRef(false);

  useEffect(() => {
    if (state.step !== "device" || started.current) return;
    started.current = true;
    startRegistration({ optionsJSON: state.options })
      .then((response) => finishAddPasskeyAction({ response, name: state.name }))
      .then((result) => (result.ok ? onAdded() : onFailed(result.message)))
      .catch((error: unknown) => {
        console.error("The browser didn't create the passkey:", error);
        onFailed(cancelled(error) ? t.notAdded : t.unsupported);
      });
  }, [state, onAdded, onFailed, t.notAdded, t.unsupported]);

  if (state.step === "device") {
    return (
      <p className="passkey-settings__empty" role="status">
        <Spinner size="sm" label="" /> {t.waiting}
      </p>
    );
  }

  const formError = state.formError ?? problem;
  return (
    <Form action={action} className="passkey-settings__form" noValidate key={state.attempt}>
      {formError ? (
        <Alert intent="danger">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      ) : null}
      <Field>
        <FieldLabel>{t.name}</FieldLabel>
        <FieldControl>
          <Input name="name" maxLength={64} autoComplete="off" defaultValue={state.name} />
        </FieldControl>
        <FieldDescription>{t.nameHint}</FieldDescription>
        <FieldError>{state.errors.name}</FieldError>
      </Field>
      <Field required>
        <FieldLabel>{t.yourPassword}</FieldLabel>
        <FieldControl>
          <PasswordInput name="password" autoComplete="current-password" autoFocus />
        </FieldControl>
        <FieldError>{state.errors.password}</FieldError>
      </Field>
      <Turnstile />
      <DialogFooter>
        <DialogClose asChild>
          <Button intent="secondary" disabled={pending}>
            {t.cancel}
          </Button>
        </DialogClose>
        <Button type="submit" disabled={pending}>
          {pending ? (
            <>
              <Spinner size="sm" label="" />
              {t.checking}
            </>
          ) : (
            t.continue
          )}
        </Button>
      </DialogFooter>
    </Form>
  );
}

/** Add a passkey: shown only where the browser can make one. */
export function AddPasskeyDialog({ t }: { t: Strings }) {
  const router = useRouter();
  const { common } = useI18n();
  const [supported, setSupported] = useState(false);
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0);
  const [problem, setProblem] = useState("");

  useEffect(() => setSupported(browserSupportsWebAuthn()), []);

  if (!supported) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setProblem("");
        setRound((value) => value + 1);
      }}
    >
      <DialogTrigger asChild>
        <Button>{t.add}</Button>
      </DialogTrigger>
      <DialogContent size="sm" closeLabel={common.close} onInteractOutside={keepOpen}>
        <DialogTitle>{t.add}</DialogTitle>
        <DialogDescription>{t.addDescription}</DialogDescription>
        <AddPanel
          key={round}
          problem={problem}
          onFailed={(message) => {
            setProblem(message);
            setRound((value) => value + 1);
          }}
          onAdded={() => {
            setOpen(false);
            toast(t.addedToast);
            router.refresh();
          }}
          t={t}
        />
      </DialogContent>
    </Dialog>
  );
}
