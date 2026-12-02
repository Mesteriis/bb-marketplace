import { describe, expect, it, vi } from "vitest";
import { BANNER_PREF_EVENT, bannerHidden, setBannerHidden } from "./banner-pref.ts";

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), data };
}

describe("banner-pref: the owner's choice to hide the corner notice", () => {
  it("is shown by default and when the storage is missing or broken", () => {
    expect(bannerHidden(memory())).toBe(false);
    expect(bannerHidden(undefined)).toBe(false);
    expect(bannerHidden({ getItem: () => { throw new Error("denied"); } })).toBe(false);
    expect(bannerHidden(memory({ "remote-hub.agent-banner.hidden": "maybe" }))).toBe(false);
  });

  it("hiding and showing again is remembered and announced to the open views", () => {
    const store = memory();
    const target = new EventTarget();
    const heard = vi.fn();
    target.addEventListener(BANNER_PREF_EVENT, heard);
    setBannerHidden(true, store, target);
    expect(bannerHidden(store)).toBe(true);
    expect(store.data.get("remote-hub.agent-banner.hidden")).toBe("1");
    setBannerHidden(false, store, target);
    expect(bannerHidden(store)).toBe(false);
    expect(store.data.has("remote-hub.agent-banner.hidden")).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
