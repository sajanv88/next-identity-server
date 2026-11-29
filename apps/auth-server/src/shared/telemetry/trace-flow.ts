import "server-only";
import type { Attributes } from "@opentelemetry/api";
import { unstable_rethrow } from "next/navigation";
import { type AuthFlow, traceStep } from "./trace-step";

export { type AuthFlow, outcomeOf } from "./trace-step";

/** Next's redirect() and notFound() throw to stop rendering: that's a way out, not a failure. */
function isNextControlFlow(error: unknown): boolean {
  try {
    unstable_rethrow(error);
    return false;
  } catch {
    return true;
  }
}

/**
 * Runs one step of a server action's flow in its own span (`traceStep`), with Next's
 * redirect() and notFound() counted as the outcome "redirect", not as errors. Code that
 * `createAuth` runs (a Better Auth endpoint or grant) uses `traceStep` instead: the seed and
 * provisioning bundles load it in plain Node, without Next.
 */
export function traceFlow<T>(
  flow: AuthFlow,
  run: () => Promise<T>,
  attributes: Attributes = {},
): Promise<T> {
  return traceStep(flow, run, attributes, isNextControlFlow);
}
