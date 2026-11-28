import type { NetworkProtocol, ProfileDraft, ProfileView, SecretInput } from "../core/connection-profile.ts";
import type { ProfileTestOutput } from "../core/wire/rpc.ts";
import { problemOf, type Problem } from "./model.ts";

/** What the page can ask of the server. Every method is an owner RPC; none of them returns a secret. */
export interface ProfilesActions {
  create(draft: ProfileDraft): Promise<ProfileView>;
  update(id: string, draft: ProfileDraft, revision: number): Promise<{ profile: ProfileView; retargeted: boolean }>;
  remove(id: string): Promise<void>;
  /** The owner confirms a leftover probe object was removed by hand. */
  resolveProbe(id: string, probePath: string): Promise<void>;
  /** The only call that carries the secret; the reply is empty. */
  setSecret(id: string, secret: SecretInput, generation: number): Promise<void>;
  /** Without `confirm` nothing is sent and the reply names the probe object; with it the probe runs. */
  test(id: string, generation: number, confirm?: { probePath: string; token: string }): Promise<ProfileTestOutput>;
  /** How many agent grants and queued plans a new target of this profile would stop. */
  impact(id: string): Promise<{ grants: number; plans: number }>;
}

export type VaultState = "unknown" | "ok" | "unavailable";

/** `дд.мм.гггг чч:мм` in the local time of the screen. */
export function when(iso: string): string {
  const date = new Date(iso);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(date.getDate())}.${two(date.getMonth() + 1)}.${date.getFullYear()} ${two(date.getHours())}:${two(date.getMinutes())}`;
}
export const day = (iso: string) => when(iso).slice(0, 10);

export const secretInputOf = (protocol: NetworkProtocol, value: string): SecretInput =>
  protocol === "s3" ? { secretAccessKey: value } : { password: value };

/** A failed secret write is a state of the field: the profile is unchanged and nothing was recorded. */
export function secretProblem(error: unknown): Problem {
  const problem = problemOf(error);
  return problem.code === "auth_failed"
    ? { code: "auth_failed", message: "Credential Vault не ответил. Секрет нигде не записан. Поле осталось заполненным — повторите." }
    : problem;
}
