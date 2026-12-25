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
import { clientPath } from "../../paths";
import type { ApiChoices, ClientKind, ClientRow } from "../../types";
import { ClientActions } from "../client-actions/client-actions";
import { CopyClientId } from "../copy-client-id/copy-client-id";
import "./clients-table.scss";

/** The table's headings, in order; the loading skeleton shows the same. */
export const CLIENT_COLUMNS = [
  "Name",
  "Client ID",
  "Kind",
  "Redirect URIs",
  "APIs",
  "Created",
  "Actions",
] as const;

export const KINDS: Record<ClientKind, { label: string; intent: "neutral" | "primary" }> = {
  public: { label: "Public", intent: "neutral" },
  confidential: { label: "Confidential", intent: "primary" },
  // Nobody signs in to it: set apart from the apps by its outline.
  service: { label: "Service", intent: "primary" },
};

const created = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

/** The clients, newest first. */
export function ClientsTable({ clients, choices }: { clients: ClientRow[]; choices: ApiChoices }) {
  return (
    <TableContainer aria-label="OIDC clients">
      <Table>
        <TableCaption visuallyHidden>OIDC clients, newest first</TableCaption>
        <TableHeader>
          <TableRow>
            {CLIENT_COLUMNS.map((column) => (
              <TableHead key={column} align={column === "Actions" ? "end" : "start"}>
                {column}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {clients.map((client) => (
            <TableRow key={client.clientId}>
              <TableCell rowHeader>
                <Link href={clientPath(client.id)} className="clients-table__name">
                  {client.name}
                </Link>
                {client.origin === "metadata-document" ? (
                  <Badge variant="outline" title="An MCP client's own metadata document">
                    Discovered
                  </Badge>
                ) : null}
                {client.origin === "registration" ? (
                  <Badge variant="outline" title="An MCP client that registered itself">
                    Registered
                  </Badge>
                ) : null}
                {client.provisioned ? (
                  <Badge
                    variant="outline"
                    title="Managed by the provisioning file: change it there"
                  >
                    Provisioned
                  </Badge>
                ) : null}
                {client.tokenExchange.length > 0 ? (
                  <Badge
                    variant="outline"
                    intent="primary"
                    title={`Exchanges tokens: ${client.tokenExchange.join("; ")}`}
                  >
                    Token exchange
                  </Badge>
                ) : null}
                {client.disabled ? (
                  <Badge intent="warning" variant="outline">
                    Disabled
                  </Badge>
                ) : null}
              </TableCell>
              <TableCell>
                <CopyClientId clientId={client.clientId} name={client.name} />
              </TableCell>
              <TableCell>
                <Badge
                  intent={KINDS[client.kind].intent}
                  {...(client.kind === "service" ? { variant: "outline" as const } : {})}
                >
                  {KINDS[client.kind].label}
                </Badge>
              </TableCell>
              <TableCell>
                {client.redirectUris.length > 0 ? (
                  <ul className="clients-table__uris">
                    {client.redirectUris.map((uri) => (
                      <li key={uri} className="clients-table__code" title={uri}>
                        {uri}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="clients-table__none">None</span>
                )}
              </TableCell>
              <TableCell>
                {client.apis.length > 0 || client.scopes.length > 0 ? (
                  <ul className="clients-table__uris">
                    {client.apis.map((api) => (
                      <li key={api} className="clients-table__code" title={api}>
                        {api}
                      </li>
                    ))}
                    {client.scopes.length > 0 ? (
                      <li className="clients-table__scopes">{client.scopes.join(" ")}</li>
                    ) : null}
                  </ul>
                ) : (
                  <span className="clients-table__none">None</span>
                )}
              </TableCell>
              <TableCell>
                <time className="clients-table__date" dateTime={client.createdAt}>
                  {created.format(new Date(client.createdAt))}
                </time>
              </TableCell>
              <TableCell align="end">
                <ClientActions client={client} choices={choices} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
