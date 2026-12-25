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

const momentFormat = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

type Column = "when" | "what" | "person" | "app" | "api" | "outcome" | "address";

const HEADINGS: Record<Column, string> = {
  when: "When (UTC)",
  what: "What",
  person: "Person",
  app: "App",
  api: "API and scopes",
  outcome: "Outcome",
  address: "Address",
};

const ALL: Column[] = ["when", "what", "person", "app", "api", "outcome", "address"];

function columnsFor(hide: "person" | "app" | undefined): Column[] {
  return ALL.filter((column) => column !== hide);
}

function Person({ person }: { person: ActivityItem["person"] }) {
  if (person.kind === "none") return <span className="activity-table__none">None</span>;
  if (person.kind === "deleted") {
    return <span className="activity-table__none">Deleted account</span>;
  }
  return (
    <span className="activity-table__who">
      <Link href={`/admin/users/${person.id}` as Route} className="activity-table__link">
        {person.name || person.email}
      </Link>
      <span className="activity-table__muted">{person.email}</span>
    </span>
  );
}

function App({ app }: { app: ActivityItem["app"] }) {
  if (!app) return <span className="activity-table__none">None</span>;
  return app.rowId ? (
    <Link href={`/admin/clients/${app.rowId}` as Route} className="activity-table__link">
      {app.name}
    </Link>
  ) : (
    <span className="activity-table__muted">{app.name}</span>
  );
}

function Api({ resources, scopes }: { resources: string[]; scopes: string[] }) {
  if (resources.length === 0 && scopes.length === 0) {
    return <span className="activity-table__none">None</span>;
  }
  return (
    <span className="activity-table__who">
      {resources.map((resource) => (
        <span key={resource} className="activity-table__api">
          {resource}
        </span>
      ))}
      {scopes.length > 0 ? <span className="activity-table__muted">{scopes.join(" ")}</span> : null}
    </span>
  );
}

/** The table's shape while it loads, hidden from screen readers. */
export function ActivityTableSkeleton({
  rows,
  hide,
}: {
  rows: number;
  hide?: "person" | "app" | undefined;
}) {
  const columns = columnsFor(hide);
  return (
    <div aria-hidden="true">
      <TableContainer>
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map((column) => (
                <TableHead key={column}>{HEADINGS[column]}</TableHead>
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
  hide?: "person" | "app" | undefined;
}) {
  const columns = columnsFor(hide);
  const cell: Record<Column, (item: ActivityItem) => ReactNode> = {
    when: (item) => (
      <time dateTime={item.at.toISOString()} className="activity-table__when">
        {momentFormat.format(item.at)}
      </time>
    ),
    what: (item) => (
      <span className="activity-table__who">
        <span>{item.what}</span>
        {item.how ? <span className="activity-table__muted">{item.how}</span> : null}
      </span>
    ),
    person: (item) => <Person person={item.person} />,
    app: (item) => <App app={item.app} />,
    api: (item) => <Api resources={item.resources} scopes={item.scopes} />,
    outcome: (item) =>
      item.refusal ? (
        <Badge intent="danger" variant="outline">
          {item.refusal}
        </Badge>
      ) : (
        <Badge intent="success" variant="outline">
          OK
        </Badge>
      ),
    address: (item) =>
      item.ip ? (
        <span className="activity-table__address">{item.ip}</span>
      ) : (
        <span className="activity-table__none">None</span>
      ),
  };
  return (
    <TableContainer aria-label={label}>
      <Table>
        <TableCaption visuallyHidden>{label}, newest first</TableCaption>
        <TableHeader>
          <TableRow>
            {columns.map((column) => (
              <TableHead key={column}>{HEADINGS[column]}</TableHead>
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
