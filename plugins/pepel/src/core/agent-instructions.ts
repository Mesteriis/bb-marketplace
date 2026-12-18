/**
 * The short section Makosh Pepel adds to every thread's instructions: why a
 * subthread may queue and which Pepel tools exist. A session keeps the text it
 * was created with, so it holds no current numbers; `pepel_limit_status` does.
 */
const MAIN = [
  "Makosh Pepel limits how many subthreads (threads with a parent) run a turn at once on this Mac and moves that limit with the load. A thread without a parent is never held.",
  "A subthread you spawn or message may wait in the queue with the reason `N of N subthreads running`. That is normal, not a failure: do not respawn it, resend the message or kill anything; it starts when a place frees. A reply from your own subthread reaches you without waiting.",
  "The limit is shared between main threads by the priority the user set, so a subthread may also wait while a free place is kept for another main thread.",
  "Before fanning out several subthreads, call `pepel_limit_status` and size the batch to the free places.",
  "When you no longer need a subthread — its work is accepted and its result is taken — archive it with `bb thread archive <id>`; do not leave finished subthreads open.",
  "Only the user changes the limit, in the Makosh Pepel popover; agents have no tool for it.",
  "For what loads the machine: `hotspot_history`, `pepel_usage`, `bb makosh-pepel status`.",
];

const SUB = [
  "Makosh Pepel limits how many subthreads run a turn at once on this Mac: you are a subthread, so your turn may have waited in the queue (reason `N of N subthreads running`). That is normal. Your reply to the parent is not held.",
  "The limit is shared between main threads by the priority the user set, so a subthread may also wait while a free place is kept for another main thread.",
  "Before fanning out several subthreads, call `pepel_limit_status` and size the batch to the free places.",
  "When you no longer need a subthread — its work is accepted and its result is taken — archive it with `bb thread archive <id>`; do not leave finished subthreads open.",
  "Only the user changes the limit, in the Makosh Pepel popover; agents have no tool for it.",
  "For what loads the machine: `hotspot_history`, `pepel_usage`, `bb makosh-pepel status`.",
];

export function agentInstructions(input: { subthread: boolean }): string {
  return (input.subthread ? SUB : MAIN).join("\n");
}
