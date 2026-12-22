import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { connectTdJson, type TdObject } from "../src/adapters/bb/tdjson.ts";
import { createPerfStats } from "../src/core/perf.ts";

// A stand-in for libtdjson that answers every request with the request itself.
const fakeTdlib = `
#include <pthread.h>
#include <string.h>
#include <unistd.h>
static char queue[64][1024], current[1024];
static int head, tail;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
int td_create_client_id(void) { return 1; }
const char *td_execute(const char *request) { return 0; }
void td_send(int client, const char *request) {
  if (strstr(request, "getSilence")) return;
  pthread_mutex_lock(&lock);
  if (strstr(request, "\\"close\\""))
    request = "{\\"@type\\":\\"updateAuthorizationState\\",\\"authorization_state\\":{\\"@type\\":\\"authorizationStateClosed\\"}}";
  strncpy(queue[tail % 64], request, 1023);
  queue[tail % 64][strcspn(queue[tail % 64], "\\n")] = 0;
  tail++;
  pthread_mutex_unlock(&lock);
}
const char *td_receive(double timeout) {
  for (int i = 0; i < 100; i++) {
    pthread_mutex_lock(&lock);
    if (head < tail) {
      strcpy(current, queue[head++ % 64]);
      pthread_mutex_unlock(&lock);
      return current;
    }
    pthread_mutex_unlock(&lock);
    usleep(1000);
  }
  return 0;
}
`;

describe.runIf(process.platform === "darwin")("TDLib bridge timings", () => {
  let directory = "";
  let library = "";
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "bb-telegram-perf-"));
    library = join(directory, "libfaketd.dylib");
    await writeFile(join(directory, "fake.c"), fakeTdlib);
    execFileSync("/usr/bin/clang", ["-dynamiclib", "-o", library, join(directory, "fake.c")]);
  });
  afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

  async function exchange(active: boolean) {
    const perf = createPerfStats([]);
    perf.active = active;
    const updates: TdObject[] = [];
    const transport = connectTdJson(library, (event) => updates.push(event), () => {}, perf);
    for (let index = 0; index < 3; index++) {
      await expect(transport.request({ "@type": "getMe" })).resolves.toMatchObject({ "@type": "getMe" });
    }
    await transport.close();
    return { report: perf.report(), updates: updates.map((event) => event["@type"]) };
  }

  test("times requests, parsing and the helper, and keeps the service line out of updates", async () => {
    const { report, updates } = await exchange(true);
    expect(updates).toEqual(["updateAuthorizationState"]);
    expect(Object.keys(report.stages)).toEqual(["bridge.node.bytes", "bridge.node.parse", "tdlib.getMe"]);
    expect(report.stages["tdlib.getMe"]?.n).toBe(3);
    expect(report.stages["bridge.node.parse"]?.n).toBe(4);
    expect(report.stages["bridge.node.bytes"]?.n).toBe(4);
    expect(report.python.events).toBe(4);
    expect(report.python.loadsMs).toBeGreaterThan(0);
    expect(report.python.printMs).toBeGreaterThan(0);
  }, 30_000);

  test("records nothing while the counters are off", async () => {
    const { report, updates } = await exchange(false);
    expect(updates).toEqual(["updateAuthorizationState"]);
    expect(report).toEqual({ stages: {}, unanswered: {}, python: { events: 0, loadsMs: 0, printMs: 0 } });
  }, 30_000);

  test("counts requests that time out or are cancelled apart from the durations", async () => {
    const perf = createPerfStats([]);
    perf.active = true;
    const transport = connectTdJson(library, () => {}, () => {}, perf);
    await expect(transport.request({ "@type": "getSilence" }, 50)).rejects.toThrow("TDLib request timed out");
    const cancel = new AbortController();
    const waiting = transport.request({ "@type": "getSilence" }, 20_000, cancel.signal);
    cancel.abort();
    await expect(waiting).rejects.toThrow("TDLib request cancelled");
    await transport.close();
    const report = perf.report();
    expect(report.unanswered).toEqual({ "tdlib.getSilence": { timeouts: 1, cancelled: 1 } });
    expect(report.stages["tdlib.getSilence"]).toBeUndefined();
  }, 30_000);
});
