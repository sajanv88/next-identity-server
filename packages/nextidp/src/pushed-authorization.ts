import * as v from "valibot";
import { IdpError } from "./errors.js";
import type { Http } from "./http.js";
import { authenticate, type Client, oauthError } from "./tokens.js";

// Pushed authorization requests (RFC 9126): a sign-in's parameters posted to the auth server
// first, from this server, so the browser carries only client_id and a request_uri.

const PushedRequestSchema = v.object({
  request_uri: v.pipe(v.string(), v.nonEmpty()),
  expires_in: v.number(),
});

/**
 * Posts the authorization request's parameters, authenticated as at the token endpoint (Basic
 * for a confidential client, client_id in the body for a public one), and returns the
 * request_uri. One attempt, no retries: a request_uri works once, for 60 seconds on
 * Next-Identity Server, so it's asked for at the moment of the redirect.
 */
export async function pushAuthorizationRequest(
  http: Http,
  endpoint: string,
  client: Client,
  parameters: URLSearchParams,
): Promise<string> {
  const form = new URLSearchParams(parameters);
  // authenticate() puts client_id in the body for a public client; a confidential one sends
  // it in Basic, and the pushed parameters keep their own copy.
  const headers = authenticate(client, form);
  let answer: Awaited<ReturnType<Http["postForm"]>>;
  try {
    answer = await http.postForm(endpoint, form, headers);
  } catch (cause) {
    throw new IdpError("pushed_authorization_failed", "The PAR endpoint didn't answer.", { cause });
  }
  if (!answer.ok) {
    throw new IdpError(
      "pushed_authorization_failed",
      `The PAR endpoint refused: ${oauthError(answer.data) ?? answer.status}.`,
      { status: answer.status },
    );
  }
  const parsed = v.safeParse(PushedRequestSchema, answer.data);
  if (!parsed.success) {
    throw new IdpError("pushed_authorization_failed", "The PAR endpoint's answer isn't valid.");
  }
  return parsed.output.request_uri;
}
