// «Идёт запрос»: the client counts its requests in flight in one place, so the shell can say «Обновляется…» for any
// screen. A failed request is over too.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createInFlight } from "../../src/adapters/bb/client/in-flight.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

test("a request is counted while it runs and its result is passed on", async () => {
  const flight = createInFlight();
  const seen: number[] = [];
  flight.subscribe(() => seen.push(flight.count()));
  const answer = deferred<string>();
  const result = flight.track(() => answer.promise);
  assert.equal(flight.count(), 1);
  answer.resolve("готово");
  assert.equal(await result, "готово");
  assert.equal(flight.count(), 0);
  assert.deepEqual(seen, [1, 0]);
});

test("two requests at once are two, and the count falls as each ends", async () => {
  const flight = createInFlight();
  const first = deferred<void>();
  const second = deferred<void>();
  const a = flight.track(() => first.promise);
  const b = flight.track(() => second.promise);
  assert.equal(flight.count(), 2);
  first.resolve();
  await a;
  assert.equal(flight.count(), 1);
  second.resolve();
  await b;
  assert.equal(flight.count(), 0);
});

test("a failed request is over: the count falls and the error reaches the caller", async () => {
  const flight = createInFlight();
  const answer = deferred<void>();
  const result = flight.track(() => answer.promise);
  answer.reject(new Error("отказ"));
  await assert.rejects(result, /отказ/u);
  assert.equal(flight.count(), 0);
});

test("a listener that left hears nothing more", async () => {
  const flight = createInFlight();
  let calls = 0;
  const leave = flight.subscribe(() => { calls++; });
  leave();
  await flight.track(async () => undefined);
  assert.equal(calls, 0);
});
