import { useEffect, useState, useSyncExternalStore } from "react";
import type { RosterPort } from "../ports.ts";
import { rosterCommandsOf } from "./roster-commands.ts";

export interface ProfileFields {
  roleId: string;
  model: string;
  tools: readonly string[] | null;
  hostId: string;
}
export interface AgentFields extends ProfileFields { name: string; tools: readonly string[] }
export interface RoleFields { name: string; department: string; cleared: readonly string[] }

export interface Edit<T> {
  value: T | undefined;
  update: (value: T | undefined) => void;
  submitting: (body: object) => void;
}

interface Entry<T> { value: T; sent?: object }

/** Lives above both tabs. Only the exact submitted snapshot may be cleared by its answer. */
function useEntries<T>(port: RosterPort) {
  const commands = rosterCommandsOf(port);
  const outcomes = useSyncExternalStore(commands.subscribe, () => commands.state().outcomes);
  const [entries, set] = useState(new Map<string, Entry<T>>());
  useEffect(() => {
    set((old) => {
      let next = old;
      for (const [key, entry] of old) {
        const answer = outcomes.get(key);
        if (!entry.sent || answer?.kind !== "saved" || answer.body !== entry.sent) continue;
        if (next === old) next = new Map(old);
        next.delete(key);
      }
      return next;
    });
  }, [outcomes]);
  return (key: string): Edit<T> => ({
    value: entries.get(key)?.value,
    update: (value) => set((old) => {
      const next = new Map(old);
      if (value === undefined) next.delete(key);
      else next.set(key, { value });
      return next;
    }),
    submitting: (sent) => set((old) => {
      const entry = old.get(key);
      return entry ? new Map(old).set(key, { ...entry, sent }) : old;
    }),
  });
}

export function useRosterEdits(port: RosterPort) {
  const [selected, setSelected] = useState<string | null>();
  const profiles = useEntries<ProfileFields>(port);
  const agents = useEntries<AgentFields>(port);
  const roles = useEntries<RoleFields>(port);
  return { selected, setSelected, profile: (id: string) => profiles("draft:" + id), agent: agents("agent"), role: roles("role") };
}
