import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetRoomUnsent, forgetUnsent, readUnsent, saveUnsent } from "../../src/lib/chat-unsent";

class MemoryStorage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}

const msg = (clientId: string) => ({ clientId, body: `text ${clientId}`, replyToId: null });
let storage: MemoryStorage;
beforeEach(() => {
  storage = new MemoryStorage();
  vi.stubGlobal("window", { sessionStorage: storage });
});
afterEach(() => vi.unstubAllGlobals());

describe("unsent chat messages", () => {
  it("survive a refresh for the same account, chat and membership only", () => {
    saveUnsent("u1", "r1", "m1", [msg("a"), msg("b")]);
    expect(readUnsent("u1", "r1", "m1")).toEqual([msg("a"), msg("b")]);
    expect(readUnsent("u2", "r1", "m1")).toEqual([]);
    expect(readUnsent("u1", "r2", "m1")).toEqual([]);
    expect(readUnsent("u1", "r1", "m2")).toEqual([]);
  });

  it("go when sent, on leaving, and on sign-out", () => {
    storage.setItem("other", "kept");
    saveUnsent("u1", "r1", "m1", [msg("a")]);
    saveUnsent("u1", "r1", "m1", []);
    expect(storage.length).toBe(1);
    saveUnsent("u1", "r1", "m1", [msg("a")]);
    saveUnsent("u1", "r2", "m2", [msg("b")]);
    forgetRoomUnsent("u1", "r1");
    expect(readUnsent("u1", "r1", "m1")).toEqual([]);
    expect(readUnsent("u1", "r2", "m2")).toEqual([msg("b")]);
    saveUnsent("u2", "r1", "m1", [msg("c")]);
    forgetUnsent("u2");
    expect(readUnsent("u1", "r2", "m2")).toEqual([]);
    expect(readUnsent("u2", "r1", "m1")).toEqual([msg("c")]);
    forgetUnsent();
    expect(storage.length).toBe(1);
  });

  it("ignore damaged storage and work without any", () => {
    storage.setItem("dr-unsent:u1:r1:m1", "{oops");
    expect(readUnsent("u1", "r1", "m1")).toEqual([]);
    storage.setItem("dr-unsent:u1:r1:m1", JSON.stringify([{ clientId: 1 }, null, msg("a")]));
    expect(readUnsent("u1", "r1", "m1")).toEqual([msg("a")]);
    vi.stubGlobal("window", { get sessionStorage() { throw new Error("blocked"); } });
    expect(readUnsent("u1", "r1", "m1")).toEqual([]);
    expect(() => saveUnsent("u1", "r1", "m1", [msg("a")])).not.toThrow();
    expect(() => forgetUnsent()).not.toThrow();
  });
});
