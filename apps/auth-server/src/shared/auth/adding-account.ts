import "server-only";
import { env } from "@/shared/config/env";
import { ADD_ACCOUNT as ADD } from "./auth-pages";

/**
 * `add=1` on a sign-in page: someone signed in is adding another account (ACCOUNT_PICKER), so
 * the page shows its form instead of sending them on. Not part of an app's signed request, which
 * wouldn't verify with it, so it's taken off the query first.
 */
export function addingAccount<T extends Record<string, string | string[] | undefined>>(
  searchParams: T,
): { query: Omit<T, "add">; adding: boolean } {
  const { [ADD[0]]: add, ...query } = searchParams;
  return { query, adding: env().accountPicker && add === ADD[1] };
}

/** A sign-in page's query that keeps adding an account, for links between those pages. */
export function keepAdding(carry: string, adding: boolean): string {
  if (!adding) return carry;
  return carry ? `${carry}&${ADD.join("=")}` : ADD.join("=");
}
