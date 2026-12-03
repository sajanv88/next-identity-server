import { describe, expect, it } from "vitest";
import { fieldsOf, text, texts } from "./form-data";

function form(entries: [string, string | Blob][]): FormData {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

describe("form data", () => {
  it("takes strings only, the last value of a name winning", () => {
    const data = form([
      ["email", "first@example.com"],
      ["email", "last@example.com"],
      ["avatar", new Blob(["x"])],
    ]);
    expect(fieldsOf(data)).toEqual({ email: "last@example.com" });
    expect(text(data, "avatar")).toBe("");
    expect(texts(data, ["email", "missing"])).toEqual({ email: "first@example.com", missing: "" });
  });

  it("keeps a field named __proto__ as a field, never the object's prototype", () => {
    const fields = fieldsOf(form([["__proto__", "polluted"]]));
    expect(Object.getPrototypeOf(fields)).toBe(Object.prototype);
    expect(Object.hasOwn(fields, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
