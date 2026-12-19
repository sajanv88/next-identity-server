import { describe, expect, it } from "vitest";
import { createTwoFactorDomains } from "./two-factor-domains";

const quiet = { onError: () => undefined };

describe("createTwoFactorDomains", () => {
  it("fails closed until a read has worked, then keeps the last good list", async () => {
    let down = true;
    let reads = 0;
    const domains = createTwoFactorDomains(async () => {
      reads += 1;
      if (down) throw new Error("database down");
      return ["acme.example"];
    }, quiet);

    await expect(domains.get()).rejects.toThrow("couldn't be read");
    await expect(domains.get()).rejects.toThrow("couldn't be read");
    expect(reads).toBe(2);

    down = false;
    expect(await domains.get()).toEqual(["acme.example"]);
    down = true;
    domains.clear();
    expect(await domains.get()).toEqual(["acme.example"]);
  });
});
