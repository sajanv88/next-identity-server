"use client";

import {
  Alert,
  AlertDescription,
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
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  toast,
} from "@nuvui/react";
import Form from "next/form";
import { useActionState, useState } from "react";
import { Turnstile } from "@/shared/ui/turnstile/turnstile";
import { decideRequestAction } from "../../actions/requests";
import type { DecideRequestState } from "../../types";
import "./decide-dialog.scss";
import { keepDialogOpen } from "@/shared/ui/keep-dialog-open";

const INITIAL: DecideRequestState = { attempt: 0, values: { note: "" } };

type Decision = "approve" | "deny";

type Props = {
  requestId: string;
  decision: Decision;
  /** What the request asks, as a sentence: "Disable Ada Lovelace until 7 Dec 2026". */
  summary: string;
  /** What approving does, for the dialog to say before the admin confirms. */
  consequence: string;
  /** The approve button's words: "Approve and disable". */
  approveLabel: string;
};

/** The form, inside DialogContent: it unmounts when the dialog closes, so each opening is new. */
function DecideForm({
  requestId,
  decision,
  approveLabel,
  onDone,
}: Pick<Props, "requestId" | "decision" | "approveLabel"> & { onDone: () => void }) {
  // Done is said from here, as the server answers: the refresh that comes with the answer
  // takes the request off the waiting list, and this dialog with it, before an effect would run.
  const [state, formAction, pending] = useActionState(
    async (previous: DecideRequestState, form: FormData) => {
      const next = await decideRequestAction(previous, form);
      if (next.done) onDone();
      return next;
    },
    INITIAL,
  );
  const formId = `decide-${decision}-${requestId}`;
  const busyLabel = decision === "approve" ? "Approving…" : "Denying…";
  const submitLabel = pending ? busyLabel : decision === "approve" ? approveLabel : "Deny request";

  return (
    <>
      <DialogBody>
        {/* Keyed by attempt: a failed attempt remounts it with what was typed. */}
        <Form
          key={state.attempt}
          id={formId}
          action={formAction}
          className="decide-dialog__form"
          noValidate
        >
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="decision" value={decision} />
          {state.formError ? (
            <Alert intent="danger">
              <AlertDescription>{state.formError}</AlertDescription>
            </Alert>
          ) : null}
          <Field>
            <FieldLabel>Note</FieldLabel>
            <FieldControl>
              <Input name="note" defaultValue={state.values.note} maxLength={500} />
            </FieldControl>
            <FieldDescription>
              Optional. The service that asked sees it with your decision; the person doesn't.
            </FieldDescription>
            <FieldError>{state.errors?.note}</FieldError>
          </Field>
          <Turnstile />
        </Form>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button intent="secondary" disabled={pending}>
            Cancel
          </Button>
        </DialogClose>
        <Button
          type="submit"
          form={formId}
          intent={decision === "approve" ? "danger" : "primary"}
          disabled={pending}
        >
          {submitLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * Approving or denying one service request. Approving carries it out now, with this admin's
 * session; denying leaves the account as it is. Either way the service sees the decision.
 */
export function DecideDialog({ requestId, decision, summary, consequence, approveLabel }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size="sm"
          intent={decision === "approve" ? "secondary" : "ghost"}
          aria-label={`${decision === "approve" ? "Approve" : "Deny"}: ${summary}`}
        >
          {decision === "approve" ? "Approve" : "Deny"}
        </Button>
      </DialogTrigger>
      <DialogContent onInteractOutside={keepDialogOpen}>
        <DialogHeader>
          <DialogTitle>
            {decision === "approve" ? "Approve this request?" : "Deny this request?"}
          </DialogTitle>
          <DialogDescription>
            {summary}. {decision === "approve" ? consequence : "Nothing happens to the account."}
          </DialogDescription>
        </DialogHeader>
        <DecideForm
          requestId={requestId}
          decision={decision}
          approveLabel={approveLabel}
          onDone={() => {
            setOpen(false);
            toast(decision === "approve" ? "Approved and done" : "Request denied");
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
