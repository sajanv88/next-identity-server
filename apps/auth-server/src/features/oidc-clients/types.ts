import type { ClientOrigin } from "@repo/db";
import type { FieldErrors } from "@/shared/validation/field-errors";
import type { PageWindow } from "@/shared/validation/paging";
import type { CLIENT_KINDS, CreateClientField, UpdateClientField } from "./schemas/client";
import type { CreateRegistrationTokenField } from "./schemas/registration-token";

export type ClientKind = (typeof CLIENT_KINDS)[number];

/** An API the form offers: one of OAUTH_RESOURCES, or the management API. */
export type ApiOption = { identifier: string; mcp: boolean; management: boolean };

/** An API scope the form offers: one of OAUTH_API_SCOPES, or a management one. */
export type ScopeOption = { name: string; management: boolean };

/** Every API and API scope the server offers now, for the create and edit forms. */
export type ApiChoices = { apis: ApiOption[]; scopes: ScopeOption[] };

/** One page of the admin list. `page` is the one shown, which is at most `pageCount`. */
export type ClientsPage = PageWindow & { clients: ClientRow[] };

/** A row of the client list: what an admin needs to see, never the secret. */
export type ClientRow = {
  /** The row's id, for its page. */
  id: string;
  clientId: string;
  name: string;
  kind: ClientKind;
  redirectUris: string[];
  disabled: boolean;
  /**
   * Who made it: an admin, or the client itself, through its Client ID Metadata Document or a
   * dynamic registration. One that registered itself owns its name and redirect URIs, so it
   * can only be disabled or enabled here.
   */
  origin: ClientOrigin;
  /**
   * What it may trade tokens for (RFC 8693), from provisioning: shown, not edited here.
   * Each as "from → to, to (scopes)".
   */
  tokenExchange: string[];
  /** The APIs (resource identifiers) it may ask tokens for. */
  apis: string[];
  /** The API scopes it may ask for, beside the OpenID Connect ones. */
  scopes: string[];
  /**
   * Made by `pnpm clients:provision`, which writes it whole on every run: changed in the file,
   * not here.
   */
  provisioned: boolean;
  /** ISO 8601. */
  createdAt: string;
};

/** What an app is configured with. The secret is there once, right after it's made. */
export type ClientCredentials = {
  name: string;
  clientId: string;
  clientSecret?: string | undefined;
};

/** What went wrong with a request to the plugin, in words for the screen to choose. */
export type ClientProblem =
  | "invalid-redirect-uri"
  | "not-found"
  | "not-confidential"
  /** The plugin refused this admin: a client that isn't the admins' (registered another way). */
  | "not-allowed"
  /** Made by the provisioning file, which would undo a change made here. */
  | "provisioned"
  | "failed";

export type ClientResult<T> = { ok: true; value: T } | { ok: false; problem: ClientProblem };

/** The values typed into the create form, sent back so a failed attempt keeps them. */
export type CreateClientValues = {
  name: string;
  kind: string;
  redirectUris: string;
  apis: string[];
  scopes: string[];
};

export type CreateClientState =
  | {
      status: "editing";
      values: CreateClientValues;
      errors?: FieldErrors<CreateClientField> | undefined;
      formError?: string | undefined;
      /** Changes with every answer, so the form takes the values back even when they're equal. */
      attempt: number;
    }
  | { status: "created"; credentials: ClientCredentials };

/** An initial access token as the admin screen lists it: never the token, which isn't kept. */
export type RegistrationTokenRow = {
  id: string;
  name: string;
  registrations: number;
  maxRegistrations: number;
  /** Whether it still registers clients, and if not, why. */
  status: "active" | "expired" | "used-up";
  /** ISO 8601. */
  expiresAt: string;
  /** ISO 8601, or null when it has registered nothing. */
  lastUsedAt: string | null;
};

/** The values typed into the new token form, sent back so a failed attempt keeps them. */
export type CreateRegistrationTokenValues = {
  name: string;
  lifetime: string;
  maxRegistrations: string;
};

export type CreateRegistrationTokenState =
  | {
      status: "editing";
      values: CreateRegistrationTokenValues;
      errors?: FieldErrors<CreateRegistrationTokenField> | undefined;
      formError?: string | undefined;
      attempt: number;
    }
  /** The token, shown this once. */
  | { status: "created"; name: string; token: string; expiresAt: string };

/** The values typed into the edit form, sent back so a failed attempt keeps them. */
export type UpdateClientValues = {
  name: string;
  redirectUris: string;
  apis: string[];
  scopes: string[];
};

export type UpdateClientState =
  | {
      status: "editing";
      values: UpdateClientValues;
      errors?: FieldErrors<UpdateClientField> | undefined;
      formError?: string | undefined;
      attempt: number;
    }
  /** Saved: the dialog closes and the list shows the new values. */
  | { status: "saved"; name: string; attempt: number };
