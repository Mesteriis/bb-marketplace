/** Which BB thread statuses mean a turn is running (and so can be stopped). Shared by the limit, kill and cleanup wiring. */

/** Thread statuses in which a turn is running and can be stopped. */
export const RUNNING = new Set(["active", "starting"]);
