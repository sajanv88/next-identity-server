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
import Link from "next/link";
import { webhookPath } from "../../paths";
import type { WebhookRow } from "../../types";
import "./webhooks-table.scss";

/** The table's headings, in order; the loading skeleton shows the same. */
export const WEBHOOK_COLUMNS = ["URL", "Service", "Events", "Last delivered", "Status"] as const;

export const when = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/** Off, its service off, failing, or fine: the words say it, the color only adds to them. */
export function WebhookStatus({ webhook }: { webhook: WebhookRow }) {
  if (!webhook.enabled) return <Badge variant="outline">Off</Badge>;
  if (webhook.serviceDisabled) {
    return (
      <Badge intent="warning" variant="outline">
        Service disabled
      </Badge>
    );
  }
  if (webhook.failing) return <Badge intent="danger">Failing</Badge>;
  return (
    <Badge intent="success" variant="outline">
      On
    </Badge>
  );
}

export function WebhooksTable({ webhooks }: { webhooks: WebhookRow[] }) {
  return (
    <TableContainer aria-label="Webhooks">
      <Table>
        <TableCaption visuallyHidden>Webhooks, newest first</TableCaption>
        <TableHeader>
          <TableRow>
            {WEBHOOK_COLUMNS.map((column) => (
              <TableHead key={column}>{column}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {webhooks.map((webhook) => (
            <TableRow key={webhook.id}>
              <TableCell rowHeader>
                <Link href={webhookPath(webhook.id)} className="webhooks-table__url">
                  {webhook.url}
                </Link>
              </TableCell>
              <TableCell>{webhook.service}</TableCell>
              <TableCell>
                <span title={webhook.events.join(", ")}>
                  {webhook.events.length === 1
                    ? webhook.events[0]
                    : `${webhook.events.length} events`}
                </span>
                {webhook.includePersonalData ? (
                  <Badge variant="outline" className="webhooks-table__personal">
                    Personal data
                  </Badge>
                ) : null}
                {webhook.organizationIds.length > 0 ? (
                  <Badge variant="outline" className="webhooks-table__personal">
                    Scoped
                  </Badge>
                ) : null}
              </TableCell>
              <TableCell className="webhooks-table__date">
                {webhook.lastDeliveredAt ? (
                  `${when.format(new Date(webhook.lastDeliveredAt))} UTC`
                ) : (
                  <span className="webhooks-table__none">Never</span>
                )}
              </TableCell>
              <TableCell>
                <WebhookStatus webhook={webhook} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
