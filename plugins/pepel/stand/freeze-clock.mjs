// Freezes the page's clock at FIXED_NOW. runtime-shim.mjs imports this first, so
// it evaluates before the libraries bundled after it: `new Date()`, `Date.now()`
// and `Date()` all give the same instant in every run.
import { FIXED_NOW } from "./states.mjs";

const RealDate = Date;
globalThis.Date = new Proxy(RealDate, {
  construct: (target, args, newTarget) => Reflect.construct(target, args.length === 0 ? [FIXED_NOW] : args, newTarget),
  // `Date()` without `new` returns the current time as a string.
  apply: () => new RealDate(FIXED_NOW).toString(),
  get: (target, key) => (key === "now" ? () => FIXED_NOW : Reflect.get(target, key)),
});
