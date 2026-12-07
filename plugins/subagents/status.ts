const runningStatuses = new Set(["active", "pending", "provisioning", "starting", "stopping"]);

export function isRunningStatus(displayStatus: string): boolean {
  return runningStatuses.has(displayStatus);
}
