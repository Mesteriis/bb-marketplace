// Browser implementation of the visibility port (T1233): a property of the document, not a surface of the host.
import type { VisibilityPort } from "../ports.ts";

export function browserVisibility(): VisibilityPort | undefined {
  if (typeof document === "undefined") return undefined;
  return {
    isVisible: () => document.visibilityState !== "hidden",
    onChange(fn) {
      document.addEventListener("visibilitychange", fn);
      return () => document.removeEventListener("visibilitychange", fn);
    },
  };
}
