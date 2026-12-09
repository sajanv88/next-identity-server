import { describe, expect, it, vi } from "vitest";
import { createAddedOrigins } from "./trusted-origins";

function clock(start = 0) {
  let time = start;
  return { now: () => time, advance: (ms: number) => (time += ms) };
}

describe("the added origins' cache", () => {
  it("reads the database at most once every 30 seconds", async () => {
    const time = clock();
    const load = vi.fn(async () => ["https://a.example.com"]);
    const origins = createAddedOrigins(load, { now: time.now });

    expect(await origins.get()).toEqual(["https://a.example.com"]);
    time.advance(29_999);
    await origins.get();
    expect(load).toHaveBeenCalledTimes(1);
    time.advance(1);
    await origins.get();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shares one read between requests that arrive together", async () => {
    let finish: (origins: string[]) => void = () => {};
    const load = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          finish = resolve;
        }),
    );
    const origins = createAddedOrigins(load);
    const both = Promise.all([origins.get(), origins.get()]);
    finish(["https://a.example.com"]);
    expect(await both).toEqual([["https://a.example.com"], ["https://a.example.com"]]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("reads again at once after clear(), and a read from before can't put back the old list", async () => {
    const time = clock();
    let finishOld: (origins: string[]) => void = () => {};
    const load = vi
      .fn<() => Promise<string[]>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishOld = resolve;
          }),
      )
      .mockResolvedValueOnce(["https://new.example.com"]);
    const origins = createAddedOrigins(load, { now: time.now });

    const old = origins.get();
    origins.clear();
    expect(await origins.get()).toEqual(["https://new.example.com"]);
    finishOld(["https://old.example.com"]);
    await old;
    expect(await origins.get()).toEqual(["https://new.example.com"]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("keeps the last list while the database fails, and tries again after the TTL", async () => {
    const time = clock();
    const onError = vi.fn();
    const load = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce(["https://a.example.com"])
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce(["https://b.example.com"]);
    const origins = createAddedOrigins(load, { now: time.now, onError });

    await origins.get();
    time.advance(30_000);
    expect(await origins.get()).toEqual(["https://a.example.com"]);
    expect(onError).toHaveBeenCalledTimes(1);
    time.advance(10_000);
    expect(await origins.get()).toEqual(["https://a.example.com"]);
    expect(load).toHaveBeenCalledTimes(2);
    time.advance(20_000);
    expect(await origins.get()).toEqual(["https://b.example.com"]);
  });

  it("trusts nothing extra when the very first read fails", async () => {
    const origins = createAddedOrigins(() => Promise.reject(new Error("down")), {
      onError: () => {},
    });
    expect(await origins.get()).toEqual([]);
  });
});
