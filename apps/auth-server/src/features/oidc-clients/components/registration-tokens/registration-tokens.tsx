import { KeyIcon } from "@nuvui/icons";
import {
  Badge,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@nuvui/react";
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
import { listRegistrationTokensForAdmin } from "../../server/registration-tokens";
import type { RegistrationTokenRow } from "../../types";
import { CreateRegistrationTokenDialog } from "../create-registration-token-dialog/create-registration-token-dialog";
import { RevokeTokenButton } from "./revoke-token-button";
import "./registration-tokens.scss";

const COLUMNS = ["Name", "Clients registered", "Expires", "Last used", "Actions"] as const;

const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

const STATUS: Record<Exclude<RegistrationTokenRow["status"], "active">, string> = {
  expired: "Expired",
  "used-up": "Used up",
};

function TokensTable({ tokens }: { tokens: RegistrationTokenRow[] }) {
  return (
    <TableContainer aria-label="Registration tokens">
      <Table>
        <TableCaption visuallyHidden>Registration tokens, newest first</TableCaption>
        <TableHeader>
          <TableRow>
            {COLUMNS.map((column) => (
              <TableHead
                key={column}
                align={column === "Actions" || column === "Clients registered" ? "end" : "start"}
              >
                {column}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {tokens.map((token) => (
            <TableRow key={token.id}>
              <TableCell rowHeader>
                <span className="registration-tokens__name">{token.name}</span>
                {token.status === "active" ? null : (
                  <Badge intent="warning" variant="outline">
                    {STATUS[token.status]}
                  </Badge>
                )}
              </TableCell>
              <TableCell align="end">
                {token.registrations} of {token.maxRegistrations}
              </TableCell>
              <TableCell>
                <time className="registration-tokens__date" dateTime={token.expiresAt}>
                  {date.format(new Date(token.expiresAt))}
                </time>
              </TableCell>
              <TableCell>
                {token.lastUsedAt ? (
                  <time className="registration-tokens__date" dateTime={token.lastUsedAt}>
                    {date.format(new Date(token.lastUsedAt))}
                  </time>
                ) : (
                  "Never"
                )}
              </TableCell>
              <TableCell align="end">
                <RevokeTokenButton id={token.id} name={token.name} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

/**
 * The initial access tokens MCP clients register with, when CLIENT_REGISTRATION is "token".
 * Checks the admin session itself.
 */
export async function RegistrationTokens() {
  const tokens = await listRegistrationTokensForAdmin();
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>Registration tokens</h2>
        </CardTitle>
        <CardDescription>
          MCP clients register themselves here only with one of these. Give one to whoever sets a
          client up; it registers clients until it expires or reaches its number.
        </CardDescription>
        <CardAction>
          <CreateRegistrationTokenDialog />
        </CardAction>
      </CardHeader>
      <CardContent>
        {tokens.length > 0 ? (
          <TokensTable tokens={tokens} />
        ) : (
          <Empty>
            <EmptyMedia>
              <KeyIcon />
            </EmptyMedia>
            <EmptyTitle asChild>
              <h3>No registration tokens</h3>
            </EmptyTitle>
            <EmptyDescription>
              Until there's one, no MCP client can register itself. Clients you add above work as
              they always have.
            </EmptyDescription>
          </Empty>
        )}
      </CardContent>
    </Card>
  );
}
