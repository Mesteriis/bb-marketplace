// A speed bound that holds under the machine's load (review 3 of the K1 audit, 10): the CPU time of the call
// (process.cpuUsage, user + system), the best of several runs. Wall time of a run waits for the CPU when the suite and
// other programs run in parallel — under a load average of 30–50 every run of a series is slow at once, so the best of
// three wall-clock runs is not enough; the CPU time the call itself takes is what the bound is about.
export function bestCpu<T>(run: () => T, rounds = 7) {
  let best = Infinity;
  let result: T | undefined;
  for (let round = 0; round < rounds; round++) {
    const started = process.cpuUsage();
    result = run();
    const used = process.cpuUsage(started);
    best = Math.min(best, (used.user + used.system) / 1000);
  }
  return { result: result as T, elapsed: best };
}

/** The same for an asynchronous call that runs in this process (an RPC of the fake host). */
export async function bestCpuAsync<T>(run: () => Promise<T> | T, rounds = 7) {
  let best = Infinity;
  let result: T | undefined;
  for (let round = 0; round < rounds; round++) {
    const started = process.cpuUsage();
    result = await run();
    const used = process.cpuUsage(started);
    best = Math.min(best, (used.user + used.system) / 1000);
  }
  return { result: result as T, elapsed: best };
}
