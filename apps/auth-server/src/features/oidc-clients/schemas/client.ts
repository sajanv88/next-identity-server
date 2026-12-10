import * as v from "valibot";
import { type ParseResult, parseForm } from "@/shared/validation/field-errors";

/**
 * Public: a browser or mobile app, no secret, PKCE only. Confidential: a server, with a secret.
 * Service: no one signs in; it calls APIs as itself with client credentials and a secret.
 */
export const CLIENT_KINDS = ["public", "confidential", "service"] as const;

/** The kinds that sign people in, and so have redirect URIs. */
export const APP_KINDS = ["public", "confidential"] as const;

export const MAX_REDIRECT_URIS = 10;

/** The redirect URIs typed into the textarea: one per line, blank lines ignored. */
export function redirectUriLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** An absolute http(s) address without a fragment (RFC 6749 3.1.2). */
function isRedirectUri(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (url.protocol === "https:" || url.protocol === "http:") && !value.includes("#");
}

const NameSchema = v.pipe(
  v.string("Give the app a name."),
  v.trim(),
  v.nonEmpty("Give the app a name."),
  v.maxLength(100, "Keep the name under 100 characters."),
);

const RedirectUrisSchema = v.pipe(
  v.string("Add at least one redirect URI."),
  v.transform(redirectUriLines),
  v.minLength(1, "Add at least one redirect URI."),
  v.maxLength(MAX_REDIRECT_URIS, `Add at most ${MAX_REDIRECT_URIS} redirect URIs.`),
  v.check(
    (uris) => uris.every(isRedirectUri),
    "Write each one in full, like https://app.example.com/callback, without a # part.",
  ),
);

/** Picked checkboxes: each value once, at most as many as can be configured. */
const PickedSchema = v.pipe(
  v.array(v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(500))),
  v.maxLength(100),
  v.transform((values) => [...new Set(values)]),
);

const ScopesForServiceSchema = v.pipe(
  PickedSchema,
  v.minLength(1, "A service needs at least one API scope: its tokens carry nothing else."),
);

/** An app that signs people in. */
const CreateAppSchema = v.object({
  name: NameSchema,
  kind: v.picklist(APP_KINDS, "Choose the kind of client."),
  redirectUris: RedirectUrisSchema,
  apis: PickedSchema,
  scopes: PickedSchema,
});

/** A service: client credentials, no redirect URIs. */
const CreateServiceSchema = v.object({
  name: NameSchema,
  kind: v.literal("service"),
  apis: PickedSchema,
  scopes: ScopesForServiceSchema,
});

export type CreateClientInput =
  | v.InferOutput<typeof CreateAppSchema>
  | v.InferOutput<typeof CreateServiceSchema>;
export type CreateClientField = "name" | "kind" | "redirectUris" | "apis" | "scopes";

/** The form's values: a service's schema for a service, an app's for anything else. */
export function parseCreateClient(
  values: Record<string, unknown>,
): ParseResult<CreateClientInput, CreateClientField> {
  return values.kind === "service"
    ? parseForm(CreateServiceSchema, values)
    : parseForm(CreateAppSchema, values);
}

/** The order the fields appear in, for moving focus to the first one that's wrong. */
export const CREATE_CLIENT_FIELDS = ["name", "kind", "redirectUris", "apis", "scopes"] as const;

/** Clients on one page of the admin list. */
export const CLIENTS_PER_PAGE = 10;

export const ClientIdSchema = v.pipe(v.string(), v.trim(), v.nonEmpty(), v.maxLength(200));

/** Editing an app: its name, redirect URIs and APIs. Its kind stays: that would change its secret. */
const UpdateAppSchema = v.object({
  clientId: ClientIdSchema,
  name: NameSchema,
  redirectUris: RedirectUrisSchema,
  apis: PickedSchema,
  scopes: PickedSchema,
});

/** Editing a service: its name and APIs. */
const UpdateServiceSchema = v.object({
  clientId: ClientIdSchema,
  name: NameSchema,
  apis: PickedSchema,
  scopes: ScopesForServiceSchema,
});

export type UpdateClientInput =
  | v.InferOutput<typeof UpdateAppSchema>
  | v.InferOutput<typeof UpdateServiceSchema>;
export type UpdateClientField = "name" | "redirectUris" | "apis" | "scopes";

/** The edit form's values, read by the client's kind as it's stored, never as the form says. */
export function parseUpdateClient(
  kind: (typeof CLIENT_KINDS)[number],
  values: unknown,
): ParseResult<UpdateClientInput, UpdateClientField | "clientId"> {
  return kind === "service"
    ? parseForm(UpdateServiceSchema, values)
    : parseForm(UpdateAppSchema, values);
}

export const UPDATE_CLIENT_FIELDS = ["name", "redirectUris", "apis", "scopes"] as const;
