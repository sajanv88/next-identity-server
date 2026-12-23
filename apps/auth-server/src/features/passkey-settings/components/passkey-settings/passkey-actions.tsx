"use client";

import { EditIcon, TrashIcon } from "@nuvui/icons";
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
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldControl,
  FieldError,
  FieldLabel,
  Input,
  toast,
} from "@nuvui/react";
import { useRouter } from "next/navigation";
import { type FormEvent, type MouseEvent, useState, useTransition } from "react";
import { useI18n } from "@/shared/i18n/client";
import type { Dictionary } from "@/shared/i18n/dictionaries";
import { format } from "@/shared/i18n/format";
import { removePasskeyAction, renamePasskeyAction } from "../../actions/passkeys";

type Strings = Dictionary["passkeySettings"];

/** A click or focus outside doesn't close it: what's typed, or a prompt under way, would be lost. */
const keepOpen = (event: Event) => event.preventDefault();

/** A passkey's Rename and Remove. Removing asks first; the password still works after. */
export function PasskeyActions({
  id,
  label,
  name,
  t,
}: {
  id: string;
  label: string;
  name: string;
  t: Strings;
}) {
  const router = useRouter();
  const { common } = useI18n();
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState("");
  const [pending, startTransition] = useTransition();
  const describedBy = `passkey-${id}`;

  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("name");
    startTransition(async () => {
      const result = await renamePasskeyAction(id, typeof value === "string" ? value : "");
      if (!result.ok) return setProblem(result.message);
      setRenaming(false);
      toast(t.renamed);
      router.refresh();
    });
  }

  function remove(event: MouseEvent) {
    event.preventDefault();
    startTransition(async () => {
      const result = await removePasskeyAction(id);
      if (!result.ok) return setProblem(result.message);
      setRemoving(false);
      toast(t.removed);
      router.refresh();
    });
  }

  const reset = (setter: (open: boolean) => void) => (open: boolean) => {
    setter(open);
    setProblem("");
  };

  return (
    <>
      <Dialog open={renaming} onOpenChange={reset(setRenaming)}>
        <DialogTrigger asChild>
          <Button intent="ghost" size="sm" aria-describedby={describedBy}>
            <EditIcon size={16} aria-hidden="true" />
            {t.rename}
          </Button>
        </DialogTrigger>
        <DialogContent size="sm" closeLabel={common.close} onInteractOutside={keepOpen}>
          <DialogTitle>{t.renameTitle}</DialogTitle>
          <form onSubmit={rename} className="passkey-settings__form" noValidate>
            <Field required>
              <FieldLabel>{t.name}</FieldLabel>
              <FieldControl>
                <Input
                  name="name"
                  maxLength={64}
                  defaultValue={name}
                  autoComplete="off"
                  autoFocus
                />
              </FieldControl>
              <FieldError>{problem}</FieldError>
            </Field>
            <DialogFooter>
              <DialogClose asChild>
                <Button intent="secondary" disabled={pending}>
                  {t.cancel}
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending}>
                {pending ? t.saving : t.save}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog open={removing} onOpenChange={reset(setRemoving)}>
        <AlertDialogTrigger asChild>
          <Button intent="ghost" size="sm" aria-describedby={describedBy}>
            <TrashIcon size={16} aria-hidden="true" />
            {t.remove}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent size="sm">
          <AlertDialogTitle>{format(t.removeTitle, { name: label })}</AlertDialogTitle>
          <AlertDialogDescription>{t.removeBody}</AlertDialogDescription>
          {problem ? (
            <Alert intent="danger">
              <AlertDescription>{problem}</AlertDescription>
            </Alert>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{t.cancel}</AlertDialogCancel>
            <AlertDialogAction intent="danger" disabled={pending} onClick={remove}>
              {pending ? t.removing : t.remove}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
