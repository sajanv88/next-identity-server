import type { Route } from "next";

/** An account the browser remembers, as the picker shows it. Its session's id, never its token. */
export type PickerAccount = {
  sessionId: string;
  name: string;
  email: string;
  image: string | null;
};

export type SelectAccountPageContext =
  | { status: "invalid" }
  | { status: "expired"; restartUrl: string | undefined }
  | {
      status: "ready";
      clientName: string;
      /** The active account first. */
      accounts: PickerAccount[];
      /** The signed request, sent back with the choice. */
      oidcQuery: string;
      /** Sign-in for one more account, which then goes on with the request. */
      addAccountHref: Route;
    };

export type SelectAccountState =
  | { status: "choosing"; attempt: number }
  /** On its way to the app's redirect URI. */
  | { status: "leaving"; attempt: number; url: string };
