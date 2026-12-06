import { expect, it } from "vitest";
import { createThreadLease } from "./approval-form.ts";

it("one lease per thread, released once, and visible before acquiring", () => {
  const lease = createThreadLease();
  expect(lease.isBusy("th1")).toBe(false);
  const release = lease("th1")!;
  expect(lease.isBusy("th1")).toBe(true);
  expect(lease("th1")).toBeUndefined();
  expect(lease("th2")).toBeTypeOf("function");
  release();
  release();
  expect(lease.isBusy("th1")).toBe(false);
  expect(lease("th1")).toBeTypeOf("function");
});
