/** One thing an app asks for, in words. */
export type ScopeItem = { scope: string; title: string; description: string };

/** What the consent page's query turned out to be, before the session and the client. */
export type ConsentRequest =
  /** Not an authorization request this server signed: nothing to resume. */
  | { status: "invalid" }
  /** Signed here, but older than 10 minutes (or altered): start the request again. */
  | { status: "expired"; restartUrl: string | undefined }
  | {
      status: "valid";
      clientId: string;
      scopes: ScopeItem[];
      /** The redirect URI the signature vouches for. */
      redirectUri: string | null;
      restartUrl: string | undefined;
    };

/** Where the browser goes back to after the answer (server/destination.ts). */
export type ReturnDestination =
  | { kind: "site"; host: string }
  | { kind: "this-device"; host: string }
  | { kind: "app"; scheme: string };

/**
 * How an app the administrators didn't add came to be here: its Client ID Metadata Document
 * (on this host), or a dynamic registration, which names no host at all.
 */
export type SelfRegistration = { kind: "document"; host: string } | { kind: "registration" };

export type ConsentPageContext =
  | { status: "invalid" }
  | { status: "expired"; restartUrl: string | undefined }
  | {
      status: "ready";
      clientName: string;
      scopes: ScopeItem[];
      /** Where the answer sends the browser, shown for every app. */
      returnTo: ReturnDestination | undefined;
      /**
       * For an app that registered itself: how. Its name is its own claim, so the screen says
       * the administrators didn't add it.
       */
      selfRegistered: SelfRegistration | undefined;
      /** Who is giving consent. */
      email: string;
      /** For starting again if the request expires while the page is open. */
      restartUrl: string | undefined;
      /** The signed request, sent back with the answer. */
      oidcQuery: string;
    };

export type ConsentState =
  | { status: "deciding"; attempt: number; problem?: ConsentProblem | undefined }
  /** Answered: the browser is on its way back to the app, at its redirect URI. */
  | { status: "leaving"; attempt: number; url: string };

import type { ErrorKey } from "@/shared/i18n/messages";

/** A refused answer, as the server decided it. */
export type ConsentRefusal = { kind: "message"; message: ErrorKey } | { kind: "expired" };

/** As the form shows it: a message in the page's language. */
export type ConsentProblem = { kind: "message"; text: string } | { kind: "expired" };
