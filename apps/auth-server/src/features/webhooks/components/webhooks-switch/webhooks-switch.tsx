"use client";

import { Switch, toast } from "@nuvui/react";
import { useId, useState, useTransition } from "react";
import { setWebhooksOnAction } from "../../actions/webhooks";
import "./webhooks-switch.scss";

/** "Send webhooks": applies at once, and goes back if the server refused. */
export function WebhooksSwitch({ enabled }: { enabled: boolean }) {
  const id = useId();
  const [on, setOn] = useState(enabled);
  const [pending, startTransition] = useTransition();

  function change(next: boolean) {
    setOn(next);
    startTransition(async () => {
      const result = await setWebhooksOnAction(next);
      if (!result.ok) {
        setOn(!next);
        toast(result.message, { intent: "danger" });
        return;
      }
      toast(next ? "Webhooks are on." : "Webhooks are off. Nothing is sent.", {
        intent: "success",
      });
    });
  }

  return (
    <div className="webhooks-switch">
      <Switch id={id} checked={on} onCheckedChange={change} disabled={pending} />
      <label htmlFor={id} className="webhooks-switch__label">
        Send webhooks
      </label>
    </div>
  );
}
