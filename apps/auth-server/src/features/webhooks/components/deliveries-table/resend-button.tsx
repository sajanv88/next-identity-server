"use client";

import { Button, toast } from "@nuvui/react";
import { useTransition } from "react";
import { resendDeliveryAction } from "../../actions/webhooks";

export function ResendButton({
  webhookId,
  deliveryId,
  eventType,
}: {
  webhookId: string;
  deliveryId: string;
  eventType: string;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      intent="ghost"
      size="sm"
      disabled={pending}
      aria-label={`Resend ${eventType}`}
      onClick={() =>
        startTransition(async () => {
          const result = await resendDeliveryAction(webhookId, deliveryId);
          toast(result.message ?? "Sent again.", { intent: result.ok ? "success" : "danger" });
        })
      }
    >
      Resend
    </Button>
  );
}
