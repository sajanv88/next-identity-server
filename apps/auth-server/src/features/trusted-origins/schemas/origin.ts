import * as v from "valibot";

const ORIGIN_MESSAGE =
  "Enter an origin: https://, the host, and a port if it has one, such as https://app.example.com. No path and no wildcard.";

/**
 * Whether `value` is a bare http(s) origin: scheme, host and an optional port, with nothing
 * after them but an optional slash. A wildcard isn't a host, so it never passes.
 */
function isOrigin(value: string): boolean {
  if (/[*?#]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/"
  );
}

export const AddOriginSchema = v.object({
  origin: v.pipe(
    v.string(ORIGIN_MESSAGE),
    v.trim(),
    v.nonEmpty(ORIGIN_MESSAGE),
    // A host's case doesn't matter, and the URL parser would lower it anyway.
    v.toLowerCase(),
    v.check(isOrigin, ORIGIN_MESSAGE),
    // The form Better Auth compares: what `new URL(x).origin` writes (no default port, no slash).
    v.transform((value) => new URL(value).origin),
  ),
  label: v.pipe(
    v.string(),
    v.trim(),
    v.maxLength(80, "Keep the label under 80 characters."),
    v.transform((label) => (label === "" ? null : label)),
  ),
});

export type AddOriginInput = v.InferOutput<typeof AddOriginSchema>;
export type AddOriginField = keyof AddOriginInput;

/** The order the fields appear in, for moving focus to the first one that's wrong. */
export const ADD_ORIGIN_FIELDS = ["origin", "label"] as const satisfies readonly AddOriginField[];

export const OriginIdSchema = v.pipe(v.string(), v.uuid());
