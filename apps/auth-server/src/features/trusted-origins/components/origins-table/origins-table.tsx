import { LockIcon } from "@nuvui/icons";
import { Badge, Button } from "@nuvui/react";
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
import type { TrustedOriginRow } from "../../types";
import { CopyOrigin } from "./copy-origin";
import { RemoveOriginButton } from "./remove-origin-button";
import "./origins-table.scss";

export const ORIGIN_COLUMNS = ["Origin", "Label", "Added", "Actions"] as const;

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

/** The id of the line under the table that says why some rows can't be removed. */
const DEPLOYMENT_NOTE = "trusted-origins-deployment-note";

/**
 * Every origin Better Auth trusts besides this server's own. The deployment's come first, in a
 * disabled state: they're set in TRUSTED_ORIGINS, so this screen shows them and nothing more.
 */
export function OriginsTable({ rows }: { rows: TrustedOriginRow[] }) {
  const fromDeployment = rows.some((row) => row.source === "deployment");
  return (
    <div className="origins-table">
      <TableContainer aria-label="Trusted origins">
        <Table>
          <TableCaption visuallyHidden>
            Trusted origins: the deployment's first, then those admins added
          </TableCaption>
          <TableHeader>
            <TableRow>
              {ORIGIN_COLUMNS.map((column) => (
                <TableHead key={column} align={column === "Actions" ? "end" : "start"}>
                  {column}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) =>
              row.source === "deployment" ? (
                <TableRow key={`deployment:${row.origin}`} className="origins-table__row--locked">
                  <TableCell rowHeader>
                    <span className="origins-table__origin">
                      <LockIcon size={14} aria-hidden="true" className="origins-table__lock" />
                      <CopyOrigin origin={row.origin} />
                    </span>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">From the deployment</Badge>
                  </TableCell>
                  <TableCell className="origins-table__source">Set in TRUSTED_ORIGINS</TableCell>
                  <TableCell align="end">
                    <Button
                      intent="ghost"
                      size="sm"
                      disabled
                      aria-label={`Remove ${row.origin}`}
                      aria-describedby={DEPLOYMENT_NOTE}
                    >
                      Remove
                    </Button>
                  </TableCell>
                </TableRow>
              ) : (
                <TableRow key={row.id}>
                  <TableCell rowHeader>
                    <span className="origins-table__origin">
                      <CopyOrigin origin={row.origin} />
                    </span>
                  </TableCell>
                  <TableCell>
                    {row.label ?? <span className="origins-table__none">No label</span>}
                  </TableCell>
                  <TableCell>
                    <time className="origins-table__date" dateTime={row.addedAt}>
                      {date.format(new Date(row.addedAt))}
                    </time>
                    {row.addedBy ? (
                      <span className="origins-table__by"> by {row.addedBy}</span>
                    ) : null}
                  </TableCell>
                  <TableCell align="end">
                    <RemoveOriginButton id={row.id} origin={row.origin} />
                  </TableCell>
                </TableRow>
              ),
            )}
          </TableBody>
        </Table>
      </TableContainer>
      {fromDeployment ? (
        <p id={DEPLOYMENT_NOTE} className="origins-table__note">
          Origins from the deployment are set in its TRUSTED_ORIGINS setting and can't be changed
          here. Change them in the chart's values and deploy again.
        </p>
      ) : null}
    </div>
  );
}
