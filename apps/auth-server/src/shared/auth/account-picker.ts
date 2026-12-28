import { AUTH_PAGES } from "./auth-pages";

/**
 * The OAuth plugin's account picker, only with ACCOUNT_PICKER. Without it the plugin refuses
 * `prompt=select_account`. Only an app that asks gets the page.
 */
export function selectAccountOptions(enabled: boolean) {
  return enabled
    ? { selectAccount: { page: AUTH_PAGES.selectAccount, shouldRedirect: () => false } }
    : {};
}
