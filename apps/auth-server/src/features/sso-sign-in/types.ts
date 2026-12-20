import type { Route } from "next";
import type { Dictionary } from "@/shared/i18n/dictionaries";

/** A key of ssoSignIn.problems. */
export type SsoProblem = keyof Dictionary["ssoSignIn"]["problems"];

/** What /login/sso hands its form and links: plain values, so they cross to the client. */
export type SsoSignInContext = {
  /** Better Auth's signed authorization query, when an app sent the browser here. */
  oidcQuery: string;
  /** Where to land after the company's sign-in, outside an app's flow (already made safe). */
  returnTo: string;
  /** Unset when the email's company requires its own sign-in. */
  loginHref?: Route | undefined;
  /** The app's `login_hint`, to start the email field with. */
  email: string;
  /** Better Auth sent the browser back here with ?error=. */
  problem?: SsoProblem | undefined;
};

export type SsoSignInState =
  | {
      status: "editing";
      attempt: number;
      email: string;
      error?: string | undefined;
      formError?: string | undefined;
    }
  /** On the way to the company's own sign-in page. */
  | { status: "leaving"; attempt: number; url: string; providerName: string };

export type OrganizationSignInContext = {
  name: string;
  oidcQuery: string;
  /** It has a provider that can sign people in now. */
  signIn: boolean;
};

export type OrganizationSignInState =
  | { status: "idle"; attempt: number }
  | { status: "failed"; attempt: number; message: string }
  | { status: "leaving"; attempt: number; url: string; providerName: string };
