export type SelectAccountPageContext =
  | { status: "invalid" }
  | { status: "expired"; restartUrl: string | undefined }
  | {
      status: "ready";
      clientName: string;
      account: { name: string; email: string; image: string | null };
      /** The signed request, sent back with the choice. */
      oidcQuery: string;
    };

export type SelectAccountState =
  | { status: "choosing"; attempt: number }
  /** On its way to the app's redirect URI. */
  | { status: "leaving"; attempt: number; url: string };
