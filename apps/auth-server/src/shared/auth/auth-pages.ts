import type { Route } from "next";

export const AUTH_PAGES = {
  login: "/login",
  signup: "/signup",
  verifyEmail: "/verify-email",
  forgotPassword: "/forgot-password",
  resetPassword: "/reset-password",
  magicLink: "/magic-link",
  sso: "/login/sso",
  twoFactor: "/two-factor",
  consent: "/consent",
  selectAccount: "/select-account",
  accountDeleted: "/account-deleted",
} as const;

export type AuthPage = keyof typeof AUTH_PAGES;

/** In a sign-in page's query: someone signed in is adding another account (adding-account.ts). */
export const ADD_ACCOUNT = ["add", "1"] as const;

/**
 * A link to an auth page, with an optional query. Typed routes only know a page once it
 * exists, and these pages ship one feature at a time, so the one cast to Route is here.
 */
export function authPageHref(page: AuthPage, query?: URLSearchParams | string): Route {
  const search = query === undefined ? "" : String(query).replace(/^\?/, "");
  return (search ? `${AUTH_PAGES[page]}?${search}` : AUTH_PAGES[page]) as Route;
}
