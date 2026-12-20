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

    await expect(domains.get()).rejects.toThrow("database down");
    await expect(domains.get()).rejects.toThrow("database down");
    expect(reads).toBe(2);

    down = false;
    expect(await domains.get()).toEqual(["acme.example"]);
    down = true;
    domains.clear();
    expect(await domains.get()).toEqual(["acme.example"]);
  });

  it("stays closed when a change clears it while its first read is on the way", async () => {
    let answer: (domains: string[]) => void = () => undefined;
    let fail = false;
    const domains = createTwoFactorDomains(
      () =>
        fail
          ? Promise.reject(new Error("database down"))
          : new Promise<string[]>((resolve) => {
              answer = resolve;
            }),
      quiet,
    );
    const first = domains.get();
    domains.clear();
    answer(["acme.example"]);
    expect(await first).toEqual(["acme.example"]);
    fail = true;
    await expect(domains.get()).rejects.toThrow("database down");
  });
});
