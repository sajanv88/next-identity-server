import { Badge, Skeleton } from "@nuvui/react";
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
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import type { ActivityItem } from "../../types";
import "./activity-table.scss";

const dayFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });
const timeFormat = new Intl.DateTimeFormat("en", { timeStyle: "short", timeZone: "UTC" });

type Column = "when" | "what" | "person" | "access" | "outcome";

type Hide = "person" | "app" | undefined;

function headings(hide: Hide): Record<Column, string> {
  return {
    when: "When (UTC)",
    what: "What",
    person: "Person",
    access: hide === "app" ? "API" : "App and API",
    outcome: "Outcome",
  };
}

function columnsFor(hide: Hide): Column[] {
  const all: Column[] = ["when", "what", "person", "access", "outcome"];
  return hide === "person" ? all.filter((column) => column !== "person") : all;
}

function Person({ person }: { person: ActivityItem["person"] }) {
  if (person.kind === "none") return <span className="activity-table__none">None</span>;
  if (person.kind === "deleted") {
    return <span className="activity-table__none">Deleted account</span>;
  }
  return (
    <span className="activity-table__stack">
      <Link href={`/admin/users/${person.id}` as Route} className="activity-table__link">
        {person.name || person.email}
      </Link>
      <span className="activity-table__muted">{person.email}</span>
    </span>
  );
}

/** The app (unless the page is its own), then the APIs and scopes. */
function Access({ item, showApp }: { item: ActivityItem; showApp: boolean }) {
  const { app, resources, scopes } = item;
  if ((!showApp || !app) && resources.length === 0 && scopes.length === 0) {
    return <span className="activity-table__none">None</span>;
  }
  return (
    <span className="activity-table__stack">
      {showApp && app ? (
        app.rowId ? (
          <Link href={`/admin/clients/${app.rowId}` as Route} className="activity-table__link">
            {app.name}
          </Link>
        ) : (
          <span>{app.name}</span>
        )
      ) : null}
      {resources.map((resource) => (
        <span key={resource} className="activity-table__api">
          {resource}
        </span>
      ))}
      {scopes.length > 0 ? <span className="activity-table__muted">{scopes.join(" ")}</span> : null}
    </span>
  );
}

export function ActivityTableSkeleton({ rows, hide }: { rows: number; hide?: Hide }) {
  const columns = columnsFor(hide);
  const heading = headings(hide);
  return (
    <div aria-hidden="true">
      <TableContainer>
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map((column) => (
                <TableHead key={column}>{heading[column]}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from({ length: rows }, (_, row) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholders, never reordered
              <TableRow key={row}>
                {columns.map((column) => (
                  <TableCell key={column}>
                    <Skeleton shape="text" className="activity-table__skeleton" />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </div>
  );
}

/** Events, newest first. `hide` leaves out the column the page is already about. */
export function ActivityTable({
  items,
  label,
  hide,
}: {
  items: ActivityItem[];
  label: string;
  hide?: Hide;
}) {
  const columns = columnsFor(hide);
  const heading = headings(hide);
  const cell: Record<Column, (item: ActivityItem) => ReactNode> = {
    when: (item) => (
      <span className="activity-table__stack">
        <time dateTime={item.at.toISOString()} className="activity-table__when">
          {dayFormat.format(item.at)}
          <br />
          {timeFormat.format(item.at)}
        </time>
        {item.ip ? <span className="activity-table__address">{item.ip}</span> : null}
      </span>
    ),
    what: (item) => (
      <span className="activity-table__stack">
        <span>{item.what}</span>
        {item.how ? <span className="activity-table__muted">{item.how}</span> : null}
      </span>
    ),
    person: (item) => <Person person={item.person} />,
    access: (item) => <Access item={item} showApp={hide !== "app"} />,
    outcome: (item) =>
      item.refusal ? (
        <span className="activity-table__stack">
          <Badge intent="danger" variant="outline">
            Refused
          </Badge>
          <span className="activity-table__code">{item.refusal}</span>
        </span>
      ) : (
        <Badge intent="success" variant="outline">
          OK
        </Badge>
      ),
  };
  return (
    <TableContainer aria-label={label}>
      <Table>
        <TableCaption visuallyHidden>{label}, newest first</TableCaption>
        <TableHeader>
          <TableRow>
            {columns.map((column) => (
              <TableHead key={column}>{heading[column]}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow key={item.id}>
              {columns.map((column) => (
                <TableCell key={column} rowHeader={column === "when"}>
                  {cell[column](item)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
