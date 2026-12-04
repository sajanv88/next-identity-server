import type { AdminProblem, RequestProblem } from "./types";

/** Why an admin action didn't happen, in words an admin can act on. */
export const ADMIN_PROBLEMS: Record<AdminProblem, string> = {
  "not-found": "That account no longer exists. Go back to the list.",
  self: "You can't do that to your own account. Ask another admin.",
  "not-allowed": "Your admin session has ended. Sign in again.",
  failed: "The server couldn't do that. The reason is in its log.",
};

/** Why an admin's decision on a service's request didn't go through. */
export const REQUEST_PROBLEMS: Record<RequestProblem, string> = {
  ...ADMIN_PROBLEMS,
  "not-found": "That request no longer exists: its account was deleted.",
  self: "This request is about your own account. Ask another admin to decide it.",
  decided: "Another admin decided this request already, or it expired.",
  "admin-account":
    "This account is an admin's now, and a service can't act on it. Deny the request.",
  "service-gone": "The service that asked is deleted or disabled. Deny the request.",
  "until-passed": "The account was to be disabled only until now. Deny the request.",
  "not-disabled": "The account isn't disabled any more. Deny the request.",
  "disabled-by-admin":
    "An admin disabled this account on the admin pages. Enable it there if you mean to, and deny the request.",
};
