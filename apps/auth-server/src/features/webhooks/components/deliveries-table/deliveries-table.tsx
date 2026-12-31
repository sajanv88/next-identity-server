import { Badge } from "@nuvui/react";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@nuvui/table/table";
import type { DeliveryRow, DeliveryStatus } from "../../types";
import { when } from "../webhooks-table/webhooks-table";
import { ResendButton } from "./resend-button";
import "./deliveries-table.scss";

export const DELIVERY_COLUMNS = [
  "Event",
  "When",
  "Attempts",
  "Answer",
  "Status",
  "Actions",
] as const;

const STATUSES: Record<
  DeliveryStatus,
  { label: string; intent: "neutral" | "success" | "warning" | "danger" }
> = {
  delivered: { label: "Delivered", intent: "success" },
  pending: { label: "Waiting", intent: "neutral" },
  retrying: { label: "Waiting to retry", intent: "warning" },
  refused: { label: "Refused", intent: "danger" },
  failed: { label: "Failed", intent: "danger" },
};

// What went wrong, in words; the receiver's own text is never kept.
const PROBLEMS: Record<string, string> = {
  timeout: "No answer in time",
  unreachable: "Couldn't connect",
  "private-address": "Private address",
  rejected: "Server error",
  refused: "Refused",
  invalid_key: "Its keys are out of date",
  invalid_request: "invalid_request",
  invalid_issuer: "invalid_issuer",
  invalid_audience: "invalid_audience",
  authentication_failed: "authentication_failed",
  access_denied: "access_denied",
};

function Answer({ delivery }: { delivery: DeliveryRow }) {
  if (delivery.lastStatus === null && !delivery.lastProblem) {
    return <span className="deliveries-table__none">None yet</span>;
  }
  const problem = delivery.lastProblem ? PROBLEMS[delivery.lastProblem] : undefined;
  return (
    <span className="deliveries-table__answer">
      {delivery.lastStatus !== null ? <code>{delivery.lastStatus}</code> : null}
      {problem && delivery.status !== "delivered" ? (
        <span className="deliveries-table__problem">{problem}</span>
      ) : null}
    </span>
  );
}

export function DeliveriesTable({
  webhookId,
  deliveries,
}: {
  webhookId: string;
  deliveries: DeliveryRow[];
}) {
  return (
    <TableContainer aria-label="Deliveries">
      <Table>
        <TableCaption visuallyHidden>Deliveries, newest first</TableCaption>
        <TableHeader>
          <TableRow>
            {DELIVERY_COLUMNS.map((column) => (
              <TableHead key={column} align={column === "Actions" ? "end" : "start"}>
                {column}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {deliveries.map((delivery) => {
            const status = STATUSES[delivery.status];
            return (
              <TableRow key={delivery.id}>
                <TableCell rowHeader>
                  <code className="deliveries-table__event">{delivery.eventType}</code>
                </TableCell>
                <TableCell className="deliveries-table__date">
                  {when.format(new Date(delivery.createdAt))} UTC
                  {delivery.status === "retrying" && delivery.nextAttemptAt ? (
                    <span className="deliveries-table__next">
                      Next try {when.format(new Date(delivery.nextAttemptAt))} UTC
                    </span>
                  ) : null}
                </TableCell>
                <TableCell>{delivery.attempts}</TableCell>
                <TableCell>
                  <Answer delivery={delivery} />
                </TableCell>
                <TableCell>
                  <Badge intent={status.intent} variant="outline">
                    {status.label}
                  </Badge>
                </TableCell>
                <TableCell align="end">
                  {delivery.status === "pending" ? null : (
                    <ResendButton
                      webhookId={webhookId}
                      deliveryId={delivery.id}
                      eventType={delivery.eventType}
                    />
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
