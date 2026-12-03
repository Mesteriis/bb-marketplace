import { z } from "zod";

export const sshRelayPortsSchema = z.object({
  localPort: z.number().int().min(1).max(65535),
  remotePort: z.number().int().min(1024).max(65535),
}).strict();

export const sshRelaySchema = sshRelayPortsSchema.extend({
  confirmation: z.string().min(1).max(1024),
});

export type SshRelayPorts = z.infer<typeof sshRelayPortsSchema>;

export function sshRelayConfirmation(
  endpoint: { host: string; port: number | null; username: string | null },
  ports: SshRelayPorts,
): string {
  return JSON.stringify([endpoint.host.trim().toLowerCase(), endpoint.port ?? 22, endpoint.username?.trim() ?? null, ports.localPort, ports.remotePort]);
}
