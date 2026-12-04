import { LogOutIcon, UserCheckIcon, UserXIcon } from "@nuvui/icons";
import {
  Badge,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
  Skeleton,
} from "@nuvui/react";
import type { ManagementRequestAction, ManagementRequestStatus } from "@repo/db";
import Link from "next/link";
import type { ReactNode } from "react";
import { userPath } from "../../paths";
import { REQUEST_PROBLEMS } from "../../problems";
import type { RequestRow } from "../../types";
import { DecideDialog } from "../decide-dialog/decide-dialog";
import { momentFormat } from "../user-badges";
import "./request-list.scss";

const ACTIONS: Record<
  ManagementRequestAction,
  { icon: ReactNode; verb: string; consequence: string; approveLabel: string }
> = {
  "user.sign_out": {
    icon: <LogOutIcon />,
    verb: "Sign out",
    consequence:
      "They're signed out everywhere now, and apps lose access to their account until they sign in again.",
    approveLabel: "Approve and sign out",
  },
  "user.disable": {
    icon: <UserXIcon />,
    verb: "Disable",
    consequence:
      "They're signed out everywhere now, apps lose access to their account, and they can't sign in until it's enabled. They get an email saying so.",
    approveLabel: "Approve and disable",
  },
  "user.enable": {
    icon: <UserCheckIcon />,
    verb: "Enable",
    consequence: "They can sign in again now, and get an email saying so.",
    approveLabel: "Approve and enable",
  },
};

const STATUS: Record<
  Exclude<ManagementRequestStatus, "pending">,
  { label: string; intent: "success" | "neutral" | "warning" | "danger" }
> = {
  approved: { label: "Approved", intent: "success" },
  denied: { label: "Denied", intent: "neutral" },
  expired: { label: "Expired", intent: "warning" },
  failed: { label: "Approved, not done", intent: "danger" },
};

const at = (iso: string) => `${momentFormat.format(new Date(iso))} UTC`;

/** What follows the person's name in what the request asks: how long, or where. */
function afterName(request: RequestRow): string {
  if (request.action === "user.sign_out") return " everywhere";
  if (request.action === "user.enable") return "";
  return request.until ? ` until ${at(request.until)}` : ", until an admin enables them";
}

const nameOf = (request: RequestRow) => request.userName.trim() || request.userEmail;

/** What the request asks, as a sentence, with the person's name. */
function summary(request: RequestRow): string {
  return `${ACTIONS[request.action].verb} ${nameOf(request)}${afterName(request)}`;
}

function Decided({ request }: { request: RequestRow }) {
  if (request.status === "pending") return null;
  const { label, intent } = STATUS[request.status];
  return (
    <div className="request-list__decided">
      <Badge intent={intent} variant="outline">
        {label}
      </Badge>
      <span className="request-list__meta">
        {request.decidedAt
          ? `${request.decidedBy ?? "An admin"}, ${at(request.decidedAt)}`
          : `Nobody decided in time: ${at(request.expiresAt)}`}
      </span>
    </div>
  );
}

function Row({ request }: { request: RequestRow }) {
  const action = ACTIONS[request.action];
  const text = summary(request);
  return (
    <Item>
      <ItemMedia variant="icon">{action.icon}</ItemMedia>
      <ItemContent>
        <ItemTitle>
          <span>
            {action.verb}{" "}
            <Link className="request-list__person" href={userPath(request.userId)}>
              {nameOf(request)}
            </Link>
            {afterName(request)}
          </span>
        </ItemTitle>
        <ItemDescription>
          <span className="request-list__lines">
            <span>
              {request.serviceGone ? `${request.service} (deleted or disabled)` : request.service}{" "}
              asked {at(request.createdAt)}.{" "}
              {request.status === "pending" ? `Expires ${at(request.expiresAt)}.` : null}
            </span>
            {request.reason ? <span>Their reason: {request.reason}</span> : null}
            {request.note ? <span>Note: {request.note}</span> : null}
            {request.problem ? <span>{REQUEST_PROBLEMS[request.problem]}</span> : null}
          </span>
        </ItemDescription>
      </ItemContent>
      <ItemActions className="request-list__actions">
        {request.status === "pending" ? (
          <>
            <DecideDialog
              requestId={request.id}
              decision="approve"
              summary={text}
              consequence={action.consequence}
              approveLabel={action.approveLabel}
            />
            <DecideDialog
              requestId={request.id}
              decision="deny"
              summary={text}
              consequence={action.consequence}
              approveLabel={action.approveLabel}
            />
          </>
        ) : (
          <Decided request={request} />
        )}
      </ItemActions>
    </Item>
  );
}

/** Service requests: waiting ones with Approve and Deny, decided ones with what came of them. */
export function RequestList({ requests, label }: { requests: RequestRow[]; label: string }) {
  return (
    <ItemGroup aria-label={label} className="request-list">
      {requests.map((request) => (
        <Row key={request.id} request={request} />
      ))}
    </ItemGroup>
  );
}

/** The list's shape while it loads, hidden from screen readers (the page says it's loading). */
export function RequestListSkeleton({ rows }: { rows: number }) {
  return (
    <div className="request-list" aria-hidden="true">
      {Array.from({ length: rows }, (_, row) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholders, never reordered
        <div key={row} className="request-list__skeleton-row">
          <Skeleton shape="text" className="request-list__skeleton--title" />
          <Skeleton shape="text" className="request-list__skeleton--text" />
        </div>
      ))}
    </div>
  );
}
