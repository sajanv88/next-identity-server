"use client";

import { EditIcon, PauseIcon, PlayIcon, SendIcon, TrashIcon } from "@nuvui/icons";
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
  Checkbox,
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
import Form from "next/form";
import { useRouter } from "next/navigation";
import {
  type MouseEvent,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { keepDialogOpen } from "@/shared/ui/keep-dialog-open";
import {
  deleteWebhookAction,
  editWebhookAction,
  sendTestEventAction,
  setWebhookEnabledAction,
} from "../../actions/webhooks";
import { WEBHOOKS_PATH } from "../../paths";
import type { EditWebhookState, EventPreviews, OrganizationChoice, WebhookRow } from "../../types";
import { EventChoices } from "../event-choices/event-choices";
import { OrganizationScope } from "../organization-scope/organization-scope";
import "./webhook-actions.scss";

const EDIT_FORM_ID = "edit-webhook-form";

function EditPanel({
  webhook,
  organizations,
  previews,
  onSaved,
}: {
  webhook: WebhookRow;
  organizations: OrganizationChoice[];
  previews: EventPreviews;
  onSaved: () => void;
}) {
  const initial: EditWebhookState = {
    status: "editing",
    values: {
      events: webhook.events,
      includePersonalData: webhook.includePersonalData,
      organizationIds: webhook.organizationIds,
    },
    attempt: 0,
  };
  const [state, formAction, pending] = useActionState(
    editWebhookAction.bind(null, webhook.id),
    initial,
  );
  const personalId = useId();
  const values = state.status === "editing" ? state.values : initial.values;
  const [personal, setPersonal] = useState(values.includePersonalData);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  useEffect(() => {
    if (state.status === "saved") onSavedRef.current();
  }, [state]);

  const errors = state.status === "editing" ? state.errors : undefined;
  const formError = state.status === "editing" ? state.formError : undefined;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Edit the webhook</DialogTitle>
        <DialogDescription>
          What it's sent from now on. Deliveries already waiting go as they were made, but without
          personal data once you turn that off.
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Form
          key={state.attempt}
          id={EDIT_FORM_ID}
          action={formAction}
          className="webhook-actions__form"
          noValidate
        >
          {formError ? (
            <Alert intent="danger">
              <AlertDescription>{formError}</AlertDescription>
            </Alert>
          ) : null}
          <div className="webhook-actions__personal">
            <Checkbox
              id={personalId}
              name="includePersonalData"
              checked={personal}
              onCheckedChange={(checked) => setPersonal(checked === true)}
            />
            <label htmlFor={personalId}>Include personal data</label>
          </div>
          <OrganizationScope organizations={organizations} checked={values.organizationIds} />
          <EventChoices
            previews={previews}
            checked={values.events}
            personal={personal}
            error={errors?.events}
          />
        </Form>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button intent="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" form={EDIT_FORM_ID} disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </>
  );
}

function DeleteWebhook({ webhook }: { webhook: WebhookRow }) {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const router = useRouter();

  async function remove(event: MouseEvent) {
    event.preventDefault();
    setWorking(true);
    setProblem("");
    const result = await deleteWebhookAction(webhook.id);
    setWorking(false);
    if (!result.ok) {
      setProblem(result.message);
      return;
    }
    setOpen(false);
    toast("The webhook was deleted.");
    router.push(WEBHOOKS_PATH);
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button intent="secondary">
          <TrashIcon size={16} />
          Delete
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogTitle>Delete this webhook?</AlertDialogTitle>
        <AlertDialogDescription>
          {webhook.service} gets no more events at {webhook.url}, and the deliveries waiting for it
          are dropped with its history.
        </AlertDialogDescription>
        {problem ? (
          <p role="alert" className="webhook-actions__problem">
            {problem}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={working}>Keep it</AlertDialogCancel>
          <AlertDialogAction intent="danger" disabled={working} onClick={remove}>
            {working ? "Deleting…" : "Delete webhook"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A webhook's buttons: test it, edit it, turn it off or on, delete it. */
export function WebhookActions({
  webhook,
  organizations,
  previews,
}: {
  webhook: WebhookRow;
  organizations: OrganizationChoice[];
  previews: EventPreviews;
}) {
  const [editing, setEditing] = useState(false);
  const [testing, startTest] = useTransition();
  const [switching, startSwitch] = useTransition();

  function test() {
    startTest(async () => {
      const result = await sendTestEventAction(webhook.id);
      if (result.ok) toast(result.message ?? "It answered.", { intent: "success" });
      else toast(result.message, { intent: "danger" });
    });
  }

  function setEnabled(enabled: boolean) {
    startSwitch(async () => {
      const result = await setWebhookEnabledAction(webhook.id, enabled);
      if (!result.ok) toast(result.message, { intent: "danger" });
      else toast(enabled ? "The webhook is on." : "The webhook is off. Nothing is sent to it.");
    });
  }

  return (
    <div className="webhook-actions">
      <Button intent="secondary" onClick={test} disabled={testing}>
        {testing ? <Spinner size="sm" label="" /> : <SendIcon size={16} />}
        Send a test event
      </Button>
      <Dialog open={editing} onOpenChange={setEditing}>
        <DialogTrigger asChild>
          <Button intent="secondary">
            <EditIcon size={16} />
            Edit
          </Button>
        </DialogTrigger>
        <DialogContent size="lg" onInteractOutside={keepDialogOpen}>
          <EditPanel
            webhook={webhook}
            organizations={organizations}
            previews={previews}
            onSaved={() => {
              setEditing(false);
              toast("Saved.", { intent: "success" });
            }}
          />
        </DialogContent>
      </Dialog>
      {webhook.enabled ? (
        <Button intent="secondary" onClick={() => setEnabled(false)} disabled={switching}>
          <PauseIcon size={16} />
          Turn off
        </Button>
      ) : (
        <Button intent="secondary" onClick={() => setEnabled(true)} disabled={switching}>
          <PlayIcon size={16} />
          Turn on
        </Button>
      )}
      <DeleteWebhook webhook={webhook} />
    </div>
  );
}
