import * as v from "valibot";

// Who may exchange what (RFC 8693, token-exchange.ts): a client's policy, kept in its metadata
// under `token_exchange` and written by provisioning. Apart from the grant so the
// provisioning script can check a file against it without the server's telemetry.

export const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
export const ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";

/** The most clients a token can pass through: `act` nested at most this deep. */
export const MAX_ACTOR_DEPTH = 3;

const Identifier = v.pipe(v.string(), v.nonEmpty(), v.maxLength(500));

/** One rule: tokens for `from` may become tokens for any of `to`, with these scopes at most. */
const ExchangeRuleSchema = v.object({
  from: Identifier,
  to: v.pipe(v.array(Identifier), v.minLength(1), v.maxLength(20)),
  scopes: v.pipe(v.array(v.pipe(v.string(), v.nonEmpty())), v.minLength(1), v.maxLength(50)),
});

export const TokenExchangePolicySchema = v.pipe(v.array(ExchangeRuleSchema), v.maxLength(20));

export type TokenExchangePolicy = v.InferOutput<typeof TokenExchangePolicySchema>;

/** The metadata key the policy is kept under. */
export const POLICY_KEY = "token_exchange";

/** A client's policy, from its metadata. Anything unreadable is no policy: nothing allowed. */
export function tokenExchangePolicyOf(metadata: unknown): TokenExchangePolicy {
  let value: unknown = metadata;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (typeof value !== "object" || value === null) return [];
  const parsed = v.safeParse(
    TokenExchangePolicySchema,
    (value as Record<string, unknown>)[POLICY_KEY],
  );
  return parsed.success ? parsed.output : [];
}
